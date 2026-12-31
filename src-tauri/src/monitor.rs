use crate::{
    providers::{BalanceLevel, Reading, Source},
    settings::{Account, Config, Prefs, Shared},
};
use chrono::{Local, TimeZone};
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
    #[serde(skip)]
    pub(crate) quota_key: Option<String>,
    #[serde(skip)]
    pub(crate) quota_write_failed: bool,
    pub revision: String,
    pub loading: bool,
    pub error: String,
    pub data: Option<Reading>,
    pub forecast: Option<f64>,
    pub remaining_tokens: Option<u64>,
    pub forecast_window: Option<String>,
    pub forecast_note: Option<&'static str>,
    pub history: Vec<(i64, f64)>,
}
#[derive(Default)]
struct Job {
    request: u64,
    balance_scope: String,
    status: Status,
    next: Option<Instant>,
    failures: u32,
    forced: bool,
}
#[derive(Default)]
pub struct Monitor {
    jobs: Mutex<HashMap<String, Job>>,
    wake: std::sync::OnceLock<std::sync::mpsc::SyncSender<()>>,
    codex: Mutex<Option<crate::usage::Scanner>>,
}
impl Monitor {
    fn wake(&self) {
        if let Some(sender) = self.wake.get() {
            let _ = sender.try_send(());
        }
    }

    pub fn refresh_after_checkin(&self, id: &str) {
        // 领取前开始的余额请求可能还在运行。保留一次后续刷新，等它结束后重新取数。
        let mut jobs = self.jobs.lock().unwrap();
        jobs.entry(id.into()).or_default().forced = true;
        self.wake();
    }

    pub fn status(&self, id: &str) -> Option<Status> {
        self.jobs.lock().ok()?.get(id).map(|job| job.status.clone())
    }
    fn current(&self, config: &Config, account: &Account, request: u64) -> bool {
        let mut jobs = self.jobs.lock().unwrap();
        // 关掉再打开不会改变凭据版本，旧请求不能写入或清除重新创建的任务。
        if jobs
            .get(&account.id)
            .is_none_or(|job| job.request != request)
        {
            return false;
        }
        if !config.enabled_revision(&account.id, &account.revision) {
            jobs.remove(&account.id);
            return false;
        }
        true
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
            job.forced = true;
            monitor.wake();
        }
    }
}

