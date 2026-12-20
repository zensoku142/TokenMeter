//! 仅处理用户专门启用的手动命令审批。无法完整核对请求时，原样交还 Codex。
use super::{activity, inbox, paths, reply, Event, Kind, Shared, Status, Trust};
use crate::settings;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    path::Path,
    time::{Duration, Instant},
};
use tauri::{AppHandle, Manager, State};

#[derive(Deserialize)]
struct Input {
    tool_name: String,
    tool_input: Shell,
    permission_mode: Option<String>,
    cwd: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Shell {
    command: String,
    description: Option<String>,
}

#[derive(Serialize, Deserialize)]
pub struct Details {
    pub id: String,
    task: String,
    command: String,
    directory: String,
    reason: String,
    #[serde(default)]
    expires: i64,
}

fn displayable(value: &str) -> bool {
    let lower = value.to_ascii_lowercase();
    let sensitive = [
        "password",
        "passwd",
        "secret",
        "api_key",
        "api-key",
        "apikey",
        "token=",
        "--token",
        "_token",
        "-token ",
        "authorization",
        "bearer ",
        "cookie",
        "sk-",
        "://",
        "private key",
        "-encodedcommand",
        "credential",
        "--auth",
        "--key",
        "accesskey",
        "ghp_",
        "github_pat_",
        "get-content env:",
        "printenv",
        "get-childitem env:",
        "login ",
        "config.toml",
        "auth.json",
    ];
    !value.chars().any(|c| c.is_control() || matches!(c, '\u{200b}'..='\u{200f}'|'\u{2028}'..='\u{202e}'|'\u{2060}'..='\u{2069}'|'\u{feff}'))
        && !sensitive.iter().any(|s| lower.contains(s))
}

fn details(input: &[u8], event: &Event, home: &Path) -> Option<Details> {
    let source = event.source.as_ref()?;
    let value: Input = serde_json::from_slice(input).ok()?;
    let Shell {
        command,
        description,
    } = value.tool_input;
    let reason = description.unwrap_or_default();
    // 不向常驻细环传原始数据。只允许完整、单行的 shell 请求进入临时审批卡。
    if value.tool_name != "Bash"
        || !matches!(
            value.permission_mode.as_deref(),
            Some("default" | "acceptEdits")
        )
        || command.trim().is_empty()
        || command.len() > 600
        || reason.len() > 500
        || value.cwd.len() > 500
        || !Path::new(&value.cwd).is_absolute()
        || ![&command, &reason, &value.cwd]
            .iter()
            .all(|s| displayable(s))
    {
        return None;
    }
    let mut current = activity::Activity::default();
    current.refresh(home, &source.relative, &source.thread, &source.turn);
    if current.reviewer.as_deref() != Some("user") || current.ended.is_some() {
        return None;
    }
    Some(Details {
        id: String::new(),
        task: format!("{:016x}", event.turn),
        command,
        directory: value.cwd,
        reason,
        expires: 0,
    })
}

fn output(choice: u8) -> Option<Value> {
    let decision = match choice {
        1 => json!({"behavior":"allow"}),
        2 => json!({"behavior":"deny","message":"Declined once in TokenMeter"}),
        _ => return None,
    };
    Some(json!({"hookSpecificOutput":{"hookEventName":"PermissionRequest","decision":decision}}))
}

pub(super) fn send(input: &[u8], mut event: Event, exe: &Path, interactive: bool) -> Option<Value> {
    let name = inbox::name(exe);
    if interactive && event.kind == Kind::PermissionRequest {
        if let Some(mut info) = paths()
            .ok()
            .and_then(|(home, _)| details(input, &event, &home))
        {
            if let Ok(pipe) = reply::Pending::new() {
                info.id = pipe.id().to_owned();
                info.expires = chrono::Utc::now().timestamp() + 27;
                event.request = Some(info.id.clone());
                inbox::send(&name, &event).ok()?;
                let bytes = serde_json::to_vec(&info).ok()?;
                // 比安装的 35 秒 Hook 超时更早结束，其他所有路径都返回空对象。
                return output(pipe.wait(&bytes, Duration::from_secs(30)).ok()?);
            }
        }
    }
    let _ = inbox::send(&name, &event);
    None
}

pub(super) struct Request {
    id: String,
    peer: reply::Peer,
    since: Instant,
    pub(super) details: Option<Details>,
}
impl Request {
    pub(super) fn connect(id: &str) -> Option<Self> {
        let peer = reply::Peer::connect(id).ok()?;
        Some(Self {
            id: id.to_owned(),
            peer,
            since: Instant::now(),
            details: None,
        })
    }

