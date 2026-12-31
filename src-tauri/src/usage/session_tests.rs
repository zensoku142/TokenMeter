use super::*;
use serde_json::json;
use std::io::Write;

#[test]
fn session_index_matches_full_manifest_and_ordered_group_scan() {
    for client in ["codex", "claude"] {
        let mut scanner = collector_tests::grouped_scanner(7, 17);
        let mut data = scanner.collected.sources.remove("codex").unwrap();
        let source = Arc::make_mut(&mut data);
        let mut keys = vec![];
        for i in 0..11 {
            let id = format!("00000000-0000-4000-8000-{i:012}");
            keys.push(collector::session_key(client, &id));
            for dir in ["b", "a"] {
                for suffix in [
                    "jsonl",
                    "jsonl.zst",
                    "jsonl.zstd",
                    "json.zst",
                    "json",
                    "jsonl.disabled",
                ] {
                    let path = PathBuf::from(format!("{dir}/{id}.{suffix}"));
                    source.stamps.insert(path, (i, SystemTime::UNIX_EPOCH));
                }
            }
            let path = PathBuf::from(format!("c/rollout-2026-01-01T00-00-00-{id}.jsonl"));
            source.stamps.insert(path, (i, SystemTime::UNIX_EPOCH));
        }
        for (i, group) in source.groups.iter_mut().enumerate() {
            group.session = keys[(i * 7) % keys.len()].clone();
        }
        scanner.collected.sources.insert(client.into(), data);
        let source = &scanner.collected.sources[client];
        let index = Index::build(client, source);
        keys.extend([keys[0].to_uppercase(), "f".repeat(64)]);
        for key in &keys {
            let expected: Vec<_> = source
                .stamps
                .iter()
                .filter(|(path, _)| {
                    let name = path.file_name().unwrap().to_str().unwrap();
                    [".jsonl", ".jsonl.zst", ".jsonl.zstd"]
                        .iter()
                        .any(|suffix| {
                            name.strip_suffix(suffix)
                                .is_some_and(|id| collector::session_key(client, id) == *key)
                        })
                })
                .map(|(path, &(len, modified))| (path.clone(), len, modified))
                .collect();
            assert_eq!(index.files(source, key), expected);
        }
        scanner.session_indices.insert(client.into(), index);
        for key in keys {
            for start in ["", "2026-01-02", "2026-01-07", "2026-01-08"] {
                for end in ["", "2026-01-01", "2026-01-04", "2026-01-07"] {
                    for model in ["", "model-1", "missing"] {
                        let filter = Filter {
                            start: start.into(),
                            end: end.into(),
                            session_key: key.clone(),
                            provider: client.into(),
                            model: model.into(),
                            ..Default::default()
                        };
                        let expected: Vec<_> = source
                            .groups
                            .iter()
                            .filter(|g| {
                                g.session == key
                                    && g.day.as_str() >= start
                                    && (end.is_empty() || g.day.as_str() <= end)
                                    && (model.is_empty() || g.model == model)
                            })
                            .map(|g| g.last_active_ms)
                            .collect();
                        assert_eq!(
                            filter
                                .groups(&scanner)
                                .map(|(_, g)| g.last_active_ms)
                                .collect::<Vec<_>>(),
                            expected
                        );
                    }
                }
            }
        }
        scanner.invalidate_queries();
        assert!(scanner.session_indices.is_empty());
    }
}

