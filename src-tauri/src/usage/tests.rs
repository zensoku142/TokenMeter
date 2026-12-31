use super::*;
use serde_json::json;
use std::io::Write;

#[test]
#[ignore = "生成约 34 MiB 的合成日志用于手动性能回归"]
fn scan_performance() {
    use std::time::Instant;
    let root = tempfile::tempdir().unwrap();
    let dir = root.path().join("sessions");
    fs::create_dir(&dir).unwrap();
    let roots = BTreeMap::from([("codex".into(), root.path().into())]);
    let t = DateTime::parse_from_rfc3339("2026-12-10T00:00:00Z").unwrap();
    let event = |offset: i64, kind: &str, payload: Value| {
        format!(
            "{}\n",
            json!({"timestamp":(t+chrono::Duration::seconds(offset)).to_rfc3339(),"type":kind,"payload":payload})
        )
    };
    let turn = |i: i64| {
        let secs = i * 10;
        event(secs, "event_msg", json!({"type":"task_started"}))
            + &event(
                secs + 1,
                "response_item",
                json!({"type":"message","role":"user","text":"u".repeat(200)}),
            )
            + &event(
                secs + 2,
                "response_item",
                json!({"type":"message","role":"assistant","text":"a".repeat(1024)}),
            )
            + &event(
                secs + 4,
                "event_msg",
                json!({"type":"token_count","info":{"total_token_usage":{"input_tokens":i*80,"output_tokens":i*20,"cached_input_tokens":i*40,"total_tokens":i*100}}}),
            )
    };
    let payload = event(0, "turn_context", json!({"model":"sample"}))
        + &(1..=200).map(turn).collect::<String>();
    let mut size = 0;
    for n in 0..100 {
        let body = event(
            0,
            "session_meta",
            json!({"id":format!("s{n}"),"cwd":"sample"}),
        ) + &payload;
        size += body.len();
        fs::write(dir.join(format!("{n}.jsonl")), body).unwrap();
    }
    let mut times = [Vec::new(), Vec::new(), Vec::new(), Vec::new()];
    for repeat in 0..5 {
        let mut scanner = Scanner::default();
        for (index, values) in times.iter_mut().enumerate() {
            if index >= 2 {
                let mut file = fs::OpenOptions::new()
                    .append(true)
                    .open(dir.join("0.jsonl"))
                    .unwrap();
                let line = if index == 2 {
                    event(
                        2010 + repeat * 10,
                        "event_msg",
                        json!({"type":"task_started"}),
                    )
                } else {
                    turn(201 + repeat)
                };
                file.write_all(line.as_bytes()).unwrap();
            }
            let previous = scanner.rows.as_ptr();
            let start = Instant::now();
            scanner.scan(&roots);
            values.push(start.elapsed().as_micros());
            if matches!(index, 1 | 2) {
                assert_eq!(scanner.rows.as_ptr(), previous, "无新用量不应重建排序索引");
            }
            assert_eq!(
                scanner.rows.len(),
                20000 + repeat as usize + usize::from(index == 3)
            );
            assert_eq!(
                scanner.rows.iter().map(|row| row.total).sum::<u64>(),
                scanner.rows.len() as u64 * 100
            );
            assert_eq!(scanner.errors, 0);
        }
    }
    println!("{size} bytes, 100 sessions");
    for (name, mut values) in ["first", "unchanged", "context", "append"]
        .into_iter()
        .zip(times)
    {
        values.sort();
        println!("{name} median {} us ({values:?})", values[2]);
    }
}