    pub(super) fn live(&mut self, task: &str) -> bool {
        if self.since.elapsed() >= Duration::from_secs(27)
            || self
                .details
                .as_ref()
                .is_some_and(|d| d.expires <= chrono::Utc::now().timestamp())
        {
            return false;
        }
        match self.peer.request() {
            Ok(Some(bytes)) if self.details.is_none() => {
                self.details = serde_json::from_slice::<Details>(&bytes)
                    .ok()
                    .filter(|d| d.id == self.id && d.task == task);
                self.details.is_some()
            }
            Ok(None) => true,
            _ => false,
        }
    }
}

#[tauri::command]
pub fn task_approvals(tasks: State<Shared>, id: String) -> Option<Value> {
    let mut m = tasks.lock().unwrap();
    if !m.top || m.trust != Trust::Trusted {
        return None;
    }
    for (task, r) in &mut m.requests {
        if r.id == id && r.live(task) {
            return r.details.as_ref().map(|detail| json!(detail));
        }
    }
    None
}

#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Choice {
    Allow,
    Deny,
    Handoff,
}

fn respond(m: &mut super::Monitor, id: &str, choice: Choice) -> bool {
    let Some(task) = m
        .rows
        .iter()
        .find(|row| row.request.as_deref() == Some(id) && row.state == Status::Approval)
        .map(|row| row.id.clone())
    else {
        return false;
    };
    if m.requests.get(&task).is_none_or(|r| r.id != id) {
        return false;
    }
    let Some(mut r) = m.requests.remove(&task) else {
        return false;
    };
    let byte = match choice {
        Choice::Allow => 1,
        Choice::Deny => 2,
        Choice::Handoff => 3,
    };
    let sent = r.details.is_some() && r.live(&task) && r.peer.send(byte).is_ok();
    if let Some(row) = m.rows.iter_mut().find(|row| row.id == task) {
        row.request = None;
        if sent && byte != 3 {
            row.state = Status::Running;
            row.updated = chrono::Utc::now().timestamp();
        }
    }
    sent
}

