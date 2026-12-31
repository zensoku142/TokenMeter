use super::*;
use protocol::{Amount, Days, Devices};
use serde_json::{json, Value};
use std::io::{BufRead, BufReader};
use std::process::{Command, Stdio};

fn sample(day: &str, tokens: u64) -> Days {
    let mut days = Days::new();
    days.entry(day.into()).or_default().record(
        "codex",
        "gpt-5.4",
        &Amount {
            tokens,
            cost: tokens as f64 / 1000.,
            output_tokens: tokens / 2,
            unclassified_tokens: Some(0),
            ..Default::default()
        },
    );
    days
}

fn read(value: Value, local: &str) -> Result<Vec<Peer>> {
    serde_json::from_value::<Devices>(value)
        .map_err(|_| protocol::INVALID)?
        .peers(local)
}

#[test]
fn silent_sync_keeps_status_updates_and_notifies_on_expiry_or_new_data() {
    let now = Utc::now();
    let first = StateData {
        last_sync: Some(now.timestamp()),
        published: Some(Published {
            at: now,
            day: now.date_naive(),
            snapshot_id: 1,
            digest: [0; 32],
        }),
        peers: Arc::new(vec![Peer {
            device_id: "fixture".into(),
            hostname: "Remote".into(),
            platform: "darwin".into(),
            updated_at: now,
            daily: Vec::new(),
        }]),
        ..Default::default()
    };
    let mut next = first.clone();
    next.last_sync = Some(now.timestamp() + 60);
    assert!(!next.usage_changed(&first));
    next.last_sync = Some(now.timestamp() + 601);
    assert!(next.usage_changed(&first));
    next.last_sync = first.last_sync;
    next.error = "offline";
    assert!(next.usage_changed(&first) && first.usage_changed(&next));
    next.error = "";
    next.published.as_mut().unwrap().snapshot_id += 1;
    assert!(next.usage_changed(&first));
    next.published = first.published;
    next.excluded = Arc::new(vec![("2026-01-01".into(), "2026-01-01".into())]);
    assert!(next.usage_changed(&first));
}

#[test]
fn local_mode_is_inert_and_secrets_are_scoped_to_one_device_and_server() {
    let temp = tempfile::tempdir().unwrap();
    let mut state = StateData::load(temp.path()).unwrap();
    assert!(!state.profile.enabled());
    assert_eq!(temp.path().read_dir().unwrap().count(), 0);
    state.profile.address = "https://example.org".into();
    let key = state.profile.key();
    let mut other = state.profile.clone();
    other.address = "https://another.example.org".into();
    assert_ne!(other.key(), key);
    other.address = state.profile.address.clone();
    other.id = Profile::default().id;
    assert_ne!(other.key(), key);
    for invalid in [
        "http://example.org",
        "https://username:secret@example.org",
        "https://example.org?secret=key",
        "https://example.org/secret",
        "https://example.org#secret",
        "file:///tmp/data",
        "http://8.8.8.8",
    ] {
        assert!(hub::address(invalid, true).is_err(), "{invalid}");
    }
    assert!(hub::address("http://192.168.1.5:17321", false).is_err());
    assert_eq!(
        hub::address("http://192.168.1.5:17321/", true).unwrap(),
        "http://192.168.1.5:17321"
    );
    assert_eq!(
        hub::address("http://[::1]:17321", false).unwrap(),
        "http://[::1]:17321"
    );
    assert!(!hub::secret_ok("secret\r\nsecond"));
    assert!(!hub::secret_ok(""));
}