pub(super) fn codex(at: u32, total: u64) -> String {
    json!({"timestamp":format!("2026-12-01T02:00:{at:02}Z"),"type":"event_msg","payload":{"type":"token_count","info":{"total_token_usage":{"input_tokens":total/2,"output_tokens":total/2,"total_tokens":total}}}}).to_string()
}
#[test]
fn codex_rejects_invalid_records_without_losing_the_next_delta() {
    let good: Value = serde_json::from_str(&codex(1, 100)).unwrap();
    for bad in [
        json!(-1),
        json!(1.5),
        json!(true),
        json!(1u64 << 53),
        json!("10"),
        Value::Null,
    ] {
        let mut source = Source::default();
        source.record("codex", &good).unwrap();
        let mut row = good.clone();
        row["payload"]["info"]["total_token_usage"]["total_tokens"] = bad;
        assert!(source.record("codex", &row).is_none());
        row = serde_json::from_str(&codex(2, 120)).unwrap();
        row["timestamp"] = json!("2026-02-30T00:00:00Z");
        assert!(source.record("codex", &row).is_none());
        source
            .record("codex", &serde_json::from_str(&codex(3, 140)).unwrap())
            .unwrap();
        assert_eq!(source.events.values().map(|r| r.total).sum::<u64>(), 140);
    }
}
#[test]
fn codex_longer_rewrite_discards_the_previous_cursor() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    let roots = BTreeMap::from([("codex".into(), root.to_owned())]);
    fs::create_dir(root.join("sessions")).unwrap();
    let path = root.join("sessions/session.jsonl");
    fs::write(&path, format!("{}\n", codex(1, 100))).unwrap();
    let mut scanner = Scanner::default();
    scanner.scan(&roots);
    assert_eq!(scanner.rows[0].total, 100);
    fs::write(&path, format!("{}\n{}\n", codex(2, 40), codex(3, 60))).unwrap();
    scanner.scan(&roots);
    assert_eq!(scanner.errors, 0);
    assert_eq!(
        scanner.rows.iter().map(|r| r.total).collect::<Vec<_>>(),
        [40, 20]
    );
}

#[test]
fn incremental_scan_waits_for_newline_and_deduplicates_archive() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    let roots = BTreeMap::from([("codex".into(), root.to_path_buf())]);
    fs::create_dir(root.join("sessions")).unwrap();
    let path = root.join("sessions/a.jsonl");
    let mut file = File::create(&path).unwrap();
    writeln!(
        file,
        "{}",
        json!({"type":"session_meta","payload":{"id":"s","cwd":"C:/projects/example"}})
    )
    .unwrap();
    writeln!(file, "{}", codex(1, 24)).unwrap();
    writeln!(file, "{}", codex(2, 24)).unwrap();
    write!(file, "{}", codex(3, 48)).unwrap();
    let mut scanner = Scanner::default();
    scanner.scan(&roots);
    assert_eq!(scanner.rows.len(), 1);
    assert_eq!(scanner.rows[0].project, "example");
    writeln!(file).unwrap();
    writeln!(file, "{}", codex(4, 10)).unwrap();
    drop(file);
    scanner.scan(&roots);
    assert_eq!(
        scanner.rows.iter().map(|v| v.total).collect::<Vec<_>>(),
        [24, 24, 10]
    );
    fs::create_dir(root.join("archived_sessions")).unwrap();
    fs::copy(&path, root.join("archived_sessions/b.jsonl")).unwrap();
    scanner.scan(&roots);
    assert_eq!(scanner.rows.len(), 3);
    assert_eq!(scanner.errors, 0);
    let target = root.join("stats.xlsx");
    report::workbook(&scanner, &Default::default(), &target).unwrap();
    let mut book = zip::ZipArchive::new(File::open(target).unwrap()).unwrap();
    assert!(book.by_name("xl/worksheets/sheet2.xml").is_ok());
}
#[test]
fn reading_in_chunks_matches_a_fresh_scan_after_every_append() {
    let root = tempfile::tempdir().unwrap();
    let folder = root.path().join("projects");
    fs::create_dir(&folder).unwrap();
    let roots = BTreeMap::from([("claude".into(), root.path().to_owned())]);
    let mut file = File::create(folder.join("usage.jsonl")).unwrap();
    let mut scanner = Scanner::default();
    // 同一条消息先重放、再增加用量，事件总数不变时也必须更新读数。
    for (id, n) in [(1, 5), (1, 5), (1, 9), (2, 4), (1, 3)] {
        let line = format!(
            "{}\r\n",
            json!({
                "type": "assistant", "timestamp": format!("2026-11-02T12:31:0{id}Z"),
                "message": {"model":"模型", "id":id.to_string(), "usage":{"input_tokens":n}}
            })
        );
        for chunk in line.as_bytes().chunks(17) {
            file.write_all(chunk).unwrap();
            scanner.scan(&roots);
            let mut fresh = Scanner::default();
            fresh.scan(&roots);
            assert_eq!(scanner.errors, fresh.errors);
            let totals = |s: &Scanner| s.rows.iter().map(|r| (r.at, r.total)).collect::<Vec<_>>();
            assert_eq!(totals(&scanner), totals(&fresh));
        }
    }
    assert_eq!(scanner.rows.iter().map(|r| r.total).sum::<u64>(), 13);
}
#[test]
fn repeated_rows_share_identifiers_but_switches_never_relabel_old_events() {
    let mut source = Source::default();
    let mut expected = Vec::new();
    for n in 0..96 {
        let session = format!("thread-{}", n / 5 % 3);
        let root = if cfg!(windows) { "C:/work" } else { "/work" };
        let dir = format!("{root}/{}", n / 7 % 4);
        source
            .record(
                "claude",
                &json!({"type":"assistant","sessionId":session,
            "cwd":dir,"timestamp":"2026-12-10T04:00:00Z","message":{"id":n.to_string(),
            "model":"model","usage":{"input_tokens":2,"output_tokens":3}}}),
            )
            .unwrap();
        let row = source.events[&format!("{session}:{n}")].clone();
        expected.push((
            row,
            collector::session_key("claude", &session),
            collector::project_key(&dir),
        ));
    }
    for (i, (r, key, project)) in expected.iter().enumerate() {
        assert_eq!(r.session_key.as_ref(), key);
        assert_eq!(r.project_key.as_ref(), project);
        if i != 0 {
            let previous = &expected[i - 1].0;
            assert_eq!(
                Arc::ptr_eq(&previous.session_key, &r.session_key),
                i % 5 != 0
            );
            assert_eq!(
                Arc::ptr_eq(&previous.project_key, &r.project_key),
                i % 7 != 0
            );
        }
        let payload = serde_json::to_string(r).unwrap();
        assert!(!payload.contains(key) && !payload.contains(project));
    }
}