#[test]
fn compressed_transcripts_match_plain_summary_detail_and_session_pages() {
    for provider in ["codex", "claude"] {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        let file = if provider == "codex" {
            collector_tests::sample(root, 1, 53)
        } else {
            let file = root.join("projects/study/chat.jsonl");
            fs::create_dir_all(file.parent().unwrap()).unwrap();
            let mut output = File::create(&file).unwrap();
            for i in 0..53 {
                let row = json!({"type":"assistant","sessionId":"chat","timestamp":"2026-12-10T12:00:00Z",
                    "message":{"id":format!("msg-{i}"),"model":"sonnet","usage":{"input_tokens":80,"output_tokens":20}}});
                writeln!(output, "{row}").unwrap();
            }
            file
        };
        let plain = fs::read(&file).unwrap();
        let compressed = zstd::encode_all(plain.as_slice(), 1).unwrap();
        let check = || {
            let mut state = Scanner::default();
            let roots = BTreeMap::from([(provider.to_owned(), root.to_owned())]);
            scan_roots(&mut state, roots, true, std::time::Instant::now(), &|| true).unwrap();
            let mut filter = Filter {
                provider: provider.into(),
                record_page: Some(0),
                end: "2026-12-13".into(),
                ..Default::default()
            };
            let report = state.query(&filter);
            assert_eq!(
                (
                    report.totals.total,
                    report.detail_calls,
                    report.records.len()
                ),
                (5300, Some(53), 50)
            );
            filter.session_key = state.collected.sources[provider].groups[0].session.clone();
            let first = query(&mut state, &filter, None);
            assert_eq!(first["partial"], false);
            assert_eq!(first["records"].as_array().unwrap().len(), 50);
            filter.record_page = Some(1);
            let second = query(&mut state, &filter, None);
            assert_eq!(second["records"].as_array().unwrap().len(), 3);
            (first, second)
        };
        let reference = check();
        let short = file.with_extension("jsonl.zst");
        let long = file.with_extension("jsonl.zstd");
        fs::write(file.with_extension("json.zst"), b"unrelated").unwrap();
        fs::write(&short, &compressed).unwrap();
        fs::write(&long, &compressed).unwrap();
        assert_eq!(check(), reference);
        fs::remove_file(file).unwrap();
        assert_eq!(check(), reference);
        fs::remove_file(short).unwrap();
        assert_eq!(check(), reference);
        // 完整压缩帧和正在追加的普通日志不同，最后一个完整对象可能没有行尾换行。
        fs::write(
            &long,
            zstd::encode_all(plain.strip_suffix(b"\n").unwrap(), 1).unwrap(),
        )
        .unwrap();
        assert_eq!(check(), reference);
        let mut state = Scanner::default();
        let roots = BTreeMap::from([(provider.to_owned(), root.to_owned())]);
        state.scan(&roots);
        assert_eq!(state.rows.len(), 53);
        fs::write(&long, &compressed[..compressed.len() / 2]).unwrap();
        state.scan(&roots);
        assert!(state.rows.is_empty() && state.errors > 0);
    }
}

#[test]
fn claude_blocks_merge_tools_without_splitting_on_tool_results_or_instructions() {
    let temp = tempfile::tempdir().unwrap();
    let dir = temp.path().join("projects");
    fs::create_dir_all(&dir).unwrap();
    let mut file = File::create(dir.join("fixture.jsonl")).unwrap();
    let assistant = |id, name| {
        json!({"type":"assistant","sessionId":"fixture","timestamp":format!("2026-12-10T04:00:0{id}Z"),
        "message":{"id":format!("reply-{id}"), "model":"sonnet", "content":[{"type":"tool_use","name":name,"input":"synthetic-secret"}],
        "usage":{"input_tokens":100,"cache_read_input_tokens":300,"cache_creation_input_tokens":50,"output_tokens":50}}})
    };
    for item in [
        json!({"type":"user","message":{"content":"synthetic-question"}}),
        assistant(1, "Read"),
        assistant(1, "Edit"),
        json!({"type":"user","message":{"content":[{"type":"tool_result","content":"synthetic-result"}]}}),
        json!({"type":"user","message":{"content":"<system-reminder>synthetic-injection"}}),
        assistant(2, "mcp__synthetic-name"),
    ] {
        writeln!(file, "{item}").unwrap();
    }
    drop(file);
    let mut scanner = Scanner::default();
    scanner.scan(&BTreeMap::from([("claude".into(), temp.path().into())]));
    let filter = Filter {
        provider: "claude".into(),
        session_key: collector::session_key("claude", "fixture"),
        end: "2026-12-11".into(),
        record_page: Some(0),
        ..Default::default()
    };
    let doc = query(&mut scanner, &filter, grouped(0));
    assert_eq!(doc["exchange_count"], 1);
    assert_eq!(doc["exchanges"][0]["total"], 1000);
    assert_eq!(doc["exchanges"][0]["tools"], json!(["Edit", "MCP", "Read"]));
    assert_eq!(doc["records"][0]["tools"], json!(["Edit", "Read"]));
    assert_eq!(doc["breakdown"]["write"], 100);
    assert!(!doc.to_string().contains("synthetic"));
}

