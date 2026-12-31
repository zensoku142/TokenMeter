//! 重启首屏和小窗共用的数字摘要。不保存路径、项目、模型、会话、正文或账户资料。
//! 复用现有历史库的目录迁移和清除规则。缓存不可用时仍走正常扫描。
use super::*;
use crate::settings::Config;
use rusqlite::{params, Connection, OpenFlags};
use sha2::{Digest, Sha256};
use std::time::Duration;

const MAX_BYTES: usize = 2 * 1024 * 1024;

#[derive(Clone, Default, Serialize, Deserialize)]
struct Summary {
    days: BTreeMap<String, BTreeMap<String, (Parts, pricing::Charge)>>,
    activity: Arc<DailyActivity>,
    partial_activity: bool,
}

fn scope(config: &Config, zone: &str) -> Option<Vec<u8>> {
    if !config.prefs.codex_archive || zone.is_empty() {
        return None;
    }
    let roots = config.prefs.usage_roots();
    if roots.is_empty() {
        return None;
    }
    let key = serde_json::to_vec(&(
        1,
        env!("CARGO_PKG_VERSION"),
        zone,
        roots,
        &config.model_prices,
    ))
    .ok()?;
    Some(Sha256::digest(&key).to_vec())
}

impl Summary {
    fn from_snapshot(source: &Snapshot) -> Self {
        let mut result = Self {
            activity: source.activity.clone(),
            partial_activity: source.partial_activity,
            ..Default::default()
        };
        for g in source.groups.iter() {
            update_cell(&mut result.days, &g.day, &g.provider, |(parts, cost)| {
                parts.merge(&g.usage.parts);
                cost.merge(g.usage.cost);
            });
        }
        result
    }

    fn into_snapshot(self, last_scan: i64) -> Snapshot {
        let mut groups = Vec::new();
        for (day, sources) in self.days {
            for (provider, (parts, cost)) in sources {
                groups.push(Group {
                    day: day.clone(),
                    provider,
                    project: String::new(),
                    session: String::new(),
                    model: String::new(),
                    usage: Bucket { parts, cost, at: 0 },
                });
            }
        }
        Snapshot {
            groups: Arc::new(groups),
            panel: Default::default(),
            last_scan,
            snapshot_id: None,
            activity: self.activity,
            partial_activity: self.partial_activity,
            titles: Default::default(),
            live: Default::default(),
            recent: None,
            issues: 0,
            revalidate: true,
            verify_after_ms: None,
            summary_only: true,
        }
    }
}

fn read(dir: &Path, key: &[u8]) -> Option<Snapshot> {
    // 展示缓存不能为了等另一个连接写库而阻塞打开。
    let db =
        Connection::open_with_flags(dir.join("monitor-v2.db"), OpenFlags::SQLITE_OPEN_READ_ONLY)
            .ok()?;
    db.busy_timeout(Duration::ZERO).ok()?;
    let (at, bytes): (i64, Vec<u8>) = db.query_row(
        "SELECT at, payload FROM dashboard_preview WHERE id=1 AND scope=?1 AND length(payload)<=?2",
        params![key, MAX_BYTES], |row| Ok((row.get(0)?, row.get(1)?)),
    ).ok()?;
    if !same_day(at, Local::now()) {
        return None;
    }
    let summary: Summary = serde_json::from_slice(&bytes).ok()?;
    if summary.days.is_empty() {
        return None;
    }
    Some(summary.into_snapshot(at))
}

fn write(dir: &Path, key: &[u8], at: i64, summary: Summary) -> rusqlite::Result<()> {
    let (Some(first), Some(last)) = (summary.days.keys().next(), summary.days.keys().next_back())
    else {
        // 日志已清空时不要在下次启动时闪回旧数字。
        let db = crate::history::open(dir)?;
        db.execute(
            "DELETE FROM dashboard_preview WHERE scope=?1 AND at<=?2",
            params![key, at],
        )?;
        return Ok(());
    };
    let Ok(bytes) = serde_json::to_vec(&summary) else {
        return Ok(());
    };
    if bytes.len() > MAX_BYTES {
        return Ok(());
    }
    let db = crate::history::open(dir)?;
    // 清除过的范围不能再次落盘，也不能让迟到的旧扫描覆盖较新结果。
    db.execute(
        "INSERT OR REPLACE INTO dashboard_preview(id,scope,at,payload)
         SELECT 1,?1,?2,?3 WHERE NOT EXISTS(SELECT 1 FROM history_exclusions WHERE start<=?5 AND end>=?4)
         AND NOT EXISTS(SELECT 1 FROM dashboard_preview WHERE at>?2)",
        params![key, at, bytes, first, last],
    )?;
    Ok(())
}