#[test]
fn excluded_local_days_never_reenter_any_rollup_across_month_and_year_boundaries() {
    for day in ["2024-03-01", "2025-01-01", "2026-03-08", "2026-11-01"] {
        let date: chrono::NaiveDate = day.parse().unwrap();
        for hour in [0, 12, 23] {
            let now = date
                .and_hms_opt(hour, 30, 0)
                .unwrap()
                .and_local_timezone(Local)
                .earliest()
                .unwrap();
            let adjacent = [-1, 0, 1].map(|n| (date + chrono::Duration::days(n)).to_string());
            let mut days = Days::new();
            for (i, key) in adjacent.iter().enumerate() {
                days.extend(sample(key, 1 << i));
            }
            for mask in 0..8 {
                let exclusions: Vec<_> = adjacent
                    .iter()
                    .enumerate()
                    .filter(|(i, _)| mask & (1 << i) != 0)
                    .map(|(_, k)| (k.clone(), k.clone()))
                    .collect();
                let bytes =
                    protocol::payload(&Profile::default(), days.clone(), now, &exclusions).unwrap();
                let value: Value = serde_json::from_slice(&bytes).unwrap();
                let expected = 3 & !mask; // 明天的值 4 无论是否排除都不参与今天的快照。
                assert_eq!(value["today"]["totalTokens"], expected & 2);
                assert_eq!(value["allTime"]["totalTokens"], expected);
                assert_eq!(
                    value["month"]["totalTokens"],
                    if adjacent[0][..7] == day[..7] {
                        expected
                    } else {
                        expected & 2
                    }
                );
                for field in ["dailyTotals", "daily", "monthly"] {
                    let sum = value["history"][field]
                        .as_array()
                        .unwrap()
                        .iter()
                        .map(|row| row["tokens"].as_u64().unwrap())
                        .sum::<u64>();
                    assert_eq!(sum, expected);
                }
            }
        }
    }
}

#[test]
fn old_hub_exclusions_survive_local_only_clears_and_private_fields_stay_local() {
    let tmp = tempfile::tempdir().unwrap();
    let at = chrono::NaiveDate::from_ymd_opt(2026, 12, 12)
        .unwrap()
        .and_hms_opt(0, 30, 0)
        .unwrap()
        .and_local_timezone(Local)
        .earliest()
        .unwrap();
    let today = at.date_naive().to_string();
    let yesterday = at.date_naive().pred_opt().unwrap().to_string();
    let mut days = sample(&today, 200);
    days.extend(sample(&yesterday, 400));
    days.extend(sample("2001-01-01", 50));
    for model in [
        "C:/private/project",
        "/Users/username",
        "sk-private",
        "vendor/sk-private",
        "private\\project",
        "__proto__",
        "a@example.com",
    ] {
        days.get_mut(&today).unwrap().record(
            "claude",
            model,
            &Amount {
                tokens: 1,
                unpriced_tokens: 1,
                ..Default::default()
            },
        );
    }
    let mut db = history::open(tmp.path()).unwrap();
    // 升级前明确排除的日期仍须保留。升级后的本机清理不会扩大这个集合。
    db.execute("INSERT INTO history_exclusions VALUES(?1,?1)", [&yesterday])
        .unwrap();
    let old = exclusions(tmp.path()).unwrap();
    for day in [today.as_str(), "2001-01-01"] {
        let tx = db.transaction().unwrap();
        history::clear(&tx, day, day).unwrap();
        tx.commit().unwrap();
        assert_eq!(exclusions(tmp.path()).unwrap(), old);
    }
    let body = protocol::payload(
        &Profile::default(),
        days,
        at,
        &exclusions(tmp.path()).unwrap(),
    )
    .unwrap();
    let text = String::from_utf8(body).unwrap();
    for private in [
        "private",
        "username",
        "example.com",
        "__proto__",
        "session",
        "title",
        "limits",
        "billing",
        "secret",
        "credential",
    ] {
        assert!(!text.contains(private), "{private}");
    }
    let v: Value = serde_json::from_str(&text).unwrap();
    assert_eq!(v["allTime"]["totalTokens"], 257);
    assert_eq!(v["today"]["totalTokens"], 207);
    assert_eq!(v["today"]["unpricedTokens"], 7);
    assert_eq!(v["today"]["models"]["gpt-5.4"], 200);
    // 凌晨的 UTC 更新时间可能仍是本地昨天。按日检查排除结果，不能在时间戳里搜日期。
    assert_eq!(v["updatedAt"], json!(at.with_timezone(&Utc)));
    let dates = |field: &str| {
        v["history"][field]
            .as_array()
            .unwrap()
            .iter()
            .map(|item| item["date"].as_str().unwrap())
            .collect::<Vec<_>>()
    };
    assert_eq!(dates("daily"), [today.as_str()]);
    assert_eq!(dates("dailyTotals"), ["2001-01-01", today.as_str()]);
    assert_eq!(v["month"]["totalTokens"], 207);
}