#[test]
fn partial_summary_is_not_added_to_local_rows() {
    let temp = tempfile::tempdir().unwrap();
    log(temp.path(), &[entry(1)]);
    let (mut scanner, filter) = scan(temp.path());
    let scan = scanner.last_scan;
    let (session, mut totals) = prepare(&mut scanner, &filter, scan).unwrap();
    totals.total = 200;
    totals.calls = 2;
    let page = session.page(&filter, totals, grouped(0)).unwrap();
    assert!(page.partial);
    assert_eq!(page.totals.total, 200);
    assert_eq!(page.available.total, 100);
    assert_eq!(page.records.len(), 1);
    assert!(page.breakdown.reasoning.is_none());
}

#[test]
fn context_is_last_observation_not_cumulative_and_never_borrows_a_limit() {
    let temp = tempfile::tempdir().unwrap();
    let mut first = entry(1);
    first["payload"]["info"]["model_context_window"] = json!(2000);
    first["payload"]["info"]["total_token_usage"]["total_tokens"] = json!(9000);
    let mut compact = entry(4);
    compact["payload"]["info"] =
        json!({"last_token_usage":{"total_tokens":40},"model_context_window":2000});
    log(temp.path(), &[first.clone(), compact.clone()]);
    let (mut scanner, mut filter) = scan(temp.path());
    let data = query(&mut scanner, &filter, None);
    assert_eq!(data["context"]["used"], 40);
    assert_eq!(data["context"]["limit"], 2000);
    assert_eq!(data["available"]["total"], 100);
    filter.end = "2026-12-10".into();
    let previous = query(&mut scanner, &filter, None);
    assert_eq!(previous["context"]["used"], 100);
    assert!(previous["context"]["at"].as_i64() < data["context"]["at"].as_i64());
    compact["payload"]["info"]["model_context_window"] = Value::Null;
    log(temp.path(), &[first, compact]);
    let (mut scanner, filter) = scan(temp.path());
    let data = query(&mut scanner, &filter, None);
    assert_eq!(data["context"]["used"], 40);
    assert_eq!(data["context"]["limit"], Value::Null);
}

#[test]
fn codex_breakdown_preserves_unknown_zero_and_weighted_hits() {
    let temp = tempfile::tempdir().unwrap();
    let mut first = entry(1);
    let info = &mut first["payload"]["info"];
    info["total_token_usage"]["total_tokens"] = json!(1200);
    info["last_token_usage"] = json!({"input_tokens":1000,"cached_input_tokens":800,
        "output_tokens":200,"reasoning_output_tokens":50,"total_tokens":1200});
    log(temp.path(), std::slice::from_ref(&first));
    let (mut scanner, filter) = scan(temp.path());
    let doc = query(&mut scanner, &filter, None);
    let row = &doc["records"][0];
    assert_eq!(row["total"], 1200);
    assert_eq!(row["uncached"], 200);
    assert_eq!(row["output"], 200);
    assert_eq!(row["reasoning"], 50);
    assert_eq!(row["write"], Value::Null);
    assert_eq!(row["hit_rate"], 0.8);
    assert_eq!(doc["breakdown"]["reasoning"], 50);
    let mut zero = entry(2);
    zero["payload"]["info"]["last_token_usage"]["reasoning_output_tokens"] = json!(0);
    let mut missing = entry(3);
    missing["payload"]["info"]["last_token_usage"]
        .as_object_mut()
        .unwrap()
        .remove("cached_input_tokens");
    log(temp.path(), &[first, zero, missing]);
    let (mut scanner, filter) = scan(temp.path());
    let doc = query(&mut scanner, &filter, None);
    assert_eq!(doc["records"][0]["read"], Value::Null);
    assert_eq!(doc["records"][0]["reasoning"], Value::Null);
    assert_eq!(doc["records"][1]["reasoning"], 0);
    assert_eq!(doc["records"][1]["hit_rate"], 0.0);
    assert_eq!(doc["breakdown"]["hit_rate"], 800.0 / 1080.0);
    assert_eq!(doc["breakdown"]["reasoning"], Value::Null);
}

