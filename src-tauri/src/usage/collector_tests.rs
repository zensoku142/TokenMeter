use super::*;
use serde_json::json;
use std::io::Write;
use std::time::Instant;

// 分组键只接受本机绝对路径，不能让 Mac 上的合成项目都退化为空键。
pub(super) fn fixture_path(path: &str) -> String {
    if cfg!(windows) {
        format!("C:/{path}")
    } else {
        format!("/{path}")
    }
}

pub(super) fn sample(home: &Path, n: u32, count: u32) -> PathBuf {
    let dir = home.join("sessions");
    fs::create_dir_all(&dir).unwrap();
    let id = format!("20000000-0000-0000-0000-{n:012}");
    let file = dir.join(format!("rollout-2026-12-10T12-00-00-{id}.jsonl"));
    let mut out = File::create(&file).unwrap();
    let t = DateTime::parse_from_rfc3339("2026-12-10T04:00:00Z").unwrap();
    let mut emit = |kind: &str, seconds: i64, payload: Value| {
        writeln!(out,"{}",json!({"type":kind,"timestamp":(t+chrono::Duration::seconds(seconds)).to_rfc3339(),"payload":payload})).unwrap()
    };
    emit(
        "session_meta",
        0,
        json!({"id":id,"cwd":fixture_path(&format!("private/p{n}/app")),"source":"cli","model_provider":"openai"}),
    );
    for i in 1..=count {
        let model = if i % 2 == 0 { "gpt-5.4" } else { "gpt-5.2" };
        let secs = if i == count { 86400 } else { i as i64 * 5 };
        emit("turn_context", secs, json!({"model":model}));
        let usage = |k| json!({"input_tokens":k*80,"cached_input_tokens":k*40,"output_tokens":k*20,"reasoning_output_tokens":k*5,"total_tokens":k*100});
        emit(
            "event_msg",
            secs + 1,
            json!({"type":"token_count","info":{"total_token_usage":usage(i),"last_token_usage":usage(1)}}),
        );
    }
    file
}

#[test]
fn codex_counter_rollback_without_last_usage_only_changes_the_baseline() {
    let usage = |n| {
        json!({"input_tokens":80*n, "output_tokens":20*n,
        "cached_input_tokens":20*n, "total_tokens":100*n})
    };
    for smaller in [1, 2, 3] {
        for measured in [false, true] {
            let dir = tempfile::tempdir().unwrap();
            fs::create_dir(dir.path().join("sessions")).unwrap();
            let mut log = File::create(dir.path().join("sessions/sample.jsonl")).unwrap();
            writeln!(
                log,
                "{}",
                json!({"type":"session_meta","payload":{"id":"sample"}})
            )
            .unwrap();
            for (i, n) in [10, smaller, smaller + 1].into_iter().enumerate() {
                let mut info = json!({"total_token_usage":usage(n)});
                if n == smaller && measured {
                    info["last_token_usage"] = usage(1);
                }
                let row = json!({"type":"event_msg","timestamp":format!("2026-12-11T04:01:0{i}Z"),
                    "payload":{"type":"token_count","info":info}});
                writeln!(log, "{row}").unwrap();
            }
            drop(log);
            let mut state = Scanner::default();
            let roots = BTreeMap::from([("codex".into(), dir.path().to_owned())]);
            scan_roots(&mut state, roots.clone(), true, Instant::now(), &|| true).unwrap();
            let report = state.query(&Filter {
                record_page: Some(0),
                ..Default::default()
            });
            let calls = 2 + usize::from(measured);
            assert_eq!(report.totals.calls, calls);
            assert_eq!(report.detail_calls, Some(calls));
            assert_eq!(report.totals.total, 1000 + (calls as u64 - 1) * 100);
            assert_eq!(
                report.records.iter().map(|r| r.total).sum::<u64>(),
                report.totals.total
            );
            let mut detail = Scanner::default();
            for native in [false, true, true, false] {
                detail.scan_details(&roots, native);
                let expected = if native || measured {
                    report.totals.total
                } else {
                    1100 + 100 * smaller
                };
                assert_eq!(
                    detail.rows.iter().map(|row| row.total).sum::<u64>(),
                    expected
                );
            }
        }
    }
}

#[test]
fn last_only_codex_readings_advance_the_first_and_later_grouped_baselines() {
    for prefix in [0, 1, 3] {
        let dir = tempfile::tempdir().unwrap();
        let sessions = dir.path().join("sessions");
        fs::create_dir(&sessions).unwrap();
        let mut file = File::create(sessions.join("sample.jsonl")).unwrap();
        writeln!(
            file,
            "{}",
            json!({"type":"session_meta","payload":{"id":"sample"}})
        )
        .unwrap();
        let usage = |n| json!({"input_tokens":n*80,"cache_read_input_tokens":n*20,"output_tokens":n*20,"total_tokens":n*100});
        for (i, info) in [
            json!({"total_token_usage":usage(prefix)}),
            json!({"last_token_usage":usage(2)}),
            json!({"total_token_usage":usage(prefix+3)}),
        ]
        .into_iter()
        .enumerate()
        {
            let row = json!({"type":"event_msg","timestamp":format!("2026-12-11T04:01:0{i}Z"),
                "payload":{"type":"token_count","info":info}});
            writeln!(file, "{row}").unwrap();
        }
        drop(file);
        let mut state = Scanner::default();
        let roots = BTreeMap::from([("codex".into(), dir.path().to_owned())]);
        scan_roots(&mut state, roots, true, Instant::now(), &|| true).unwrap();
        let filter = Filter {
            provider: "codex".into(),
            session_key: collector::session_key("codex", "sample"),
            end: "2026-12-13".into(),
            record_page: Some(0),
            ..Default::default()
        };
        let report = state.query(&filter);
        assert_eq!(report.totals.total, (prefix + 3) * 100);
        assert_eq!(report.records[0].total, 100);
        assert_eq!(report.records[1].read, 40);
        assert!(!report.collectors.contains_key("detail"));
        let stamp = state.last_scan;
        let (session, totals) = session::prepare(&mut state, &filter, stamp).unwrap();
        let page = json!(session.page(&filter, totals, None).unwrap());
        assert_eq!(page["partial"], false);
        assert_eq!(page["records"][1]["read"], 40);
    }
}

#[test]
fn native_offline_catalog_covers_model_families() {
    let dir = tempfile::tempdir().unwrap();
    let models = [
        "gpt-6.3-astra",
        "gpt-6.2-astra",
        "gpt-6.2-sol",
        "gpt-6.1-sol",
        "gpt-6-astra",
        "gpt-6-sol",
        "gpt-5.6-sol",
        "gpt-5.6-luna",
        "gpt-5.5",
        "codex-auto-review",
        "mimo-v2.5-pro",
        "deepseek-v4-pro",
        "gemini-4-helium",
    ];
    for (index, model) in models.iter().enumerate() {
        let file = sample(dir.path(), index as u32 + 1, 1);
        let sample = fs::read_to_string(&file).unwrap().replace("gpt-5.2", model);
        fs::write(file, sample).unwrap();
    }
    let mut sc = Scanner::default();
    let roots = BTreeMap::from([("codex".into(), dir.path().to_owned())]);
    scan_roots(&mut sc, roots, true, Instant::now(), &|| true).unwrap();
    let report = sc.query(&Filter::default());
    let groups = &sc.collected.sources["codex"].groups;
    for model in models {
        let group = groups.iter().find(|g| g.model == model).unwrap();
        assert!(group.standard_cost.is_some_and(|v| v > 0.), "{model}");
        assert_eq!(report.by_model[model].usd, group.standard_cost, "{model}");
    }
}