#[test]
fn peers_skip_self_ignore_duplicate_account_bills_and_recover_from_disk() {
    let day = "2026-12-12";
    let remote = |id: &str, tokens: u64| {
        json!({
            "deviceId":id, "hostname":"Mac", "platform":"darwin-arm64","updatedAt":"2026-12-12T08:30:00Z",
            "limits":{"providers":[{"accountKey":"same","today_tokens":99999}]},
            "periods":{"today":{"sessions":{"a":{"title":"private"}},"totalTokens":tokens,"clients":{"codex":tokens}}},
            "periodWindows":{"today":{"key":day}},
            "history":{"dailyTotals":[{"date":day,"tokens":1}],"daily":[{"date":day,"tokens":12,"perClient":{"codex":{"tokens":12}}}]}
        })
    };
    let records = json!({"devices":[remote("this",2000),remote("a",25),remote("b",12)]});
    let peers = read(records, "this").unwrap();
    assert_eq!(peers.len(), 2);
    let visible = json!(peers);
    assert_eq!(visible[0]["daily"][0]["tokens"], 25);
    assert_eq!(visible[1]["daily"][0]["tokens"], 12);
    for s in ["limits", "same", "private", "99999", "session"] {
        assert!(!visible.to_string().contains(s));
    }
    let tmp = tempfile::tempdir().unwrap();
    let state = StateData {
        profile: Profile {
            address: "https://example.org".into(),
            ..Default::default()
        },
        last_sync: Some(12345),
        peers: Arc::new(peers),
        ..Default::default()
    };
    state.persist(tmp.path()).unwrap();
    let restored = StateData::load(tmp.path()).unwrap();
    assert_eq!(state.peers, restored.peers);
    assert_eq!(state.profile.id, restored.profile.id);
    assert_eq!(restored.last_sync, Some(12345));
    history::open(tmp.path())
        .unwrap()
        .execute("UPDATE device_sync SET peers=x'ff'", [])
        .unwrap();
    let recovered = StateData::load(tmp.path()).unwrap();
    assert_eq!(recovered.profile.id, state.profile.id);
    assert!(recovered.peers.is_empty());
    assert!(recovered.last_sync.is_none());
    assert!(read(json!({"devices":[remote("a",1),remote("a",2)]}), "this").is_err());
    for invalid in [
        json!({"date":"2026-02-29","tokens":3}),
        json!({"date":day,"tokens":-1}),
        json!({"date":day,"tokens":3,"perClient":{"claude":{"tokens":5}}}),
    ] {
        let mut data = remote("a", 12);
        data["history"]["daily"] = json!([invalid]);
        data["periods"] = json!({});
        assert!(read(json!({"devices":[data]}), "this").is_err());
    }
}

#[test]
fn classification_round_trips_per_tool_and_model_even_on_partly_unknown_days() {
    let now = Local::now();
    let day = now.date_naive().to_string();
    for unknown in [0, 1, 7, 15] {
        let mut days = sample(&day, 12);
        days.get_mut(&day).unwrap().record(
            "claude",
            "sonnet",
            &Amount {
                tokens: 15,
                unclassified_tokens: Some(unknown),
                ..Default::default()
            },
        );
        let bytes = protocol::payload(&Profile::default(), days, now, &[]).unwrap();
        let mut device: Value = serde_json::from_slice(&bytes).unwrap();
        for legacy in [false, true] {
            if legacy {
                for field in ["perClient", "perModel"] {
                    let key = if field == "perClient" {
                        "codex"
                    } else {
                        "gpt-5.4"
                    };
                    device["history"]["daily"][0][field][key]
                        .as_object_mut()
                        .unwrap()
                        .remove("unclassifiedTokens");
                }
            }
            let peers = read(json!({"devices":[device]}), "other").unwrap();
            let value = &json!(peers)[0]["daily"][0];
            assert_eq!(value["tokenComponentsAvailable"], unknown == 0);
            for (field, known, partial) in [
                ("perClient", "codex", "claude"),
                ("perModel", "gpt-5.4", "sonnet"),
            ] {
                assert_eq!(
                    value[field][known]
                        .get("unclassifiedTokens")
                        .and_then(Value::as_u64),
                    (!legacy).then_some(0)
                );
                assert_eq!(value[field][partial]["unclassifiedTokens"], unknown);
            }
        }
    }
}

