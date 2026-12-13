use crate::{
    providers::{Reading, Source},
    settings::{Account, Prefs, Shared},
};
use chrono::Local;
use rusqlite::{params, Connection, OptionalExtension};
use serde::Serialize;
use std::{
    collections::HashMap,
    path::Path,
    sync::{Arc, Mutex},
    thread,
    time::{Duration, Instant},
};
use tauri::{AppHandle, Emitter, Manager, State};
use tauri_plugin_notification::NotificationExt;

#[derive(Clone, Serialize, Default)]
pub struct Status {
    pub revision: String,
    pub loading: bool,
    pub error: String,
    pub data: Option<Reading>,
    pub forecast: Option<f64>,
    pub remaining_tokens: Option<u64>,
    pub history: Vec<(i64, f64)>,
}
#[derive(Default)]
struct Job {
    status: Status,
    next: Option<Instant>,
    failures: u32,
    forced: bool,
}
#[derive(Default)]
pub struct Monitor {
    jobs: Mutex<HashMap<String, Job>>,
    codex: Mutex<crate::usage::Scanner>,
}
impl Monitor {
    pub fn status(&self, id: &str) -> Option<Status> {
        self.jobs.lock().ok()?.get(id).map(|job| job.status.clone())
    }
}
pub type SharedMonitor = Arc<Monitor>;

#[tauri::command]
pub fn snapshots(monitor: State<SharedMonitor>) -> HashMap<String, Status> {
    monitor
        .jobs
        .lock()
        .unwrap()
        .iter()
        .map(|(id, j)| (id.clone(), j.status.clone()))
        .collect()
}
#[tauri::command]
pub fn refresh(monitor: State<SharedMonitor>, store: State<Shared>, id: Option<String>) {
    let config = store.snapshot();
    if let Some(account) = config
        .accounts
        .iter()
        .find(|a| a.id == *id.as_ref().unwrap_or(&config.prefs.active) && config.enabled(a))
    {
        let mut jobs = monitor.jobs.lock().unwrap();
        let job = jobs.entry(account.id.clone()).or_default();
        if !job.status.loading {
            job.forced = true
        }
    }
}