#[test]
fn claude_cache_and_replay() {
    for a in [1, 10, 50] {
        for b in [1, 20, 60] {
            let mut source = Source::default();
            for n in [a, b, a, b] {
                let msg = json!({"id":"same","usage":{"input_tokens":n,"cache_creation_input_tokens":12,"cache_read_input_tokens":8,"output_tokens":15}});
                source.record("claude",&json!({"type":"assistant","timestamp":"2026-11-02T12:31:02Z","message":msg})).unwrap();
            }
            let row = source.events.values().next().unwrap();
            assert_eq!(source.events.len(), 1);
            assert_eq!((row.input, row.total), (a.max(b) + 20, a.max(b) + 35));
        }
    }
}
#[test]
fn each_complete_line_from_an_open_writer_is_counted_once() {
    let temp = tempfile::tempdir().unwrap();
    let folder = temp.path().join("sessions");
    fs::create_dir(&folder).unwrap();
    let roots = BTreeMap::from([("codex".into(), temp.path().to_owned())]);
    let mut file = File::create(folder.join("live.jsonl")).unwrap();
    let mut scan = Scanner::default();
    for n in 1..=12 {
        writeln!(file, "{}", codex(n, 10 * n as u64)).unwrap();
        for _ in 0..2 {
            scan.scan(&roots);
            assert_eq!(scan.rows.len(), n as usize);
            assert!(scan.rows.iter().all(|row| row.total == 10));
        }
    }
}