#[test]
fn native_overrides_are_local_and_reversible() {
    let dir = tempfile::tempdir().unwrap();
    sample(dir.path(), 1, 1);
    let roots = BTreeMap::from([("codex".into(), dir.path().to_owned())]);
    let mut sc = Scanner::default();
    let alias = "示例别名";
    let model = "gpt-5.2";
    let mut rate = pricing::Rate {
        input: Some(2.),
        read: Some(1.),
        output: Some(5.),
        alias: alias.into(),
        ..Default::default()
    };
    sc.set_prices(&BTreeMap::from([(model.to_string(), rate.clone())]));
    scan_roots(&mut sc, roots, true, Instant::now(), &|| true).unwrap();
    let filter = Filter {
        provider: "codex".into(),
        model: model.into(),
        record_page: Some(0),
        ..Default::default()
    };
    let group = &sc.collected.sources["codex"].groups[0];
    // 采集快照保留标准费用，同一快照上增删用户覆盖时可直接还原。
    assert!((group.standard_cost.unwrap() - 0.000357).abs() < 1e-12);
    let estimate = sc.query(&filter);
    assert!((estimate.totals.usd.unwrap() - 0.00022).abs() < 1e-12);
    assert_eq!(estimate.records[0].model, model);
    let date = estimate.daily.keys().next().unwrap().clone();
    rate.input = Some(0.);
    rate.output = Some(0.);
    rate.read = Some(0.);
    sc.set_prices(&BTreeMap::from([(model.to_string(), rate)]));
    let free = sc.query(&filter);
    assert_eq!(free.totals.usd, Some(0.));
    assert_eq!(free.totals.charge.free_tokens, 100);
    assert_eq!(free.daily[&date].total, 100);
    sc.set_prices(&BTreeMap::new());
    assert!((sc.query(&filter).totals.usd.unwrap() - 0.000357).abs() < 1e-12);
}

#[test]
fn native_disabled_clients_drop_cached_rows_without_clearing_archive() {
    let temp = tempfile::tempdir().unwrap();
    let root = temp.path().join("logs");
    sample(&root, 1, 1);
    let mut config = crate::settings::Config::default();
    config.prefs.roots = BTreeMap::from([("codex".into(), root.clone())]);
    let store = crate::settings::Store {
        dir: temp.path().into(),
        config: Mutex::new(config),
    };
    let mut scanner = Scanner::default();
    let scan = |scanner: &mut Scanner| {
        let previous = scanner.collected.finished;
        scan_roots(
            scanner,
            store.snapshot().prefs.usage_roots(),
            false,
            Instant::now(),
            &|| true,
        )
        .unwrap();
        archive::capture(scanner, &store, previous);
        scanner.query(&Filter {
            record_page: Some(0),
            ..Default::default()
        })
    };
    let first = scan(&mut scanner);
    assert_eq!(first.totals.total, 100);
    assert_eq!(first.records.len(), 1);
    let zone = scanner.collected.zone.clone();
    assert_eq!(archive::saved(&store.dir, &root, &zone), 100);
    store
        .config
        .lock()
        .unwrap()
        .prefs
        .disabled_clients
        .push("codex".into());
    sample(&root, 1, 2);
    let off = scan(&mut scanner);
    assert_eq!(off.totals.total, 0);
    assert!(off.records.is_empty() && off.collectors.is_empty());
    assert!(scanner.scanned_roots.is_empty() && scanner.details.is_none());
    assert!(
        serde_json::to_value(snapshot::build(&scanner, None)).unwrap()["groups"]
            .as_array()
            .unwrap()
            .is_empty()
    );
    assert_eq!(archive::saved(&store.dir, &root, &zone), 100);
    store.config.lock().unwrap().prefs.disabled_clients.clear();
    let resumed = scan(&mut scanner);
    assert_eq!(resumed.totals.total, 200);
    assert_eq!(resumed.records.len(), 2);
    assert_eq!(archive::saved(&store.dir, &root, &zone), 200);
}

#[test]
fn native_codex_daily_archive() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().join("source");
    let first = sample(&root, 1, 3);
    sample(&root, 2, 1);
    let roots = BTreeMap::from([("codex".to_string(), root.clone())]);
    let mut config = crate::settings::Config::default();
    config.prefs.roots = roots.clone();
    let store = crate::settings::Store {
        dir: dir.path().into(),
        config: Mutex::new(config),
    };
    let scan = |sc: &mut Scanner, live, saved| {
        let previous = sc.collected.finished;
        scan_roots(sc, roots.clone(), true, Instant::now(), &|| true).unwrap();
        assert_eq!(sc.collected.status()["codex"], collector::GROUPED_TAG);
        archive::capture(sc, &store, previous);
        assert!(!sc.archive_failed);
        assert_eq!(sc.query(&Filter::default()).totals.total, live);
        assert_eq!(archive::saved(&store.dir, &root, &sc.collected.zone), saved);
    };
    let mut sc = Scanner::default();
    scan(&mut sc, 400, 400);
    let renamed = first.with_extension("jsonl.disabled");
    fs::rename(&first, &renamed).unwrap();
    let previous = sc.collected.finished;
    scan_roots(&mut sc, roots.clone(), true, Instant::now(), &|| true).unwrap();
    archive::capture(&mut sc, &store, previous);
    assert_eq!(archive::saved(&store.dir, &root, &sc.collected.zone), 400);
    fs::rename(renamed, &first).unwrap();
    scan(&mut sc, 400, 400);
    fs::remove_file(&first).unwrap();
    scan(&mut sc, 100, 400);
    assert_eq!(
        sc.query(&Filter {
            provider: "codex".into(),
            record_page: Some(0),
            ..Default::default()
        })
        .records
        .len(),
        1
    );
    sc = Scanner::default();
    scan(&mut sc, 100, 400);
    sample(&root, 1, 3);
    scan(&mut sc, 400, 400);
    sample(&root, 1, 2);
    scan(&mut sc, 300, 300);
    store.config.lock().unwrap().prefs.codex_archive = false;
    sample(&root, 1, 4);
    scan(&mut sc, 500, 300);
    store.config.lock().unwrap().prefs.codex_archive = true;
    scan(&mut sc, 500, 500);
    let mut db = crate::history::open(&store.dir).unwrap();
    let tx = db.transaction().unwrap();
    crate::history::clear(&tx, "2026-12-05", "2026-12-13").unwrap();
    tx.commit().unwrap();
    scan(&mut sc, 500, 0);
    scan(&mut Scanner::default(), 500, 0);
}