pub(super) async fn load(store: crate::settings::Shared) -> Option<Snapshot> {
    tauri::async_runtime::spawn_blocking(move || {
        let zone = iana_time_zone::get_timezone().ok()?;
        let key = scope(&store.snapshot(), &zone)?;
        let data = read(&store.dir, &key)?;
        (scope(&store.snapshot(), &zone)? == key).then_some(data)
    })
    .await
    .ok()
    .flatten()
}

// 小窗不展示项目和会话。直接累加日汇总，避免复制整批分组和读取会话标题、状态。
pub(super) fn build_panel(state: &Scanner) -> Snapshot {
    let (activity, partial_activity) = daily_activity(state);
    let mut summary = Summary {
        activity,
        partial_activity,
        ..Default::default()
    };
    let prices = &state.collected.prices;
    for (provider, source) in &state.collected.sources {
        for g in &source.groups {
            let charge = pricing::charge(
                prices,
                provider,
                &g.model,
                &g.day,
                &g.stats,
                g.standard_cost,
            );
            update_cell(&mut summary.days, &g.day, provider, |(parts, cost)| {
                parts.add(true, &g.stats);
                cost.merge(charge);
            });
        }
    }
    for (_, row, _, day) in Filter::default().matching(state) {
        let totals = Totals::priced(row, prices, &day);
        update_cell(&mut summary.days, &day, &row.provider, |(parts, cost)| {
            parts.add(row.provider != "zcode", &totals);
            cost.merge(totals.charge);
        });
    }
    Snapshot {
        issues: state.errors,
        revalidate: false,
        ..summary.into_snapshot(state.last_scan)
    }
}

pub(super) fn cached_panel(source: &Snapshot) -> Option<Snapshot> {
    if source.revalidate || source.issues != 0 {
        return None;
    }
    // 仅复用相同不可变快照的日汇总。不会从上次响应带回有效期和跳转状态。
    let mut panel = if source.summary_only {
        source.clone()
    } else {
        source
            .panel
            .get_or_init(|| Summary::from_snapshot(source).into_snapshot(source.last_scan))
            .clone()
    };
    panel.revalidate = false;
    panel.verify_after_ms = None;
    Some(panel)
}

// 多个后台写任务可能逆序完成，秒级时间不能区分同秒重扫。序号只在进程内比较，
// 写锁只保护落盘顺序，不占用扫描器或前台缓存。空摘要删除后也要挡住旧写入。
fn persist(saved: &Mutex<u64>, id: u64, dir: &Path, key: &[u8], at: i64, summary: Summary) {
    if let Ok(mut latest) = saved.lock() {
        if id >= *latest && write(dir, key, at, summary).is_ok() {
            *latest = id;
        }
    }
}

