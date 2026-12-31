use super::*;
use serde_json::json;
use std::io::Write;

fn scan(provider: &str, dir: &Path) -> Arc<SourceData> {
    let mut state = Snapshot::default();
    let roots = BTreeMap::from([(provider.to_owned(), dir.to_path_buf())]);
    let rest = state.refresh(&roots, "local".into(), &|| true).unwrap();
    assert!(rest.is_empty(), "{:?}", state.status());
    state.sources.remove(provider).unwrap()
}

#[test]
fn local_calendar_covers_long_histories_and_pure_appends() {
    let temp = tempfile::tempdir().unwrap();
    let dir = temp.path().join("sessions");
    fs::create_dir(&dir).unwrap();
    let id = "50000000-0000-0000-0000-000000000001";
    let mut file =
        File::create(dir.join(format!("rollout-2025-06-01T02-00-00-{id}.jsonl"))).unwrap();
    writeln!(
        file,
        "{}",
        json!({"type":"session_meta","payload":{"id":id,"source":"cli","model_provider":"openai"}})
    )
    .unwrap();
    let start = chrono::NaiveDate::from_ymd_opt(2025, 6, 1).unwrap();
    let usage = |n: usize| json!({"input_tokens":n*80,"output_tokens":n*20,"cached_input_tokens":n*10,"total_tokens":n*100});
    let append = |file: &mut File, n: usize| {
        let day = start + chrono::Duration::days(n as i64);
        let timestamp = day
            .and_hms_opt(12, 0, 0)
            .unwrap()
            .and_local_timezone(Local)
            .earliest()
            .unwrap()
            .to_rfc3339();
        writeln!(
            file,
            "{}",
            json!({"type":"turn_context","timestamp":timestamp,"payload":{"model":"gpt-5.4"}})
        )
        .unwrap();
        writeln!(file, "{}", json!({"type":"event_msg","timestamp":timestamp,"payload":{"type":"token_count","info":{"total_token_usage":usage(n+1),"last_token_usage":usage(1)}}})).unwrap();
    };
    let count = 515;
    for n in 0..count {
        append(&mut file, n);
    }
    let roots = BTreeMap::from([("codex".into(), temp.path().to_owned())]);
    let mut snapshot = Snapshot::default();
    let check = |snapshot: &mut Snapshot, count: usize| {
        let fallback = snapshot.refresh(&roots, "local".into(), &|| true).unwrap();
        assert!(fallback.is_empty(), "{:?}", snapshot.status());
        let source = &snapshot.sources["codex"];
        assert_eq!(source.activity.len(), count);
        assert_eq!(source.groups.len(), count);
        for (i, group) in source.groups.iter().enumerate() {
            assert_eq!(
                group.day,
                (start + chrono::Duration::days(i as i64)).to_string()
            );
            assert_eq!((group.stats.total, group.stats.calls), (100, 1));
            assert!(group.standard_cost.is_some_and(|v| v > 0.));
        }
    };
    check(&mut snapshot, count);
    check(&mut snapshot, count);
    append(&mut file, count);
    check(&mut snapshot, count + 1);
}

fn write_log(path: &Path, records: &[Value]) {
    fs::create_dir_all(path.parent().unwrap()).unwrap();
    let mut log = File::create(path).unwrap();
    for line in records {
        writeln!(log, "{line}").unwrap();
    }
}