#[test]
fn native_summary_identity_and_detail() {
    let temp = tempfile::tempdir().unwrap();
    let root = temp.path();
    let first = sample(root, 1, 52);
    sample(root, 2, 1);
    let cwd = fixture_path("private/p1/app");
    let dir = root.join("projects").join(cwd.replace([':', '/'], "-"));
    fs::create_dir_all(&dir).unwrap();
    let claude = "30000000-0000-0000-0000-000000000001";
    let event = json!({"type":"assistant","sessionId":claude,"cwd":cwd,"timestamp":"2026-12-10T04:01:01Z",
        "requestId":"req","message":{"id":"msg","role":"assistant","type":"message","model":"claude-sonnet-4-5",
        "usage":{"input_tokens":100,"cache_read_input_tokens":300,"cache_creation_input_tokens":50,"output_tokens":50}}});
    fs::write(
        dir.join(format!("{claude}.jsonl")),
        format!("{event}\n{event}\n"),
    )
    .unwrap();
    let roots = BTreeMap::from([
        ("codex".into(), root.to_owned()),
        ("claude".into(), root.to_owned()),
    ]);
    let mut sc = Scanner::default();
    let start = Instant::now();
    scan_roots(&mut sc, roots.clone(), true, start, &|| true).unwrap();
    let end = sc.collected.finished;
    scan_roots(&mut sc, roots.clone(), true, start, &|| true).unwrap();
    assert_eq!(end, sc.collected.finished);
    let mut f = Filter {
        group: "session".into(),
        ..Default::default()
    };
    let r = sc.query(&f);
    assert_eq!(
        r.collectors.get("codex").map(String::as_str),
        Some(collector::GROUPED_TAG),
        "{:?}",
        r.collectors
    );
    assert_eq!(r.collectors["claude"], collector::GROUPED_TAG);
    assert!(sc.rows.is_empty() && sc.details.is_none());
    assert_eq!(r.totals.total, 5800);
    assert_eq!(r.totals.input, 4690);
    assert_eq!(r.totals.output, 1110);
    assert_eq!(r.totals.read, 2420);
    assert_eq!(r.totals.write, 50);
    assert_eq!(r.totals.reasoning, Some(265));
    // 离线原价表同时覆盖 Claude 的普通输入、缓存读写和输出。
    let claude_cost = (100. * 3. + 300. * 0.30 + 50. * 3.75 + 50. * 15.) / 1e6;
    assert_eq!(r.totals.charge.unpriced_tokens, 0);
    assert!((r.by_model["claude-sonnet-4-5"].usd.unwrap() - claude_cost).abs() < 1e-12);
    assert!(r.totals.usd.is_some());
    let known = &r.by_model["gpt-5.4"];
    assert!((known.usd.unwrap() - 26. * (40. * 2.5 + 40. * 0.25 + 20. * 15.) / 1e6).abs() < 1e-12);
    assert!(sc.collected.sources["codex"]
        .groups
        .iter()
        .all(|g| g.standard_cost.is_some_and(|cost| cost > 0.)));
    let today = "2026-12-11";
    let dashboard = dashboard_data(&sc, "2026-12-05".into(), today.into());
    // 仪表盘的原版渲染器与本机明细必须使用相同的计量分组。
    fs::write(
        root.join("session_index.jsonl"),
        concat!(
            "{\"id\":\"20000000-0000-0000-0000-000000000001\",\"thread_name\":\"示例标题\"}\n",
            "{\"id\":\"not-in-usage\",\"thread_name\":\"other-thread\"}\n"
        ),
    )
    .unwrap();
    let snapshot = serde_json::to_value(snapshot::build(&sc, None)).unwrap();
    let groups = snapshot["groups"].as_array().unwrap();
    // 两个目录同名，原版面板应合并展示。下方的本机明细仍分别按目录键筛选。
    assert!(groups.iter().all(|group| group["project"] == "app"));
    let sum = |key: &str| {
        groups
            .iter()
            .map(|row| row[key].as_u64().unwrap())
            .sum::<u64>()
    };
    assert_eq!(
        sum("input") + sum("read") + sum("write") + sum("output") + sum("unknown"),
        5800
    );
    assert_eq!(sum("unpriced_tokens"), 0);
    let snapshot_cost: f64 = groups
        .iter()
        .map(|row| row["priced_usd"].as_f64().unwrap())
        .sum();
    assert!((snapshot_cost - r.totals.usd.unwrap()).abs() < 1e-12);
    assert_eq!(sum("read"), 2420);
    assert_eq!(sum("write"), 50);
    let days = snapshot["activity"].as_object().unwrap();
    assert_eq!(
        days.values().map(|v| v[0].as_u64().unwrap()).sum::<u64>(),
        54
    );
    // 同一天有的来源只报消息数。应保留其他来源实测到的活跃时长，不把缺失补成零。
    for (date, day) in days {
        let measured = sc
            .collected
            .sources
            .values()
            .filter_map(|source| source.activity.get(date)?.1)
            .reduce(u64::saturating_add);
        assert_eq!(day[1], json!(measured));
    }
    let screen = snapshot.to_string();
    assert!(screen.contains("示例标题"));
    assert!(
        !["private", "other-thread", "20000000-", "rollout-", claude]
            .iter()
            .any(|s| screen.contains(s))
    );
    assert_eq!(dashboard.totals.total, r.totals.total);
    assert_eq!(dashboard.tools["codex"].total, 5300);
    let recent = recent::recent(
        &sc,
        &recent::range("codex".into(), "2026-12-11".parse().unwrap()),
    );
    let recent = serde_json::to_value(recent).unwrap();
    assert_eq!(recent.as_array().unwrap().len(), 2);
    assert_eq!(recent[0]["total"], 5200);
    assert_eq!(recent[1]["total"], 100);
    assert!(![
        "20000000-",
        "private",
        "claude",
        "model",
        "status",
        "project"
    ]
    .iter()
    .any(|s| recent.to_string().contains(s)));
    assert_eq!(dashboard.tools["claude"].total, 500);
    assert_eq!(dashboard.daily.len(), r.daily.len());
    for (date, day) in &dashboard.daily {
        assert_eq!(day.total, r.daily[date].total);
        assert_eq!(day.calls, r.daily[date].calls);
        assert_eq!(day.sources.values().sum::<u64>(), day.total);
    }
    assert_eq!(
        dashboard.daily.values().map(|day| day.total).sum::<u64>(),
        5800
    );
    assert!(dashboard.daily.values().any(|day| day.sources.len() == 2));
    assert_eq!(dashboard.relations, r.relations);
    let selected = dashboard
        .relations
        .iter()
        .find(|l| l.total == 5200)
        .unwrap();
    let shared: Vec<_> = dashboard
        .relations
        .iter()
        .filter(|l| l.project_key == selected.project_key)
        .collect();
    assert_eq!(shared.len(), 2);
    assert_ne!(shared[0].provider, shared[1].provider);
    assert_ne!(shared[0].session_key, shared[1].session_key);
    assert_eq!(shared.iter().map(|l| l.total).sum::<u64>(), 5700);
    let other = dashboard.relations.iter().find(|l| l.total == 100).unwrap();
    assert_ne!(selected.project_key, other.project_key);
    assert_ne!(selected.project, other.project);
    let screen = serde_json::to_string(&dashboard).unwrap();
    assert!(!screen.contains("private") && !screen.contains(claude) && !screen.contains("rollout"));
    let mut selection = Filter {
        start: "2026-12-05".into(),
        end: today.into(),
        session_key: selected.session_key.clone(),
        provider: "codex".into(),
        minutes: Some(false),
        record_page: Some(0),
        ..Default::default()
    };
    let scan = sc.last_scan;
    assert!(session::prepare(&mut sc, &selection, scan - 1).is_err());
    let (opened, summary) = session::prepare(&mut sc, &selection, scan).unwrap();
    assert_eq!(opened.files.len(), 1);
    let page = serde_json::to_value(opened.page(&selection, summary, None).unwrap()).unwrap();
    assert_eq!(page["partial"], false, "{page}");
    assert_eq!(page["available"]["total"], 5200);
    assert_eq!(page["breakdown"]["reasoning"], 260);
    assert_eq!(selected.models["gpt-5.4"].total, 2600);
    assert_eq!(selected.models["gpt-5.2"].total, 2600);
    let first_page = page["records"].as_array().unwrap();
    assert_eq!(first_page.len(), 50);
    selection.record_page = Some(1);
    let (cached, summary) = session::prepare(&mut sc, &selection, scan).unwrap();
    assert!(Arc::ptr_eq(&cached, &opened));
    let second = serde_json::to_value(cached.page(&selection, summary, None).unwrap()).unwrap();
    let last_page = second["records"].as_array().unwrap();
    assert_eq!(last_page.len(), 2);
    assert_eq!(
        first_page
            .iter()
            .chain(last_page)
            .map(|r| r["total"].as_u64().unwrap())
            .sum::<u64>(),
        5200
    );
    assert!(![
        "20000000-",
        "session_tag",
        "session_key",
        "private",
        "rollout"
    ]
    .iter()
    .any(|s| page.to_string().contains(s)));
    selection.record_page = Some(0);
    selection.model = "gpt-5.4".into();
    selection.project_key.clone_from(&selected.project_key);
    let (model, summary) = session::prepare(&mut sc, &selection, scan).unwrap();
    let data = serde_json::to_value(model.page(&selection, summary, None).unwrap()).unwrap();
    assert_eq!(data["available"]["total"], 2600);
    assert_eq!(data["totals"]["total"], 2600);
    assert_eq!(data["records"].as_array().unwrap().len(), 26);
    selection.project_key.clone_from(&other.project_key);
    assert!(session::prepare(&mut sc, &selection, scan).is_err());
    selection.model.clear();
    selection.project_key.clear();
    let claude_link = shared.iter().find(|l| l.provider == "claude").unwrap();
    selection.provider = "claude".into();
    selection.session_key.clone_from(&claude_link.session_key);
    let (c, summary) = session::prepare(&mut sc, &selection, scan).unwrap();
    let data = serde_json::to_value(c.page(&selection, summary, None).unwrap()).unwrap();
    assert_eq!(data["available"]["total"], 500);
    assert_eq!(data["breakdown"]["read"], 300);
    assert_eq!(data["breakdown"]["write"], 50);
    assert_eq!(data["breakdown"]["uncached"], 100);
    assert_eq!(data["breakdown"]["reasoning"], Value::Null);
    assert_eq!(data["records"].as_array().unwrap().len(), 1);
    selection.provider = "codex".into();
    selection.session_key.clone_from(&other.session_key);
    selection.record_page = Some(0);
    let (opened, summary) = session::prepare(&mut sc, &selection, scan).unwrap();
    let page = serde_json::to_value(opened.page(&selection, summary, None).unwrap()).unwrap();
    assert_eq!(page["available"]["total"], 100);
    assert_eq!(page["records"].as_array().unwrap().len(), 1);
    selection.provider = "claude".into();
    assert!(session::prepare(&mut sc, &selection, scan).is_err());
    assert!(sc.details.is_none());
    let p = dashboard.parts;
    assert_eq!(
        (p.input, p.read, p.write, p.output, p.unknown),
        (2220, 2420, 50, 1110, 0)
    );
    assert_eq!(dashboard.eligible_input, 4690);
    assert_eq!(dashboard.eligible_read, 2420);
    assert_eq!(r.daily.len(), 2);
    // 趋势和每日模型只读现有采集快照，打开请求、导出前不触发明细扫描。
    let trend_filter = Filter {
        group: "daily_model".into(),
        start: "2026-12-05".into(),
        end: today.into(),
        minutes: Some(false),
        ..Default::default()
    };
    let trend = sc.query(&trend_filter);
    for (date, totals) in &trend.daily {
        assert_eq!(trend.day_sources[date].values().sum::<u64>(), totals.total);
        assert_eq!(
            trend.grouped[date].values().map(|m| m.total).sum::<u64>(),
            totals.total
        );
    }
    assert_eq!(trend.totals.total, 5800);
    let day = r.daily.first_key_value().unwrap().0.clone();
    let daily = sc.query(&Filter {
        start: day.clone(),
        end: day.clone(),
        minutes: Some(false),
        ..Default::default()
    });
    assert_eq!(daily.totals.total, r.daily[&day].total);
    assert!(sc.details.is_none());
    assert_eq!(r.relations.len(), 3);
    assert_eq!(r.by_project.len(), 2);
    assert_eq!(r.relations.iter().map(|p| p.total).sum::<u64>(), 5800);
    let summary = serde_json::to_string(&r).unwrap();
    assert!(
        !summary.contains("private") && !summary.contains(claude) && !summary.contains("rollout")
    );
    let overview = local_overview(&mut sc, &Filter::default());
    assert_eq!(overview.days["codex"].values().sum::<u64>(), 5300);
    assert_eq!(overview.days["claude"].values().sum::<u64>(), 500);
    let link = r.relations.iter().find(|p| p.total == 5200).unwrap();
    f.project_key = link.project_key.clone();
    assert_eq!(sc.query(&f).totals.total, 5700);
    f.session_key = link.session_key.clone();
    assert_eq!(sc.query(&f).totals.total, 5200);
    f.start = r.daily.last_key_value().unwrap().0.clone();
    assert_eq!(sc.query(&f).totals.total, 100);
    f.start.clear();
    f.model = "gpt-5.4".into();
    assert_eq!(sc.query(&f).totals.total, 2600);
    f.model.clear();
    f.record_page = Some(0);
    let page = sc.query(&f);
    assert_eq!(page.records.len(), 50);
    assert_eq!(page.detail_calls, Some(52));
    f.record_page = Some(1);
    assert_eq!(sc.query(&f).records.len(), 2);
    let path = root.join("test.xlsx");
    workbook(sc.detail_scanner(""), &f, &path).unwrap();
    let mut zip = zip::ZipArchive::new(File::open(path).unwrap()).unwrap();
    let mut xml = String::new();
    zip.by_name("xl/worksheets/sheet2.xml")
        .unwrap()
        .read_to_string(&mut xml)
        .unwrap();
    assert_eq!(xml.matches("<row ").count(), 53);
    assert!(!xml.contains("private"));
    assert!(!write_workbook(
        sc.detail_scanner(""),
        &trend_filter,
        &root.join("trend.xlsx"),
        Some(&trend)
    )
    .unwrap());
    assert!(write_workbook(
        &Scanner::default(),
        &trend_filter,
        &root.join("summary-only.xlsx"),
        Some(&trend)
    )
    .unwrap());
    let mut next = Scanner::default();
    scan_roots(&mut next, roots.clone(), true, Instant::now(), &|| true).unwrap();
    assert_eq!(next.query(&f).totals.total, 5200);
    File::options()
        .append(true)
        .open(&first)
        .unwrap()
        .write_all(b"{")
        .unwrap();
    scan_roots(&mut next, roots.clone(), true, Instant::now(), &|| true).unwrap();
    let back = next.query(&Filter::default());
    assert_eq!(back.totals.total, 5800);
    assert_ne!(back.collectors["codex"], collector::GROUPED_TAG);
    assert_eq!(back.collectors["claude"], collector::GROUPED_TAG);
    sample(root, 1, 52);
    scan_roots(&mut next, roots.clone(), true, Instant::now(), &|| true).unwrap();
    assert_eq!(next.query(&f).totals.total, 5200);
    assert_eq!(next.collected.sources.len(), 2);
    let file = dir.join(format!("{claude}.jsonl"));
    fs::remove_file(file).unwrap();
    scan_roots(&mut next, roots, true, Instant::now(), &|| true).unwrap();
    assert_eq!(next.query(&Filter::default()).totals.total, 5300);
    let other = tempfile::tempdir().unwrap();
    sample(other.path(), 3, 1);
    let other_roots = BTreeMap::from([("codex".into(), other.path().to_owned())]);
    scan_roots(&mut next, other_roots, true, Instant::now(), &|| true).unwrap();
    assert_eq!(next.query(&f).totals.total, 0);
    assert_eq!(next.query(&Filter::default()).totals.total, 100);
}

