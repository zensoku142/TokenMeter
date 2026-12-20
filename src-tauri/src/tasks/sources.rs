//! 非 Codex 平台只读上报。共享同一份会话列表，不能复用 Codex 的授权或决定通道。
use super::{activity, agents, dsh, inbox, tag, Inbox, Monitor, Preferences, Shared, Status, Task};
use crate::settings;
use chrono::Local;
use serde::{Deserialize, Serialize};
use std::{
    io::{Read, Write},
    path::{Path, PathBuf},
    thread,
    time::{Duration, Instant},
};
use tauri::{AppHandle, Manager, State};

const DSH: (&str, &str) = ("dsh", "DeepSeek Harness");

#[derive(Default, Clone, Serialize, Deserialize)]
pub(super) struct LocalTask {
    pub session: String,
    pub turn: String,
    pub title: String,
    pub project: String,
    pub model: String,
    pub state: Status,
    pub started: i64,
    pub updated: i64,
    pub total: Option<u64>,
    pub turn_total: Option<u64>,
    pub tool: String,
}

#[derive(Default)]
pub(super) struct Worker {
    inbox: Option<Inbox>,
    running: bool,
    generation: u64,
}

#[derive(Serialize)]
pub struct Platform {
    id: &'static str,
    name: &'static str,
    local: bool,
}

#[tauri::command]
pub fn task_platforms() -> Vec<Platform> {
    std::iter::once(DSH)
        .chain(agents::PLATFORMS.iter().copied())
        .map(|(id, name)| Platform {
            id,
            name,
            local: id == DSH.0,
        })
        .collect()
}

pub(super) fn label(id: &str) -> Option<&'static str> {
    std::iter::once(&DSH)
        .chain(agents::PLATFORMS)
        .find(|entry| entry.0 == id)
        .map(|entry| entry.1)
}

fn exe() -> Result<PathBuf, String> {
    std::env::current_exe().map_err(|_| "无法定位程序".into())
}

#[tauri::command]
pub fn agent_installed(provider: String) -> Result<bool, String> {
    agents::installed(&provider, &exe()?)
}

#[tauri::command]
pub fn change_agent(
    app: AppHandle,
    store: State<settings::Shared>,
    provider: String,
    install: bool,
) -> Result<bool, String> {
    agents::change(&provider, &exe()?, install)?;
    if !install {
        store.update(&app, |cfg| {
            if let Some(opts) = cfg.prefs.task_monitor.sources.get_mut(&provider) {
                opts.enabled = false
            }
            Ok(())
        })?;
    }
    Ok(install)
}

#[tauri::command]
pub fn open_dsh() -> Result<(), String> {
    // 官方桌面端只承诺唤起应用，不把本地会话标识拼进未经支持的深链。
    std::process::Command::new("explorer.exe")
        .arg("dsh://open")
        .spawn()
        .map(|_| ())
        .map_err(|_| "无法打开 DeepSeek Harness".into())
}

pub(crate) fn dsh_home() -> Option<PathBuf> {
    std::env::var_os("DSH_HOME")
        .filter(|s| !s.is_empty())
        .map(PathBuf::from)
        .or_else(|| dirs::home_dir().map(|p| p.join(".dsh")))
        .filter(|path| path.is_absolute())
}

fn channel(path: &Path) -> String {
    format!("{}.agents", inbox::name(path))
}

pub fn hook(provider: &str) {
    if provider == DSH.0 || label(provider).is_none() {
        return;
    }
    let mut input = std::io::stdin().lock();
    let mut buf = Vec::new();
    if super::AVAILABLE
        && input
            .by_ref()
            .take(8 * 1024 * 1024)
            .read_to_end(&mut buf)
            .is_ok()
    {
        if let (Ok(path), Some(mut item)) = (
            exe(),
            agents::parse(provider, &buf, Local::now().timestamp()),
        ) {
            // 原始会话标识留在 Hook 进程里，避免被当成程序参数或文件路径。
            item.session = format!("{:016x}", tag(&item.session));
            if !item.turn.is_empty() {
                item.turn = format!("{:016x}", tag(&item.turn))
            }
            let _ = inbox::send(&channel(&path), &(provider, item));
        }
    }
    let _ = std::io::copy(&mut input, &mut std::io::sink());
    let _ = std::io::stdout().write_all(agents::response(provider).as_bytes());
}