#[test]
fn payload_budget_preserves_daily_totals_and_all_time_across_the_rolling_cutoff() {
    let at = Local::now();
    let mut days = Days::new();
    for n in 0..=370 {
        let day = at.date_naive() - chrono::Duration::days(n);
        let row = days.entry(day.to_string()).or_default();
        for i in 0..80 {
            row.record(
                "codex",
                &format!("test-model-{i:040}"),
                &Amount {
                    tokens: 100,
                    cost: 0.125,
                    unclassified_tokens: Some(0),
                    ..Default::default()
                },
            );
        }
    }
    let bytes = protocol::payload(&Profile::default(), days, at, &[]).unwrap();
    assert!(bytes.len() <= 2 * 1024 * 1024);
    let v: Value = serde_json::from_slice(&bytes).unwrap();
    assert_eq!(v["allTime"]["totalTokens"], 371 * 8000);
    assert_eq!(v["allTime"]["costUsd"], 3710.0);
    assert_eq!(v["history"]["dailyTotals"].as_array().unwrap().len(), 371);
    let daily = v["history"]["daily"].as_array().unwrap();
    assert_eq!(daily.len(), 370);
    assert!(daily
        .iter()
        .all(|row| row["perClient"]["codex"]["tokens"] == 8000 && row["perModel"] == json!({})));
}