#[test]
fn parallel_first_scan_matches_one_file_at_a_time_with_duplicate_archives() {
    for provider in ["codex", "claude"] {
        let dir = tempfile::tempdir().unwrap();
        let folder = if provider == "codex" {
            "sessions"
        } else {
            "projects"
        };
        let roots = BTreeMap::from([(provider.to_owned(), dir.path().to_owned())]);
        let mut serial = Snapshot::default();
        let mut paths = Vec::new();
        // 每份小于串行阈值，合起来超过 1 MiB。相同事件分布在不同文件，不能按完成顺序取舍。
        for i in (0..10).rev() {
            let id = format!("s{}", i % 6);
            let path = dir.path().join(folder).join(format!("{i}.jsonl"));
            let at = "2026-12-20T12:00:01Z";
            let usage = json!({"input_tokens":80,"output_tokens":20,"total_tokens":100});
            let row = if provider == "codex" {
                json!({"type":"token_count","timestamp":at,"payload":{"info":{"total_token_usage":usage}}})
            } else {
                json!({"type":"assistant","timestamp":at,"message":{"id":id,"model":"sonnet","usage":usage}})
            };
            write_log(
                &path,
                &[
                    json!({"type":"session_meta","payload":{"id":id}}),
                    json!({"type":"turn_context","timestamp":at,"payload":{"model":"gpt-5.4"},"padding":"x".repeat(120_000)}),
                    row,
                ],
            );
            paths.push(path);
            serial.refresh(&roots, "local".into(), &|| true).unwrap();
        }
        let result = |s: &SourceData| {
            s.groups
                .iter()
                .map(|g| {
                    (
                        g.session.clone(),
                        g.day.clone(),
                        g.stats.total,
                        g.stats.calls,
                        g.standard_cost,
                    )
                })
                .collect::<Vec<_>>()
        };
        let expected = result(&serial.sources[provider]);
        assert_eq!(expected.iter().map(|v| v.2).sum::<u64>(), 600);
        for _ in 0..3 {
            let parallel = scan(provider, dir.path());
            assert_eq!(result(&parallel), expected);
            assert_eq!(parallel.activity, serial.sources[provider].activity);
        }
        let stamps = inventory(provider, &folders(provider, dir.path())).unwrap();
        fs::remove_file(&paths[3]).unwrap();
        assert!(load(
            provider,
            folders(provider, dir.path()),
            stamps,
            None,
            &|| true
        )
        .is_err());
    }
}

#[test]
fn codex_invalid_counter_cannot_reset_the_next_increment() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("sessions/sample.jsonl");
    let event = |n| {
        json!({"type":"token_count","timestamp":"2026-12-20T12:00:00Z",
        "payload":{"info":{"total_token_usage":{"input_tokens":n,"output_tokens":2,"total_tokens":n+2}}}})
    };
    let mut rows = vec![event(100)];
    for name in [
        "input_tokens",
        "output_tokens",
        "total_tokens",
        "cached_input_tokens",
        "reasoning_output_tokens",
    ] {
        for bad in [
            json!(-1),
            json!(1.25),
            json!(1u64 << 53),
            json!(true),
            json!("12"),
            Value::Null,
        ] {
            let mut row = event(130);
            row["payload"]["info"]["total_token_usage"][name] = bad;
            rows.push(row);
        }
    }
    rows.push(event(150));
    write_log(&path, &rows);
    let source = scan("codex", dir.path());
    let g = &source.groups[0].stats;
    assert_eq!((g.calls, g.input, g.output, g.total), (2, 150, 2, 152));
}

#[test]
fn claude_cache_fragments_are_independent_of_partition_order_and_replay() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().join("projects");
    let part = |usage| {
        json!({"type":"assistant","requestId":"r","timestamp":"2026-12-20T12:00:01Z",
        "message":{"id":"m","model":"claude-sonnet-4-5","usage":usage}})
    };
    for net in [0, 50] {
        let fragments = [
            part(json!({"input_tokens":120,"output_tokens":1})),
            part(json!({"input_tokens":net,"cache_read_input_tokens":30,"output_tokens":2})),
            part(json!({"cache_creation_input_tokens":40,"output_tokens":10})),
        ];
        for order in [
            [0, 1, 2],
            [0, 2, 1],
            [1, 0, 2],
            [1, 2, 0],
            [2, 0, 1],
            [2, 1, 0],
        ] {
            let rows = order.map(|i| fragments[i].clone());
            for split in 0..=3 {
                write_log(&root.join("a.jsonl"), &rows[..split]);
                write_log(&root.join("b.jsonl"), &rows[split..]);
                write_log(&root.join("replay.jsonl"), &rows);
                let source = scan("claude", dir.path());
                assert_eq!(source.groups.len(), 1);
                let t = &source.groups[0].stats;
                assert_eq!(
                    (t.calls, t.input, t.read, t.write, t.output, t.total),
                    (1, net + 70, 30, 40, 10, net + 80),
                    "{order:?} split {split}"
                );
            }
        }
    }
}