#[tauri::command]
pub fn decide_task(
    app: AppHandle,
    store: State<settings::Shared>,
    tasks: State<Shared>,
    id: String,
    choice: Choice,
) -> Result<(), String> {
    let expired = "审批请求已失效，请回到 Codex 查看";
    if !matches!(choice, Choice::Handoff)
        && !app
            .get_webview_window("task-dock")
            .is_some_and(|w| w.is_visible().unwrap_or(false))
    {
        return Err(expired.into());
    }
    let cfg = store.config.lock().unwrap();
    let mut m = tasks.lock().unwrap();
    if !m.top || !m.interactive || m.trust != Trust::Trusted || !super::interactive_now(&cfg.prefs)
    {
        return Err(expired.into());
    }
    let sent = respond(&mut m, &id, choice);
    m.emit(&app);
    if sent {
        Ok(())
    } else {
        Err(expired.into())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    #[test]
    fn only_linked_manual_shell_requests_can_offer_a_decision() {
        let home = tempfile::tempdir().unwrap();
        let path=home.path().join("sessions/2026/12/20/rollout-2026-12-20T01-02-03-019681d9-e00f-7145-9a05-e018f7f4a000.jsonl");
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        let context = |turn: &str, reviewer: &str| {
            fs::write(&path,format!("{}\n",json!({"type":"turn_context","payload":{"turn_id":turn,"approvals_reviewer":reviewer}}))).unwrap();
        };
        let input = json!({"session_id":"example","turn_id":"a","cwd":"C:\\Example\\Project",
            "transcript_path":path,"hook_event_name":"PermissionRequest","permission_mode":"default",
            "tool_name":"Bash","tool_input":{"command":"cargo test","description":"Run the tests"}});
        let request = |data: &Value| {
            let bytes = serde_json::to_vec(data).unwrap();
            let event = super::super::parse(&bytes).unwrap();
            assert!(!serde_json::to_string(&event)
                .unwrap()
                .contains("cargo test"));
            details(&bytes, &event, home.path())
        };
        assert!(request(&input).is_none());
        context("a", "auto_review");
        assert!(request(&input).is_none());
        context("b", "user");
        assert!(request(&input).is_none());
        context("a", "user");
        assert_eq!(request(&input).unwrap().command, "cargo test");
        for command in [
            "",
            "a\nb",
            "b\u{202e}a",
            "--password=private",
            "curl https://example.invalid",
        ] {
            let mut data = input.clone();
            data["tool_input"]["command"] = json!(command);
            assert!(request(&data).is_none());
        }
        let mut other = input.clone();
        other["tool_input"]["extra_scope"] = json!("unknown");
        assert!(request(&other).is_none());
        let mut event = super::super::parse(&serde_json::to_vec(&input).unwrap()).unwrap();
        event.request = Some("local-id".into());
        let mut m = super::super::Monitor::default();
        m.record(event, 123);
        let serialized = serde_json::to_string(&m.rows).unwrap();
        for value in [
            "cargo test",
            "019681d9",
            "Example",
            "local-id",
            "Run the tests",
        ] {
            assert!(!serialized.contains(value));
        }
    }

    #[test]
    fn no_implicit_or_persistent_permission() {
        for code in [0, 3, 4, 255] {
            assert_eq!(output(code), None);
        }
        let allow = output(1).unwrap();
        assert_eq!(
            allow["hookSpecificOutput"]["decision"],
            json!({"behavior":"allow"})
        );
        assert_eq!(
            output(2).unwrap()["hookSpecificOutput"]["decision"]["behavior"],
            "deny"
        );
    }

    #[test]
    fn decisions_bind_to_one_live_request_and_repeated_approvals_are_visible() {
        let mut m = super::super::Monitor {
            interactive: true,
            top: true,
            trust: Trust::Trusted,
            ..Default::default()
        };
        let now = chrono::Utc::now().timestamp();
        for (choice, expected) in [(Choice::Handoff, 3), (Choice::Deny, 2), (Choice::Allow, 1)] {
            let server = reply::Pending::new().unwrap();
            let id = server.id().to_string();
            let data = json!({"id":id,"task":"0000000000000002","command":"example","directory":"D:/example","reason":"","expires":now+25});
            let waiter = std::thread::spawn(move || {
                server.wait(data.to_string().as_bytes(), Duration::from_secs(4))
            });
            m.record(
                Event {
                    kind: Kind::PermissionRequest,
                    session: 1,
                    turn: 2,
                    project: "demo".into(),
                    request: Some(id.clone()),
                    model: String::new(),
                    tool: "shell".into(),
                    source: None,
                },
                now,
            );
            let start = Instant::now();
            loop {
                if let Some(visible) = m.poll(now) {
                    assert_eq!(visible.len(), 1);
                    break;
                }
                assert!(start.elapsed() < Duration::from_secs(3));
                std::thread::sleep(Duration::from_millis(10));
            }
            assert!(m.poll(now).is_none());
            assert!(!respond(&mut m, "unrelated", Choice::Allow));
            assert!(respond(&mut m, &id, choice));
            assert_eq!(waiter.join().unwrap().unwrap(), expected);
            assert!(!respond(&mut m, &id, Choice::Allow));
        }
    }
}
