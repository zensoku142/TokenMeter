//! 独立于额度连接的本机任务扩展。默认只读，只有显式安装交互钩子才可回应本次手动审批。
pub(crate) mod activity;
mod agents;
pub mod approval;
pub(crate) mod dsh;
mod inbox;
mod install;
mod reply;
mod review;
pub mod sources;
use sources::LocalTask;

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

// 暂停任务扩展，保留用户的开关和已安装的钩子。用量统计独立运行。
pub const AVAILABLE: bool = false;

#[tauri::command]
pub fn tasks_available() -> bool {
    AVAILABLE
}

#[derive(Default, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct Preferences {
    pub codex: Options,
    pub sources: std::collections::BTreeMap<String, Options>,
}

#[derive(Default, Clone, Serialize, Deserialize, PartialEq, Eq)]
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
    transcript_path: Option<String>,
    model: Option<String>,
    tool_name: Option<String>,
}

#[derive(Clone, Deserialize, Serialize)]
struct Source {
    relative: PathBuf,
    thread: String,
    turn: String,
}

#[derive(Serialize, Deserialize)]
struct Event {
    kind: Kind,
    session: u64,
    turn: u64,
    project: String,
    #[serde(default)]
    source: Option<Source>,
    #[serde(default)]
    model: String,
    #[serde(default)]
    tool: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    request: Option<String>,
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
    // 分支会话可能共享 session_id。只用校验过的文件名区分线程，完整路径不出 Hook。
    let source = hook
        .transcript_path
        .as_deref()
        .and_then(activity::relative_path)
        .filter(|_| hook.turn_id.len() <= 128)
        .map(|(relative, thread)| Source {
            relative,
            thread,
            turn: hook.turn_id.clone(),
        });
    let session = source
        .as_ref()
        .map(|s| &s.thread)
        .unwrap_or(&hook.session_id);
    Some(Event {
        kind: hook.hook_event_name,
        session: tag(session),
        turn: tag((session, &hook.turn_id)),
        project: project(&hook.cwd),
        source,
        model: hook
            .model
            .filter(|s| {
                s.len() <= 64
                    && s.chars()
                        .all(|c| c.is_ascii_alphanumeric() || "-._:".contains(c))
            })
            .unwrap_or_default(),
        tool: hook
            .tool_name
            .as_deref()
            .map(activity::tool)
            .unwrap_or_default()
            .into(),
        request: None,
    })
}