#[test]
fn active_spans_split_at_local_midnight_and_merge_only_through_three_minutes() {
    for key in ["2024-03-01", "2026-01-01", "2026-03-08", "2026-11-01"] {
        let date = key.parse::<chrono::NaiveDate>().unwrap();
        let midnight = date
            .and_hms_opt(0, 0, 0)
            .unwrap()
            .and_local_timezone(Local)
            .earliest()
            .unwrap();
        let at = midnight.timestamp_millis();
        let row = |at, span| Reading {
            at,
            span,
            tokens: Tokens {
                input: 1,
                ..Default::default()
            },
            cost: Some(0.),
            ..Default::default()
        };
        for gap in [-10_000, 0, 179_999, 180_000, 180_001] {
            let a = row(at - 60_000, 90_000);
            let b = row(at + 30_000 + gap, 5_000);
            let today = match gap {
                ..=-5_000 => 30_000,
                180_001.. => 35_000,
                n => 35_000 + n as u64,
            };
            for rows in [[&a, &b], [&b, &a]] {
                let mut data = SourceData::default();
                rollup("codex", rows.into_iter(), &mut data, &|| true).unwrap();
                assert_eq!(
                    data.activity[&date.pred_opt().unwrap().to_string()],
                    (1, Some(60_000))
                );
                assert_eq!(data.activity[key], (1, Some(today)));
            }
        }
    }
}

#[test]
fn codex_uses_one_copy_and_observes_concurrent_growth_at_the_next_refresh() {
    let temp = tempfile::tempdir().unwrap();
    let root = temp.path();
    let id = "50000000-0000-0000-0000-000000000004";
    let file = format!("rollout-2026-12-10T03-00-00-{id}.jsonl");
    let path = root.join("sessions").join(&file);
    let at = |n| format!("2026-12-10T03:00:0{n}Z");
    let end = |n| {
        json!({"type":"event_msg","timestamp":at(n),"payload":{"type":"token_count","info":{
            "total_token_usage":{"input_tokens":n*80,"cached_input_tokens":n*30,"output_tokens":n*20,"reasoning_output_tokens":n*5,"total_tokens":n*100}
        }}})
    };
    write_log(
        &path,
        &[
            json!({"type":"session_meta","timestamp":at(0),"payload":{"id":id}}),
            json!({"type":"turn_context","timestamp":at(0),"payload":{"model":"gpt-5.4"}}),
            end(1),
        ],
    );
    let archive = root.join("archived_sessions");
    fs::create_dir(&archive).unwrap();
    fs::write(
        archive.join(file + ".zst"),
        zstd::encode_all(File::open(&path).unwrap(), 1).unwrap(),
    )
    .unwrap();
    let dirs = folders("codex", root);
    let first = inventory("codex", &dirs).unwrap();
    let mut file = fs::OpenOptions::new().append(true).open(&path).unwrap();
    writeln!(file, "{}", end(2)).unwrap();
    let data = load("codex", dirs.clone(), first, None, &|| true).unwrap();
    assert_eq!(data.groups[0].stats.total, 100);
    let stamps = inventory("codex", &dirs).unwrap();
    assert!(matches!(
        load("codex", dirs.clone(), stamps.clone(), Some(&data), &|| {
            false
        }),
        Err("采集已取消")
    ));
    let next = load("codex", dirs, stamps, Some(&data), &|| true).unwrap();
    let row = &next.groups[0];
    assert_eq!(
        (
            row.stats.calls,
            row.stats.total,
            row.stats.read,
            row.stats.reasoning
        ),
        (2, 200, 60, Some(10))
    );
    assert_eq!((row.timed_ms, row.stats.timed_output), (2000, 40));
    assert_eq!(row.session, session_key("codex", id));
}

#[test]
fn claude_retries_keep_the_final_cache_split_and_hourly_rate() {
    let temp = tempfile::tempdir().unwrap();
    let path = temp.path().join("projects/study/session.jsonl");
    let part = |t, usage| {
        json!({"type":"assistant","requestId":"request-1","timestamp":t,
        "message":{"id":"msg-1","model":"claude-sonnet-4-5","usage":usage}})
    };
    let first = part(
        "2026-12-20T12:00:01Z",
        json!({"input_tokens":150,"output_tokens":2}),
    );
    let final_row = part(
        "2026-12-20T12:00:02Z",
        json!({"input_tokens":100,"cache_read_input_tokens":30,
        "cache_creation_input_tokens":20,"cache_creation":{"ephemeral_1h_input_tokens":15},"output_tokens":25}),
    );
    write_log(&path, &[first, final_row]);
    let source = scan("claude", temp.path());
    let row = &source.groups[0];
    assert_eq!(
        (
            row.stats.total,
            row.stats.calls,
            row.stats.write,
            row.stats.read
        ),
        (175, 1, 20, 30)
    );
    assert_eq!(row.timed_ms, 1000);
    assert!((row.standard_cost.unwrap() - 0.00079275).abs() < 1e-12);
}