pub(super) fn save(
    cache: &Cache,
    store: &crate::settings::Store,
    state: &Scanner,
    data: &Snapshot,
) {
    if data.issues != 0 || !state.collected.fallback.is_empty() {
        return;
    }
    let config = store.snapshot();
    if state.scanned_roots != config.prefs.usage_roots()
        || config.model_prices != state.collected.prices
    {
        return;
    }
    let Some(key) = scope(&config, &state.collected.zone) else {
        return;
    };
    let saved = cache.saved.clone();
    let id = state.snapshot_id;
    let dir = store.dir.clone();
    let data = data.clone();
    tauri::async_runtime::spawn_blocking(move || {
        // 小窗和磁盘共用同一份匿名日汇总，耗时的合并在扫描锁外进行。
        if let Some(panel) = cached_panel(&data) {
            drop(data);
            persist(
                &saved,
                id,
                &dir,
                &key,
                panel.last_scan,
                Summary::from_snapshot(&panel),
            );
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample() -> Snapshot {
        let now = Local::now();
        let day = now.date_naive().to_string();
        let group = |n: u64| Group {
            day: day.clone(),
            provider: "codex".into(),
            project: format!("private-project-{n}"),
            model: "private-model".into(),
            session: format!("private-thread-{n}"),
            usage: Bucket {
                parts: Parts {
                    input: n,
                    read: 2 * n,
                    write: 3 * n,
                    output: 4 * n,
                    unknown: n,
                },
                cost: pricing::Charge {
                    priced_usd: n as f64 * 0.25,
                    unpriced_tokens: n,
                    free_tokens: 0,
                },
                at: now.timestamp_millis(),
            },
        };
        Snapshot {
            last_scan: now.timestamp(),
            snapshot_id: None,
            revalidate: false,
            verify_after_ms: None,
            summary_only: false,
            issues: 0,
            groups: Arc::new(vec![group(1), group(2)]),
            panel: Default::default(),
            activity: Arc::new(BTreeMap::from([(day, (4, Some(42_000)))])),
            partial_activity: false,
            titles: Arc::new(BTreeMap::from([(
                "private-thread-1".into(),
                "private title".into(),
            )])),
            live: Arc::new(BTreeMap::from([(
                "private-thread-1".into(),
                SessionStatus::default(),
            )])),
            recent: None,
        }
    }

    #[test]
    fn panel_preserves_each_day_source_and_scan_status_without_dashboard_details() {
        let dir = tempfile::tempdir().unwrap();
        let store = crate::settings::Store {
            dir: dir.path().into(),
            config: Mutex::new(Config::default()),
        };
        let scanner = Scanner::default();
        let mut data = sample();
        let today = data.groups[0].day.clone();
        let yesterday =
            (today.parse::<chrono::NaiveDate>().unwrap() - chrono::Days::new(1)).to_string();
        let mut previous = data.groups[0].clone();
        previous.day.clone_from(&yesterday);
        previous.usage.cost.free_tokens = 2;
        let mut other = data.groups[1].clone();
        other.provider = "claude".into();
        Arc::make_mut(&mut data.groups).extend([previous, other]);
        Arc::make_mut(&mut data.activity).insert(yesterday.clone(), (1, None));
        data.partial_activity = true;
        let panel = cached_panel(&data).unwrap();
        assert!(panel.summary_only && !panel.revalidate && panel.partial_activity);
        assert!(Arc::ptr_eq(
            &panel.groups,
            &cached_panel(&data.clone()).unwrap().groups
        ));
        assert!(Arc::ptr_eq(
            &panel.groups,
            &cached_panel(&panel).unwrap().groups
        ));
        assert_eq!(panel.last_scan, data.last_scan);
        assert!(panel.verify_after_ms.is_none());
        assert_eq!(panel.activity, data.activity);
        assert!(!serde_json::to_string(&panel).unwrap().contains("private"));
        assert_eq!(panel.groups.len(), 3);
        for (g, (day, provider, n, free)) in panel.groups.iter().zip([
            (&yesterday, "codex", 1, 2),
            (&today, "claude", 2, 0),
            (&today, "codex", 3, 0),
        ]) {
            assert_eq!((&g.day, g.provider.as_str()), (day, provider));
            let p = &g.usage.parts;
            assert_eq!(
                [p.input, p.read, p.write, p.output, p.unknown],
                [n, 2 * n, 3 * n, 4 * n, n]
            );
            assert_eq!(g.usage.cost.priced_usd, n as f64 * 0.25);
            assert_eq!(g.usage.cost.unpriced_tokens, n);
            assert_eq!(g.usage.cost.free_tokens, free);
        }
        data.issues = 2;
        assert!(cached_panel(&data).is_none());
        save(&Cache::default(), &store, &scanner, &data);
        assert!(!store.dir.join("monitor-v2.db").exists());
    }

    #[test]
    fn cache_never_waits_on_a_busy_collector_or_crosses_source_price_or_day_boundaries() {
        let cache = Cache::default();
        let scanner = SharedScanner::default();
        let mut cfg = Config::default();
        let data = sample();
        let mut state = scanner.lock().unwrap();
        state.collected.finished = Some(Instant::now());
        state.collected.zone = iana_time_zone::get_timezone().unwrap_or_default();
        state.scanned_roots = cfg.prefs.usage_roots();
        state.full_scan = true;
        cache.remember(&state, &data);
        // 同一线程持有重扫描锁，展示路径仍须立即取得上一份数据。
        let pending = cache.get(&scanner, &cfg).unwrap();
        assert!(pending.revalidate && !pending.summary_only);
        assert!(cached_panel(&pending).is_none());
        assert_eq!(pending.titles, data.titles);
        assert_eq!(pending.groups.as_ptr(), data.groups.as_ptr());
        drop(state);
        let fresh = cache.get(&scanner, &cfg).unwrap();
        assert!(!fresh.revalidate && fresh.verify_after_ms.is_some());
        assert_eq!(fresh.groups.as_ptr(), data.groups.as_ptr());
        let panel = cached_panel(&fresh).unwrap();
        assert!(panel.summary_only && !panel.revalidate);
        assert_eq!(panel.groups.len(), 1);
        assert_eq!(panel.groups[0].usage.parts.input, 3);
        assert_eq!(panel.last_scan, data.last_scan);
        assert!(!serde_json::to_string(&panel).unwrap().contains("private"));
        cfg.prefs.disabled_clients.push("codex".into());
        assert!(cache.get(&scanner, &cfg).is_none());
        cfg.prefs.disabled_clients.clear();
        cfg.model_prices
            .insert("custom".into(), pricing::Rate::default());
        assert!(cache.get(&scanner, &cfg).is_none());
        cfg.model_prices.clear();
        let mut state = scanner.lock().unwrap();
        state.full_scan = false;
        drop(state);
        assert!(cache.get(&scanner, &cfg).unwrap().revalidate);
        let now = Local::now();
        assert!(!same_day(now.timestamp() + 10, now));
        assert!(!same_day(now.timestamp() - 172800, now));
    }

    #[test]
    fn preview_round_trip_preserves_usage_without_titles_paths_or_session_state() {
        let dir = tempfile::tempdir().unwrap();
        let data = sample();
        let mut cfg = Config::default();
        cfg.prefs.roots = BTreeMap::from([("codex".into(), dir.path().join("private-root"))]);
        let key = scope(&cfg, "Asia/Shanghai").unwrap();
        assert!(read(dir.path(), &key).is_none());
        assert!(!dir.path().join("monitor-v2.db").exists());
        write(
            dir.path(),
            &key,
            data.last_scan,
            Summary::from_snapshot(&data),
        )
        .unwrap();
        let db = crate::history::open(dir.path()).unwrap();
        let payload: Vec<u8> = db
            .query_row("SELECT payload FROM dashboard_preview", [], |row| {
                row.get(0)
            })
            .unwrap();
        assert!(!String::from_utf8(payload).unwrap().contains("private"));
        let value = read(dir.path(), &key).unwrap();
        assert!(value.revalidate && value.summary_only);
        assert!(value.titles.is_empty() && value.live.is_empty() && value.recent.is_none());
        assert_eq!(value.activity, data.activity);
        assert_eq!(value.groups.len(), 1);
        let g = &value.groups[0];
        assert!(g.session.is_empty() && g.project.is_empty() && g.model.is_empty());
        let p = &g.usage.parts;
        assert_eq!(
            [p.input, p.read, p.write, p.output, p.unknown],
            [3, 6, 9, 12, 3]
        );
        assert_eq!(g.usage.cost.priced_usd, 0.75);
        assert_eq!(g.usage.cost.unpriced_tokens, 3);
        assert!(read(dir.path(), &scope(&cfg, "Etc/UTC").unwrap()).is_none());
        cfg.model_prices
            .insert("custom".into(), pricing::Rate::default());
        assert_ne!(scope(&cfg, "Asia/Shanghai").unwrap(), key);
        cfg.prefs.codex_archive = false;
        assert!(scope(&cfg, "Asia/Shanghai").is_none());
    }

    #[test]
    fn same_second_preview_writes_are_order_independent_even_after_deletion() {
        let data = sample();
        for order in [
            [0, 1, 2],
            [0, 2, 1],
            [1, 0, 2],
            [1, 2, 0],
            [2, 0, 1],
            [2, 1, 0],
        ] {
            for clear in [false, true] {
                let dir = tempfile::tempdir().unwrap();
                let latest = Mutex::new(0);
                let mut expected = 0;
                for id in order {
                    expected = expected.max(id);
                    let mut summary = Summary::from_snapshot(&data);
                    summary
                        .days
                        .values_mut()
                        .next()
                        .unwrap()
                        .get_mut("codex")
                        .unwrap()
                        .0
                        .input = id;
                    if id == 2 && clear {
                        summary.days.clear()
                    }
                    persist(&latest, id, dir.path(), b"test", data.last_scan, summary);
                    assert_eq!(
                        read(dir.path(), b"test").map(|s| s.groups[0].usage.parts.input),
                        (!(expected == 2 && clear)).then_some(expected)
                    );
                }
            }
        }
    }

    #[test]
    fn deleted_or_invalid_preview_is_a_cache_miss_and_clear_wins_over_late_writes() {
        let dir = tempfile::tempdir().unwrap();
        let data = sample();
        let day = data.groups[0].day.clone();
        let key = b"summary";
        let save = || {
            write(
                dir.path(),
                key,
                data.last_scan,
                Summary::from_snapshot(&data),
            )
            .unwrap()
        };
        save();
        let mut db = crate::history::open(dir.path()).unwrap();
        db.execute("UPDATE dashboard_preview SET payload=x'ff'", [])
            .unwrap();
        assert!(read(dir.path(), key).is_none());
        save();
        write(dir.path(), key, data.last_scan, Summary::default()).unwrap();
        assert!(read(dir.path(), key).is_none());
        save();
        assert!(read(dir.path(), key).is_some());
        let tx = db.transaction().unwrap();
        crate::history::clear(&tx, &day, &day).unwrap();
        tx.commit().unwrap();
        save();
        assert!(read(dir.path(), key).is_none());
    }
}