fn cache(path: &Path) -> rusqlite::Result<Connection> {
    let db = Connection::open(path.join("monitor-v2.db"))?;
    db.busy_timeout(Duration::from_secs(3))?;
    db.execute_batch("CREATE TABLE IF NOT EXISTS readings(scope TEXT PRIMARY KEY,payload TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS samples(scope TEXT,window TEXT,reset INTEGER,stamp INTEGER,remaining REAL,PRIMARY KEY(scope,window,stamp));
      CREATE TABLE IF NOT EXISTS auth_notices(revision TEXT PRIMARY KEY);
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

fn credit_capacity(provider: &str, data: &Reading, balance: f64) -> Option<f64> {
    if data.currency != "credits" {
        return None;
    }
    // WorkBuddy 的 500 基础积分属于免费档，走动态参考。只用付费套餐的基础总量，
    // 不用含签到奖励的 TotalCredits 判断订阅档位。
    if provider == "workbuddy" {
        return data
            .metrics
            .get("plan_base_total")
            .copied()
            .filter(|total| total.is_finite() && *total > 500.);
    }
    // 其他平台按积分包合计，只有可核对的完整分组才作为官方上限。
    let mut remaining = 0.;
    let mut capacity = 0.;
    for (key, &total) in &data.metrics {
        if let Some(group) = key.strip_suffix("_total") {
            let &left = data.metrics.get(group)?;
            if !(0.0..=total).contains(&left) {
                return None;
            }
            remaining += left;
            capacity += total;
        }
    }
    (capacity.is_finite() && capacity > 0. && (remaining - balance).abs() < 0.000001)
        .then_some(capacity)
}

fn balance_level(
    provider: &str,
    data: &Reading,
    previous: Option<&Reading>,
    hour: u8,
) -> Option<BalanceLevel> {
    let balance = data.balance.filter(|n| n.is_finite())?.max(0.);
    if data.unlimited || !data.windows.is_empty() {
        return None;
    }
    if let Some(full) = credit_capacity(provider, data, balance) {
        return Some(BalanceLevel {
            full,
            official: true,
        });
    }
    // 用本地日界线后的首次有效读数定标。休眠、离线或错过整点时无需补发请求。
    let period = |stamp| {
        Local
            .timestamp_opt(stamp, 0)
            .single()
            .map(|at| (at.naive_local() - chrono::Duration::hours(hour.into())).date())
    };
    let prior = previous.filter(|r| r.currency == data.currency && period(r.at) == period(data.at));
    let reference = prior
        .and_then(|r| r.balance_level.as_ref())
        .filter(|r| !r.official && r.full > 0.);
    // 余额增加后即便仍低于旧参考也要换基准；同一天消费到零保留原基准。
    let full = match (reference, prior.and_then(|r| r.balance)) {
        (Some(level), Some(last)) if balance <= last => level.full,
        _ => balance,
    };
    Some(BalanceLevel {
        full,
        official: false,
    })
}

#[tauri::command(async)]
pub fn reset_ring_balance(
    app: AppHandle,
    store: State<Shared>,
    monitor: State<SharedMonitor>,
    id: String,
    revision: String,
    at: i64,
) -> Result<(), &'static str> {
    const STALE: &str = "STALE_DATA";
    let db = cache(&store.dir).map_err(|_| "CACHE_ERROR")?;
    // 锁内只尝试一次即时写入，避免数据库繁忙阻塞其他账户刷新或配置保存。
    db.busy_timeout(Duration::ZERO).map_err(|_| "CACHE_ERROR")?;
    let config = store.config.lock().unwrap();
    if !config.enabled_revision(&id, &revision) {
        return Err(STALE);
    }
    let mut jobs = monitor.jobs.lock().unwrap();
    let job = jobs.get_mut(&id).ok_or(STALE)?;
    reset_level(&db, job, &revision, at)?;
    emit(&app, &id, &job.status);
    Ok(())
}

fn reset_level(
    db: &Connection,
    job: &mut Job,
    revision: &str,
    at: i64,
) -> Result<(), &'static str> {
    const STALE: &str = "STALE_DATA";
    let status = &mut job.status;
    if status.revision != revision
        || status.loading
        || !status.error.is_empty()
        || job.balance_scope.is_empty()
    {
        return Err(STALE);
    }
    let data = status
        .data
        .as_mut()
        .filter(|d| d.at == at && d.warning.is_empty())
        .ok_or(STALE)?;
    let full = data.balance.filter(|n| *n > 0.).ok_or(STALE)?;
    let level = data
        .balance_level
        .as_mut()
        .filter(|l| !l.official)
        .ok_or(STALE)?;
    // 只改原缓存的参考字段，不能让旧卡片覆盖更新的读数或改写平台给出的总量。
    let changed = db
        .execute(
            "UPDATE readings SET payload=json_set(payload,'$.balance_level.full',?1)
         WHERE scope=?2 AND json_extract(payload,'$.at')=?3 AND json_extract(payload,'$.balance')=?1
         AND json_extract(payload,'$.balance_level.official')=0",
            params![full, job.balance_scope, at],
        )
        .map_err(|_| "CACHE_ERROR")?;
    if changed != 1 {
        return Err(STALE);
    }
    level.full = full;
    Ok(())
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
        .rposition(|w| w[1].0 <= w[0].0 || w[1].0.saturating_sub(w[0].0) > 900 || w[1].1 > w[0].1)
        .map_or(0, |i| i + 1);
    let valid = &samples[start..];
    // 非法百分比不能参与趋势外推，尤其是 NaN 会绕过大小比较。
    if valid.len() < 3 || valid.iter().any(|(_, left)| !(0.0..=100.).contains(left)) {
        return None;
    }
    let (first, last) = (valid[0], *valid.last()?);
    let elapsed = last.0.checked_sub(first.0)?;
    let spent = first.1 - last.1;
    if elapsed < 600 || last.1 <= 0. {
        return None;
    }
    Some((first.0, last.1, spent))
}
fn estimate(samples: &[(i64, f64)]) -> Option<f64> {
    let (start, left, spent) = continuous(samples)?;
    if spent <= 0. {
        return None;
    }
    Some(left * (samples.last()?.0 - start) as f64 / spent)
}
fn remaining_tokens<'a>(
    db: &Connection,
    scope: &str,
    data: &'a Reading,
    mut usage: impl FnMut(i64, i64) -> Option<u64>,
) -> Result<(&'a str, u64), &'static str> {
    let midnight = chrono::DateTime::from_timestamp(data.at, 0)
        .ok_or("unavailable")?
        .with_timezone(&Local)
        .date_naive()
        .and_hms_opt(0, 0, 0)
        .ok_or("unavailable")?
        .and_local_timezone(Local)
        .earliest()
        .ok_or("unavailable")?
        .timestamp();
    let mut q=db.prepare("SELECT stamp,remaining FROM samples WHERE scope=? AND window=? AND reset=? AND stamp BETWEEN ? AND ? ORDER BY stamp").map_err(|_| "unavailable")?;
    let mut best = None;
    let mut reason = "sampling";
    // 本机用量无法归因到专项模型。通用窗口中取估算余量较少的一个，保留周期给面板标注。
    for w in &data.windows {
        let Some(reset) = w.reset.filter(|v| *v > data.at) else {
            continue;
        };
        if !matches!(w.title.as_str(), "5h" | "7d") || w.remaining <= 0. {
            continue;
        }
        let rows = q
            .query_map(
                params![scope, w.title, reset, midnight.max(data.at - 3600), data.at],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .and_then(|rows| rows.collect::<rusqlite::Result<Vec<_>>>())
            .map_err(|_| "unavailable")?;
        let Some((start, left, spent)) = continuous(&rows) else {
            continue;
        };
        // 百分比只跳一格时舍入误差过大。双窗口同时不足时，提示已满足更多条件的窗口。
        if spent < 2. {
            if reason == "sampling" {
                reason = "low_spend";
            }
            continue;
        }
        reason = "local_usage";
        if let Some(total) = usage(start, data.at) {
            let n = (total as f64 * left / spent).round() as u64;
            if n > 0 && best.is_none_or(|(_, old)| n < old) {
                best = Some((w.title.as_str(), n));
            }
        }
    }
    best.ok_or(reason)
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
    // 同一账户的时钟回拨后，旧时间线上的未来采样不能在时钟追上后再次参与预测。
    tx.execute(
        "DELETE FROM samples WHERE scope=? AND stamp>?",
        params![scope, r.at],
    )?;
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
            // 重置时间的预估可能变化，旧周期确实结束后才允许再次发出低额度提醒。
            if old.is_none_or(|end| end > 0 && end <= r.at) {
                alerts.push(format!("{key} · 剩余 {:.0}%", w.remaining));
                tx.execute(
                    "INSERT OR REPLACE INTO alerts VALUES(?,?,?)",
                    params![scope, key, reset],
                )?;
            }
        } else if old.is_some() && w.remaining > p.threshold as f64 + 5. {
            // 与 1.x 相同的恢复区间，避免读数仅回升一个百分点时反复打扰。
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
    for label in ["main", "floating", "ring-details", "task-dock"] {
        let _ = app.emit_to(label, "reading", (id, status));
    }
    // 只通知读取现有快照，不向新窗口发送原始身份，也不触发账户刷新。
    let _ = app.emit_to(crate::dashboard::LABEL, "dashboard-state", ());
}
fn auth_notice(
    db: &Connection,
    revision: &str,
    repeated: bool,
    error: &str,
) -> rusqlite::Result<bool> {
    // 同一版连接连续两次失效才通知。跨重启去重，只有成功读取才能结束这轮提醒。
    if error.is_empty() {
        db.execute("DELETE FROM auth_notices WHERE revision=?", [revision])?;
    } else if repeated && error == "AUTH_EXPIRED" {
        return Ok(db.execute("INSERT OR IGNORE INTO auth_notices VALUES(?)", [revision])? == 1);
    }
    Ok(false)
}
fn notify_account(app: &AppHandle, account: &Account, message: String, edit: bool) {
    let _ = app
        .notification()
        .builder()
        .title(format!("TokenMeter · {}", account.provider))
        .body(message)
        .extra("account", &account.id)
        .extra("revision", &account.revision)
        .extra("edit", edit)
        .show();
}
fn collect(app: AppHandle, account: Account, request: u64) {
    let store = app.state::<Shared>();
    let monitor = app.state::<SharedMonitor>();
    let current = || monitor.current(&store.config.lock().unwrap(), &account, request);
    let mut status = Status {
        revision: account.revision.clone(),
        ..Default::default()
    };
    let mut db = cache(&store.dir).ok();
    // 数据库可能等待写锁。执行本机命令前检查最新设置，避免隐藏后继续启动 agy。
    if !current() {
        return;
    }
    let source = Source::resolve(&account, &current);
    let scope = source
        .as_ref()
        .map(|s| s.scope.as_str())
        .unwrap_or_default();
    let previous = db.as_ref().and_then(|db| cached(db, scope));
    if !current() {
        return;
    }
    if let Some(previous) = previous {
        status.data = Some(previous);
        status.loading = true;
        emit(&app, &account.id, &status);
    }
    let result = if account.provider == "openai" && account.fields.contains_key("OPENAI_PROFILE") {
        crate::login::openai::refresh(&app, &account.fields["OPENAI_PROFILE"])
    } else if let Some(id) = account.fields.get("CC_SWITCH_ACCOUNT_ID") {
        crate::cc_switch::quota(id, &store.dir, current)
    } else {
        source.as_ref().map_err(|e| *e).and_then(Source::fetch)
    };
    let config = store.snapshot();
    if !monitor.current(&config, &account, request) {
        return;
    }
    status.loading = false;
    let base = if config.prefs.active == account.id {
        config.prefs.interval
    } else {
        60
    };
    if account.provider == "codex" {
        let previous = monitor.status(&account.id).and_then(|s| s.quota_key);
        status.quota_key = source
            .as_ref()
            .ok()
            .map(|s| s.codex_history_key(&account.id));
        // 只消费已经完成的查询；启动时推给窗口的缓存读数不经过这里。
        // 独立事务失败不影响原有一小时样本、预估、缓存和低额度通知。
        if let Some(key) = status.quota_key.as_ref().or(previous.as_ref()) {
            status.quota_write_failed = db.as_mut().is_none_or(|db| {
                crate::history::quota::observe(
                    db,
                    key,
                    result.as_ref().ok(),
                    base,
                    Local::now().timestamp(),
                )
                .is_err()
            });
        }
    }
    match result {
        Ok(mut data) => {
            if !scope.is_empty() {
                // 固定上限只用于展示，后台继续维护自动参考，切回自动时可直接恢复。
                let hour = config
                    .prefs
                    .ring_levels
                    .get(&account.id)
                    .map_or(8, |v| v.hour);
                data.balance_level =
                    balance_level(&account.provider, &data, status.data.as_ref(), hour);
            }
            if let Some(db) = db.as_mut().filter(|_| !scope.is_empty()) {
                if let Ok(alerts) = record(db, scope, &data, &config.prefs, &mut status) {
                    for message in alerts {
                        notify_account(&app, &account, message, false);
                    }
                }
            }
            if config.prefs.forecast
                && account.provider == "codex"
                && config.prefs.collects("codex")
                && !scope.is_empty()
                && !account.fields.contains_key("CC_SWITCH_ACCOUNT_ID")
            {
                status.forecast = None;
                status.forecast_note = Some("local_usage");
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
                        // 降幅不足时完全跳过日志遍历。双窗口满足条件时只扫描一次，使用同一份读数。
                        let scanner = std::cell::LazyCell::new(|| {
                            let mut scan = monitor.codex.lock().unwrap();
                            scan.get_or_insert_with(Default::default)
                                .scan(&std::collections::BTreeMap::from([("codex".into(), root)]));
                            scan
                        });
                        match remaining_tokens(db, scope, &data, |start, end| {
                            scanner.as_ref()?.codex_since(start, end)
                        }) {
                            Ok((window, amount)) => {
                                status.remaining_tokens = Some(amount);
                                status.forecast_window = Some(window.into());
                                status.forecast_note = None;
                            }
                            Err(reason) => status.forecast_note = Some(reason),
                        }
                    }
                }
            }
            status.data = Some(data);
        }
        Err(code) => status.error = code.into(),
    }
    let mut jobs = monitor.jobs.lock().unwrap();
    let Some(job) = jobs.get_mut(&account.id).filter(|j| j.request == request) else {
        return;
    };
    job.failures = if status.error.is_empty() {
        0
    } else {
        (job.failures + 1).min(6)
    };
    let delay = match status.error.as_str() {
        "" => base,
        "AUTH_EXPIRED" | "PERMISSION_DENIED" | "NOT_CONFIGURED" => 900,
        _ => base.saturating_mul(1 << job.failures).min(900),
    };
    job.next = Some(Instant::now() + Duration::from_secs(delay));
    let previous_auth = job.status.error == "AUTH_EXPIRED";
    job.balance_scope = scope.to_owned();
    job.status = status;
    emit(&app, &account.id, &job.status);
    let code = job.status.error.clone();
    drop(jobs);
    if let Some(db) = db {
        if auth_notice(&db, &account.revision, previous_auth, &code).unwrap_or(false) {
            let message = match config.prefs.language.as_str() {
                "en" => "Sign-in expired. Click to reconnect.",
                "zh-tw" => "登入已失效，點擊重新連接。",
                "ja" => "ログインの有効期限が切れました。クリックして再接続してください。",
                "ko" => "로그인이 만료되었습니다. 클릭하여 다시 연결하세요.",
                _ => "登录已失效，点击重新连接",
            };
            notify_account(&app, &account, message.into(), true);
        }
    }
}