#[test]
fn gemini_and_antigravity_can_be_enabled_independently_in_one_folder() {
    let temp = tempfile::tempdir().unwrap();
    let folder = temp.path().to_path_buf();
    let chat = folder.join("tmp/demo/chats/session-demo.jsonl");
    let at = "2026-12-20T12:00:00Z";
    let message = |n| {
        json!({"type":"gemini","timestamp":at,"id":"reply","model":"gemini-2.5-flash",
        "tokens":{"input":n,"cached":20,"output":10,"thoughts":5,"tool":3,"total":n+18}})
    };
    write_log(&chat, &[message(50), message(100)]);
    fs::create_dir_all(folder.join("antigravity-cli/conversations")).unwrap();
    let mut prefs = crate::settings::Prefs {
        roots: BTreeMap::from([("antigravity".into(), folder)]),
        ..Default::default()
    };
    let mut state = Snapshot::default();
    for off in ["antigravity", "gemini", "antigravity"] {
        prefs.disabled_clients = vec![off.to_string()];
        state
            .refresh(&prefs.usage_roots(), "local".into(), &|| true)
            .unwrap();
        assert_eq!(state.sources.len(), 1);
        assert!(!state.sources.contains_key(off));
        if let Some(data) = state.sources.get("gemini") {
            let row = &data.groups[0];
            assert_eq!(
                (
                    row.stats.total,
                    row.stats.input,
                    row.stats.read,
                    row.stats.output
                ),
                (118, 103, 20, 15)
            );
            assert!(row.session.is_empty() && row.rate_key.is_some());
        }
    }
}

#[test]
fn dsh_waits_for_a_seed_boundary_and_keeps_explicit_retries() {
    let dir = tempfile::tempdir().unwrap();
    let file = dir.path().join("sessions/one/two/session.v4.jsonl");
    let at = 1796875200000i64;
    let row = |seq: i64, kind: &str| {
        json!({"time":at+seq*1000,"seq":seq,"type":kind,"data":{"turn":1,"step":1,
        "usage":{"inputTokens":60,"cacheReadTokens":10,"cacheWriteTokens":5,"outputTokens":20,"reasoningTokens":5},
        "message":{"source":{"model":"deepseek-v4-pro","replayState":{"response":{"responseModel":"keepalive"}}}}}})
    };
    let mut lines = vec![
        json!({"type":"session","id":"two","isSeeded":true}),
        row(1, "assistant/message"),
    ];
    write_log(&file, &lines);
    assert!(scan("dsh", dir.path()).groups.is_empty());
    lines.extend([
        json!({"type":"session/end-seed","seq":2,"data":{"inherited":true}}),
        row(3, "step/start"),
        row(4, "assistant/message"),
        row(5, "assistant/message"),
        row(6, "llm/retry-started"),
        row(7, "assistant/message"),
    ]);
    write_log(&file, &lines);
    let source = scan("dsh", dir.path());
    let group = &source.groups[0];
    assert_eq!(group.model, "deepseek-v4-pro");
    assert_eq!(
        (
            group.stats.calls,
            group.stats.total,
            group.stats.reasoning,
            group.timed_ms
        ),
        (2, 190, Some(10), 3000)
    );
    let bytes = zstd::encode_all(File::open(&file).unwrap(), 1).unwrap();
    fs::remove_file(&file).unwrap();
    for ext in ["jsonl.zst", "jsonl.zstd"] {
        fs::write(file.with_extension(ext), &bytes).unwrap();
        let replay = scan("dsh", dir.path());
        assert_eq!(replay.groups.len(), 1);
        assert_eq!(replay.groups[0].stats.total, group.stats.total);
    }
}