#[cfg(windows)]
#[test]
fn native_harness_uses_only_one_daily_reading() {
    let tmp = tempfile::tempdir().unwrap();
    let folder = tmp.path().join("sessions/p/s");
    fs::create_dir_all(&folder).unwrap();
    let file = folder.join("session.v4.jsonl");
    let day = "2026-12-10";
    let at = day
        .parse::<chrono::NaiveDate>()
        .unwrap()
        .and_hms_opt(12, 0, 0)
        .unwrap()
        .and_local_timezone(Local)
        .unwrap()
        .timestamp_millis();
    let range = Filter {
        start: day.into(),
        end: day.into(),
        ..Default::default()
    };
    let mut harness = Harness::default();
    let mut scanner = Scanner::default();
    let roots = BTreeMap::from([("dsh".into(), tmp.path().to_owned())]);
    for full in [true, false, true] {
        let usage = if full {
            json!({"inputTokens":3,"outputTokens":2,"cacheReadTokens":2,"cacheWriteTokens":0,"totalTokens":7})
        } else {
            json!({"totalTokens":7})
        };
        let rows = [
            json!({"type":"session","id":"s","version":4,"createdAt":at}),
            json!({"type":"turn/start","time":at,"seq":1,"data":{"turn":1}}),
            json!({"type":"assistant/message","seq":2,"time":at+1000,"data":{"turn":1,"step":1,"usage":usage}}),
        ];
        fs::write(
            &file,
            rows.iter().map(|r| format!("{r}\n")).collect::<String>(),
        )
        .unwrap();
        scan_roots(&mut scanner, roots.clone(), true, Instant::now(), &|| true).unwrap();
        let mut result = local_overview(&mut scanner, &range);
        harness.merge(tmp.path(), &range, &mut result);
        assert_eq!(result.days["dsh"][day], 7);
        assert_eq!(result.collectors["dsh"] == collector::GROUPED_TAG, full);
    }
}

