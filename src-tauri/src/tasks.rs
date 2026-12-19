//! 独立于额度连接的本机任务扩展。只读 Codex 生命周期事件，审批始终留在原会话。
mod inbox;
mod install;
mod review;

use crate::settings;
use chrono::Local;
use inbox::Inbox;
use review::Trust;
use serde::{Deserialize, Serialize};
use std::{
    hash::{DefaultHasher, Hash, Hasher},
    io::{Read, Write},
    path::{Path, PathBuf},
    sync::Mutex,
    thread,
    time::{Duration, Instant, SystemTime},
};
use tauri::{AppHandle, Emitter, Manager, State};
use tauri_plugin_notification::NotificationExt;

#[derive(Default, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct Preferences {
    pub codex: Options,
}

#[derive(Default, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct Options {
    pub enabled: bool,
    pub auto_enable: bool,
    approval: bool,
    completion: bool,
}

#[derive(Clone, Copy, Deserialize, Serialize, PartialEq, Eq, Debug)]
enum Kind {
    UserPromptSubmit,
    PermissionRequest,
    PostToolUse,
    Stop,
}

#[derive(Deserialize)]
struct Hook {
    hook_event_name: Kind,
    session_id: String,
    turn_id: String,
    cwd: String,
    agent_id: Option<String>,
}

#[derive(Serialize, Deserialize)]
struct Event {
    kind: Kind,
    session: u64,
    turn: u64,
    project: String,
}

fn tag(value: impl Hash) -> u64 {
    let mut h = DefaultHasher::new();
    value.hash(&mut h);
    h.finish()
}

fn project(cwd: &str) -> String {
    Path::new(cwd)
        .file_name()
        .unwrap_or_default()
        .to_string_lossy()
        .chars()
        .filter(|c| !c.is_control())
        .take(80)
        .collect()
}

fn parse(input: &[u8]) -> Option<Event> {
    // 不反序列化提示词、回复、命令参数和工具输出。子代理共享父会话 ID，不能覆盖主任务。
    let hook: Hook = serde_json::from_slice(input).ok()?;
    if hook.agent_id.is_some() || hook.session_id.is_empty() || hook.turn_id.is_empty() {
        return None;
    }
    Some(Event {
        kind: hook.hook_event_name,
        session: tag(&hook.session_id),
        turn: tag((&hook.session_id, &hook.turn_id)),
        project: project(&hook.cwd),
    })
}

pub fn hook() {
    let mut bytes = Vec::new();
    let mut input = std::io::stdin().lock();
    if input
        .by_ref()
        .take(8 * 1024 * 1024)
        .read_to_end(&mut bytes)
        .is_ok()
    {
        if let (Some(event), Ok(exe)) = (parse(&bytes), std::env::current_exe()) {
            let _ = inbox::send(&inbox::name(&exe), &event);
        }
    }
    // 超大工具输出也消费完管道。空对象不提供审批决策，不阻止 Codex 的正常交互。
    let _ = std::io::copy(&mut input, &mut std::io::sink());
    let _ = std::io::stdout().write_all(b"{}\n");
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize)]
#[serde(rename_all = "lowercase")]
enum Status {
    Approval,
    Running,
    Completed,
    Stale,
}

#[derive(Clone, Serialize)]
pub struct Task {
    id: String,
    #[serde(skip)]
    session: u64,
    project: String,
    state: Status,
    started: i64,
    updated: i64,
}

#[derive(Default)]
pub struct Monitor {
    inbox: Option<Inbox>,
    running: bool,
    rows: Vec<Task>,
    trust: Trust,
    review_id: u64,
}
pub type Shared = Mutex<Monitor>;