#[test]
fn workbuddy_allocates_time_across_a_turn_and_excludes_credits() {
    let dir = tempfile::tempdir().unwrap();
    let message = |n: i64| {
        json!({"type":"function_call","sessionId":"s","id":n.to_string(),
        "timestamp":1796875200000i64+n*1000,
        "providerData":{"model":format!("m{n}"),"messageId":format!("e{n}"),
        "rawUsage":{"prompt_tokens":100,"completion_tokens":n*10,"prompt_cache_hit_tokens":80,"total_tokens":100+n*10,"credit":493}}})
    };
    write_log(
        &dir.path().join("projects/p/data.jsonl"),
        &[
            message(1),
            message(1),
            message(2),
            json!({"type":"turn-metrics","durationMs":1001}),
        ],
    );
    let source = scan("workbuddy", dir.path());
    let totals = source
        .groups
        .iter()
        .map(|g| (g.model.as_str(), (g.stats.total, g.stats.read, g.timed_ms)))
        .collect::<BTreeMap<_, _>>();
    assert_eq!(totals["m1"], (110, 80, 334));
    assert_eq!(totals["m2"], (120, 80, 667));
}

#[test]
fn opencode_v2_and_legacy_message_are_one_charge() {
    let dir = tempfile::tempdir().unwrap();
    let db = rusqlite::Connection::open(dir.path().join("opencode.db")).unwrap();
    db.execute_batch(
        "PRAGMA journal_mode=WAL;
        CREATE TABLE session_message(id,session_id,type,data);
        CREATE TABLE session_v2(id,directory);
        INSERT INTO session_v2 VALUES('s','/unused');",
    )
    .unwrap();
    let entry = json!({"role":"assistant","sessionID":"s","id":"msg_a","model":{"id":"gpt-5.4","providerID":"openai"},
        "time":{"created":1796875200000i64,"completed":1796875200500i64},"cost":0.2,
        "tokens":{"input":80,"output":20,"reasoning":5,"cache":{"read":40,"write":2}}});
    db.execute(
        "INSERT INTO session_message VALUES('a','s','assistant',?)",
        [entry.to_string()],
    )
    .unwrap();
    let mut older = entry.clone();
    older["id"] = json!("stale");
    let path = dir.path().join("storage/message/s/msg_a.json");
    write_log(&path, &[older]);
    let data = scan("opencode", dir.path());
    assert_eq!(data.groups.len(), 1);
    let group = &data.groups[0];
    assert_eq!(
        (group.stats.calls, group.stats.total, group.standard_cost),
        (1, 147, Some(0.2))
    );
    assert_eq!(group.session, session_key("opencode", "s"));
    assert_eq!(group.timed_ms, 500);
}