fn cache(path: &Path) -> rusqlite::Result<Connection> {
    let db = Connection::open(path.join("monitor-v2.db"))?;
    db.busy_timeout(Duration::from_secs(3))?;
    db.execute_batch("CREATE TABLE IF NOT EXISTS readings(scope TEXT PRIMARY KEY,payload TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS samples(scope TEXT,window TEXT,reset INTEGER,stamp INTEGER,remaining REAL,PRIMARY KEY(scope,window,stamp));
      CREATE TABLE IF NOT EXISTS alerts(scope TEXT,window TEXT,reset INTEGER,PRIMARY KEY(scope,window));")?;
    Ok(db)
}
fn cached(db: &Connection, scope: &str) -> Option<Reading> {
    if scope.is_empty() {
        return None;
    }
    let data: String = db
        .query_row("SELECT payload FROM readings WHERE scope=?", [scope], |r| {
            r.get(0)
        })
        .ok()?;
    serde_json::from_str(&data).ok()
}
pub(crate) fn silent(p: &Prefs, now: &str) -> bool {
    if !p.quiet {
        return false;
    }
    let (a, b) = (p.quiet_start.as_str(), p.quiet_end.as_str());
    if a < b {
        a <= now && now < b
    } else {
        a <= now || now < b
    }
}
fn continuous(samples: &[(i64, f64)]) -> Option<(i64, f64, f64)> {
    let start = samples
        .windows(2)
        .rposition(|w| w[1].0 <= w[0].0 || w[1].0 - w[0].0 > 900 || w[1].1 > w[0].1)
        .map_or(0, |i| i + 1);
    let valid = &samples[start..];
    if valid.len() < 3 {
        return None;
    }
    let (first, last) = (valid[0], *valid.last()?);
    let elapsed = last.0 - first.0;
    let spent = first.1 - last.1;
    if elapsed < 600 || spent <= 0. || last.1 <= 0. {
        return None;
    }
    Some((first.0, last.1, spent))
}
fn estimate(samples: &[(i64, f64)]) -> Option<f64> {
    let (start, left, spent) = continuous(samples)?;
    Some(left * (samples.last()?.0 - start) as f64 / spent)
}
fn remaining_tokens(
    db: &Connection,
    scope: &str,
    data: &Reading,
    scanner: &crate::usage::Scanner,
) -> Option<u64> {
    let midnight = chrono::DateTime::from_timestamp(data.at, 0)?
        .with_timezone(&Local)
        .date_naive()
        .and_hms_opt(0, 0, 0)?
        .and_local_timezone(Local)
        .earliest()?
        .timestamp();
    let mut q=db.prepare("SELECT stamp,remaining FROM samples WHERE scope=? AND window=? AND reset=? AND stamp BETWEEN ? AND ? ORDER BY stamp").ok()?;
    // 本机日志不能归因给某个专项额度。只估算通用 5 小时与周窗口，取较紧的一个。
    data.windows
        .iter()
        .filter(|w| matches!(w.title.as_str(), "5h" | "7d"))
        .filter_map(|w| {
            let reset = w.reset.filter(|v| *v > data.at)?;
            let rows = q
                .query_map(
                    params![scope, w.title, reset, midnight.max(data.at - 3600), data.at],
                    |row| Ok((row.get(0)?, row.get(1)?)),
                )
                .ok()?
                .collect::<rusqlite::Result<Vec<_>>>()
                .ok()?;
            let (start, left, spent) = continuous(&rows)?;
            if spent < 2. {
                return None;
            }
            let n = (scanner.codex_since(start, data.at)? as f64 * left / spent).round() as u64;
            (n > 0).then_some(n)
        })
        .min()
}

fn record(
    db: &mut Connection,
    scope: &str,
    r: &Reading,
    p: &Prefs,
    status: &mut Status,
) -> rusqlite::Result<Vec<String>> {
    let tx = db.transaction()?;
    tx.execute(
        "INSERT OR REPLACE INTO readings VALUES(?,?)",
        params![scope, serde_json::to_string(r).unwrap()],
    )?;
    tx.execute("DELETE FROM samples WHERE stamp<?", [r.at - 3600])?;
    let mut alerts = Vec::new();
    for (index, w) in r.windows.iter().enumerate() {
        if w.reset.is_some_and(|v| v <= r.at) {
            continue;
        }
        let key = &w.title;
        let reset = w.reset.unwrap_or(0);
        tx.execute(
            "DELETE FROM samples WHERE scope=? AND window=? AND reset<>?",
            params![scope, key, reset],
        )?;
        tx.execute(
            "INSERT OR REPLACE INTO samples VALUES(?,?,?,?,?)",
            params![scope, key, reset, r.at, w.remaining],
        )?;
        let mut q=tx.prepare("SELECT stamp,remaining FROM samples WHERE scope=? AND window=? AND stamp<=? ORDER BY stamp")?;
        let samples = q
            .query_map(params![scope, key, r.at], |row| {
                Ok((row.get(0)?, row.get(1)?))
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        if p.forecast {
            if let Some(seconds) =
                estimate(&samples).filter(|s| w.reset.is_none_or(|end| *s < (end - r.at) as f64))
            {
                status.forecast = Some(status.forecast.map_or(seconds, |old| old.min(seconds)));
            }
        }
        if index == 0 {
            status.history = samples
        }
        if !p.alerts || silent(p, &Local::now().format("%H:%M").to_string()) {
            continue;
        }
        let old: Option<i64> = tx
            .query_row(
                "SELECT reset FROM alerts WHERE scope=? AND window=?",
                params![scope, key],
                |row| row.get(0),
            )
            .optional()?;
        if w.remaining <= p.threshold as f64 {
            if old != Some(reset) {
                alerts.push(format!("{key} · 剩余 {:.0}%", w.remaining));
                tx.execute(
                    "INSERT OR REPLACE INTO alerts VALUES(?,?,?)",
                    params![scope, key, reset],
                )?;
            }
        } else if old.is_some() {
            if p.recovery {
                alerts.push(format!("{key} · 已恢复到 {:.0}%", w.remaining))
            }
            tx.execute(
                "DELETE FROM alerts WHERE scope=? AND window=?",
                params![scope, key],
            )?;
        }
    }
    tx.commit()?;
    Ok(alerts)
}
fn emit(app: &AppHandle, id: &str, status: &Status) {
    for label in ["main", "floating"] {
        let _ = app.emit_to(label, "reading", (id, status));
    }
}
fn collect(app: AppHandle, account: Account) {
    let store = app.state::<Shared>();
    let monitor = app.state::<SharedMonitor>();
    let mut status = Status {
        revision: account.revision.clone(),
        ..Default::default()
    };
    let mut db = cache(&store.dir).ok();
    let source = Source::resolve(&account);
    let scope = source
        .as_ref()
        .map(|s| s.scope.as_str())
        .unwrap_or_default();
    if let Some(previous) = db.as_ref().and_then(|db| cached(db, scope)) {
        status.data = Some(previous);
        status.loading = true;
        emit(&app, &account.id, &status);
    }
    let result = if let Some(id) = account.fields.get("CC_SWITCH_ACCOUNT_ID") {
        crate::cc_switch::quota(id, &store.dir)
    } else {
        source.as_ref().map_err(|e| *e).and_then(Source::fetch)
    };
    let config = store.snapshot();
    // 请求期间删除或编辑了连接时，晚到响应不能覆盖新配置和提醒状态。
    if !config
        .accounts
        .iter()
        .any(|a| a.id == account.id && a.revision == account.revision && config.enabled(a))
    {
        // 在两次调度之间快速关闭再开启多账户时，也不能遗留一直处于加载中的任务。
        let mut jobs = monitor.jobs.lock().unwrap();
        if jobs
            .get(&account.id)
            .is_some_and(|job| job.status.revision == account.revision)
        {
            jobs.remove(&account.id);
        }
        return;
    }
    status.loading = false;
    match result {
        Ok(data) => {
            if let Some(db) = db.as_mut().filter(|_| !scope.is_empty()) {
                if let Ok(alerts) = record(db, scope, &data, &config.prefs, &mut status) {
                    for message in alerts {
                        let _ = app
                            .notification()
                            .builder()
                            .title(format!("TokenMeter · {}", account.provider))
                            .body(message)
                            .show();
                    }
                }
            }
            if config.prefs.forecast
                && account.provider == "codex"
                && !scope.is_empty()
                && !account.fields.contains_key("CC_SWITCH_ACCOUNT_ID")
            {
                status.forecast = None;
                let path = account
                    .fields
                    .get("HOME")
                    .map(std::path::PathBuf::from)
                    .or_else(|| config.prefs.roots.get("codex").cloned());
                if let (Some(mut root), Some(db)) = (path, db.as_ref()) {
                    if root.ends_with("auth.json") {
                        root.pop();
                    }
                    if root.is_dir() {
                        let mut scanner = monitor.codex.lock().unwrap();
                        scanner.scan(&std::collections::BTreeMap::from([("codex".into(), root)]));
                        status.remaining_tokens = remaining_tokens(db, scope, &data, &scanner);
                    }
                }
            }
            status.data = Some(data);
        }
        Err(code) => status.error = code.into(),
    }
    let mut jobs = monitor.jobs.lock().unwrap();
    let Some(job) = jobs
        .get_mut(&account.id)
        .filter(|j| j.status.revision == account.revision)
    else {
        return;
    };
    job.failures = if status.error.is_empty() {
        0
    } else {
        (job.failures + 1).min(6)
    };
    let base = if config.prefs.active == account.id {
        config.prefs.interval
    } else {
        60
    };
    let delay = match status.error.as_str() {
        "" => base,
        "AUTH_EXPIRED" | "PERMISSION_DENIED" | "NOT_CONFIGURED" => 900,
        _ => base.saturating_mul(1 << job.failures).min(900),
    };
    job.next = Some(Instant::now() + Duration::from_secs(delay));
    job.status = status;
    emit(&app, &account.id, &job.status);
}

pub fn start(app: AppHandle) {
    thread::spawn(move || {
        let store = app.state::<Shared>();
        let monitor = app.state::<SharedMonitor>();
        let mut active = String::new();
        loop {
            let config = store.snapshot();
            {
                let mut jobs = monitor.jobs.lock().unwrap();
                jobs.retain(|id, _| {
                    config
                        .accounts
                        .iter()
                        .any(|a| a.id == *id && config.enabled(a))
                });
                let mut running = jobs.values().filter(|j| j.status.loading).count();
                for a in config.accounts.iter().filter(|a| config.enabled(a)) {
                    let job = jobs.entry(a.id.clone()).or_default();
                    if job.status.revision != a.revision {
                        *job = Job {
                            status: Status {
                                revision: a.revision.clone(),
                                ..Default::default()
                            },
                            forced: job.forced,
                            ..Default::default()
                        };
                    }
                    if active != config.prefs.active && a.id == config.prefs.active {
                        job.next = None
                    }
                    if running >= 4 || job.status.loading {
                        continue;
                    }
                    if !job.forced
                        && ((a.id != config.prefs.active && !a.background)
                            || job.next.is_some_and(|at| at > Instant::now()))
                    {
                        continue;
                    }
                    job.forced = false;
                    job.status.loading = true;
                    emit(&app, &a.id, &job.status);
                    let (app, account) = (app.clone(), a.clone());
                    thread::spawn(move || collect(app, account));
                    running += 1;
                }
            }
            active = config.prefs.active;
            thread::sleep(Duration::from_secs(1));
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn codex_uses_tighter_window_and_requires_two_points_of_consumption() {
        use std::io::Write;
        let tmp = tempfile::tempdir().unwrap();
        let mut db = cache(tmp.path()).unwrap();
        let prefs = Prefs {
            forecast: true,
            ..Default::default()
        };
        let mut status = Status::default();
        let start = chrono::NaiveDate::from_ymd_opt(2026, 10, 15)
            .unwrap()
            .and_hms_opt(12, 0, 0)
            .unwrap()
            .and_local_timezone(Local)
            .unwrap()
            .timestamp();
        let sessions = tmp.path().join("sessions");
        std::fs::create_dir(&sessions).unwrap();
        let mut file = std::fs::File::create(sessions.join("a.jsonl")).unwrap();
        writeln!(file,"{}",serde_json::json!({"timestamp":chrono::DateTime::from_timestamp(start+180,0).unwrap().to_rfc3339(),"type":"event_msg","payload":{"type":"token_count","info":{"total_token_usage":{"total_tokens":100}}}})).unwrap();
        let mut scanner = crate::usage::Scanner::default();
        scanner.scan(&std::collections::BTreeMap::from([(
            "codex".into(),
            tmp.path().into(),
        )]));
        for i in 0..3 {
            let r = Reading {
                at: start + 300 * i,
                windows: vec![
                    crate::providers::Window {
                        title: "5h".into(),
                        remaining: 50. - 2. * i as f64,
                        minutes: 300,
                        reset: Some(start + 18000),
                    },
                    crate::providers::Window {
                        title: "7d".into(),
                        remaining: 14. - i as f64,
                        minutes: 10080,
                        reset: Some(start + 604800),
                    },
                ],
                ..Default::default()
            };
            record(&mut db, "scope", &r, &prefs, &mut status).unwrap();
            assert_eq!(
                remaining_tokens(&db, "scope", &r, &scanner),
                if i == 2 { Some(600) } else { None }
            );
        }
    }
    #[test]
    fn discontinuity_breaks_forecast() {
        assert_eq!(estimate(&[(0, 90.), (300, 80.), (600, 70.)]), Some(2100.));
        assert!(estimate(&[(0, 90.), (300, 80.), (1201, 70.)]).is_none());
        assert!(estimate(&[(0, 90.), (300, 20.), (600, 70.)]).is_none());
    }
    #[test]
    fn reminders_and_cache_are_account_scoped() {
        let temp = tempfile::tempdir().unwrap();
        let mut db = cache(temp.path()).unwrap();
        let mut status = Status::default();
        let p = Prefs {
            alerts: true,
            recovery: true,
            ..Default::default()
        };
        let mut r = Reading {
            at: 100,
            windows: vec![crate::providers::Window {
                title: "5h".into(),
                remaining: 4.,
                reset: Some(9000),
                minutes: 300,
            }],
            ..Default::default()
        };
        assert_eq!(record(&mut db, "a", &r, &p, &mut status).unwrap().len(), 1);
        assert!(record(&mut db, "a", &r, &p, &mut status)
            .unwrap()
            .is_empty());
        assert!(cached(&db, "b").is_none());
        assert_eq!(cached(&db, "a").unwrap().at, 100);
        r.windows[0].remaining = 80.;
        assert_eq!(record(&mut db, "a", &r, &p, &mut status).unwrap().len(), 1);
    }
}