fn log(root: &Path, rows: &[Value]) {
    let dir = root.join("sessions");
    fs::create_dir_all(&dir).unwrap();
    let mut out = File::create(dir.join("fixture.jsonl")).unwrap();
    writeln!(
        out,
        "{}",
        json!({"type":"session_meta","payload":{"id":"fixture","cwd":"C:/private/app"}})
    )
    .unwrap();
    writeln!(
        out,
        "{}",
        json!({"type":"turn_context","payload":{"model":"gpt-5.4"}})
    )
    .unwrap();
    for row in rows {
        writeln!(out, "{row}").unwrap();
    }
}

fn scan(root: &Path) -> (Scanner, Filter) {
    let mut scanner = Scanner::default();
    scanner.scan(&BTreeMap::from([("codex".into(), root.to_owned())]));
    let filter = Filter {
        provider: "codex".into(),
        session_key: collector::session_key("codex", "fixture"),
        end: "2026-12-11".into(),
        record_page: Some(0),
        minutes: Some(false),
        ..Default::default()
    };
    (scanner, filter)
}

fn entry(n: i64) -> Value {
    let at = "2026-12-11"
        .parse::<chrono::NaiveDate>()
        .unwrap()
        .and_hms_opt(0, 0, 0)
        .unwrap()
        .and_local_timezone(Local)
        .unwrap()
        + chrono::Duration::seconds(n - 4);
    json!({"type":"event_msg","timestamp":at.to_rfc3339(),"payload":{"type":"token_count",
        "info":{"total_token_usage":{"total_tokens":n*100},
        "last_token_usage":{"input_tokens":80,"output_tokens":20,"cached_input_tokens":0,"total_tokens":100}}}})
}

fn query(scanner: &mut Scanner, filter: &Filter, groups: Option<GroupView>) -> Value {
    let (session, summary) = prepare(scanner, filter, scanner.last_scan).unwrap();
    serde_json::to_value(session.page(filter, summary, groups).unwrap()).unwrap()
}

fn grouped(id: usize) -> Option<GroupView> {
    Some(GroupView {
        by_tokens: true,
        expanded: Some(id),
        turn_page: 0,
    })
}

#[test]
#[ignore = "20,000 个合成请求、5,000 个提问，包含索引、排序、展开和两种翻页"]
fn session_paging_performance() {
    use std::{hint::black_box, time::Instant};
    let temp = tempfile::tempdir().unwrap();
    let mut rows = Vec::new();
    for n in 1..=20_000 {
        if n % 4 == 1 {
            rows.push(json!({"type":"event_msg","payload":{"type":"user_message","message":"q"}}));
        }
        rows.push(entry(n));
    }
    log(temp.path(), &rows);
    drop(rows);
    let (mut state, mut filter) = scan(temp.path());
    let last_scan = state.last_scan;
    for mode in ["requests", "chronological", "tokens"] {
        let mut times = vec![];
        for i in 0..21 {
            filter.record_page = Some(i * 3);
            let view = (mode != "requests").then_some(GroupView {
                by_tokens: mode == "tokens",
                expanded: Some(i * 11),
                turn_page: 0,
            });
            let start = Instant::now();
            let (session, summary) = prepare(&mut state, &filter, last_scan).unwrap();
            let result = black_box(session.page(&filter, summary, view).unwrap());
            times.push(start.elapsed().as_nanos());
            assert!(!result.partial);
            assert_eq!(result.totals.total, 2_000_000);
            if mode == "requests" {
                assert_eq!(result.records.len(), 50);
            } else {
                assert_eq!(
                    (
                        result.exchange_count,
                        result.exchanges.len(),
                        result.records.len()
                    ),
                    (5000, 50, 4)
                );
            }
        }
        let first = times.remove(0);
        times.sort_unstable();
        println!("session {mode}: first {first} ns, median {} ns", times[10]);
    }
}

