//! 细环只读本机快照，不扫描文件，不推测账户归属或运行状态。
use super::*;
use crate::settings::Config;
#[cfg(windows)]
use crate::settings::Shared;
#[cfg(windows)]
use tauri::Manager;

#[derive(Clone, Serialize)]
pub struct Selection {
    pub(super) provider: String,
    session_key: String,
    start: String,
    end: String,
}

#[derive(Clone, Serialize)]
pub struct Recent {
    session_key: String,
    total: u64,
    day: String,
    at: Option<i64>,
}

#[derive(Clone, Default, Serialize)]
pub struct RecentSummary {
    sessions: Vec<Recent>,
    usage: Option<LocalUsage>,
}

#[derive(Clone, Default, Serialize)]
struct LocalUsage {
    today: u64,
    month: u64,
    today_cost: pricing::Charge,
    month_cost: pricing::Charge,
}

// 和仪表盘一样按工具汇总本月的快照，不读取会话明细，不混入账户账单。
fn local_usage(state: &Scanner, provider: &str, today: chrono::NaiveDate) -> Option<LocalUsage> {
    let sampled = DateTime::from_timestamp(state.last_scan, 0)?.with_timezone(&Local);
    if sampled.date_naive() != today {
        return None;
    }
    let filter = Filter {
        provider: provider.into(),
        start: today.format("%Y-%m-01").to_string(),
        end: today.to_string(),
        ..Default::default()
    };
    let prices = &state.collected.prices;
    // 保留缺价的 Token 数，卡片可以区分已知小计、全部缺价和明确免费。
    let mut usage = LocalUsage::default();
    let mut add = |date: &str, total: u64, cost: pricing::Charge| {
        usage.month += total;
        usage.month_cost.merge(cost);
        if date == filter.end {
            usage.today += total;
            usage.today_cost.merge(cost);
        }
    };
    for (_, row, _, date) in filter.matching(state) {
        add(&date, row.total, pricing::request(prices, row, &date));
    }
    for (client, g) in filter.groups(state) {
        add(&g.day, g.stats.total, g.charge(prices, client));
    }
    (usage.month > 0).then_some(usage)
}

#[cfg(windows)]
fn usage_enabled(config: &Config, provider: &str) -> bool {
    config.prefs.collects(provider)
        && config.prefs.floating == "light_ring"
        && matches!(provider, "codex" | "claude")
        && config
            .accounts
            .iter()
            .any(|a| a.provider == provider && config.enabled(a))
}

#[cfg(target_os = "macos")]
pub(super) fn enabled(_: &Config, _: &str) -> bool {
    false
}

#[cfg(windows)]
pub(super) fn enabled(config: &Config, provider: &str) -> bool {
    config.prefs.ring_recent && usage_enabled(config, provider)
}

pub(super) fn range(provider: String, today: chrono::NaiveDate) -> Filter {
    Filter {
        start: (today - chrono::Duration::days(6)).to_string(),
        end: today.to_string(),
        provider,
        group: "session".into(),
        minutes: Some(false),
        ..Default::default()
    }
}

pub(super) fn recent<'a>(scanner: &'a Scanner, filter: &'a Filter) -> Vec<Recent> {
    // 只需要会话总量和最后活动时间，复用报表筛选，跳过价格、项目排行和逐模型小计。
    let mut items = BTreeMap::new();
    let mut add = |key: &'a str, total: u64, day: &str, at: i64| {
        if key.is_empty() || total == 0 {
            return;
        }
        let item = items.entry(key).or_insert_with(|| Recent {
            session_key: key.to_owned(),
            total: 0,
            day: String::new(),
            at: None,
        });
        item.total += total;
        let at = (at > 0).then_some(at);
        if (day, at) > (item.day.as_str(), item.at) {
            day.clone_into(&mut item.day);
            item.at = at;
        }
    };
    for (_, row, _, day) in filter.matching(scanner) {
        add(&row.session_key, row.total, &day, row.at);
    }
    let mut calendar = Calendar::default();
    for (_, g) in filter.groups(scanner) {
        add(&g.session, g.stats.total, &g.day, calendar.activity_at(g));
    }
    let mut items: Vec<_> = items.into_values().collect();
    // 细环只展示三个会话。并列时显式按会话键升序，保持原 BTreeMap 稳定排序的结果。
    let rank = |a: &Recent, b: &Recent| {
        (&b.day, b.at, b.total)
            .cmp(&(&a.day, a.at, a.total))
            .then_with(|| a.session_key.cmp(&b.session_key))
    };
    if items.len() > 3 {
        items.select_nth_unstable_by(3, rank);
        items.truncate(3);
    }
    items.sort_unstable_by(rank);
    items
}