#[test]
fn longer_jsonl_rewrites_do_not_keep_the_old_prefix_or_duplicate_appends() {
    for provider in ["gemini", "codex", "claude"] {
        let temp = tempfile::tempdir().unwrap();
        let folder = temp.path().join(match provider {
            "gemini" => "tmp/project/chats",
            "codex" => "sessions",
            _ => "projects",
        });
        fs::create_dir_all(&folder).unwrap();
        let path = folder.join("usage.jsonl");
        let roots = BTreeMap::from([(provider.to_owned(), temp.path().to_owned())]);
        let event = |id: u32, n: u64| {
            let stamp = format!("2026-12-01T02:00:{id:02}Z");
            match provider {
                "codex" => codex(id, n),
                "gemini" => json!({"type":"gemini", "timestamp":stamp, "id":id.to_string(),
                    "tokens":{"input":n}})
                .to_string(),
                _ => json!({"type":"assistant", "timestamp":stamp, "message":{
                    "id":id.to_string(), "usage":{"input_tokens":n}}})
                .to_string(),
            }
        };
        for (head, tail) in [
            (0, 0),
            (0, 1024),
            (0, 4096),
            (1024, 1024),
            (4096, 4096),
            (32000, 32000),
            (32768, 32768),
            (131072, 65536),
        ] {
            let body = |n| {
                format!(
                    "{}{}\n{}\n",
                    " ".repeat(head),
                    event(1, n),
                    " ".repeat(tail)
                )
            };
            fs::write(&path, body(90)).unwrap();
            let mut scan = Scanner::default();
            scan.scan(&roots);
            // 只改写第一笔，保留它前后的空白再追加。两端各 1 KiB 可能完全相同。
            fs::write(&path, body(10) + &event(2, 20) + "\n").unwrap();
            for more in [String::new(), event(3, 30) + "\n"] {
                let mut file = fs::OpenOptions::new().append(true).open(&path).unwrap();
                file.write_all(more.as_bytes()).unwrap();
                drop(file);
                scan.scan(&roots);
                let mut fresh = Scanner::default();
                fresh.scan(&roots);
                let values =
                    |s: &Scanner| s.rows.iter().map(|r| (r.at, r.total)).collect::<Vec<_>>();
                assert_eq!(
                    values(&scan),
                    values(&fresh),
                    "{provider} head={head} tail={tail}"
                );
                assert_eq!(scan.errors, 0);
            }
        }
    }
}

#[test]
fn identical_timestamps_keep_the_same_page_order_after_reindexing() {
    let mut scanner = Scanner::default();
    let mut source = Source::default();
    for n in 1..=125 {
        source.put(
            n.to_string(),
            Row {
                provider: "codex".into(),
                at: 1000,
                total: n,
                ..Default::default()
            },
        );
    }
    scanner
        .files
        .insert(("codex".into(), "fixture".into()), source);
    let order = |scan: &Scanner| scan.rows.iter().map(|r| r.total).collect::<Vec<_>>();
    scanner.index_files();
    let expected = order(&scanner);
    for _ in 0..8 {
        scanner.index_files();
        assert_eq!(order(&scanner), expected);
    }
}

#[test]
fn gemini_json_limit_never_accepts_a_prefix_or_keeps_stale_rows() {
    let temp = tempfile::tempdir().unwrap();
    let roots = BTreeMap::from([("gemini".into(), temp.path().to_owned())]);
    let folder = temp.path().join("tmp/fixture/chats");
    fs::create_dir_all(&folder).unwrap();
    let file = folder.join("session-fixture.json");
    let data = json!({"messages":[{"type":"gemini","timestamp":"2026-11-02T12:31:02Z",
        "model":"模型", "tokens":{"input":100,"cached":30,"output":15,"thoughts":5}}]})
    .to_string();
    let mut scanner = Scanner::default();
    let limit = 16 * 1024 * 1024;
    for (size, expected) in [
        (data.len(), 120),
        (limit, 120),
        (limit + 1, 0),
        (1, 0),
        (data.len(), 120),
    ] {
        let mut bytes = data.as_bytes().to_vec();
        bytes.resize(size, b' ');
        fs::write(&file, bytes).unwrap();
        scanner.scan(&roots);
        assert_eq!(scanner.rows.iter().map(|r| r.total).sum::<u64>(), expected);
        assert_eq!(scanner.errors, usize::from(expected == 0));
    }
}