#[test]
fn explicit_prompts_only_and_midnight() {
    let temp = tempfile::tempdir().unwrap();
    let ask = json!({"type":"event_msg","payload":{"type":"user_message","message":"synthetic-question"}});
    let role = |kind| {
        json!({"type":"response_item","payload":{"type":"message","role":"user",
        "internal_chat_message_metadata_passthrough":{"content_item_kinds":[kind]},
        "content":[{"type":"input_text","text":"synthetic-question"}]}})
    };
    let tool = json!({"type":"response_item","payload":{"type":"function_call","name":"exec_command","arguments":"synthetic-secret"}});
    log(
        temp.path(),
        &[
            entry(1),
            entry(2),
            ask.clone(),
            role("user.text"),
            tool.clone(),
            entry(3),
            role("context"),
            tool.clone(),
            tool,
            entry(4),
            entry(4),
            entry(5),
            ask,
            entry(6),
        ],
    );
    let (mut scanner, mut f) = scan(temp.path());
    let doc = query(&mut scanner, &f, grouped(2));
    assert_eq!(doc["exchange_count"], 4);
    assert_eq!(doc["exchanges"][0]["prompt"], 1);
    assert_eq!(doc["exchanges"][0]["tools"], json!(["Shell"]));
    assert_eq!(doc["exchanges"][0]["total"], 300);
    assert_eq!(doc["exchanges"][2]["prompt"], Value::Null);
    assert_eq!(doc["exchanges"][3]["prompt"], Value::Null);
    assert_eq!(doc["records"].as_array().unwrap().len(), 3);
    assert_eq!(doc["totals"]["total"], 600);
    assert!(!["synthetic", "private", "fixture", "arguments"]
        .iter()
        .any(|s| doc.to_string().contains(s)));
    f.start.clone_from(&f.end);
    let after = query(&mut scanner, &f, grouped(0));
    assert_eq!(after["exchanges"][0]["total"], 200);
    assert_eq!(after["records"].as_array().unwrap().len(), 2);
    assert_eq!(after["available"]["total"], 300);
    assert_eq!(after["partial"], false);
}

#[test]
fn multi_file_sessions_keep_prompt_numbers_stable_on_reopen() {
    let temp = tempfile::tempdir().unwrap();
    let folder = temp.path().join("sessions");
    let ask = json!({"type":"event_msg","payload":{"type":"user_message","message":"fixture"}});
    for n in [3, 1, 4, 2, 5] {
        log(temp.path(), &[ask.clone(), entry(n)]);
        fs::rename(
            folder.join("fixture.jsonl"),
            folder.join(format!("{n}.jsonl")),
        )
        .unwrap();
    }
    for _ in 0..8 {
        let (mut state, filter) = scan(temp.path());
        let data = query(&mut state, &filter, None);
        let prompts = data["records"]
            .as_array()
            .unwrap()
            .iter()
            .map(|r| r["prompt"].as_u64().unwrap())
            .collect::<Vec<_>>();
        assert_eq!(prompts, [5, 4, 3, 2, 1]);
    }
}