pub fn hook() {
    let interactive =
        std::env::args_os().nth(2).as_deref() == Some(std::ffi::OsStr::new("--interactive"));
    let mut decision = None;
    let mut bytes = Vec::new();
    let mut input = std::io::stdin().lock();
    if AVAILABLE
        && input
            .by_ref()
            .take(8 * 1024 * 1024)
            .read_to_end(&mut bytes)
            .is_ok()
    {
        if let (Some(event), Ok(exe)) = (parse(&bytes), std::env::current_exe()) {
            decision = approval::send(&bytes, event, &exe, interactive);
        }
    }
    // 超大工具输出也消费完管道。空对象不提供审批决策，不阻止 Codex 的正常交互。
    let _ = std::io::copy(&mut input, &mut std::io::sink());
    let _ = writeln!(
        std::io::stdout(),
        "{}",
        decision.unwrap_or_else(|| serde_json::json!({}))
    );
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
enum Status {
    Approval,
    Reviewing,
    Running,
    Completed,
    Failed,
    Interrupted,
    #[default]
    Stale,
}

impl Status {
    fn active(self) -> bool {
        matches!(self, Self::Running | Self::Approval | Self::Reviewing)
    }
}

#[derive(Clone, Serialize)]
pub struct Task {
    provider: String,
    platform: String,
    id: String,
    request: Option<String>,
    #[serde(skip)]
    session: u64,
    session_key: String,
    project: String,
    state: Status,
    started: i64,
    updated: i64,
    #[serde(skip)]
    source: Option<Source>,
    #[serde(flatten)]
    activity: activity::Activity,
    can_open: bool,
    operation: String,
}

impl Task {
    // Hook 比本地日志更早到达。只有同一轮的明确结束记录能纠正状态或补齐漏掉的结束事件。
    fn refresh_activity(&mut self, home: &Path, now: i64) -> bool {
        let Some(src) = &self.source else {
            return false;
        };
        let updated = self
            .activity
            .refresh(home, &src.relative, &src.thread, &src.turn);
        let old = self.state;
        match self.activity.ended {
            Some("failed") => self.state = Status::Failed,
            Some("aborted") => self.state = Status::Interrupted,
            Some("completed") if old.active() => self.state = Status::Completed,
            _ if old == Status::Approval
                && self.activity.reviewer.as_deref() == Some("auto_review") =>
            {
                self.state = Status::Reviewing;
            }
            _ => {}
        }
        if old != self.state || (old.active() && updated) {
            self.updated = now;
        }
        old != self.state || updated
    }
}

#[derive(Default)]
pub struct Monitor {
    inbox: Option<Inbox>,
    running: bool,
    rows: Vec<Task>,
    trust: Trust,
    review_id: u64,
    top: bool,
    last_read: Option<Instant>,
    interactive: bool,
    requests: std::collections::HashMap<String, approval::Request>,
    external: sources::Worker,
}
pub type Shared = Mutex<Monitor>;

impl Monitor {
    fn record(&mut self, event: Event, now: i64) -> Option<Status> {
        let id = format!("{:016x}", event.turn);
        if event.kind == Kind::PermissionRequest
            && self.interactive
            && self.top
            && self.trust == Trust::Trusted
            && !self.requests.contains_key(&id)
        {
            if let Some(live) = event
                .request
                .as_deref()
                .and_then(approval::Request::connect)
            {
                self.requests.insert(id.clone(), live);
            }
        }
        let state = match event.kind {
            Kind::UserPromptSubmit | Kind::PostToolUse => Status::Running,
            Kind::PermissionRequest => Status::Approval,
            Kind::Stop => Status::Completed,
        };
        if let Some(row) = self.rows.iter_mut().find(|r| r.id == id) {
            // 同一轮只结算一次。工具返回后清除请求提示，避免把耗时长的工具当作审批。
            if (!row.state.active() && row.state != Status::Stale)
                || event.kind == Kind::UserPromptSubmit
            {
                return None;
            }
            // 同一轮可并行执行其他工具，它们的结束不能代替当前还活着的审批回执。
            if self.requests.contains_key(&id) && event.kind == Kind::PostToolUse {
                return None;
            }
            if !event.tool.is_empty() {
                row.operation = event.tool;
            }
            if row.activity.model.is_empty() {
                row.activity.model = event.model;
            }
            if row.source.is_none() {
                row.source = event.source;
                row.can_open = row.source.is_some();
            }
            row.updated = now;
            if row.state == state && state != Status::Running {
                return None;
            }
            row.state = state;
        } else {
            if event.kind == Kind::UserPromptSubmit {
                for row in &mut self.rows {
                    if row.provider == "codex" && row.session == event.session && row.state.active()
                    {
                        row.state = Status::Stale;
                    }
                }
            }
            self.rows.push(Task {
                provider: "codex".into(),
                platform: "Codex".into(),
                id,
                request: None,
                session: event.session,
                session_key: format!("{:016x}", event.session),
                project: project(&event.project),
                state,
                can_open: event.source.is_some(),
                source: event.source,
                operation: event.tool,
                activity: activity::Activity::new(event.model),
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
            if row.state.active() && now - row.updated >= 1800 {
                row.state = Status::Stale;
                changed = true;
            }
        }
        changed
    }

    fn poll(&mut self, now: i64) -> Option<Vec<(Status, String, String)>> {
        let mut changed = self.expire(now);
        let mut pending = Vec::new();
        for _ in 0..64 {
            let Some(event) = self.inbox.as_ref().and_then(Inbox::read::<Event>) else {
                break;
            };
            let turn = event.turn;
            if let Some(state) = self.record(event, now) {
                changed = true;
                let id = format!("{turn:016x}");
                // 交互请求在命令详情到达后才提醒，不先弹一张随后才长出按钮的只读卡片。
                if state == Status::Completed
                    || (state == Status::Approval && !self.requests.contains_key(&id))
                {
                    pending.push((id, state));
                }
            }
        }
        if (changed
            || self
                .last_read
                .is_none_or(|t| t.elapsed() >= Duration::from_millis(1500)))
            && self
                .rows
                .iter()
                .any(|r| r.source.is_some() && (r.state.active() || now - r.updated <= 6))
        {
            self.last_read = Some(Instant::now());
            if let Ok((home, _)) = paths() {
                for row in &mut self.rows {
                    let active = row.state.active();
                    if !active && now - row.updated > 6 {
                        continue;
                    }
                    changed |= row.refresh_activity(&home, now);
                    if active && row.state == Status::Completed {
                        pending.push((row.id.clone(), row.state));
                    }
                }
            }
        }
        if !changed && self.requests.is_empty() {
            return None;
        }
        // 只向界面报告当前可回答的请求 ID。连接断开、轮次切换或离开顶部立即撤回。
        self.requests.retain(|key, channel| {
            let Some(row) = self.rows.iter_mut().find(|r| &r.id == key) else {
                return false;
            };
            let alive = self.top
                && self.interactive
                && self.trust == Trust::Trusted
                && row.state == Status::Approval
                && channel.live(key);
            let next = channel
                .details
                .as_ref()
                .filter(|_| alive)
                .map(|d| d.id.clone());
            if next != row.request {
                changed = true;
                if next.is_some() {
                    pending.push((row.id.clone(), Status::Approval));
                }
            }
            row.request = next;
            alive
        });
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
                .map(|row| (row.state, row.project.clone(), row.id.clone()))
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
pub fn task_interactive() -> Result<bool, String> {
    let (home, exe) = paths()?;
    Ok(install::inspect(&home, &exe)?.interactive)
}

#[tauri::command]
pub fn set_task_interactive(app: AppHandle, enabled: bool) -> Result<Trust, String> {
    let (home, exe) = paths()?;
    install::set_interactive(&home, &exe, enabled)?;
    // 声明修改后必须由用户在 Codex 重新审核，不能沿用旧的信任结果。
    let tasks = app.state::<Shared>();
    {
        let mut m = tasks.lock().unwrap();
        m.review_id += 1;
        m.trust = Trust::Checking;
    }
    configure(&app, None);
    task_extension(app)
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
    if cfg.prefs.task_monitor.codex.enabled
        && monitor.inbox.is_none()
        && !cfg.prefs.task_monitor.sources.values().any(|s| s.enabled)
    {
        return Err("无法启动任务监控，请关闭后重新开启".into());
    }
    Ok(monitor.active_rows().cloned().collect())
}

#[derive(Clone, Serialize)]
pub struct Badge {
    active: usize,
    approvals: usize,
}

impl Monitor {
    // 终态只在进程内用于抑制迟到或重复事件，不把旧会话标题发送给窗口。
    fn active_rows(&self) -> impl Iterator<Item = &Task> {
        self.rows.iter().filter(|r| r.state.active())
    }

    fn badge(&self) -> Badge {
        Badge {
            active: self.active_rows().count(),
            approvals: self
                .rows
                .iter()
                .filter(|r| r.state == Status::Approval)
                .count(),
        }
    }

    fn emit(&self, app: &AppHandle) {
        // 细环常驻窗口仅显示计数，详情和标题只传给受控的任务面板。
        let _ = app.emit_to("floating", "task-badge", self.badge());
        let live = self.active_rows().collect::<Vec<_>>();
        for label in ["main", "task-dock"] {
            let _ = app.emit_to(label, "task_snapshot", &live);
        }
    }
}

#[tauri::command]
pub fn task_rail(tasks: State<Shared>, top: bool) -> Badge {
    let mut monitor = tasks.lock().unwrap();
    monitor.top = top;
    monitor.badge()
}

#[tauri::command]
pub fn open_task_thread(tasks: State<Shared>, id: String) -> Result<(), String> {
    // 仅接受当前快照中的行号。深链目的地只从本机已记录的 UUID 构造。
    let thread = tasks
        .lock()
        .unwrap()
        .rows
        .iter()
        .find(|r| r.id == id)
        .and_then(|row| row.source.as_ref())
        .and_then(|s| uuid::Uuid::parse_str(&s.thread).ok())
        .ok_or("无法定位该会话")?;
    std::process::Command::new("explorer.exe")
        .arg(format!("codex://threads/{thread}"))
        .spawn()
        .map(|_| ())
        .map_err(|_| "无法打开 Codex 会话".into())
}

pub fn start(app: &AppHandle) {
    let store = app.state::<settings::Shared>();
    let cfg = store.config.lock().unwrap();
    let options = &cfg.prefs.task_monitor.codex;
    let prefs = &cfg.prefs.task_monitor;
    if prefs.sources.values().any(|o| o.enabled) {
        let inbox = sources::prepare(app, prefs, None).unwrap_or_else(|err| {
            let _ = app.emit_to("main", "task_error", err);
            None
        });
        sources::configure(app, prefs, inbox);
    }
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
    monitor.rows.retain(|r| r.provider != "codex");
    monitor.requests.clear();
    monitor.interactive = monitor.inbox.is_some() && task_interactive().unwrap_or(false);
    monitor.emit(app);
    if monitor.inbox.is_some() && !monitor.running {
        monitor.running = true;
        let app = app.clone();
        thread::spawn(move || run(app));
    }
}

fn message(p: &settings::Prefs, provider: &str, state: Status, time: &str) -> Option<&'static str> {
    let options = if provider == "codex" {
        &p.task_monitor.codex
    } else {
        p.task_monitor.sources.get(provider)?
    };
    if !options.enabled || crate::monitor::silent(p, time) {
        return None;
    }
    let text = match state {
        Status::Approval if options.approval && provider != "codex" => [
            "已请求审批，请在原客户端查看。",
            "Review the approval request in the original app.",
            "已請求核准，請在原用戶端查看。",
            "元のアプリで承認リクエストを確認してください。",
            "원래 앱에서 승인 요청을 확인하세요.",
        ],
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

fn notify(app: &AppHandle, top: bool, provider: &str, state: Status, project: &str, id: &str) {
    let time = Local::now().format("%H:%M").to_string();
    let store = app.state::<settings::Shared>();
    let Some(body) = message(&store.config.lock().unwrap().prefs, provider, state, &time) else {
        return;
    };
    let name = sources::label(provider).unwrap_or("Codex");
    if top
        && app
            .get_webview_window("floating")
            .is_some_and(|w| w.is_visible().unwrap_or(false))
        && app
            .emit_to("floating", "task-alert", (state, id, name))
            .is_ok()
    {
        return;
    }
    let title = if project.is_empty() {
        name.into()
    } else {
        format!("{name} · {project}")
    };
    let _ = app
        .notification()
        .builder()
        .title(title)
        .body(body)
        .extra("task_monitor", true)
        .show();
}

fn interactive_now(p: &settings::Prefs) -> bool {
    p.task_monitor.codex.enabled
        && p.task_monitor.codex.approval
        && !crate::monitor::silent(p, &Local::now().format("%H:%M").to_string())
}

fn run(app: AppHandle) {
    let tasks = app.state::<Shared>();
    let store = app.state::<settings::Shared>();
    loop {
        let allow_interactive = interactive_now(&store.config.lock().unwrap().prefs);
        let (alerts, top) = {
            let mut monitor = tasks.lock().unwrap();
            if monitor.inbox.is_none() {
                monitor.running = false;
                return;
            }
            let enabled = monitor.interactive;
            monitor.interactive &= allow_interactive;
            let pending = monitor.poll(Local::now().timestamp());
            monitor.interactive = enabled;
            if pending.is_some() {
                monitor.emit(&app);
            }
            (pending.unwrap_or_default(), monitor.top)
        };
        for (state, name, id) in alerts {
            notify(&app, top, "codex", state, &name, &id);
        }
        thread::sleep(Duration::from_millis(500));
    }
}

#[cfg(test)]
mod tests;