#[cfg(windows)]
fn check(state: &Scanner, config: &Config, provider: &str) -> bool {
    usage_enabled(config, provider)
        && state.last_scan != 0
        && state.scanned_roots.contains_key(provider)
        && state.scanned_roots.get(provider) == config.prefs.roots.get(provider)
}

#[cfg(windows)]
pub(in crate::usage) struct Cached {
    key: (i64, chrono::NaiveDate, chrono::FixedOffset, bool),
    summary: RecentSummary,
}

#[cfg(windows)]
fn ring_summary(
    state: &mut Scanner,
    provider: &str,
    now: DateTime<Local>,
    show: bool,
) -> RecentSummary {
    // 每个工具只留一份小计和至多三条会话。改价或重建索引由 invalidate_queries 统一清空。
    let today = now.date_naive();
    let key = (state.last_scan, today, *now.offset(), show);
    if let Some(hit) = state.ring.get(provider).filter(|c| c.key == key) {
        return hit.summary.clone();
    }
    let summary = RecentSummary {
        usage: local_usage(state, provider, today),
        sessions: if show {
            recent(state, &range(provider.into(), today))
        } else {
            Vec::new()
        },
    };
    state.ring.insert(
        provider.into(),
        Cached {
            key,
            summary: summary.clone(),
        },
    );
    summary
}

#[cfg(windows)]
#[tauri::command]
pub async fn ring_recent_sessions(
    scanner: State<'_, SharedScanner>,
    store: State<'_, Shared>,
    provider: String,
) -> Result<RecentSummary, String> {
    let scanner = scanner.inner().clone();
    let store = store.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let mut state = scanner.lock().map_err(|_| "扫描器不可用")?;
        let config = store.snapshot();
        if !check(&state, &config, &provider) {
            return Ok(RecentSummary::default());
        }
        // 会话开关只控制列表。关闭时不读取或传递任何会话标识。
        let mut result = ring_summary(
            &mut state,
            &provider,
            Local::now(),
            config.prefs.ring_recent,
        );
        let current = store.snapshot();
        if !current.prefs.ring_recent {
            result.sessions.clear();
        }
        Ok(if check(&state, &current, &provider) {
            result
        } else {
            RecentSummary::default()
        })
    })
    .await
    .map_err(|_| "汇总失败")?
}