impl Monitor {
    fn record(&mut self, event: Event, now: i64) -> Option<Status> {
        let id = format!("{:016x}", event.turn);
        let state = match event.kind {
            Kind::UserPromptSubmit | Kind::PostToolUse => Status::Running,
            Kind::PermissionRequest => Status::Approval,
            Kind::Stop => Status::Completed,
        };
        if let Some(row) = self.rows.iter_mut().find(|r| r.id == id) {
            // 同一轮只结算一次。工具返回后清除请求提示，避免把耗时长的工具当作审批。
            if row.state == Status::Completed || event.kind == Kind::UserPromptSubmit {
                return None;
            }
            row.updated = now;
            if row.state == state && state != Status::Running {
                return None;
            }
            row.state = state;
        } else {
            if event.kind == Kind::UserPromptSubmit {
                for row in &mut self.rows {
                    if row.session == event.session && row.state != Status::Completed {
                        row.state = Status::Stale;
                    }
                }
            }
            self.rows.push(Task {
                id,
                session: event.session,
                project: project(&event.project),
                state,
                // 监控可能在一轮中途开启，未收到开始事件时不推算耗时。
                started: if event.kind == Kind::UserPromptSubmit {
                    now
                } else {
                    0
                },
                updated: now,
            });
        }
        Some(state)
    }

    fn expire(&mut self, now: i64) -> bool {
        let mut changed = false;
        for row in &mut self.rows {
            // 较早的 Codex 没有中断事件；断流不能算作任务完成。
            if matches!(row.state, Status::Running | Status::Approval) && now - row.updated >= 1800
            {
                row.state = Status::Stale;
                changed = true;
            }
        }
        changed
    }

    fn poll(&mut self, now: i64) -> Option<Vec<(Status, String)>> {
        let mut changed = self.expire(now);
        let mut pending = Vec::new();
        for _ in 0..64 {
            let Some(event) = self.inbox.as_ref().and_then(Inbox::read) else {
                break;
            };
            let turn = event.turn;
            if let Some(state) = self.record(event, now) {
                changed = true;
                if matches!(state, Status::Approval | Status::Completed) {
                    pending.push((format!("{turn:016x}"), state));
                }
            }
        }
        if !changed {
            return None;
        }
        // 同一批中已返回工具结果或已结束的请求，不再发出过期的审批通知。
        self.rows
            .sort_by_key(|row| (row.state, std::cmp::Reverse(row.updated)));
        self.rows.truncate(50);
        Some(
            self.rows
                .iter()
                .filter(|row| {
                    pending
                        .iter()
                        .any(|(id, state)| row.id == *id && row.state == *state)
                })
                .map(|row| (row.state, row.project.clone()))
                .collect(),
        )
    }
}

fn paths() -> Result<(PathBuf, PathBuf), String> {
    // 仅安装到当前用户的 Codex 配置，统计页选择的日志目录可能只是备份。
    let home = std::env::var_os("CODEX_HOME")
        .filter(|p| !p.is_empty())
        .map(PathBuf::from)
        .or_else(|| dirs::home_dir().map(|p| p.join(".codex")))
        .filter(|p| p.is_absolute())
        .ok_or("无法定位 Codex 用户目录")?;
    Ok((home, std::env::current_exe().map_err(|_| "无法定位程序")?))
}

#[tauri::command]
pub fn task_extension(app: AppHandle) -> Result<Trust, String> {
    let (home, exe) = paths()?;
    let status = review::registration(&home, &exe)?;
    Ok(watch(&app, home, exe, status))
}

#[tauri::command]
pub fn task_hook_positions() -> Result<Vec<(&'static str, usize)>, String> {
    let (home, exe) = paths()?;
    Ok(install::inspect(&home, &exe)?.positions)
}