#[test]
fn zcode_uses_new_database_only_and_keeps_project_logs() {
    let temp = tempfile::tempdir().unwrap();
    let paths = folders("zcode", temp.path());
    assert_eq!(paths[0], temp.path().join("db"));
    let directory = temp.path().join("cli/db");
    fs::create_dir_all(&directory).unwrap();
    let db = rusqlite::Connection::open(directory.join("db.sqlite")).unwrap();
    db.execute_batch("CREATE TABLE session(id,directory,path);
        CREATE TABLE model_usage(id,session_id,turn_id,model_id,started_at,completed_at,duration_ms,input_tokens,output_tokens,
          reasoning_tokens,cache_read_input_tokens,cache_creation_input_tokens,computed_total_tokens,agent,mode);
        INSERT INTO model_usage VALUES('m','s','t','glm-5.2',NULL,1796875200500,500,120,20,5,30,10,140,'agent','mode');").unwrap();
    assert_eq!(folders("zcode", temp.path())[0], directory);
    let item = json!({"role":"assistant","timestamp":"2026-12-09T12:00:00Z","sessionId":"other","model":"glm-5.2",
        "usage":{"inputTokens":20,"outputTokens":10,"cacheReadTokens":30,"cacheCreationTokens":5,"reasoningTokens":4,"totalTokens":69}});
    write_log(&temp.path().join("projects/demo/sample.jsonl"), &[item]);
    let data = scan("zcode", temp.path());
    assert_eq!(data.groups.len(), 2);
    assert_eq!(data.groups.iter().map(|g| g.stats.total).sum::<u64>(), 209);
    assert_eq!(data.groups.iter().map(|g| g.stats.read).sum::<u64>(), 60);
}

#[test]
fn standard_cost_preserves_the_group_rounding_before_display() {
    let temp = tempfile::tempdir().unwrap();
    write_log(
        &temp.path().join("projects/example/chat.jsonl"),
        &[json!({
            "type": "result", "timestamp": "2026-12-20T12:00:00Z", "model": "claude-sonnet-4-5",
            "usage": { "input_tokens": 100, "output_tokens": 10 }
        })],
    );
    let source = scan("claude", temp.path());
    assert_eq!(source.groups[0].standard_cost, Some(0.00045));
}

#[test]
fn priority_is_per_request_and_an_explicit_standard_turn_clears_it() {
    let dir = tempfile::tempdir().unwrap();
    let file = dir.path().join("sessions/rollout-test.jsonl");
    let end = |n| {
        json!({"type":"event_msg","timestamp":format!("2026-12-20T12:00:0{n}Z"),
        "payload":{"type":"token_count","info":{"total_token_usage":{"input_tokens":80*n,
            "cached_input_tokens":30*n,"output_tokens":20*n,"total_tokens":100*n}}}})
    };
    let turn = |tier| {
        json!({"type":"turn_context","timestamp":"2026-12-20T12:00:00Z",
        "payload":{"model":"gpt-5.4","service_tier":tier}})
    };
    write_log(
        &file,
        &[
            json!({"type":"session_meta","payload":{"id":"session","model_provider":"openai"}}),
            turn("priority"),
            end(1),
            turn("default"),
            end(2),
        ],
    );
    let source = scan("codex", dir.path());
    assert_eq!(source.groups[0].stats.total, 200);
    assert!((source.groups[0].standard_cost.unwrap() - 3. * 0.0004325).abs() < 1e-12);
}

#[test]
fn large_codex_rewrite_then_growth_replaces_the_cached_prefix() {
    let tmp = tempfile::tempdir().unwrap();
    let path = tmp.path().join("sessions/sample.jsonl");
    let roots = BTreeMap::from([("codex".into(), tmp.path().to_owned())]);
    let mut state = Snapshot::default();
    let pad = json!({"type":"note","value":"x".repeat(36000)});
    for (n, suffix) in [(100, 0), (110, 1), (110, 2), (120, 3)] {
        let event = serde_json::from_str(&crate::usage::tests::codex(1, n)).unwrap();
        let mut lines = vec![pad.clone(), event, pad.clone()];
        lines.resize(lines.len() + suffix, json!({}));
        write_log(&path, &lines);
        for _ in 0..2 {
            let rest = state.refresh(&roots, "local".into(), &|| true).unwrap();
            assert!(rest.is_empty());
            let groups = &state.sources["codex"].groups;
            assert_eq!((groups.len(), groups[0].stats.total), (1, n));
        }
    }
}

#[test]
fn long_session_rechecks_prior_rows_when_an_archive_appears_or_counters_regress() {
    let temp = tempfile::tempdir().unwrap();
    let root = temp.path();
    let main = root.join("sessions/chat.jsonl");
    let archived = root.join("archived_sessions/chat.jsonl");
    let sample = |n: u64| {
        json!({"type":"event_msg","timestamp":"2026-12-20T12:00:02Z",
        "payload":{"type":"token_count","info":{
            "total_token_usage":{"input_tokens":80*n,"output_tokens":20*n,"total_tokens":100*n},
            "last_token_usage":{"input_tokens":80,"output_tokens":20,"total_tokens":100}
        }}})
    };
    let mut input = vec![
        json!({"type":"session_meta","payload":{"id":"chat","model_provider":"openai"}}),
        json!({"type":"turn_context","timestamp":"2026-12-20T12:00:00Z","payload":{"model":"gpt-5.4"}}),
    ];
    input.extend((1..=80).map(sample));
    write_log(&main, &input);
    let roots = BTreeMap::from([("codex".into(), root.to_path_buf())]);
    let mut state = Snapshot::default();
    let mut inspect = |expected, compact| {
        let rest = state.refresh(&roots, "local".into(), &|| true).unwrap();
        assert!(rest.is_empty());
        let data = &state.sources["codex"];
        assert_eq!(data.groups[0].stats.total, expected);
        assert_eq!(data.cache[&main].rows.is_empty(), compact);
    };
    inspect(8000, true);
    write_log(&archived, &input);
    inspect(8000, false);
    let mut file = fs::OpenOptions::new().append(true).open(&main).unwrap();
    writeln!(file, "{}", sample(81)).unwrap();
    inspect(8100, false);
    fs::remove_file(&archived).unwrap();
    inspect(8100, true);
    writeln!(file, "{}", sample(2)).unwrap();
    inspect(8100, false);
    writeln!(file, "{}", sample(82)).unwrap();
    inspect(8200, false);
}