pub fn start(app: AppHandle) {
    let handle = app.clone();
    let _ = app.notification().on_action(move |action| {
        if action.action_id() != "tap" {
            return;
        }
        let Some(notification) = action.notification() else {
            return;
        };
        let extra = notification.extra();
        if extra.get("task_monitor").and_then(|v| v.as_bool()) == Some(true) {
            if crate::tasks::AVAILABLE {
                crate::show_panel(handle.clone(), Some("sessions".into()));
            }
            return;
        }
        let Some(id) = extra.get("account").and_then(|v| v.as_str()) else {
            return;
        };
        let Some(revision) = extra.get("revision").and_then(|v| v.as_str()) else {
            return;
        };
        // 点击旧通知不能进入刚换过的账户，更不能把当前用户的表单填到另一个连接。
        let config = handle.state::<Shared>().snapshot();
        if !config.enabled_revision(id, revision) {
            return;
        }
        let edit = extra
            .get("edit")
            .and_then(|v| v.as_bool())
            .unwrap_or_default();
        crate::show_panel(handle.clone(), None);
        let _ = handle.emit_to("main", "notice-account", (id, revision, edit));
    });
    thread::spawn(move || {
        let store = app.state::<Shared>();
        let monitor = app.state::<SharedMonitor>();
        let (wake, changes) = app.state::<crate::settings::WorkerSignals>().subscribe();
        let _ = monitor.wake.set(wake.clone());
        let mut active = String::new();
        let mut sequence = 0u64;
        let mut next_checkin = Instant::now();
        loop {
            let config = store.snapshot();
            // 不再预测时释放独立日志缓存。若仍有采集在用，结束通知会再次触发检查。
            if !config.prefs.forecast
                || !config.prefs.collects("codex")
                || !config
                    .accounts
                    .iter()
                    .any(|a| a.provider == "codex" && config.enabled(a))
            {
                if let Ok(mut local) = monitor.codex.try_lock() {
                    local.take();
                }
            }
            if config.prefs.auto_checkin && Instant::now() >= next_checkin {
                next_checkin = Instant::now() + Duration::from_secs(10);
                crate::providers::credits::schedule(&app, &config);
            }
            let mut next = config.prefs.auto_checkin.then_some(next_checkin);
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
                    if let Some(due) = job.next.filter(|at| !job.forced && *at > Instant::now()) {
                        next = Some(next.map_or(due, |other| other.min(due)));
                        continue;
                    }
                    job.forced = false;
                    job.status.loading = true;
                    sequence += 1;
                    job.request = sequence;
                    emit(&app, &a.id, &job.status);
                    let (app, account) = (app.clone(), a.clone());
                    let done = wake.clone();
                    thread::spawn(move || {
                        collect(app, account, sequence);
                        // 释放一个并发名额后立即调度下一账户，不等下一秒。
                        let _ = done.try_send(());
                    });
                    running += 1;
                }
            }
            active.clone_from(&config.prefs.active);
            drop(config);
            // 到期、设置变化、手动刷新、签到或请求完成都会唤醒。睡眠恢复后重查时间。
            if let Some(due) = next {
                let delay = due.saturating_duration_since(Instant::now());
                let _ = changes.recv_timeout(delay.min(Duration::from_secs(60)));
            } else if changes.recv().is_err() {
                break;
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ring_daily_waterline_uses_the_first_valid_local_reading_after_the_boundary() {
        let reading = |day, hour, minute, balance| {
            let at = Local
                .with_ymd_and_hms(2026, 12, day, hour, minute, 0)
                .single()
                .unwrap()
                .timestamp();
            Reading {
                at,
                balance: Some(balance),
                currency: "CNY".into(),
                balance_level: Some(BalanceLevel {
                    full: 100.,
                    official: false,
                }),
                ..Default::default()
            }
        };
        let before = reading(20, 6, 50, 80.);
        let early = reading(20, 7, 30, 75.);
        let after = reading(20, 8, 9, 73.);
        let later = reading(20, 18, 0, 41.);
        let tomorrow = reading(21, 6, 0, 30.);
        let reference = |prev, next, hour| {
            balance_level("deepseek", next, Some(prev), hour)
                .unwrap()
                .full
        };
        assert_eq!(reference(&before, &early, 8), 100.);
        assert_eq!(reference(&before, &early, 7), 75.);
        assert_eq!(reference(&early, &after, 8), 73.);
        assert_eq!(reference(&early, &later, 8), 41.);
        assert_eq!(reference(&after, &later, 8), 100.);
        assert_eq!(reference(&later, &tomorrow, 0), 30.);
        assert_eq!(reference(&later, &tomorrow, 7), 100.);
    }

    #[test]
    fn ring_balance_reference_survives_restart_topups_and_scoped_reset() {
        let dir = tempfile::tempdir().unwrap();
        let mut db = cache(dir.path()).unwrap();
        let mut job = Job {
            balance_scope: "wallet".into(),
            ..Default::default()
        };
        job.status.revision = "r".into();
        for (at, amount, expected) in [
            (1, 20., 20.),
            (2, 10., 20.),
            (3, 60., 60.),
            (4, 45., 60.),
            (5, 0., 60.),
            (6, 15., 15.),
            (7, 9., 15.),
        ] {
            let mut data = Reading {
                at,
                balance: Some(amount),
                currency: "CNY".into(),
                ..Default::default()
            };
            data.balance_level =
                balance_level("deepseek", &data, cached(&db, "wallet").as_ref(), 8);
            assert_eq!(data.balance_level.as_ref().unwrap().full, expected);
            record(&mut db, "wallet", &data, &Prefs::default(), &mut job.status).unwrap();
            job.status.data = Some(data);
        }
        assert!(reset_level(&db, &mut job, "old", 7).is_err());
        assert!(reset_level(&db, &mut job, "r", 6).is_err());
        job.status.loading = true;
        assert!(reset_level(&db, &mut job, "r", 7).is_err());
        job.status.loading = false;
        assert_eq!(
            cached(&db, "wallet").unwrap().balance_level.unwrap().full,
            15.
        );
        reset_level(&db, &mut job, "r", 7).unwrap();
        drop(db);
        let db = cache(dir.path()).unwrap();
        let saved = cached(&db, "wallet").unwrap();
        assert_eq!(saved.balance_level.as_ref().unwrap().full, 9.);
        assert_eq!(saved.balance, Some(9.));
        assert!(cached(&db, "other").is_none());
        let mut other = Reading {
            currency: "USD".into(),
            balance: Some(5.),
            ..Default::default()
        };
        assert_eq!(
            balance_level("deepseek", &other, Some(&saved), 8)
                .unwrap()
                .full,
            5.
        );
        other.unlimited = true;
        assert!(balance_level("deepseek", &other, None, 8).is_none());
    }

    #[test]
    fn workbuddy_free_tier_uses_dynamic_reference_even_when_rewards_exceed_the_plan() {
        let mut wallet = Reading {
            at: 100,
            currency: "credits".into(),
            balance: Some(1300.),
            metrics: [
                ("plan_base".into(), 300.),
                ("plan_base_total".into(), 500.),
                ("benefit".into(), 1000.),
                ("benefit_total".into(), 1200.),
            ]
            .into(),
            // 上一版缓存可能把免费档当成固定总量。
            balance_level: Some(BalanceLevel {
                full: 500.,
                official: true,
            }),
            ..Default::default()
        };
        for (amount, full) in [(1300., 1300.), (1000., 1300.), (1050., 1050.)] {
            let previous = wallet.clone();
            wallet.at += 1;
            wallet.balance = Some(amount);
            let level = balance_level("workbuddy", &wallet, Some(&previous), 8).unwrap();
            assert!(!level.official);
            assert_eq!(level.full, full);
            wallet.balance_level = Some(level);
        }
        wallet.metrics.insert("plan_base_total".into(), 4000.);
        let paid = balance_level("workbuddy", &wallet, None, 8).unwrap();
        assert!(paid.official);
        assert_eq!(paid.full, 4000.);
    }

    #[test]
    fn workbuddy_checkins_raise_available_balance_but_not_the_subscription_limit() {
        let mut data = Reading {
            currency: "credits".into(),
            metrics: [
                ("plan_base".into(), 700.),
                ("plan_base_total".into(), 1000.),
            ]
            .into(),
            ..Default::default()
        };
        for reward in [0., 150., 450.] {
            data.balance = Some(700. + reward);
            data.metrics.insert("benefit".into(), reward);
            data.metrics.insert("benefit_total".into(), reward + 50.);
            let level = balance_level("workbuddy", &data, None, 8).unwrap();
            assert!(level.official);
            assert_eq!(level.full, 1000.);
            assert_eq!(data.balance, Some(700. + reward));
        }
        data.metrics.remove("plan_base_total");
        let fallback = balance_level("workbuddy", &data, None, 8).unwrap();
        assert!(!fallback.official);
        assert_eq!(fallback.full, 1150.);
    }

    #[test]
    fn ring_credits_require_a_matching_total_and_cannot_override_the_official_level() {
        let mut data = Reading {
            at: 1,
            balance: Some(850.),
            currency: "credits".into(),
            metrics: [
                ("plan_base", 700.),
                ("plan_base_total", 1000.),
                ("extra", 150.),
                ("extra_total", 200.),
            ]
            .into_iter()
            .map(|(k, v)| (k.into(), v))
            .collect(),
            ..Default::default()
        };
        let level = balance_level("qoder", &data, None, 8).unwrap();
        assert!(level.official);
        assert_eq!(level.full, 1200.);
        data.balance_level = Some(level);
        let mut job = Job {
            balance_scope: "wallet".into(),
            ..Default::default()
        };
        job.status.data = Some(data.clone());
        assert_eq!(
            reset_level(&Connection::open_in_memory().unwrap(), &mut job, "", 1),
            Err("STALE_DATA")
        );
        data.metrics.remove("extra_total");
        assert!(!balance_level("qoder", &data, None, 8).unwrap().official);
    }
    #[test]
    fn checkin_refresh_coalesces_without_replacing_an_inflight_request() {
        for loading in [false, true] {
            let monitor = Monitor::default();
            let mut job = Job {
                request: 7,
                ..Default::default()
            };
            job.status.loading = loading;
            monitor.jobs.lock().unwrap().insert("one".into(), job);
            for _ in 0..3 {
                monitor.refresh_after_checkin("one");
                let jobs = monitor.jobs.lock().unwrap();
                assert_eq!(jobs.len(), 1);
                let job = &jobs["one"];
                assert_eq!(
                    (job.request, job.status.loading, job.forced),
                    (7, loading, true)
                );
            }
        }
    }

    #[test]
    fn hiding_and_reopening_does_not_let_old_requests_replace_the_new_job() {
        let monitor = Monitor::default();
        let account = Account {
            id: "demo".into(),
            revision: "same-login".into(),
            pinned: true,
            ..Default::default()
        };
        let mut config = Config::default();
        config.accounts.push(account.clone());
        let start = |request| {
            monitor.jobs.lock().unwrap().insert(
                account.id.clone(),
                Job {
                    request,
                    ..Default::default()
                },
            );
        };
        start(1);
        assert!(monitor.current(&config, &account, 1));
        config.accounts[0].pinned = false;
        assert!(!monitor.current(&config, &account, 1));
        assert!(monitor.status(&account.id).is_none());
        config.accounts[0].pinned = true;
        start(2);
        assert!(!monitor.current(&config, &account, 1));
        assert!(monitor.current(&config, &account, 2));
        config.accounts[0].revision = "changed-login".into();
        assert!(!monitor.current(&config, &account, 2));
    }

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
                        remaining_history: vec![],
                        reset: Some(start + 18000),
                    },
                    crate::providers::Window {
                        title: "7d".into(),
                        remaining: 14. - i as f64,
                        minutes: 10080,
                        remaining_history: vec![],
                        reset: Some(start + 604800),
                    },
                ],
                ..Default::default()
            };
            record(&mut db, "scope", &r, &prefs, &mut status).unwrap();
            assert_eq!(
                remaining_tokens(&db, "scope", &r, |start, end| scanner
                    .codex_since(start, end)),
                if i == 2 {
                    Ok(("7d", 600))
                } else {
                    Err("sampling")
                }
            );
            if i == 2 {
                assert_eq!(
                    remaining_tokens(&db, "scope", &r, |_, _| None),
                    Err("local_usage")
                );
                let mut weekly = r.clone();
                weekly.windows.remove(0);
                for remaining in [50., 49.] {
                    weekly.windows[0].remaining = remaining;
                    db.execute("UPDATE samples SET remaining=50 WHERE window='7d'", [])
                        .unwrap();
                    record(&mut db, "scope", &weekly, &prefs, &mut status).unwrap();
                    assert_eq!(
                        remaining_tokens(&db, "scope", &weekly, |_, _| panic!(
                            "降幅不足时不应访问本机日志"
                        )),
                        Err("low_spend")
                    );
                }
            }
        }
    }
    #[test]
    fn discontinuity_breaks_forecast() {
        assert_eq!(estimate(&[(0, 90.), (300, 80.), (600, 70.)]), Some(2100.));
        assert!(estimate(&[(0, 50.), (300, 50.), (600, 50.)]).is_none());
        assert!(estimate(&[(0, 90.), (300, 80.), (1201, 70.)]).is_none());
        assert!(estimate(&[(0, 90.), (300, 20.), (600, 70.)]).is_none());
    }
    #[test]
    fn forecast_uses_only_the_continuous_suffix() {
        for gap in [1, 299, 300, 301, 600, 900, 901] {
            for left in [0., 1., 49., 90.] {
                let valid = [(0, 100.), (gap, 99.), (2 * gap, left)];
                let actual = estimate(&valid);
                assert_eq!(actual.is_some(), (300..=900).contains(&gap) && left > 0.);
                for bad in [(-901, 100.), (-1, 20.), (0, 100.), (50, 100.)] {
                    assert_eq!(estimate(&[bad, valid[0], valid[1], valid[2]]), actual);
                }
            }
        }
        for bad in [f64::NAN, f64::INFINITY, -0.1, 100.1] {
            assert!(
                estimate(&[(0, bad), (300, 80.), (600, 70.)]).is_none(),
                "{bad}"
            );
        }
    }
    #[test]
    fn clock_rollback_cannot_resurrect_future_samples() {
        let dir = tempfile::tempdir().unwrap();
        let mut db = cache(dir.path()).unwrap();
        let prefs = Prefs::default();
        let mut status = Status::default();
        for at in [100, 200, 800, 300, 900] {
            let data = Reading {
                at,
                windows: vec![crate::providers::Window {
                    title: "7d".into(),
                    remaining: 49.,
                    reset: Some(9000),
                    minutes: 10080,
                    remaining_history: vec![],
                }],
                ..Default::default()
            };
            record(&mut db, "scope", &data, &prefs, &mut status).unwrap();
        }
        assert_eq!(
            status.history.iter().map(|s| s.0).collect::<Vec<_>>(),
            [100, 200, 300, 900]
        );
    }
    #[test]
    fn auth_notices_follow_each_revision_independently_for_all_short_traces() {
        let temp = tempfile::tempdir().unwrap();
        let mut db = cache(temp.path()).unwrap();
        let tx = db.transaction().unwrap();
        // 两个连接各有成功、断网、首次失效、连续失效四种事件，穷举四步交错。
        for trace in 0..8usize.pow(4) {
            tx.execute("DELETE FROM auth_notices", []).unwrap();
            let mut notified = [false; 2];
            for step in 0..4 {
                let event = (trace >> (step * 3)) & 7;
                let account = event / 4;
                let state = event % 4;
                let error = ["", "NETWORK_ERROR", "AUTH_EXPIRED", "AUTH_EXPIRED"][state];
                let expected = state == 3 && !notified[account];
                if state == 0 || expected {
                    notified[account] = expected;
                }
                let actual = auth_notice(&tx, ["A", "B"][account], state == 3, error).unwrap();
                assert_eq!(actual, expected, "trace={trace} step={step}");
            }
        }
    }

    #[test]
    fn expired_logins_are_deduplicated_until_success() {
        let temp = tempfile::tempdir().unwrap();
        let db = cache(temp.path()).unwrap();
        assert!(!auth_notice(&db, "old", false, "AUTH_EXPIRED").unwrap());
        assert!(auth_notice(&db, "old", true, "AUTH_EXPIRED").unwrap());
        assert!(!auth_notice(&db, "old", true, "NETWORK_ERROR").unwrap());
        drop(db);
        let db = cache(temp.path()).unwrap();
        assert!(!auth_notice(&db, "old", true, "AUTH_EXPIRED").unwrap());
        assert!(auth_notice(&db, "new", true, "AUTH_EXPIRED").unwrap());
        assert!(!auth_notice(&db, "old", false, "").unwrap());
        assert!(auth_notice(&db, "old", true, "AUTH_EXPIRED").unwrap());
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
                remaining_history: vec![],
            }],
            ..Default::default()
        };
        assert_eq!(record(&mut db, "a", &r, &p, &mut status).unwrap().len(), 1);
        assert!(record(&mut db, "a", &r, &p, &mut status)
            .unwrap()
            .is_empty());
        assert!(cached(&db, "b").is_none());
        assert_eq!(cached(&db, "a").unwrap().at, 100);
        r.windows[0].remaining = p.threshold as f64 + 5.;
        assert!(record(&mut db, "a", &r, &p, &mut status)
            .unwrap()
            .is_empty());
        r.windows[0].remaining = 4.;
        r.windows[0].reset = Some(9010);
        assert!(record(&mut db, "a", &r, &p, &mut status)
            .unwrap()
            .is_empty());
        r.windows[0].remaining = 80.;
        assert_eq!(record(&mut db, "a", &r, &p, &mut status).unwrap().len(), 1);
    }
}