#[tauri::command]
pub fn change_task_extension(
    app: AppHandle,
    store: State<settings::Shared>,
    install: bool,
) -> Result<Trust, String> {
    let (home, exe) = paths()?;
    let previous = review::registration(&home, &exe)?;
    if !install || previous != Trust::Checking {
        store.update(&app, |cfg| {
            install::change(&home, &exe, install)?;
            // 更新前的查询可能仍在路上。新名称或位置需要 Codex 重新检查。
            let tasks = app.state::<Shared>();
            let mut monitor = tasks.lock().unwrap();
            monitor.review_id += 1;
            monitor.trust = Trust::Missing;
            let options = &mut cfg.prefs.task_monitor.codex;
            if !install || previous == Trust::Missing {
                options.enabled = false;
                options.auto_enable = install;
            }
            Ok(())
        })?;
    }
    task_extension(app)
}

pub fn open(app: &AppHandle) -> Result<Inbox, String> {
    if app.state::<Shared>().lock().unwrap().trust != Trust::Trusted {
        return Err("请先在 Codex 中信任 TokenMeter 的 Hooks".into());
    }
    let (home, exe) = paths()?;
    if !install::installed(&home, &exe)? {
        return Err("请先安装 Codex 任务监控扩展".into());
    }
    Inbox::new(&inbox::name(&exe)).map_err(|_| "无法启动任务监控，请关闭后重新开启".into())
}

#[tauri::command]
pub fn task_snapshot(
    store: State<settings::Shared>,
    tasks: State<Shared>,
) -> Result<Vec<Task>, String> {
    let cfg = store.config.lock().unwrap();
    let monitor = tasks.lock().unwrap();
    if cfg.prefs.task_monitor.codex.enabled && monitor.inbox.is_none() {
        return Err("无法启动任务监控，请关闭后重新开启".into());
    }
    Ok(monitor.rows.clone())
}

pub fn start(app: &AppHandle) {
    let store = app.state::<settings::Shared>();
    let cfg = store.config.lock().unwrap();
    let options = &cfg.prefs.task_monitor.codex;
    if options.enabled || options.auto_enable {
        let _ = task_extension(app.clone());
    }
}

fn watch(app: &AppHandle, home: PathBuf, exe: PathBuf, status: Trust) -> Trust {
    let tasks = app.state::<Shared>();
    let mut monitor = tasks.lock().unwrap();
    // 只接受最近一次安装或刷新对应的检查结果，移除后不能被旧进程重新开启。
    monitor.review_id += 1;
    let id = monitor.review_id;
    if status != Trust::Checking {
        monitor.trust = status;
        drop(monitor);
        configure(app, None);
        return status;
    }
    if monitor.trust != Trust::Trusted {
        monitor.trust = Trust::Checking;
    }
    let app = app.clone();
    thread::spawn(move || watch_trust(app, home, exe, id));
    monitor.trust
}

fn timestamps(home: &Path) -> [Option<SystemTime>; 2] {
    ["config.toml", "hooks.json"].map(|name| home.join(name).metadata().ok()?.modified().ok())
}

fn watch_trust(app: AppHandle, home: PathBuf, exe: PathBuf, id: u64) {
    let tasks = app.state::<Shared>();
    let mut last = None;
    let mut retry = None;
    while tasks.lock().unwrap().review_id == id {
        // 用户可能在面板收起后才授权。平时只看文件时间，避免频繁启动 Codex。
        let stamp = timestamps(&home);
        if last != Some(stamp) || retry.is_some_and(|at| Instant::now() >= at) {
            let status = review::check(&home, &exe);
            if stamp == timestamps(&home) {
                if !publish_trust(&app, id, status)
                    || matches!(status, Trust::Missing | Trust::Repair)
                {
                    return;
                }
                last = Some(stamp);
                retry = matches!(status, Trust::Unavailable | Trust::Pending)
                    .then(|| Instant::now() + Duration::from_secs(60));
            }
        }
        thread::sleep(Duration::from_secs(2));
    }
}

impl Options {
    fn activate(&mut self, trust: Trust) {
        if self.auto_enable && trust == Trust::Trusted {
            self.enabled = true;
            self.auto_enable = false;
        }
    }
}