#[cfg(windows)]
#[tauri::command]
pub async fn open_ring_session(
    app: AppHandle,
    provider: String,
    session_key: String,
) -> Result<(), String> {
    let scanner = app.state::<SharedScanner>().inner().clone();
    let store = app.state::<Shared>().inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let filter = range(provider, Local::now().date_naive());
        let mut state = scanner.lock().map_err(|_| "扫描器不可用")?;
        let config = store.snapshot();
        if !config.prefs.ring_recent
            || !check(&state, &config, &filter.provider)
            || !recent(&state, &filter)
                .iter()
                .any(|r| r.session_key == session_key)
        {
            return Err("用量数据已过期，请刷新");
        }
        // 新建大窗时监听器尚未就绪，通过首份报表一次性交接。已打开的大窗只需重读快照。
        state.pending_session = Some(Selection {
            provider: filter.provider,
            session_key,
            start: filter.start,
            end: filter.end,
        });
        Ok(())
    })
    .await
    .map_err(|_| "汇总失败")??;
    let existing = app.get_webview_window(crate::dashboard::LABEL).is_some();
    if let Err(e) = crate::dashboard::open_dashboard(app.clone()).await {
        if let Ok(mut state) = app.state::<SharedScanner>().lock() {
            state.pending_session = None;
        }
        return Err(e);
    }
    if existing {
        let _ = app.emit_to(crate::dashboard::LABEL, "dashboard-usage", ());
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(windows)]
    #[test]
    fn cached_ring_matches_direct_read_through_midnight_price_and_visibility_changes() {
        let mut state = collector_tests::grouped_scanner(35, 9);
        for price in [None, Some(0.), Some(3.), None] {
            let mut rates = pricing::Prices::new();
            if let Some(p) = price {
                rates.insert(
                    "model-1".into(),
                    pricing::Rate {
                        input: Some(p),
                        read: Some(p),
                        output: Some(p),
                        ..Default::default()
                    },
                );
            }
            state.set_prices(&rates);
            assert!(state.ring.is_empty());
            for day in ["2026-01-31", "2026-02-01", "2026-02-04", "2026-01-31"] {
                let date: chrono::NaiveDate = day.parse().unwrap();
                let now = date
                    .and_hms_opt(12, 0, 0)
                    .unwrap()
                    .and_local_timezone(Local)
                    .unwrap();
                for at in [now.timestamp() - 86400, now.timestamp()] {
                    state.last_scan = at;
                    for show in [true, true, false, false, true] {
                        for provider in ["codex", "claude"] {
                            let expected = RecentSummary {
                                usage: local_usage(&state, provider, date),
                                sessions: if show {
                                    recent(&state, &range(provider.into(), date))
                                } else {
                                    vec![]
                                },
                            };
                            let got = ring_summary(&mut state, provider, now, show);
                            assert_eq!(
                                serde_json::to_value(got).unwrap(),
                                serde_json::to_value(expected).unwrap()
                            );
                        }
                    }
                }
            }
        }
        state.invalidate_queries();
        assert!(state.ring.is_empty());
    }

    #[cfg(windows)]
    #[test]
    #[ignore = "合成近七天会话、本月用量和当日测速分组，不含文件枚举、IPC 与绘制"]
    fn ring_summary_benchmark() {
        use std::{hint::black_box, time::Instant};
        let mut state = collector_tests::grouped_scanner(365, 100);
        let today: chrono::NaiveDate = "2026-12-31".parse().unwrap();
        let now = today
            .and_hms_opt(12, 0, 0)
            .unwrap()
            .and_local_timezone(Local)
            .unwrap();
        state.last_scan = now.timestamp();
        for name in ["ring", "rate"] {
            let mut times = Vec::new();
            // 缓存命中可能快于计时精度。首个请求单测，之后每批 64 次，包括结果检查。
            for batch in 0..10 {
                let count = if batch == 0 { 1 } else { 64 };
                let start = Instant::now();
                for _ in 0..count {
                    if name == "ring" {
                        let result = ring_summary(&mut state, "codex", now, true);
                        let bytes = black_box(serde_json::to_vec(&result).unwrap());
                        assert_eq!(result.sessions.len(), 3);
                        assert_eq!(result.usage.unwrap().month, 31 * 40_000);
                        assert!(!bytes.is_empty());
                    } else {
                        let source = &state.collected.sources["codex"];
                        let groups =
                            black_box(source.rate_window("codex", "2026-12-31", &|| true).unwrap());
                        assert_eq!(groups.len(), 100);
                        assert!(groups.iter().all(|g| g.day == "2026-12-31"));
                    }
                }
                times.push(start.elapsed().as_nanos() / count);
            }
            let first = times.remove(0);
            times.sort_unstable();
            println!("{name} first {first} ns median {} ns", times[4]);
        }
    }

    #[cfg(windows)]
    #[test]
    fn session_toggle_does_not_authorize_or_disable_tool_totals() {
        let mut config = Config::default();
        config.prefs.floating = "light_ring".into();
        config.prefs.ring_recent = false;
        config.accounts.push(crate::settings::Account {
            provider: "codex".into(),
            pinned: true,
            ..Default::default()
        });
        assert!(usage_enabled(&config, "codex"));
        assert!(!enabled(&config, "codex"));
        assert!(!usage_enabled(&config, "claude"));
        config.prefs.ring_recent = true;
        assert!(enabled(&config, "codex"));
        config.prefs.disabled_clients.push("codex".into());
        assert!(!enabled(&config, "codex"));
        assert!(!usage_enabled(&config, "codex"));
    }

    #[test]
    fn usage_keeps_known_standard_costs_and_counts_unpriced_tokens() {
        let today = chrono::NaiveDate::from_ymd_opt(2026, 12, 10).unwrap();
        let mut state = Scanner {
            last_scan: today
                .and_hms_opt(12, 0, 0)
                .unwrap()
                .and_local_timezone(Local)
                .unwrap()
                .timestamp(),
            ..Default::default()
        };
        let group = |day: &str, total, cost| collector::Group {
            day: day.into(),
            standard_cost: cost,
            model: "unknown-local-model".into(),
            stats: Totals {
                input: total,
                total,
                calls: 1,
                ..Default::default()
            },
            project: String::new(),
            project_key: String::new(),
            session: String::new(),
            rate_key: None,
            last_active_ms: 0,
            samples: 0,
            timed_tokens: 0,
            timed_ms: 0,
        };
        state.collected.sources.insert(
            "claude".into(),
            collector::test_source(vec![
                group("2026-11-30", 100, Some(50.)),
                group("2026-12-01", 200, Some(2.)),
                group("2026-12-10", 300, Some(1.25)),
                group("2026-12-10", 400, None),
                group("2026-12-11", 500, Some(10.)),
            ]),
        );
        let usage = local_usage(&state, "claude", today).unwrap();
        assert_eq!((usage.today, usage.month), (700, 900));
        assert_eq!(usage.today_cost.priced_usd, 1.25);
        assert_eq!(usage.month_cost.priced_usd, 3.25);
        assert_eq!(usage.month_cost.unpriced_tokens, 400);
        assert!(local_usage(&state, "codex", today).is_none());
        assert!(state.details.is_none());
    }

    #[test]
    fn top_three_matches_full_sort_for_ties_and_short_lists() {
        let mut scan = Scanner::default();
        let filter = Filter::default();
        for n in 0..=80 {
            let got = recent(&scan, &filter);
            let mut expected: Vec<_> = scan.rows.iter().collect();
            expected.sort_by_key(|r| (std::cmp::Reverse((r.at, r.total)), &r.session_key));
            assert!(got
                .iter()
                .map(|v| v.session_key.as_str())
                .eq(expected.into_iter().take(3).map(|r| r.session_key.as_ref())));
            scan.rows.push(Arc::new(Row {
                at: 1_700_000_000_000 + n / 16,
                total: 1 + n as u64 % 3,
                session_key: format!("s{:02}", (n * 37) % 83).into(),
                ..Default::default()
            }));
        }
    }

    #[test]
    fn recent_sessions_are_scoped_masked_and_ordered() {
        let mut state = Scanner::default();
        let filter = range("codex".into(), "2026-12-10".parse().unwrap());
        let at = chrono::NaiveDate::from_ymd_opt(2026, 12, 10)
            .unwrap()
            .and_hms_opt(12, 0, 0)
            .unwrap()
            .and_local_timezone(Local)
            .unwrap()
            .timestamp_millis();
        for (day, source, id, n) in [
            (-12, "codex", "previous-month", 999),
            (-8, "codex", "early", 500),
            (-4, "codex", "old", 600),
            (-3, "codex", "last", 44),
            (-2, "codex", "beta", 10),
            (-1, "codex", "alpha", 30),
            (0, "codex", "alpha", 5),
            (0, "claude", "other", 120),
        ] {
            state.rows.push(Arc::new(Row {
                provider: source.into(),
                at: at + day * 86400000,
                session_key: collector::session_key(source, id).into(),
                project: format!("secret-{day}"),
                model: "private".into(),
                input: n,
                total: n,
                ..Default::default()
            }));
        }
        let rows = recent(&state, &filter);
        assert_eq!(
            rows.iter().map(|r| r.total).collect::<Vec<_>>(),
            vec![35, 10, 44]
        );
        let json = serde_json::to_string(&rows).unwrap();
        assert!(
            !["private", "alpha", "secret", "running", "status", "title"]
                .iter()
                .any(|s| json.contains(s))
        );
        assert!(state.details.is_none());
        let day = "2026-12-10".parse().unwrap();
        state.last_scan = at / 1000;
        let usage = local_usage(&state, "codex", day).unwrap();
        assert_eq!((usage.today, usage.month), (5, 1189));
        assert_eq!(usage.today_cost.unpriced_tokens, 5);
        assert_eq!(usage.month_cost.unpriced_tokens, 1189);
        state.collected.prices.insert(
            "private".into(),
            pricing::Rate {
                input: Some(2.),
                ..Default::default()
            },
        );
        let usage = local_usage(&state, "codex", day).unwrap();
        assert_eq!(usage.today_cost.complete(), Some(0.00001));
        assert!((usage.month_cost.complete().unwrap() - 0.002378).abs() < 1e-10);
        state.collected.prices.get_mut("private").unwrap().input = Some(0.);
        let usage = local_usage(&state, "codex", day).unwrap();
        assert_eq!(usage.today_cost.complete(), Some(0.));
        assert_eq!(usage.month_cost.free_tokens, 1189);
        state.last_scan -= 86400;
        assert!(local_usage(&state, "codex", day).is_none());
    }
}