#[test]
fn native_database_clients_share_calibrated_windows_and_keep_originals_untouched() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    let oc = root.join("opencode");
    let ag = root.join("antigravity/conversations");
    let z = root.join("cli/db");
    for folder in [&oc, &ag, &z] {
        fs::create_dir_all(folder).unwrap();
    }
    let db = rusqlite::Connection::open(oc.join("opencode.db")).unwrap();
    let project = fixture_path("private/project");
    db.execute_batch(&r#"
        PRAGMA journal_mode=WAL;
        CREATE TABLE session(id TEXT PRIMARY KEY, directory TEXT, title TEXT, project_id TEXT, parent_id TEXT, time_created INTEGER, time_updated INTEGER);
        INSERT INTO session VALUES('s','{project}','private','project',null,1796896800000,1796896802000);
        CREATE TABLE project(id,worktree); INSERT INTO project VALUES('project','{project}');
        CREATE TABLE message(id TEXT PRIMARY KEY,session_id TEXT,time_created INTEGER,time_updated INTEGER,data TEXT);
        CREATE TABLE part(id TEXT PRIMARY KEY,message_id TEXT,session_id TEXT,time_created INTEGER,time_updated INTEGER,data TEXT);
        INSERT INTO message VALUES('msg_1','s',1796896800000,1796896802000,'{"role":"assistant","id":"msg_1","sessionID":"s","modelID":"gpt-5.4","providerID":"openai","tokens":{"input":100,"output":20,"reasoning":5,"cache":{"read":40,"write":0}},"time":{"created":1796896800000,"completed":1796896802000}}');
    "#.replace("{project}", &project)).unwrap();
    fs::write(oc.join("unrelated.db"), b"unrelated").unwrap();
    rusqlite::Connection::open(z.join("db.sqlite")).unwrap().execute_batch(&"
        CREATE TABLE session(id TEXT PRIMARY KEY,directory TEXT,title TEXT,parent_id TEXT,path TEXT);
        INSERT INTO session VALUES('s','{project}','private',null,null);
        CREATE TABLE model_usage(id TEXT PRIMARY KEY,session_id TEXT,model_id TEXT,provider_id TEXT,started_at INTEGER,completed_at INTEGER,duration_ms INTEGER,input_tokens INTEGER,output_tokens INTEGER,reasoning_tokens INTEGER,cache_read_input_tokens INTEGER,cache_creation_input_tokens INTEGER,computed_total_tokens INTEGER,status TEXT,agent TEXT,mode TEXT,turn_id TEXT);
        INSERT INTO model_usage VALUES('m','s','gpt-5.4','openai',1796896800000,1796896802000,2000,140,20,5,40,0,160,'completed','agent','mode','turn');
    ".replace("{project}", &project)).unwrap();
    let name = "30000000-0000-0000-0000-000000000001.db";
    let mut path = ag.join(name);
    rusqlite::Connection::open(&path).unwrap().execute_batch("
        PRAGMA journal_mode=WAL;
        CREATE TABLE steps(idx INTEGER PRIMARY KEY,step_type INTEGER,metadata BLOB);
        CREATE TABLE gen_metadata(idx INTEGER PRIMARY KEY,data BLOB,size INTEGER);
        INSERT INTO steps VALUES(1,1,x'0a0608a0f0e9d806');
        INSERT INTO gen_metadata VALUES(1,x'0a1e2208100a1804200528024a08220608a0f0e9d8069a01076770742d352e341001',34);
    ").unwrap();
    assert!(oc.join("opencode.db-wal").is_file());
    let roots = BTreeMap::from([
        ("opencode".into(), oc.clone()),
        ("zcode".into(), root.to_owned()),
        ("antigravity".into(), root.to_owned()),
    ]);
    let mut scanner = Scanner::default();
    let scan = |scanner: &mut Scanner| {
        scan_roots(scanner, roots.clone(), true, Instant::now(), &|| true).unwrap();
        dashboard_data(scanner, "2026-12-01".into(), "2026-12-31".into())
    };
    let result = scan(&mut scanner);
    for (client, expected) in [("opencode", 165), ("zcode", 160), ("antigravity", 21)] {
        assert_eq!(result.collectors[client], collector::GROUPED_TAG);
        assert_eq!(result.tools[client].total, expected);
    }
    assert_eq!(result.projects["project"].total, 325);
    let parts = result.parts;
    assert_eq!(
        (
            parts.input,
            parts.read,
            parts.write,
            parts.output,
            parts.unknown
        ),
        (210, 82, 5, 49, 0)
    );
    let view = serde_json::to_string(&snapshot::build(&scanner, None)).unwrap();
    assert!(!view.contains("private") && !view.contains("30000000-"));
    assert_eq!(scanner.collected.sources["opencode"].stamps.len(), 2);
    assert_eq!(fs::read_dir(&ag).unwrap().count(), 1);
    assert_eq!(fs::read_dir(&z).unwrap().count(), 1);
    assert_eq!(scan(&mut scanner).totals.total, 346);
    db.execute(
        "UPDATE message SET data=replace(data,'\"input\":100','\"input\":120')",
        [],
    )
    .unwrap();
    assert_eq!(scan(&mut scanner).totals.total, 366);
    // 逐笔读取器过去漏掉 insiders。移动同一份合成库，不能残留旧行或与汇总不一致。
    for client in [
        "antigravity-ide",
        "antigravity-insiders",
        "antigravity-cli",
        "antigravity-acp",
        "antigravity",
    ] {
        let folder = root.join(client).join("conversations");
        fs::create_dir_all(&folder).unwrap();
        fs::rename(&path, folder.join(name)).unwrap();
        path = folder.join(name);
        assert_eq!(scan(&mut scanner).tools["antigravity"].total, 21);
        let page = scanner.query(&Filter {
            provider: "antigravity".into(),
            record_page: Some(0),
            ..Default::default()
        });
        assert_eq!(page.records.len(), 1);
        assert_eq!(page.records[0].total, 21);
        assert!(!page.collectors.contains_key("detail"));
        assert_eq!(fs::read_dir(folder).unwrap().count(), 1);
    }
    scan_roots(&mut scanner, BTreeMap::new(), true, Instant::now(), &|| {
        true
    })
    .unwrap();
    assert!(scanner.collected.sources.is_empty() && scanner.rows.is_empty());
}

// 用汇总和真实请求两种粒度构建同一批数据，定时部分不含文件扫描、CLI 和 IPC。
pub(super) fn grouped_scanner(days: usize, per_day: usize) -> Scanner {
    let mut detail = Scanner::default();
    let mut groups = Vec::new();
    let start = chrono::NaiveDate::from_ymd_opt(2026, 1, 1).unwrap();
    for d in 0..days {
        let day = start + chrono::Duration::days(d as i64);
        let noon = day
            .and_hms_opt(12, 0, 0)
            .unwrap()
            .and_local_timezone(Local)
            .unwrap();
        for i in 0..per_day {
            let model = format!("model-{}", i % 4);
            let project = format!("project-{}", i % 17);
            let project_key = collector::project_key(&fixture_path(&format!("fixtures/{project}")));
            let session = collector::session_key("codex", &format!("{d}-{i}"));
            let at = noon.timestamp_millis() + i as i64 * 1000;
            for n in 0..4 {
                detail.rows.push(Arc::new(Row {
                    at: at + n,
                    provider: "codex".into(),
                    project: project.clone(),
                    project_key: project_key.as_str().into(),
                    session_key: session.as_str().into(),
                    model: model.clone(),
                    input: 80,
                    output: 20,
                    read: 25,
                    total: 100,
                    ..Default::default()
                }));
            }
            groups.push(collector::Group {
                day: day.to_string(),
                session,
                model,
                project,
                project_key,
                stats: Totals {
                    calls: 4,
                    input: 320,
                    output: 80,
                    read: 100,
                    total: 400,
                    ..Default::default()
                },
                last_active_ms: at + 3,
                standard_cost: None,
                rate_key: None,
                timed_tokens: 0,
                timed_ms: 0,
                samples: 0,
            });
        }
    }
    let mut scan = Scanner {
        last_scan: 1,
        details: Some(Box::new(detail)),
        ..Default::default()
    };
    scan.collected
        .sources
        .insert("codex".into(), collector::test_source(groups));
    scan
}

#[test]
#[ignore = "365 天、36,500 个采集分组、146,000 笔独立明细"]
fn grouped_report_performance() {
    use std::hint::black_box;
    let mut scan = grouped_scanner(365, 100);
    let today = "2026-12-31".parse().unwrap();
    let recent_filter = recent::range("codex".into(), today);
    let range = overview_range(today);
    for case in ["pages", "recent", "overview_panel"] {
        let mut times = vec![];
        for i in 0..10 {
            let f = Filter {
                provider: "codex".into(),
                record_page: Some(i * 300),
                ..Default::default()
            };
            let start = Instant::now();
            match case {
                "pages" => {
                    let r = black_box(scan.query(&f));
                    times.push(start.elapsed().as_micros());
                    assert_eq!(r.totals.total, 14_600_000);
                    assert_eq!(r.detail_calls, Some(146_000));
                    assert_eq!(r.records.len(), 50);
                    assert_eq!(
                        r.records[0].at,
                        scan.details.as_ref().unwrap().rows[145_999 - i * 15_000].at
                    );
                }
                "recent" => {
                    let sessions = black_box(recent::recent(&scan, &recent_filter));
                    times.push(start.elapsed().as_micros());
                    assert_eq!(sessions.len(), 3);
                }
                _ => {
                    let overview = black_box(local_overview(&mut scan, &range));
                    let panel = black_box(panel_usage(&mut scan, BTreeMap::new(), "codex", false));
                    times.push(start.elapsed().as_micros());
                    assert_eq!(overview.days["codex"]["2026-12-31"], 40_000);
                    assert_eq!(panel.len(), 365);
                }
            }
        }
        let first = times.remove(0);
        times.sort_unstable();
        println!(
            "grouped {case}: first {first} us, median {} us ({times:?})",
            times[4]
        );
    }
}

#[test]
fn grouped_filters_pages_and_costs_agree_with_individual_requests() {
    let mut scan = grouped_scanner(4, 17);
    let mut reference = grouped_scanner(4, 17).details.unwrap();
    // CLI 覆盖一组四笔的汇总。模型、项目、日期、页号和定价来回变化，始终与逐笔全扫一致。
    for price in [None, Some(0.), Some(3.), None] {
        let rates = price
            .map(|p| {
                (
                    "model-1".to_owned(),
                    pricing::Rate {
                        input: Some(p),
                        read: Some(p),
                        output: Some(p),
                        ..Default::default()
                    },
                )
            })
            .into_iter()
            .collect();
        scan.set_prices(&rates);
        reference.set_prices(&rates);
        for model in ["", "model-1", "missing"] {
            for project in ["", " Project-1 "] {
                for (start, end) in [("", ""), ("2026-01-02", "2026-01-03")] {
                    let mut filter = Filter {
                        provider: "codex".into(),
                        start: start.into(),
                        end: end.into(),
                        project: project.into(),
                        model: model.into(),
                        ..Default::default()
                    };
                    let expected = aggregate(&reference, &filter, None);
                    let expected_days = expected
                        .daily
                        .iter()
                        .map(|(k, v)| (k.clone(), (v.total, v.calls as u64)))
                        .collect::<BTreeMap<_, _>>();
                    assert_eq!(
                        daily_usage(&mut scan, &filter)
                            .providers
                            .get("codex")
                            .cloned()
                            .unwrap_or_default(),
                        expected_days
                    );
                    for page in [0, 1, 5, usize::MAX, 0] {
                        filter.record_page = Some(page);
                        let r = scan.query(&filter);
                        let detail = reference.query(&filter);
                        assert_eq!(r.totals.total, expected.totals.total);
                        assert_eq!(r.totals.calls, expected.totals.calls);
                        assert_eq!(
                            r.totals.charge.free_tokens,
                            expected.totals.charge.free_tokens
                        );
                        assert_eq!(
                            r.totals.charge.unpriced_tokens,
                            expected.totals.charge.unpriced_tokens
                        );
                        assert!(
                            (r.totals.charge.priced_usd - expected.totals.charge.priced_usd).abs()
                                < 1e-9
                        );
                        assert!(!r.collectors.contains_key("detail"));
                        assert_eq!(
                            serde_json::to_value(&r.records).unwrap(),
                            serde_json::to_value(&detail.records).unwrap()
                        );
                    }
                }
            }
        }
    }
}

#[test]
fn idle_details_release_keeps_primary_rows_and_in_flight_sessions() {
    let shared = SharedScanner::default();
    *shared.lock().unwrap() = grouped_scanner(3, 15);
    let filter = Filter {
        provider: "codex".into(),
        session_key: shared.lock().unwrap().collected.sources["codex"].groups[0]
            .session
            .clone(),
        start: "2026-01-01".into(),
        end: "2026-01-03".into(),
        record_page: Some(0),
        ..Default::default()
    };
    let (session, _) = session::prepare(&mut shared.for_details().unwrap(), &filter, 1).unwrap();
    let mut state = shared.lock().unwrap();
    let row = Arc::downgrade(&state.details.as_ref().unwrap().rows[0]);
    let deadline = state.detail_deadline.unwrap();
    state.detail_deadline = Some(deadline + std::time::Duration::from_secs(5));
    drop(state);
    assert_eq!(shared.release_idle(deadline).unwrap().as_secs(), 5);
    let later = deadline + std::time::Duration::from_secs(60);
    assert!(shared.release_idle(later).is_some());
    assert!(row.upgrade().is_some());
    drop(session);
    assert!(shared.release_idle(later).is_none());
    assert!(row.upgrade().is_none());
    let state = shared.lock().unwrap();
    assert!(state.details.is_none() && state.session.is_none() && state.pages.is_none());
    assert!(state.session_indices.is_empty());
    assert_eq!(state.collected.sources["codex"].groups.len(), 45);
    assert_eq!(
        aggregate(&state, &Filter::default(), None).totals.total,
        18_000
    );
}

#[test]
fn slow_refresh_allows_reads_and_single_provider_refresh_preserves_scope() {
    use std::sync::atomic::{AtomicUsize, Ordering};
    let temp = tempfile::tempdir().unwrap();
    sample(temp.path(), 1, 2);
    let roots = BTreeMap::from([
        ("codex".to_string(), temp.path().to_owned()),
        ("claude".to_string(), temp.path().join("other")),
    ]);
    let mut config = crate::settings::Config::default();
    config.prefs.roots = roots.clone();
    config.prefs.codex_archive = false;
    let store = crate::settings::Store {
        dir: temp.path().to_owned(),
        config: Mutex::new(config),
    };
    let shared = SharedScanner::default();
    let first = shared
        .refresh(&store, true, roots.clone(), true, Instant::now(), &|| true)
        .unwrap()
        .snapshot_id;
    let calls = AtomicUsize::new(0);
    let check = || {
        // 第二次校验发生在 CLI 采集开始时，必须能在另一个读者中取到上次完成的汇总。
        if calls.fetch_add(1, Ordering::Relaxed) == 1 {
            let state = shared.try_lock().expect("采集期间仍持有读锁");
            assert_eq!(state.snapshot_id, first);
            assert_eq!(
                aggregate(&state, &Filter::default(), None).totals.total,
                200
            );
        }
        true
    };
    drop(
        shared
            .refresh(&store, true, roots.clone(), true, Instant::now(), &check)
            .unwrap(),
    );
    assert!(calls.load(Ordering::Relaxed) >= 2);
    sample(temp.path(), 2, 1);
    let local = shared
        .panel_days(roots.clone(), "codex", true, &|| true)
        .unwrap();
    assert_eq!(local.values().map(|(tokens, _)| tokens).sum::<u64>(), 300);
    let state = shared.lock().unwrap();
    assert!(state.full_scan);
    assert_eq!(state.snapshot_id, first);
    assert_eq!(state.scanned_roots, roots);
    assert_eq!(
        aggregate(&state, &Filter::default(), None).totals.total,
        200
    );
    drop(state);
    let updated = shared
        .refresh(&store, true, roots.clone(), true, Instant::now(), &|| true)
        .unwrap();
    assert_ne!(updated.snapshot_id, first);
    assert_eq!(
        aggregate(&updated, &Filter::default(), None).totals.total,
        300
    );
}

#[test]
fn background_export_keeps_rows_alive_and_rejects_stale_targets() {
    let dir = tempfile::tempdir().unwrap();
    let store = crate::settings::Store {
        dir: dir.path().to_owned(),
        config: Mutex::default(),
    };
    let shared = SharedScanner::default();
    let filter = Filter::default();
    let target = dir.path().join("output.xlsx");
    let version = {
        let mut state = shared.lock().unwrap();
        *state = grouped_scanner(4, 60);
        state.invalidate_queries();
        let source = state.detail_scanner("");
        let isolated = export_rows(source, &filter);
        assert!(Arc::ptr_eq(&source.rows[0], &isolated.rows[0]));
        assert!(isolated.files.is_empty() && isolated.rows.len() == 960);
        state.snapshot_id
    };
    fs::write(&target, "existing").unwrap();
    assert!(export_to_path(
        &shared,
        &store,
        &filter,
        &target,
        Some((1, Some(version + 1)))
    )
    .is_err());
    assert_eq!(fs::read(&target).unwrap(), b"existing");
    assert!(!export_to_path(&shared, &store, &filter, &target, Some((1, Some(version)))).unwrap());
    let mut zip = zip::ZipArchive::new(File::open(&target).unwrap()).unwrap();
    let mut xml = String::new();
    zip.by_name("xl/worksheets/sheet2.xml")
        .unwrap()
        .read_to_string(&mut xml)
        .unwrap();
    assert!(xml.contains("A961"));
}

#[test]
fn unchanged_checks_preserve_active_pages() {
    let dir = tempfile::tempdir().unwrap();
    let roots = BTreeMap::from([("codex".into(), dir.path().to_owned())]);
    let mut scan = Scanner::default();
    sample(dir.path(), 1, 151);
    let refresh = |scan: &mut Scanner| {
        scan_roots(scan, roots.clone(), true, Instant::now(), &|| true).unwrap()
    };
    refresh(&mut scan);
    let filter = Filter {
        provider: "codex".into(),
        session_key: collector::session_key("codex", "20000000-0000-0000-0000-000000000001"),
        start: "2026-12-09".into(),
        end: "2026-12-12".into(),
        record_page: Some(1),
        ..Default::default()
    };
    let last = scan.last_scan;
    let (active, totals) = session::prepare(&mut scan, &filter, last).unwrap();
    assert_eq!(totals.calls, 151);
    let page = serde_json::to_value(active.page(&filter, totals, None).unwrap()).unwrap();
    assert_eq!(page["records"].as_array().unwrap().len(), 50);
    let before = scan.collected.finished;
    let version = scan.snapshot_id;
    let mut config = crate::settings::Config::default();
    config.prefs.roots = roots.clone();
    let store = crate::settings::Store {
        dir: dir.path().to_owned(),
        config: Mutex::new(config),
    };
    for _ in 0..2 {
        refresh(&mut scan);
        assert!(scan.pages.is_some());
        assert!(scan
            .session
            .as_ref()
            .is_some_and(|s| Arc::ptr_eq(s, &active)));
    }
    assert!(scan.collected.finished > before);
    // 新窗口跨秒仍可读同一内容。旧窗口没有版本标识时保持时间校验。
    assert!(trend::check_snapshot(&scan, &store, last - 1, Some(version)).is_ok());
    assert!(trend::check_snapshot(&scan, &store, last - 1, None).is_err());
    let next = Filter {
        record_page: Some(2),
        ..filter.clone()
    };
    let checked = scan.last_scan;
    let (continuation, totals) = session::prepare(&mut scan, &next, checked).unwrap();
    assert!(Arc::ptr_eq(&active, &continuation));
    let page = serde_json::to_value(continuation.page(&next, totals, None).unwrap()).unwrap();
    assert_eq!(page["records"].as_array().unwrap().len(), 50);
    // 读取器真正取得新内容后，不允许用旧会话缓存回答下一页。
    sample(dir.path(), 2, 2);
    refresh(&mut scan);
    assert!(scan.pages.is_none() && scan.session.is_none());
    assert!(trend::check_snapshot(&scan, &store, scan.last_scan, Some(version)).is_err());
    let version = scan.snapshot_id;
    store
        .config
        .lock()
        .unwrap()
        .prefs
        .disabled_clients
        .push("codex".into());
    assert!(trend::check_snapshot(&scan, &store, scan.last_scan, Some(version)).is_err());
}

#[test]
fn changed_prices_invalidate_even_an_in_flight_session() {
    let mut scan = grouped_scanner(1, 1);
    let filter = Filter {
        provider: "codex".into(),
        session_key: scan.collected.sources["codex"].groups[0].session.clone(),
        start: "2026-01-01".into(),
        end: "2026-01-01".into(),
        record_page: Some(0),
        ..Default::default()
    };
    let (previous, _) = session::prepare(&mut scan, &filter, 1).unwrap();
    scan.set_prices(&BTreeMap::new());
    assert!(Arc::ptr_eq(&previous, scan.session.as_ref().unwrap()));
    scan.set_prices(&BTreeMap::from([(
        "model-0".into(),
        pricing::Rate {
            input: Some(0.),
            ..Default::default()
        },
    )]));
    assert!(scan.session.is_none());
    let (current, _) = session::prepare(&mut scan, &filter, 1).unwrap();
    assert!(!Arc::ptr_eq(&previous, &current));
}

#[test]
fn summary_and_pages_remain_equivalent_across_cache_transitions() {
    let mut scan = grouped_scanner(10, 15);
    let mut f = Filter {
        provider: "codex".into(),
        ..Default::default()
    };
    for (start, end) in [
        ("", ""),
        ("2026-01-03", "2026-01-06"),
        ("2026-01-09", "2026-01-02"),
        ("2026-01-10", "2026-01-10"),
    ] {
        f.start = start.into();
        f.end = end.into();
        for model in ["", "model-2", "no match"] {
            f.model = model.into();
            let reference = aggregate(&scan, &f, None);
            let visible = reference.totals.calls;
            for page in [None, Some(0), Some(1), None, Some(usize::MAX), Some(0)] {
                f.record_page = page;
                let result = scan.query(&f);
                let expected =
                    page.map_or(0, |p| visible.saturating_sub(p.saturating_mul(50)).min(50));
                assert_eq!(result.records.len(), expected);
                assert_eq!(result.totals.calls, visible);
                assert_eq!(result.totals.total, reference.totals.total);
                assert_eq!(result.models, reference.models);
                assert_eq!(result.projects, reference.projects);
            }
        }
    }
    // 两种缓存同时存在时，即便下一轮日志为空，也必须一起清掉。
    let range = overview_range("2026-01-10".parse().unwrap());
    assert!(!local_overview(&mut scan, &range).days.is_empty());
    assert!(!panel_usage(&mut scan, BTreeMap::new(), "codex", false).is_empty());
    scan_roots(&mut scan, BTreeMap::new(), true, Instant::now(), &|| true).unwrap();
    assert!(local_overview(&mut scan, &range).days.is_empty());
    assert!(panel_usage(&mut scan, BTreeMap::new(), "codex", false).is_empty());
    assert_eq!(scan.query(&Filter::default()).totals.calls, 0);
}

#[test]
fn recent_matches_full_session_rollup_across_sources_and_day_boundaries() {
    let mut scan = grouped_scanner(10, 17);
    let detail = scan.details.take().unwrap();
    for day in 1..=11 {
        let filter = recent::range("codex".into(), format!("2026-01-{day:02}").parse().unwrap());
        let expected = aggregate(&scan, &filter, None);
        let mut sorted = expected
            .relations
            .iter()
            .map(|r| {
                let point = r.models.values().next().unwrap();
                (point.at, &r.session_key, r.total, &point.day)
            })
            .collect::<Vec<_>>();
        sorted.sort_by_key(|r| std::cmp::Reverse(r.0));
        let top: Vec<_> = sorted
            .iter()
            .take(3)
            .map(|&(at, key, total, day)| {
                json!({
                    "session_key": key, "at":at, "total":total, "day":day,
                })
            })
            .collect();
        for source in [&scan, detail.as_ref()] {
            assert_eq!(
                serde_json::to_value(recent::recent(source, &filter)).unwrap(),
                json!(top)
            );
        }
    }
}