#[test]
fn gemini_cache_is_included() {
    let mut source = Source::default();
    source.record("gemini",&json!({"type":"gemini","timestamp":"2026-11-02T12:31:02Z","id":"a","tokens":{"input":100,"cached":30,"output":15,"thoughts":5}})).unwrap();
    assert_eq!(source.events["a"].total, 120);
}
#[test]
fn first_token_must_fall_inside_the_request_even_near_integer_limits() {
    for start in [-1000, 0, 1000] {
        for first in [start - 1, start, start + 500, start + 501, i64::MAX] {
            let mut timing = Timing {
                started: Some(start),
                first: Some(first),
                ..Default::default()
            };
            let mut row = Row {
                at: start + 500,
                ..Default::default()
            };
            timing.finish(&mut row);
            assert_eq!(
                row.first,
                (start..=row.at).contains(&first).then(|| first - start)
            );
        }
    }
}
#[test]
fn codex_prefers_last_usage_and_excludes_tool_wait() {
    let mut source = Source::default();
    for (sec, event) in [
        (0, "task_started"),
        (1, "reasoning"),
        (2, "function_call"),
        (8, "function_call_output"),
    ] {
        source.record("codex",&json!({"type":if sec==0{"event_msg"}else{"response_item"},"timestamp":format!("2026-12-01T02:00:{sec:02}Z"),"payload":{"type":event}})).unwrap();
    }
    let mut record: Value = serde_json::from_str(&codex(8, 50000)).unwrap();
    record["payload"]["info"]["last_token_usage"] =
        json!({"input_tokens":60,"output_tokens":40,"cached_input_tokens":4,"total_tokens":100});
    source.record("codex", &record).unwrap();
    let row = source.events.values().next().unwrap();
    assert_eq!((row.duration, row.total), (Some(2000), 100));
}
#[test]
fn sqlite_zcode_only_completed() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("db.sqlite");
    let db = rusqlite::Connection::open(&path).unwrap();
    db.execute_batch("CREATE TABLE session(id,directory); INSERT INTO session VALUES('s','D:/project');
      CREATE TABLE model_usage(id,session_id,model_id,started_at,input_tokens,output_tokens,cache_read_input_tokens,cache_creation_input_tokens,computed_total_tokens,status);
      INSERT INTO model_usage VALUES(1,'s','model',1700000000000,12,8,0,0,20,'completed'),(2,'s','model',1700000000000,11,2,0,0,13,'pending');").unwrap();
    drop(db);
    let mut source = Source::default();
    database::read("zcode", &path, &mut source).unwrap();
    assert_eq!(source.events.len(), 1);
    assert_eq!(source.events["1"].total, 20);
}
#[test]
fn sqlite_antigravity_reconstructs_cached_inputs() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("sample.db");
    let db = rusqlite::Connection::open(&path).unwrap();
    db.execute_batch("CREATE TABLE steps(idx,metadata); INSERT INTO steps VALUES(1,x'0A020864');
    CREATE TABLE gen_metadata(idx,data); INSERT INTO gen_metadata VALUES(1,x'0A0A2208100A1804200528021001');").unwrap();
    drop(db);
    let mut source = Source::default();
    database::read("antigravity", &path, &mut source).unwrap();
    let row = source.events.values().next().unwrap();
    assert_eq!(
        (row.input, row.output, row.total, row.at),
        (17, 4, 21, 100000)
    );
}

#[test]
fn a_longer_claude_rewrite_matches_a_fresh_scan() {
    let tmp = tempfile::tempdir().unwrap();
    let roots = BTreeMap::from([("claude".into(), tmp.path().to_owned())]);
    fs::create_dir(tmp.path().join("projects")).unwrap();
    let path = tmp.path().join("projects/session.jsonl");
    let line = |id, n| {
        format!(
            "{}\n",
            serde_json::json!({
                "timestamp":"2026-01-01T00:00:00Z","type":"assistant","sessionId":"fixture",
                "message":{"id":id,"usage":{"input_tokens":n}}
            })
        )
    };
    let mut scanned = Scanner::default();
    let mut content = String::new();
    for i in 1..=8 {
        // 交替原地压缩重写和纯追加，重写后文件比之前更长且仍在旧偏移处换行。
        if i % 2 == 1 {
            content = line("first", i).repeat(i);
        } else {
            content.push_str(&line("second", i));
        }
        fs::write(&path, &content).unwrap();
        scanned.scan(&roots);
        let mut fresh = Scanner::default();
        fresh.scan(&roots);
        let counts = |s: &Scanner| {
            (
                s.errors,
                s.rows.len(),
                s.rows.iter().map(|r| r.total).sum::<u64>(),
            )
        };
        assert_eq!(counts(&scanned), counts(&fresh), "step {i}");
    }
}

