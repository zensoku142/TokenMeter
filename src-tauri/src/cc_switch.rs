//! CC Switch 只负责返回指定托管账户的额度，OAuth 续期保留在 CC 进程内。
use crate::{
    providers::{limited_json, text, timestamp, Reading},
    settings::{Account, Config, Shared},
};
use reqwest::blocking::Client;
use rusqlite::{Connection, OpenFlags};
use serde_json::{json, Value};
use std::{
    collections::{BTreeMap, HashSet},
    fs,
    net::{TcpListener, TcpStream},
    path::{Path, PathBuf},
    process::{Command, Stdio},
    sync::Mutex,
    thread,
    time::{Duration, Instant},
};
use tauri::{AppHandle, Manager, State, Url};
use tungstenite::Message;
use winreg::{
    enums::{HKEY_CLASSES_ROOT, HKEY_CURRENT_USER},
    RegKey,
};
const OFFLINE: &str = "CC_SWITCH_OFFLINE";
type Result<T> = std::result::Result<T, &'static str>;
static BRIDGE: Mutex<()> = Mutex::new(());

fn configured(db: &Connection) -> rusqlite::Result<BTreeMap<String, String>> {
    let mut query=db.prepare("SELECT name,meta FROM providers WHERE app_type='codex' ORDER BY sort_index,created_at LIMIT 500")?;
    let mut rows = query.query([])?;
    let mut accounts = BTreeMap::new();
    while let Some(row) = rows.next()? {
        let Ok(raw) = row.get::<_, String>(1) else {
            continue;
        };
        let Ok(meta) = serde_json::from_str::<Value>(&raw) else {
            continue;
        };
        let binding = &meta["authBinding"];
        if binding["source"] != "managed_account" || binding["authProvider"] != "codex_oauth" {
            continue;
        }
        let key = text(&binding["accountId"]);
        if !key.is_empty() && key.len() <= 512 {
            let name: String = row.get(0)?;
            accounts
                .entry(key.to_owned())
                .or_insert_with(|| name.chars().take(80).collect());
        }
    }
    Ok(accounts)
}
fn accounts() -> Result<BTreeMap<String, String>> {
    let path = dirs::home_dir()
        .ok_or(OFFLINE)?
        .join(".cc-switch/cc-switch.db");
    let db =
        Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY).map_err(|_| OFFLINE)?;
    configured(&db).map_err(|_| OFFLINE)
}
fn import(config: &mut Config, available: &BTreeMap<String, String>) -> usize {
    let existing: HashSet<String> = config
        .accounts
        .iter()
        .filter_map(|a| a.fields.get("CC_SWITCH_ACCOUNT_ID").cloned())
        .collect();
    let mut added = 0;
    for (id, name) in available {
        if existing.contains(id) {
            continue;
        }
        config.accounts.push(Account {
            id: uuid::Uuid::new_v4().simple().to_string(),
            provider: "codex".into(),
            revision: uuid::Uuid::new_v4().simple().to_string(),
            name: name.clone(),
            profile: true,
            fields: BTreeMap::from([("CC_SWITCH_ACCOUNT_ID".into(), id.clone())]),
            ..Default::default()
        });
        added += 1;
    }
    added
}
fn endpoint(port: u16) -> Result<Url> {
    if port < 1024 {
        return Err(OFFLINE);
    }
    // 只连接当前应用保存或本次显式启动的回环端点，不搜索或连接其它浏览器。
    let client = Client::builder()
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(1))
        .build()
        .map_err(|_| OFFLINE)?;
    let res = client
        .get(format!("http://127.0.0.1:{port}/json/list"))
        .send()
        .and_then(|r| r.error_for_status())
        .map_err(|_| OFFLINE)?;
    let targets: Vec<Value> = limited_json(res, 1024 * 1024).map_err(|_| OFFLINE)?;
    targets.iter().find_map(|t| target(t, port)).ok_or(OFFLINE)
}
fn target(t: &Value, port: u16) -> Option<Url> {
    let title = text(&t["title"]);
    let page = Url::parse(text(&t["url"])).ok()?;
    let ws = Url::parse(text(&t["webSocketDebuggerUrl"])).ok()?;
    (t["type"] == "page"
        && (title.to_lowercase().contains("cc switch") || title == "Claude Code 供应商切换器")
        && matches!(page.scheme(), "http" | "https" | "tauri")
        && matches!(page.host_str(), Some("tauri.localhost" | "localhost"))
        && ws.scheme() == "ws"
        && matches!(ws.host_str(), Some("127.0.0.1" | "localhost"))
        && ws.port() == Some(port)
        && ws.path().starts_with("/devtools/page/")
        && ws.username().is_empty()
        && ws.password().is_none())
    .then_some(ws)
}
fn saved(dir: &Path) -> Result<Url> {
    let state =
        crate::providers::read(dir.join("cc-switch-bridge.json"), 1024).map_err(|_| OFFLINE)?;
    endpoint(
        state["port"]
            .as_u64()
            .and_then(|n| n.try_into().ok())
            .ok_or(OFFLINE)?,
    )
}
fn executable() -> Option<PathBuf> {
    for (hive, key) in [
        (
            HKEY_CURRENT_USER,
            r"Software\Classes\ccswitch\shell\open\command",
        ),
        (HKEY_CLASSES_ROOT, r"ccswitch\shell\open\command"),
    ] {
        let Ok(cmd) = RegKey::predef(hive)
            .open_subkey(key)
            .and_then(|k| k.get_value::<String, _>(""))
        else {
            continue;
        };
        let exe = if let Some(start) = cmd.strip_prefix('"') {
            start.split('"').next()
        } else {
            cmd.split_whitespace().next()
        };
        if let Some(path) = exe.map(PathBuf::from).filter(|p| {
            p.is_absolute()
                && p.is_file()
                && p.file_name()
                    .is_some_and(|n| n.eq_ignore_ascii_case("cc-switch.exe"))
        }) {
            return Some(path);
        }
    }
    None
}
fn open(dir: &Path) -> Result<()> {
    let _lock = BRIDGE.lock().map_err(|_| OFFLINE)?;
    if saved(dir).is_ok() {
        return Ok(());
    }
    let exe = executable().ok_or("CC_SWITCH_NOT_INSTALLED")?;
    let socket = TcpListener::bind(("127.0.0.1", 0)).map_err(|_| OFFLINE)?;
    let port = socket.local_addr().map_err(|_| OFFLINE)?.port();
    drop(socket);
    // 仅在用户按下连接后启动已注册的 CC Switch，启动参数只影响本次子进程。
    let mut child = Command::new(exe)
        .env(
            "WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS",
            format!("--remote-debugging-port={port} --remote-debugging-address=127.0.0.1"),
        )
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|_| OFFLINE)?;
    let begin = Instant::now();
    while begin.elapsed() < Duration::from_secs(15) {
        if endpoint(port).is_ok() {
            fs::write(
                dir.join("cc-switch-bridge.json"),
                json!({"port":port}).to_string(),
            )
            .map_err(|_| OFFLINE)?;
            return Ok(());
        }
        // 单实例应用已经运行时不会继承新参数，请用户自行退出，不终止其它实例。
        if child.try_wait().ok().flatten().is_some() {
            break;
        }
        thread::sleep(Duration::from_millis(300))
    }
    Err("CC_SWITCH_RESTART_REQUIRED")
}
pub fn discover(app: &AppHandle) -> Result<usize> {
    let store = app.state::<Shared>();
    let config = store.snapshot();
    if !config.prefs.multi || !config.prefs.cc_switch {
        return Ok(0);
    }
    let available = accounts()?;
    if available.is_empty() {
        return Ok(0);
    }
    if available.keys().all(|id| {
        config
            .accounts
            .iter()
            .any(|a| a.fields.get("CC_SWITCH_ACCOUNT_ID") == Some(id))
    }) {
        return Ok(0);
    }
    let mut count = 0;
    store
        .update(app, |config| {
            if config.prefs.multi && config.prefs.cc_switch {
                count = import(config, &available)
            }
            Ok(())
        })
        .map_err(|_| OFFLINE)?;
    Ok(count)
}
#[tauri::command]
pub async fn connect_cc(app: AppHandle, store: State<'_, Shared>) -> Result<usize> {
    let store = store.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let p = store.snapshot().prefs;
        if !p.multi || !p.cc_switch || accounts()?.is_empty() {
            return Err("CC_SWITCH_NOT_CONFIGURED");
        }
        open(&store.dir)?;
        let count = discover(&app)?;
        let config = store.snapshot();
        for account in config
            .accounts
            .iter()
            .filter(|a| a.fields.contains_key("CC_SWITCH_ACCOUNT_ID") && config.enabled(a))
        {
            crate::monitor::refresh(app.state(), app.state(), Some(account.id.clone()));
        }
        Ok(count)
    })
    .await
    .map_err(|_| OFFLINE)?
}
pub fn start(app: AppHandle) {
    thread::spawn(move || {
        let _ = discover(&app);
    });
}
pub fn quota(id: &str, dir: &Path, current: impl Fn() -> bool) -> Result<Reading> {
    let _guard = BRIDGE.lock().map_err(|_| OFFLINE)?;
    // 同一个桥接连接串行查询，等待上一个账户时可能已经被隐藏。
    if !current() {
        return Err(OFFLINE);
    }
    if !accounts()?.contains_key(id) {
        return Err("CC_SWITCH_NOT_CONFIGURED");
    }
    let url = saved(dir)?;
    let port = url.port().ok_or(OFFLINE)?;
    let stream = TcpStream::connect_timeout(&([127, 0, 0, 1], port).into(), Duration::from_secs(3))
        .map_err(|_| OFFLINE)?;
    stream
        .set_read_timeout(Some(Duration::from_secs(45)))
        .map_err(|_| OFFLINE)?;
    stream
        .set_write_timeout(Some(Duration::from_secs(3)))
        .map_err(|_| OFFLINE)?;
    let (mut ws, _) = tungstenite::client(url.as_str(), stream).map_err(|_| OFFLINE)?;
    // 仅允许 CC 自己的用量命令，账号必须来自 CC 的受管绑定。外部输入按 JSON 字符串编码。
    let account = serde_json::to_string(id).map_err(|_| OFFLINE)?;
    let expression = format!(
        r#"window.__TAURI_INTERNALS__.invoke('get_codex_oauth_quota',{{accountId:{account}}}).then(q=>({{success:q.success,credentialStatus:q.credentialStatus,tiers:q.tiers,creditsBalance:q.creditsBalance}}))"#
    );
    let job = json!({"id":1,"method":"Runtime.evaluate","params":{"expression":expression,"awaitPromise":true,"returnByValue":true}});
    if !current() {
        return Err(OFFLINE);
    }
    ws.send(Message::Text(job.to_string().into()))
        .map_err(|_| OFFLINE)?;
    let deadline = Instant::now() + Duration::from_secs(45);
    while Instant::now() < deadline {
        let msg = ws.read().map_err(|_| OFFLINE)?;
        if !msg.is_text() {
            continue;
        }
        if msg.len() > 1024 * 1024 {
            return Err(OFFLINE);
        }
        let value: Value = serde_json::from_slice(&msg.into_data()).map_err(|_| OFFLINE)?;
        if value["id"] == 1 {
            return parse(&value["result"]["result"]["value"]);
        }
    }
    Err("NETWORK_TIMEOUT")
}
fn parse(v: &Value) -> Result<Reading> {
    if v["success"] != true {
        return Err(if v["credentialStatus"] == "expired" {
            "AUTH_EXPIRED"
        } else {
            OFFLINE
        });
    }
    let mut r = Reading {
        at: chrono::Utc::now().timestamp(),
        ..Default::default()
    };
    for tier in v["tiers"].as_array().ok_or("INVALID_RESPONSE")? {
        let (name, mins) = match text(&tier["name"]) {
            "five_hour" => ("5h", 300),
            "seven_day" => ("7d", 10080),
            name => (name, 0),
        };
        let used = tier["utilization"]
            .as_f64()
            .filter(|v| (0.0..=100.).contains(v))
            .ok_or("INVALID_RESPONSE")?;
        r.window(name, 100. - used, timestamp(&tier["resetsAt"]), mins);
    }
    if r.windows.is_empty() {
        return Err("NO_DATA");
    }
    if let Some(n) = v["creditsBalance"].as_f64().filter(|n| *n >= 0.) {
        r.metrics.insert("Credits".into(), n);
    }
    Ok(r)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn hidden_accounts_stop_after_waiting_for_the_bridge() {
        let checked = std::cell::Cell::new(false);
        let result = quota("demo", Path::new(""), || {
            assert!(BRIDGE.try_lock().is_err());
            checked.set(true);
            false
        });
        assert!(checked.get());
        assert!(matches!(result, Err(OFFLINE)));
    }

    #[test]
    fn only_managed_codex_bindings_are_imported_once() {
        let db = Connection::open_in_memory().unwrap();
        db.execute_batch(r#"CREATE TABLE providers(name,meta,app_type,sort_index,created_at);
        INSERT INTO providers VALUES('one','{"authBinding":{"source":"managed_account","authProvider":"codex_oauth","accountId":"a"}}','codex',1,1),
        ('two','{"authBinding":{"source":"manual","authProvider":"codex_oauth","accountId":"b"}}','codex',2,1);"#).unwrap();
        let mut config = Config::default();
        let accounts = configured(&db).unwrap();
        assert_eq!(import(&mut config, &accounts), 1);
        assert_eq!(import(&mut config, &accounts), 0);
        assert_eq!(config.accounts[0].name, "one");
    }
    #[test]
    fn import_is_idempotent_for_every_overlapping_account_selection() {
        let subset = |mask| {
            (0..4)
                .filter(|i| mask & (1 << i) != 0)
                .map(|i| (format!("fixture-{i}"), format!("account-{i}")))
                .collect::<BTreeMap<_, _>>()
        };
        for first in 0u32..16 {
            for second in 0u32..16 {
                let mut config = Config::default();
                import(&mut config, &subset(first));
                assert_eq!(
                    import(&mut config, &subset(second)),
                    (second & !first).count_ones() as usize
                );
                assert_eq!(import(&mut config, &subset(first | second)), 0);
                let restored = config
                    .accounts
                    .iter()
                    .map(|a| (a.fields["CC_SWITCH_ACCOUNT_ID"].clone(), a.name.clone()))
                    .collect::<BTreeMap<_, _>>();
                assert_eq!(restored.len(), config.accounts.len());
                assert_eq!(restored, subset(first | second));
            }
        }
    }

    #[test]
    fn tiers_and_bridge_target_are_validated() {
        let result =
            parse(&json!({"success":true,"tiers":[{"name":"seven_day","utilization":47}]}))
                .unwrap();
        assert_eq!(result.windows[0].remaining, 53.);
        let page = json!({"type":"page","title":"CC Switch","url":"http://tauri.localhost","webSocketDebuggerUrl":"ws://127.0.0.1:32145/devtools/page/test"});
        assert!(target(&page, 32145).is_some());
        assert!(target(&page, 32146).is_none());
    }
}