#[test]
fn dashboard_session_totals_cover_all_requests_beyond_the_first_page() {
    let root = tempfile::tempdir().unwrap();
    log(root.path(), &(1..=53).map(entry).collect::<Vec<_>>());
    let (mut scanner, mut filter) = scan(root.path());
    for (page, size) in [(0, 50), (1, 3)] {
        filter.record_page = Some(page);
        let result = query(&mut scanner, &filter, None);
        assert_eq!(result["records"].as_array().unwrap().len(), size);
        assert_eq!(result["totals"]["total"], 5300);
        assert_eq!(result["totals"]["output"], 1060);
        assert_eq!(result["breakdown"]["uncached"], 4240);
    }
}

#[test]
fn grouped_pages_match_the_filtered_requests_after_sort_and_model_changes() {
    let temp = tempfile::tempdir().unwrap();
    let mut rows = Vec::new();
    let mut calls = 0;
    // 一场会话跨三个提问页，最长提问自身也跨三页，其他提问存在大量同额并列。
    let lengths: Vec<usize> = (0..107)
        .map(|i| if i == 0 { 101 } else { 1 + i % 4 })
        .collect();
    for (i, &length) in lengths.iter().enumerate() {
        rows.push(json!({"type":"turn_context", "payload":{"model":format!("m{}",i%2)}}));
        rows.push(
            json!({"type":"event_msg","payload":{"type":"user_message","message":"question"}}),
        );
        for _ in 0..length {
            calls += 1;
            rows.push(entry(calls));
        }
    }
    log(temp.path(), &rows);
    let (mut scanner, mut filter) = scan(temp.path());
    for model in ["", "m0", "m1", ""] {
        filter.model = model.into();
        let selected: Vec<_> = lengths
            .iter()
            .enumerate()
            .filter(|(i, _)| model.is_empty() || model == format!("m{}", i % 2))
            .map(|(i, &n)| (i + 1, n))
            .collect();
        let count: usize = selected.iter().map(|(_, n)| n).sum();
        for by_tokens in [false, true, false] {
            let mut expected = selected.clone();
            expected.sort_by_key(|&(prompt, n)| {
                std::cmp::Reverse((if by_tokens { n } else { 0 }, prompt))
            });
            for page in [0usize, 1, 2, usize::MAX, 0] {
                filter.record_page = Some(page);
                let data = query(
                    &mut scanner,
                    &filter,
                    Some(GroupView {
                        by_tokens,
                        expanded: Some(0),
                        turn_page: page,
                    }),
                );
                let actual: Vec<_> = data["exchanges"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .map(|e| {
                        let n = e["calls"].as_u64().unwrap();
                        assert_eq!(e["total"], n * 100);
                        (e["prompt"].as_u64().unwrap() as usize, n as usize)
                    })
                    .collect();
                let offset = page.saturating_mul(50);
                assert_eq!(
                    actual,
                    expected
                        .iter()
                        .skip(offset)
                        .take(50)
                        .copied()
                        .collect::<Vec<_>>()
                );
                assert_eq!(data["exchange_count"], selected.len());
                assert_eq!(data["available"]["total"], count * 100);
                let expanded = data["records"].as_array().unwrap();
                assert_eq!(expanded.len(), selected[0].1.saturating_sub(offset).min(50));
                assert!(expanded.iter().all(|r| r["prompt"] == selected[0].0));
                assert!(expanded
                    .windows(2)
                    .all(|w| w[0]["at"].as_i64() < w[1]["at"].as_i64()));
            }
        }
    }
}

#[test]
fn single_prompt_can_span_pages_and_missing_log_remains_summary_only() {
    let temp = tempfile::tempdir().unwrap();
    let mut rows =
        vec![json!({"type":"event_msg","payload":{"type":"user_message","images":["synthetic"]}})];
    rows.extend((1..=52).map(entry));
    log(temp.path(), &rows);
    let (mut scanner, filter) = scan(temp.path());
    let mut view = grouped(0).unwrap();
    view.turn_page = 1;
    let data = query(&mut scanner, &filter, Some(view));
    assert_eq!(data["exchange_count"], 1);
    assert_eq!(data["exchanges"][0]["total"], 5200);
    assert_eq!(data["records"].as_array().unwrap().len(), 2);
    let (mut scanner, filter) = scan(temp.path());
    fs::remove_file(temp.path().join("sessions/fixture.jsonl")).unwrap();
    let data = query(&mut scanner, &filter, None);
    assert_eq!(data["totals"]["total"], 5200);
    assert_eq!(data["partial"], true);
    assert_eq!(data["available"]["calls"], 0);
    assert_eq!(data["records"], json!([]));
}

#[test]
fn widget_pages_reuse_one_session_and_keep_prompts_across_page_boundaries() {
    let temp = tempfile::tempdir().unwrap();
    let ask = json!({"type":"event_msg","payload":{"type":"user_message","message":"synthetic-question"}});
    let mut rows = vec![entry(1), ask.clone()];
    rows.extend((2..=52).map(entry));
    rows.extend([ask, entry(53)]);
    log(temp.path(), &rows);
    let (mut scanner, mut filter) = scan(temp.path());
    let latest = query(&mut scanner, &filter, None);
    let page = latest["records"].as_array().unwrap();
    assert_eq!(latest["available"]["calls"], 53);
    assert_eq!(page.len(), 50);
    assert_eq!(page[0]["prompt"], 2);
    assert_eq!(page[49]["prompt"], 1);
    // 删除测试文件后仍能读取下一页，证明不会为每个提问或每一页重新打开日志。
    fs::remove_file(temp.path().join("sessions/fixture.jsonl")).unwrap();
    filter.record_page = Some(1);
    let earlier = query(&mut scanner, &filter, None);
    let end = earlier["records"].as_array().unwrap();
    assert_eq!(end.len(), 3);
    assert_eq!(end[0]["prompt"], 1);
    assert_eq!(end[1]["prompt"], 1);
    assert_eq!(end[2]["prompt"], Value::Null);
    assert!(end[0]["at"].as_i64() < page[49]["at"].as_i64());
    assert_eq!(earlier["partial"], false);
    assert!(
        !latest.to_string().contains("synthetic") && !earlier.to_string().contains("synthetic")
    );
}

#[test]
fn request_prices_distinguish_zero_unknown_and_partially_priced_components() {
    let temp = tempfile::tempdir().unwrap();
    let mut request = entry(1);
    let usage = &mut request["payload"]["info"]["last_token_usage"];
    usage["cached_input_tokens"] = json!(40);
    usage["reasoning_output_tokens"] = json!(5);
    log(
        temp.path(),
        &[
            json!({"type":"event_msg","payload":{"type":"user_message","message":"private"}}),
            request,
            json!({"type":"turn_context","payload":{"model":"unpriced-test-model"}}),
            entry(2),
        ],
    );
    let (mut scanner, filter) = scan(temp.path());
    let rate = pricing::Rate {
        input: Some(0.),
        output: Some(4.),
        ..Default::default()
    };
    scanner.set_prices(&BTreeMap::from([("gpt-5.4".to_owned(), rate.clone())]));
    let result = query(&mut scanner, &filter, None);
    assert_eq!(result["records"][0]["unpriced_tokens"], 100);
    let row = &result["records"][1];
    assert_eq!(
        (row["uncached"].as_u64(), row["read"].as_u64()),
        (Some(40), Some(40))
    );
    assert_eq!(
        (row["output"].as_u64(), row["reasoning"].as_u64()),
        (Some(20), Some(5))
    );
    assert_eq!(row["priced_usd"], 0.00008);
    assert_eq!(row["unpriced_tokens"], 40);
    assert_eq!(row["free_tokens"], 40);
    assert_eq!(result["available"]["unpriced_tokens"], 140);
    assert_eq!(
        result["totals"]["priced_usd"],
        result["available"]["priced_usd"]
    );
    let grouped_result = query(&mut scanner, &filter, grouped(0));
    assert_eq!(grouped_result["records"][0], *row);
    scanner.set_prices(&BTreeMap::from([(
        "gpt-5.4".to_owned(),
        pricing::Rate {
            read: Some(0.),
            output: Some(0.),
            ..rate
        },
    )]));
    let changed = query(&mut scanner, &filter, None);
    assert_eq!(changed["records"][1]["priced_usd"], 0.);
    assert_eq!(changed["records"][1]["free_tokens"], 100);
    assert_eq!(changed["records"][1]["unpriced_tokens"], 0);
    assert!(!changed.to_string().contains("private"));
}

// 不复用同一会话的缓存。清单和汇总全部生成，实际打开的每份文件都走真实解析和响应序列化。
#[test]
#[ignore = "365 天、36,500 个不同会话，含第一笔建索引和后续 100 次切换"]
fn distinct_session_switch_benchmark() {
    use std::time::Instant;
    let temp = tempfile::tempdir().unwrap();
    let days = std::env::var("TOKENMETER_BENCH_DAYS")
        .ok()
        .map_or(365, |s| s.parse().unwrap());
    assert!((2..=1000).contains(&days));
    let mut scanner = collector_tests::grouped_scanner(days, 100);
    scanner.details = None;
    let source = Arc::make_mut(scanner.collected.sources.get_mut("codex").unwrap());
    let mut queries = vec![];
    for (i, group) in source.groups.iter().enumerate() {
        let id = format!("{}-{}", i / 100, i % 100);
        let file = temp.path().join(format!("{id}.jsonl"));
        // 等距选取 101 个不同会话，同时覆盖近、远期，避免只在相邻文件上命中缓存。
        let stamp = if i % (days * 100 / 101) == 0 && queries.len() < 101 {
            let mut out = File::create(&file).unwrap();
            writeln!(out, "{}", json!({"type":"session_meta","payload":{"id":id,"cwd":collector_tests::fixture_path(&format!("fixtures/{}",group.project))}})).unwrap();
            writeln!(
                out,
                "{}",
                json!({"type":"turn_context","payload":{"model":group.model}})
            )
            .unwrap();
            for offset in 1..=4 {
                let mut row = entry(offset);
                row["timestamp"] = json!(DateTime::from_timestamp_millis(
                    group.last_active_ms + offset - 4
                )
                .unwrap()
                .to_rfc3339());
                row["payload"]["info"]["last_token_usage"]["cached_input_tokens"] = json!(25);
                writeln!(out, "{row}").unwrap();
            }
            drop(out);
            let meta = fs::metadata(&file).unwrap();
            queries.push(Filter {
                provider: "codex".into(),
                session_key: group.session.clone(),
                project_key: group.project_key.clone(),
                model: group.model.clone(),
                start: "2026-01-01".into(),
                end: source.groups.last().unwrap().day.clone(),
                minutes: Some(false),
                record_page: Some(0),
                ..Default::default()
            });
            (meta.len(), meta.modified().unwrap())
        } else {
            (1, SystemTime::UNIX_EPOCH)
        };
        source.stamps.insert(file, stamp);
    }
    assert_eq!(queries.len(), 101);
    let mut prepare_ns = vec![];
    let mut full_ns = vec![];
    for query in &queries {
        let start = Instant::now();
        let (s, totals) = prepare(&mut scanner, query, 1).unwrap();
        prepare_ns.push(start.elapsed().as_nanos());
        let page = s.page(query, totals, None).unwrap();
        std::hint::black_box(serde_json::to_vec(&page).unwrap());
        full_ns.push(start.elapsed().as_nanos());
        assert_eq!(
            (
                s.files.len(),
                page.records.len(),
                page.totals.total,
                page.partial
            ),
            (1, 4, 400, false)
        );
    }
    for (name, mut ns) in [("lookup", prepare_ns), ("open", full_ns)] {
        let first = ns.remove(0);
        let total = first + ns.iter().sum::<u128>();
        ns.sort_unstable();
        println!(
            "switch {name} first={first} p50={} p95={} sum={total} ns",
            ns[49], ns[94]
        );
    }
}