fn publish_trust(app: &AppHandle, id: u64, status: Trust) -> bool {
    let store = app.state::<settings::Shared>();
    let tasks = app.state::<Shared>();
    let cfg = store.config.lock().unwrap();
    let options = &cfg.prefs.task_monitor.codex;
    let mut monitor = tasks.lock().unwrap();
    if monitor.review_id != id {
        return false;
    }
    monitor.trust = status;
    let active = monitor.inbox.is_some();
    drop(monitor);
    let trusted = status == Trust::Trusted;
    let activate = trusted && options.auto_enable;
    // 恢复之前已开启的监控；暂时无法确认信任时停止接收，保留用户选择。
    if !trusted && active {
        configure(app, None);
    } else if trusted && options.enabled && !active {
        if let Ok(inbox) = open(app) {
            configure(app, Some(inbox));
        }
    }
    drop(cfg);
    if activate {
        let result = store.update(app, |cfg| {
            let monitor = tasks.lock().unwrap();
            if monitor.review_id != id {
                return Err("已取消".into());
            }
            cfg.prefs.task_monitor.codex.activate(monitor.trust);
            Ok(())
        });
        if let Err(e) = result {
            if tasks.lock().unwrap().review_id == id {
                let _ = app.emit_to("main", "task_error", e);
            }
        }
    }
    if tasks.lock().unwrap().review_id != id {
        return false;
    }
    let _ = app.emit_to("main", "task_trust", status);
    true
}

pub fn configure(app: &AppHandle, inbox: Option<Inbox>) {
    let tasks = app.state::<Shared>();
    let mut monitor = tasks.lock().unwrap();
    monitor.inbox = inbox;
    monitor.rows.clear();
    let _ = app.emit_to("main", "task_snapshot", &monitor.rows);
    if monitor.inbox.is_some() && !monitor.running {
        monitor.running = true;
        let app = app.clone();
        thread::spawn(move || run(app));
    }
}

fn message(p: &settings::Prefs, state: Status, time: &str) -> Option<&'static str> {
    let options = &p.task_monitor.codex;
    if !options.enabled || crate::monitor::silent(p, time) {
        return None;
    }
    let text = match state {
        Status::Approval if options.approval => [
            "已请求审批，请回到 Codex 查看。",
            "Approval requested. Check Codex.",
            "已請求核准，請回到 Codex 查看。",
            "承認リクエストを Codex で確認してください。",
            "Codex에서 승인 요청을 확인하세요.",
        ],
        Status::Completed if options.completion => [
            "本轮任务已完成。",
            "Turn completed.",
            "本輪任務已完成。",
            "タスクが完了しました。",
            "작업이 완료되었습니다.",
        ],
        _ => return None,
    };
    Some(
        text[match p.language.as_str() {
            "en" => 1,
            "zh-tw" => 2,
            "ja" => 3,
            "ko" => 4,
            _ => 0,
        }],
    )
}

fn run(app: AppHandle) {
    let tasks = app.state::<Shared>();
    let store = app.state::<settings::Shared>();
    loop {
        let alerts = {
            let mut monitor = tasks.lock().unwrap();
            if monitor.inbox.is_none() {
                monitor.running = false;
                return;
            }
            let pending = monitor.poll(Local::now().timestamp());
            if pending.is_some() {
                let _ = app.emit_to("main", "task_snapshot", &monitor.rows);
            }
            pending.unwrap_or_default()
        };
        for (state, name) in alerts {
            let time = Local::now().format("%H:%M").to_string();
            let Some(body) = message(&store.config.lock().unwrap().prefs, state, &time) else {
                continue;
            };
            let title = if name.is_empty() {
                "Codex".to_string()
            } else {
                format!("Codex · {name}")
            };
            let _ = app
                .notification()
                .builder()
                .title(title)
                .body(body)
                .extra("task_monitor", true)
                .show();
        }
        thread::sleep(Duration::from_millis(500));
    }
}

#[cfg(test)]
mod tests;