#[test]
fn incremental_codex_index_matches_rescan_across_order_replay_and_deletion() {
    let temp = tempfile::tempdir().unwrap();
    let roots = BTreeMap::from([("codex".into(), temp.path().to_owned())]);
    let folder = temp.path().join("sessions");
    fs::create_dir(&folder).unwrap();
    let files = [folder.join("a.jsonl"), folder.join("b.jsonl")];
    let mut scan = Scanner::default();
    let snapshot = |s: &Scanner| {
        assert!(s.rows.is_sorted_by(|a, b| a.at <= b.at));
        let mut values = s
            .rows
            .iter()
            .map(|r| (r.at, r.total, r.model.clone()))
            .collect::<Vec<_>>();
        values.sort();
        (s.errors, values)
    };
    let append = |i: usize, at, n| {
        let mut file = fs::OpenOptions::new()
            .append(true)
            .create(true)
            .open(&files[i])
            .unwrap();
        if file.metadata().unwrap().len() == 0 {
            writeln!(
                file,
                "{}",
                json!({"type":"session_meta","payload":{"id":"shared"}})
            )
            .unwrap();
        }
        writeln!(
            file,
            "{}",
            json!({"type":"turn_context","payload":{"model":format!("m{at}")}})
        )
        .unwrap();
        writeln!(file, "{}", codex(at, n)).unwrap();
    };
    // 包含批内乱序、跨文件同一事件、同刻不同计数、回拨、删除和重建。
    for batch in [
        vec![(0, 1, 10)],
        vec![(0, 3, 20), (0, 2, 30)],
        vec![(0, 4, 40)],
        vec![(1, 1, 10)],
        vec![(0, 5, 50), (1, 5, 50)],
        vec![(1, 5, 60)],
        vec![(0, 2, 70)],
        vec![(0, 7, 80), (1, 6, 90)],
        vec![],
        vec![(0, 9, 100)],
    ] {
        if batch.is_empty() {
            fs::remove_file(&files[1]).unwrap();
        }
        for (i, at, n) in batch {
            append(i, at, n);
        }
        scan.scan(&roots);
        let mut fresh = Scanner::default();
        fresh.scan(&roots);
        assert_eq!(snapshot(&scan), snapshot(&fresh));
    }
}

// 长会话只追加一笔时，计时包含目录遍历、打开文件、尾行校验、解析、去重和维护时间顺序。
#[test]
#[ignore = "单文件 131,072 条历史和 41 次独立追加"]
fn long_session_append_benchmark() {
    use std::time::Instant;
    const N: u64 = 131_072;
    let tmp = tempfile::tempdir().unwrap();
    let roots = BTreeMap::from([("codex".into(), tmp.path().to_path_buf())]);
    let dir = tmp.path().join("sessions");
    fs::create_dir(&dir).unwrap();
    let file = dir.join("long.jsonl");
    let mut out = std::io::BufWriter::new(File::create(&file).unwrap());
    writeln!(
        out,
        "{}",
        json!({"type":"session_meta","payload":{"id":"long"}})
    )
    .unwrap();
    let row = |i: u64| {
        let stamp = DateTime::from_timestamp(1_798_000_000 + i as i64, 0)
            .unwrap()
            .to_rfc3339();
        format!(
            r#"{{"timestamp":"{stamp}","type":"event_msg","payload":{{"type":"token_count","info":{{"total_token_usage":{{"total_tokens":{i}}},"last_token_usage":{{"input_tokens":1,"output_tokens":0,"cached_input_tokens":0,"total_tokens":1}}}}}}}}"#
        )
    };
    for i in 1..=N {
        writeln!(out, "{}", row(i)).unwrap();
    }
    drop(out);
    let mut scanner = Scanner::default();
    scanner.scan(&roots);
    let mut ns = vec![];
    for i in N + 1..=N + 41 {
        let mut out = fs::OpenOptions::new().append(true).open(&file).unwrap();
        writeln!(out, "{}", row(i)).unwrap();
        drop(out);
        let t = Instant::now();
        scanner.scan(&roots);
        ns.push(t.elapsed().as_nanos());
        assert_eq!((scanner.rows.len(), scanner.errors), (i as usize, 0));
    }
    let first = ns.remove(0);
    let total = first + ns.iter().sum::<u128>();
    ns.sort_unstable();
    println!(
        "append scan first={first} p50={} p95={} sum={total} ns",
        ns[19], ns[37]
    );
    assert_eq!(scanner.rows.iter().map(|r| r.total).sum::<u64>(), N + 41);
}