fn enabled(p: &Preferences, id: &str) -> bool {
    p.sources.get(id).is_some_and(|opt| opt.enabled)
}

fn hooks_enabled(p: &Preferences) -> bool {
    agents::PLATFORMS.iter().any(|(id, _)| enabled(p, id))
}

pub fn prepare(
    app: &AppHandle,
    p: &Preferences,
    previous: Option<&Preferences>,
) -> Result<Option<Inbox>, String> {
    if let Some(previous) = previous {
        for (id, option) in &p.sources {
            if option.enabled
                && id != DSH.0
                && !enabled(previous, id)
                && !agents::installed(id, &exe()?)?
            {
                return Err("请先安装该平台的任务扩展".into());
            }
        }
    }
    if hooks_enabled(p)
        && app
            .state::<Shared>()
            .lock()
            .unwrap()
            .external
            .inbox
            .is_none()
    {
        return Inbox::new(&channel(&exe()?))
            .map(Some)
            .map_err(|_| "无法启动任务监控，请关闭后重新开启".into());
    }
    Ok(None)
}

pub fn configure(app: &AppHandle, p: &Preferences, inbox: Option<Inbox>) {
    let tasks = app.state::<Shared>();
    let mut m = tasks.lock().unwrap();
    if !hooks_enabled(p) {
        m.external.inbox = None
    } else if inbox.is_some() {
        m.external.inbox = inbox
    }
    m.external.generation += 1;
    m.rows
        .retain(|r| r.provider == "codex" || enabled(p, &r.provider));
    m.emit(app);
    if !m.external.running && (enabled(p, DSH.0) || m.external.inbox.is_some()) {
        m.external.running = true;
        let handle = app.clone();
        thread::spawn(move || run(handle));
    }
}

fn record(m: &mut Monitor, platform: &str, item: LocalTask) -> Option<(bool, String)> {
    let name = label(platform)?;
    if item.session.is_empty() || item.updated <= 0 {
        return None;
    }
    let session = tag((platform, &item.session));
    let key = format!("{session:016x}");
    // 许多平台只提供会话 ID，无轮次号时以提交事件为边界，新轮不继承旧工具和用量。
    let old = m
        .rows
        .iter()
        .position(|r| r.provider == platform && r.session == session);
    let previous = old.map(|i| &m.rows[i]);
    if previous.is_some_and(|r| r.updated > item.updated) {
        return None;
    }
    let previous_state = previous.map(|row| row.state);
    // 独立命名空间防止第三方事件与 Codex 的交互审批 ID 相交。
    let session_id = format!("{platform}-{key}");
    let id = if item.turn.is_empty() {
        session_id.clone()
    } else {
        format!("{session_id}-{:016x}", tag(&item.turn))
    };
    let fresh = item.started > 0
        && previous.is_none_or(|r| {
            r.started != item.started || r.id != id || (!r.state.active() && item.state.active())
        });
    if previous.is_some_and(|row| !row.state.active() && row.state != Status::Stale)
        && !fresh
        && item.state.active()
    {
        return None;
    }
    // 有的开始事件不含轮次。允许后续事件补上 ID，但拒收上一轮迟到的停止事件。
    if !fresh && !item.turn.is_empty() && previous.is_some_and(|r| r.id != id && r.id != session_id)
    {
        return None;
    }
    let mut row = if let Some(i) = old {
        m.rows.remove(i)
    } else {
        Task {
            provider: platform.to_string(),
            platform: name.to_string(),
            id: id.clone(),
            session,
            session_key: key,
            state: item.state,
            started: 0,
            updated: item.updated,
            project: String::new(),
            operation: String::new(),
            activity: Default::default(),
            can_open: false,
            source: None,
            request: None,
        }
    };
    if fresh {
        row.started = item.started;
        row.activity.turn_total = None;
        row.operation.clear();
    }
    if fresh || !item.turn.is_empty() {
        row.id = id;
    }
    row.state = item.state;
    row.updated = item.updated;
    if !item.title.is_empty() {
        row.activity.title = activity::clean(&item.title, 80)
    }
    if !item.model.is_empty() {
        row.activity.model = activity::clean(&item.model, 64)
    }
    if !item.project.is_empty() {
        row.project = super::project(&item.project)
    }
    if !item.tool.is_empty() {
        row.operation = activity::clean(&item.tool, 16)
    }
    if item.total.is_some() {
        row.activity.total = item.total
    }
    if item.turn_total.is_some() {
        row.activity.turn_total = item.turn_total
    }
    let alert = (fresh || previous_state != Some(item.state))
        && matches!(item.state, Status::Approval | Status::Completed);
    let id = row.id.clone();
    m.rows.push(row);
    Some((alert, id))
}