#[test]
fn wrong_ack_and_http_redirect_do_not_publish_a_successful_sync() {
    use std::io::{Read, Write};
    for (status, body) in [
        ("200 OK", r#"{"ok":true,"deviceId":"unrelated"}"#),
        (
            "307 Temporary Redirect",
            r#"{"error":"never return the secret"}"#,
        ),
    ] {
        let server = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let address = format!("http://{}", server.local_addr().unwrap());
        let thread = std::thread::spawn(move || {
            let (mut stream, _) = server.accept().unwrap();
            stream
                .set_read_timeout(Some(Duration::from_secs(5)))
                .unwrap();
            let mut request = BufReader::new(&stream);
            let mut line = String::new();
            request.read_line(&mut line).unwrap();
            assert!(line.starts_with("POST /api/ingest HTTP/"));
            loop {
                line.clear();
                assert!(request.read_line(&mut line).unwrap() > 0);
                if line == "\r\n" {
                    break;
                }
            }
            request.read_exact(&mut [0; 2]).unwrap();
            write!(stream,"HTTP/1.1 {status}\r\nLocation: /retry\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",body.len()).unwrap();
        });
        let profile = Profile {
            address,
            ..Default::default()
        };
        let hub = Hub::new(&profile, "synthetic-secret".into()).unwrap();
        let err = hub.upload(&profile.id, b"{}".to_vec()).unwrap_err();
        assert_eq!(
            err,
            if status.starts_with("307") {
                "同步地址发生重定向，请填写最终 HTTPS 地址"
            } else {
                protocol::INVALID
            }
        );
        thread.join().unwrap();
    }
}

const SESSION_ID: &str = "20000000-0000-0000-0000-000000000001";

fn sample_store(dir: &Path) -> settings::Shared {
    let sessions = dir.join("sessions");
    std::fs::create_dir(&sessions).unwrap();
    let id = SESSION_ID;
    let at = "2026-01-01T10:00:00Z";
    let lines = [
        json!({"type":"session_meta","timestamp":at,"payload":{"id":id,"cwd":"/Users/private/project","source":"cli","model_provider":"openai"}}),
        json!({"type":"turn_context","timestamp":at,"payload":{"model":"gpt-5.4"}}),
        json!({"type":"event_msg","timestamp":at,"payload":{"type":"token_count","info":{"total_token_usage":{"input_tokens":80,"cached_input_tokens":20,"output_tokens":20,"total_tokens":100},"last_token_usage":{"input_tokens":80,"cached_input_tokens":20,"output_tokens":20,"total_tokens":100}}}})
    ].map(|e|format!("{e}\n")).concat();
    std::fs::write(
        sessions.join(format!("rollout-2026-01-01T10-00-00-{id}.jsonl")),
        lines,
    )
    .unwrap();
    let mut config = settings::Config::default();
    config.prefs.roots = [("codex".into(), dir.to_owned())].into();
    config.prefs.codex_archive = false;
    Arc::new(settings::Store {
        dir: dir.to_owned(),
        config: Mutex::new(config),
    })
}

#[test]
fn scan_uses_synthetic_local_logs_only_and_model_sync_is_opt_in() {
    let tmp = tempfile::tempdir().unwrap();
    let store = sample_store(tmp.path());
    let scanner = report::SharedScanner::default();
    for models in [false, true, false] {
        let (id, days) = tauri::async_runtime::block_on(report::sync_days(
            scanner.clone(),
            store.clone(),
            true,
            models,
            None,
            Default::default(),
        ))
        .unwrap();
        let days = days.unwrap();
        let (next, unchanged) = tauri::async_runtime::block_on(report::sync_days(
            scanner.clone(),
            store.clone(),
            true,
            models,
            Some(id),
            Default::default(),
        ))
        .unwrap();
        assert_eq!(next, id);
        assert!(unchanged.is_none());
        let data = String::from_utf8(
            protocol::payload(&Profile::default(), days, Local::now(), &[]).unwrap(),
        )
        .unwrap();
        assert_eq!(data.contains("gpt-5.4"), models);
        for private in [SESSION_ID, "private", "project/", "/Users/", "sessionId"] {
            assert!(!data.contains(private));
        }
        let parsed: Value = serde_json::from_str(&data).unwrap();
        assert_eq!(parsed["allTime"]["totalTokens"], 100);
        assert_eq!(parsed["allTime"]["cacheReadTokens"], 20);
    }
}

#[test]
#[ignore = "需要指定 TOKENMETER_TEST_HUB_SOURCE，使用原版 Node Hub、随机回环端口和临时数据库"]
fn interoperates_with_upstream_node_hub() {
    let root = std::env::var_os("TOKENMETER_TEST_HUB_SOURCE").unwrap();
    check_node_hub(&Path::new(&root).join("src/hub/server.js"));
}

#[test]
#[ignore = "真实等待客户端的 15 秒超时，使用随机回环端口和临时数据"]
fn request_timeout_keeps_last_peer_and_the_same_client_can_reconnect() {
    use std::io::Write;
    let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let profile = Profile {
        address: format!("http://{}", listener.local_addr().unwrap()),
        ..Default::default()
    };
    let tmp = tempfile::tempdir().unwrap();
    let store = sample_store(tmp.path());
    let scanner = report::SharedScanner::default();
    let hub = Hub::new(&profile, "synthetic-secret".into()).unwrap();
    let mut state = StateData {
        profile,
        ..Default::default()
    };
    let thread = std::thread::spawn(move || {
        for attempt in 0..3 {
            let (mut socket, _) = listener.accept().unwrap();
            socket
                .set_read_timeout(Some(Duration::from_secs(25)))
                .unwrap();
            let mut stream = BufReader::new(&socket);
            let mut line = String::new();
            stream.read_line(&mut line).unwrap();
            assert!(line.starts_with("GET /api/devices?sessions=0 "));
            while line != "\r\n" {
                line.clear();
                assert!(stream.read_line(&mut line).unwrap() > 0);
            }
            if attempt == 1 {
                // 不响应，等待客户端主动放弃；不缩短或替换生产超时设置。
                line.clear();
                let _ = stream.read_line(&mut line);
                continue;
            }
            let body = if attempt == 0 {
                r#"{"devices":[{"deviceId":"remote","hostname":"peer","updatedAt":"2026-12-30T12:00:00Z","history":{"daily":[]}}]}"#
            } else {
                r#"{"devices":[]}"#
            };
            write!(
                socket,
                "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                body.len()
            )
            .unwrap();
        }
    });
    state.peers = Arc::new(hub.read().unwrap().peers(&state.profile.id).unwrap());
    assert_eq!(state.peers.len(), 1);
    let begin = std::time::Instant::now();
    assert!(state.sync_with(&hub, &store, &scanner, false).is_err());
    assert!(begin.elapsed() >= Duration::from_secs(14));
    assert_eq!(state.peers.len(), 1);
    assert!(state.published.is_none());
    assert!(hub
        .read()
        .unwrap()
        .peers(&state.profile.id)
        .unwrap()
        .is_empty());
    thread.join().unwrap();
}

#[test]
fn interoperates_with_bundled_node_hub() {
    let source = Path::new(env!("CARGO_MANIFEST_DIR")).join("../sync-hub/server.mjs");
    check_node_hub(&source);
}

fn check_node_hub(source: &Path) {
    let tmp = tempfile::tempdir().unwrap();
    let secret = uuid::Uuid::new_v4().simple().to_string();
    let script = r#"
        const { createHub } = require(process.argv[1])
        const hub = createHub({ port: 0, host: '127.0.0.1', dataFile: 'test.sqlite', secret: process.env.TEST_HUB_SECRET })
        hub.start().then(() => console.log(hub.server.address().port))
        process.stdin.resume()
        process.stdin.once('end', () => hub.stop())
    "#;
    let mut child = Command::new("node")
        .args(["-e", script])
        .arg(source)
        .current_dir(tmp.path())
        .env("TEST_HUB_SECRET", &secret)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()
        .unwrap();
    let port = BufReader::new(child.stdout.take().unwrap())
        .lines()
        .next()
        .unwrap()
        .unwrap()
        .parse::<u16>()
        .unwrap();
    let win = Profile {
        name: "Windows".into(),
        address: format!("http://127.0.0.1:{port}"),
        ..Default::default()
    };
    let mac = Profile {
        name: "Mac".into(),
        address: win.address.clone(),
        ..Default::default()
    };
    let a = Hub::new(&win, secret.clone()).unwrap();
    let b = Hub::new(&mac, secret.clone()).unwrap();
    a.check().unwrap();
    assert!(Hub::new(&win, "bad-secret".into()).unwrap().read().is_err());
    let now = Local::now();
    let today = now.date_naive().to_string();
    for n in [100, 100, 120] {
        let body = protocol::payload(&win, sample(&today, n), now, &[]).unwrap();
        a.upload(&win.id, body).unwrap();
    }
    let mut mac_body: Value =
        serde_json::from_slice(&protocol::payload(&mac, sample(&today, 35), now, &[]).unwrap())
            .unwrap();
    mac_body["platform"] = json!("darwin-arm64");
    b.upload(&mac.id, serde_json::to_vec(&mac_body).unwrap())
        .unwrap();
    let others = a.read().unwrap().peers(&win.id).unwrap();
    assert_eq!(others.len(), 1);
    assert_eq!(others[0].platform, "darwin");
    assert_eq!(json!(others)[0]["daily"][0]["tokens"], 35);
    assert_eq!(
        json!(b.read().unwrap().peers(&mac.id).unwrap())[0]["daily"][0]["tokens"],
        120
    );
    let client = reqwest::blocking::Client::builder()
        .no_proxy()
        .build()
        .unwrap();
    let fetch = |name: &str| {
        client
            .get(format!("{}/api/{name}", win.address))
            .bearer_auth(&secret)
            .send()
            .unwrap()
            .json::<Value>()
            .unwrap()
    };
    assert_eq!(fetch("stats")["periods"]["today"]["totalTokens"], 155);
    let day = &fetch("history")["daily"][0];
    for item in [day, &day["perClient"]["codex"], &day["perModel"]["gpt-5.4"]] {
        assert_eq!(item["tokens"], 155);
        assert_eq!(item["outputTokens"], 77);
        assert_eq!(item["unclassifiedTokens"], 0);
    }
    a.upload(
        &win.id,
        protocol::payload(
            &win,
            sample(&today, 120),
            now,
            &[(today.clone(), today.clone())],
        )
        .unwrap(),
    )
    .unwrap();
    assert_eq!(fetch("stats")["periods"]["today"]["totalTokens"], 35);
    assert_eq!(fetch("history")["daily"][0]["tokens"], 35);
    let store = sample_store(tmp.path());
    let scanner = report::SharedScanner::default();
    let mut state = StateData {
        profile: win.clone(),
        ..Default::default()
    };
    state.sync_with(&a, &store, &scanner, false).unwrap();
    let first = state.published.unwrap();
    assert_eq!(fetch("stats")["periods"]["allTime"]["totalTokens"], 135);
    state.sync_with(&a, &store, &scanner, false).unwrap();
    assert_eq!(first, state.published.unwrap());
    // 同一目录暂时掉线时，热缓存和重启后的首次同步都不能把上次有效读数写成零。
    let sessions = tmp.path().join("sessions");
    let offline = tmp.path().join("offline");
    std::fs::rename(&sessions, &offline).unwrap();
    for scan in [&scanner, &report::SharedScanner::default()] {
        assert!(state.sync_with(&a, &store, scan, true).is_err());
        assert_eq!(state.published, Some(first));
        assert_eq!(fetch("stats")["periods"]["allTime"]["totalTokens"], 135);
    }
    // 主动停用要能撤回该来源。恢复目录再启用时，无需重新连接。
    store
        .config
        .lock()
        .unwrap()
        .prefs
        .disabled_clients
        .push("codex".into());
    state.sync_with(&a, &store, &scanner, true).unwrap();
    assert_eq!(fetch("stats")["periods"]["allTime"]["totalTokens"], 35);
    std::fs::rename(offline, sessions).unwrap();
    store.config.lock().unwrap().prefs.disabled_clients.clear();
    state.sync_with(&a, &store, &scanner, true).unwrap();
    assert_eq!(fetch("stats")["periods"]["allTime"]["totalTokens"], 135);
    // 错误认证和离线均不能把旧统计写成空值。重启后仍可读上次有效快照。
    let denied = Hub::new(&win, "bad".into()).unwrap();
    assert!(state.sync_with(&denied, &store, &scanner, true).is_err());
    assert_eq!(state.peers, StateData::load(tmp.path()).unwrap().peers);
    a.remove(&win.id).unwrap();
    state.sync_with(&a, &store, &scanner, false).unwrap();
    assert_ne!(first.at, state.published.unwrap().at);
    assert_eq!(fetch("stats")["periods"]["allTime"]["totalTokens"], 135);
    let mut db = history::open(&store.dir).unwrap();
    let tx = db.transaction().unwrap();
    history::clear(&tx, "2025-12-30", "2026-01-03").unwrap();
    tx.commit().unwrap();
    for force in [false, true] {
        state.sync_with(&a, &store, &scanner, force).unwrap();
        assert_eq!(fetch("stats")["periods"]["allTime"]["totalTokens"], 135);
    }
    // 本机重启后仍按原始日志同步。新设备通过同一 Hub 读取旧设备的统计。
    let mut restarted = StateData::load(&store.dir).unwrap();
    restarted
        .sync_with(&a, &store, &report::SharedScanner::default(), true)
        .unwrap();
    let new_device = Profile::default();
    let old_devices = b.read().unwrap().peers(&new_device.id).unwrap();
    assert_eq!(old_devices.len(), 2);
    let old_win = old_devices.iter().find(|p| p.device_id == win.id).unwrap();
    assert_eq!(json!(old_win)["daily"][0]["tokens"], 100);
    b.remove(&mac.id).unwrap();
    assert!(a.read().unwrap().peers(&win.id).unwrap().is_empty());
    drop(child.stdin.take());
    assert!(child.wait().unwrap().success());
    assert!(state.sync_with(&a, &store, &scanner, false).is_err());
    assert_eq!(state.peers.len(), 1);
}