fn run(app: AppHandle) {
    let tasks = app.state::<Shared>();
    let store = app.state::<settings::Shared>();
    let mut scanner = dsh::Scanner::default();
    let mut next = Instant::now();
    let mut generation = 0;
    loop {
        let (prefs, current) = {
            let config = store.config.lock().unwrap();
            let prefs = &config.prefs.task_monitor;
            let mut m = tasks.lock().unwrap();
            if !enabled(prefs, DSH.0) && m.external.inbox.is_none() {
                m.external.running = false;
                return;
            }
            (prefs.clone(), m.external.generation)
        };
        let baseline = current != generation;
        if baseline {
            generation = current;
            scanner = dsh::Scanner::default();
            next = Instant::now();
        }
        // 目录扫描不持配置锁或任务锁，避免影响实时 Codex 审批。
        let mut batch = Vec::new();
        if enabled(&prefs, DSH.0) && Instant::now() >= next {
            if let Some(home) = dsh_home() {
                for task in scanner.scan(&home) {
                    batch.push((DSH.0.to_owned(), task, !baseline));
                }
            }
            next = Instant::now() + Duration::from_secs(3);
        }
        let mut notices = Vec::new();
        let (top, alerts) = {
            let mut m = tasks.lock().unwrap();
            if generation != m.external.generation {
                continue;
            }
            for _ in 0..64 {
                let Some((provider, item)) = m
                    .external
                    .inbox
                    .as_ref()
                    .and_then(Inbox::read::<(String, LocalTask)>)
                else {
                    break;
                };
                if provider != DSH.0 && enabled(&prefs, &provider) {
                    batch.push((provider, item, true));
                }
            }
            let now = Local::now().timestamp();
            let mut changed = m.expire(now);
            for (provider, mut item, notify) in batch {
                if item.updated > now + 60 {
                    continue;
                }
                if item.state.active() && now - item.updated >= 1800 {
                    item.state = Status::Stale
                }
                let recent = now - item.updated < 60;
                let state = item.state;
                if let Some((new, id)) = record(&mut m, &provider, item) {
                    changed = true;
                    if new && notify && recent {
                        notices.push((id, state))
                    }
                }
            }
            if changed {
                m.rows
                    .sort_by_key(|row| (row.state, std::cmp::Reverse(row.updated)));
                m.rows.truncate(50);
                m.emit(&app);
            }
            let alerts = m
                .rows
                .iter()
                .filter(|r| {
                    notices
                        .iter()
                        .any(|(id, state)| *id == r.id && *state == r.state)
                })
                .map(|r| (r.provider.clone(), r.state, r.project.clone(), r.id.clone()))
                .collect::<Vec<_>>();
            (m.top, alerts)
        };
        for (provider, state, project, id) in alerts {
            super::notify(&app, top, &provider, state, &project, &id);
        }
        thread::sleep(Duration::from_millis(500));
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn sample(turn: &str, state: Status, at: i64) -> LocalTask {
        LocalTask {
            session: "private-session".into(),
            turn: turn.into(),
            project: "project".into(),
            updated: at,
            state,
            ..Default::default()
        }
    }

    #[test]
    fn sources_and_turns_are_isolated() {
        use Status::*;
        let mut m = Monitor::default();
        let mut start = sample("", Running, 10);
        start.started = 10;
        assert!(!record(&mut m, "claude", start.clone()).unwrap().0);
        assert!(
            record(&mut m, "claude", sample("a", Approval, 11))
                .unwrap()
                .0
        );
        assert!(
            !record(&mut m, "claude", sample("a", Approval, 12))
                .unwrap()
                .0
        );
        assert!(
            record(&mut m, "claude", sample("a", Completed, 13))
                .unwrap()
                .0
        );
        assert!(record(&mut m, "claude", sample("a", Running, 13)).is_none());
        let next = LocalTask {
            started: 13,
            ..sample("b", Running, 13)
        };
        assert!(!record(&mut m, "claude", next).unwrap().0);
        assert!(record(&mut m, "claude", sample("a", Completed, 14)).is_none());
        assert!(record(&mut m, "dsh", sample("b", Approval, 14)).unwrap().0);
        assert!(record(&mut m, "codex", start).is_none());
        assert_eq!(m.rows.len(), 2);
        assert_eq!(m.rows[0].state, Running);
        assert_ne!(m.rows[0].id, m.rows[1].id);
        assert!(m.rows.iter().all(|r| r.request.is_none() && !r.can_open));
        assert!(!serde_json::to_string(&m.rows)
            .unwrap()
            .contains("private-session"));
    }

    #[test]
    #[ignore = "需要已构建的 TokenMeter.exe，使用隔离的本机信箱"]
    fn packaged_agent_hook_roundtrip() {
        use std::process::{Command, Stdio};
        let dir = tempfile::tempdir().unwrap();
        let exe = dir.path().join("TokenMeter.exe");
        std::fs::copy(std::env::var_os("TOKENMETER_TEST_EXE").unwrap(), &exe).unwrap();
        let inbox = Inbox::new(&channel(&exe)).unwrap();
        for &(provider, _) in agents::PLATFORMS {
            let kind = match provider {
                "cursor" => "beforeSubmitPrompt",
                "antigravity" => "PreInvocation",
                "gemini" => "BeforeAgent",
                "kimi" => "TurnStarted",
                _ => "UserPromptSubmit",
            };
            let input = json!({"session_id":"private","conversation_id":"private","invocationNum":0,
                "hook_event_name":kind,"cwd":"C:/private/示例项目","prompt":"private"});
            let mut process = match provider {
                "qoder" | "qoder-cn" | "zcode" | "antigravity" => {
                    let mut process = Command::new(&exe);
                    process.args(["--agent-task-hook", provider]);
                    process
                }
                _ => {
                    // 真实启动注册的 PowerShell 命令，确保宿主不会吞掉 stdin 或破坏中文。
                    let cmd = agents::command(provider, &exe).unwrap();
                    let mut process = Command::new("powershell.exe");
                    process.args(["-NoProfile", "-NonInteractive", "-Command", &cmd]);
                    process
                }
            };
            let mut child = process
                .stdin(Stdio::piped())
                .stdout(Stdio::piped())
                .spawn()
                .unwrap();
            child
                .stdin
                .take()
                .unwrap()
                .write_all(input.to_string().as_bytes())
                .unwrap();
            let output = child.wait_with_output().unwrap();
            assert!(output.status.success());
            assert_eq!(
                String::from_utf8_lossy(&output.stdout).trim(),
                agents::response(provider)
            );
            if !super::super::AVAILABLE {
                assert!(inbox.read::<(String, LocalTask)>().is_none());
                continue;
            }
            let (id, item) = inbox
                .read::<(String, LocalTask)>()
                .unwrap_or_else(|| panic!("missing event from {provider}"));
            assert_eq!(id, provider);
            assert_eq!(item.project, "示例项目");
            assert_eq!(item.state, Status::Running);
            assert!(item.started > 0);
            assert!(!serde_json::to_string(&item).unwrap().contains("private"));
        }
    }
}
