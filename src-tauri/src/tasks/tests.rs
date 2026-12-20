use super::*;
use serde_json::json;

fn event(kind: Kind, session: u64, turn: u64) -> Event {
    Event {
        kind,
        session,
        turn,
        project: "项目".into(),
        source: None,
        request: None,
        model: String::new(),
        tool: String::new(),
    }
}

#[test]
fn auto_enable_only_after_trust_and_only_once_per_install() {
    let mut options = Options {
        auto_enable: true,
        approval: true,
        ..Default::default()
    };
    for state in [
        Trust::Repair,
        Trust::Checking,
        Trust::Pending,
        Trust::Disabled,
        Trust::Unavailable,
    ] {
        options.activate(state);
        assert!(options.auto_enable && !options.enabled);
    }
    let saved = serde_json::to_string(&options).unwrap();
    let mut resumed: Options = serde_json::from_str(&saved).unwrap();
    resumed.activate(Trust::Trusted);
    assert!(resumed.enabled && !resumed.auto_enable);
    assert!(resumed.approval && !resumed.completion);
    resumed.enabled = false;
    resumed.activate(Trust::Trusted);
    assert!(!resumed.enabled);
    let mut old: Options = serde_json::from_value(json!({"enabled":false})).unwrap();
    old.activate(Trust::Trusted);
    assert!(!old.enabled);
}

#[test]
fn only_send_task_metadata() {
    let mut data = json!({
        "session_id": "private-session", "turn_id": "private-turn",
        "cwd": r"C:\private-parent\项目", "hook_event_name": "PermissionRequest",
        "prompt": "private prompt", "tool_input":{"command": "private command"},
        "last_assistant_message":"private reply"
    });
    let read = |v: &serde_json::Value| parse(&serde_json::to_vec(v).unwrap());
    let result = read(&data).unwrap();
    assert_eq!(result.project, "项目");
    assert!(!serde_json::to_string(&result).unwrap().contains("private"));
    data["session_id"] = json!("another");
    assert_ne!(read(&data).unwrap().turn, result.turn);
    data["agent_id"] = json!("child");
    assert!(read(&data).is_none());
    data["agent_id"] = json!(null);
    data["hook_event_name"] = json!("PreToolUse");
    assert!(read(&data).is_none());
    assert!(parse(b"{}").is_none());
}

#[test]
fn codex_event_delivery_and_notification_lifecycle() {
    let path = format!(r"\\.\mailslot\TokenMeter.test.{}", uuid::Uuid::new_v4());
    let send = |kind| inbox::send(&path, &event(kind, 1, 7));
    assert!(send(Kind::UserPromptSubmit).is_err());
    let mut m = Monitor {
        inbox: Some(Inbox::new(&path).unwrap()),
        ..Default::default()
    };
    assert!(m.poll(10).is_none());
    send(Kind::UserPromptSubmit).unwrap();
    send(Kind::PermissionRequest).unwrap();
    assert_eq!(
        m.poll(11).unwrap(),
        [(Status::Approval, "项目".into(), format!("{:016x}", 7))]
    );
    assert_eq!(m.badge().approvals, 1);
    send(Kind::PermissionRequest).unwrap();
    assert!(m.poll(12).is_none());
    send(Kind::PostToolUse).unwrap();
    assert!(m.poll(13).unwrap().is_empty());
    assert_eq!(m.rows[0].state, Status::Running);
    send(Kind::PermissionRequest).unwrap();
    send(Kind::Stop).unwrap();
    assert_eq!(
        m.poll(14).unwrap(),
        [(Status::Completed, "项目".into(), format!("{:016x}", 7))]
    );
    assert_eq!(m.badge().active, 0);
    send(Kind::Stop).unwrap();
    send(Kind::PostToolUse).unwrap();
    assert!(m.poll(15).is_none());
    assert_eq!((m.rows[0].started, m.rows[0].updated), (11, 14));
    assert_eq!(m.rows.len(), 1);
    drop(m);
    assert!(send(Kind::Stop).is_err());
}

#[test]
fn separate_sessions_expire_without_false_completion() {
    let mut m = Monitor::default();
    m.record(event(Kind::UserPromptSubmit, 1, 1), 0);
    m.record(event(Kind::PermissionRequest, 2, 2), 1);
    m.record(event(Kind::UserPromptSubmit, 1, 3), 2);
    assert_eq!(m.rows[0].state, Status::Stale);
    assert_eq!(m.rows[1].state, Status::Approval);
    assert!(m.poll(1801).unwrap().is_empty());
    assert_eq!(m.rows[0].state, Status::Running);
    assert_eq!(m.rows[1].state, Status::Stale);
    assert!(m.poll(1802).unwrap().is_empty());
    assert!(m.rows.iter().all(|row| row.state == Status::Stale));
}

#[test]
fn snapshot_only_exposes_live_work() {
    let mut monitor = Monitor::default();
    monitor.record(event(Kind::UserPromptSubmit, 1, 1), 1);
    monitor.record(event(Kind::Stop, 1, 1), 2);
    monitor.record(event(Kind::UserPromptSubmit, 2, 2), 3);
    monitor.record(event(Kind::PermissionRequest, 3, 3), 4);
    assert_eq!(
        monitor.active_rows().map(|r| r.session).collect::<Vec<_>>(),
        [2, 3]
    );
    monitor.expire(1804);
    assert_eq!(monitor.active_rows().count(), 0);
    assert_eq!(monitor.badge().active, 0);
}

#[test]
fn notifications_are_opt_in_and_respect_quiet_hours() {
    let message = |p: &settings::Prefs, state, time: &str| super::message(p, "codex", state, time);
    let mut prefs: settings::Prefs = serde_json::from_value(json!({})).unwrap();
    assert!(!prefs.task_monitor.codex.enabled);
    prefs.task_monitor.codex.enabled = true;
    assert!(message(&prefs, Status::Approval, "10:00").is_none());
    prefs.task_monitor.codex.approval = true;
    assert!(message(&prefs, Status::Approval, "10:00").is_some());
    assert!(message(&prefs, Status::Completed, "10:00").is_none());
    prefs.task_monitor.codex.completion = true;
    prefs.task_monitor.codex.approval = false;
    assert!(message(&prefs, Status::Approval, "10:00").is_none());
    assert!(message(&prefs, Status::Completed, "10:00").is_some());
    prefs.quiet = true;
    assert!(message(&prefs, Status::Completed, "23:00").is_none());
    prefs.task_monitor.codex.enabled = false;
    assert!(message(&prefs, Status::Completed, "10:00").is_none());
    prefs.task_monitor.sources.insert(
        "dsh".into(),
        Options {
            enabled: true,
            approval: true,
            ..Default::default()
        },
    );
    assert!(super::message(&prefs, "dsh", Status::Approval, "10:00").is_some());
    assert!(super::message(&prefs, "dsh", Status::Approval, "23:00").is_none());
    assert!(super::message(&prefs, "dsh", Status::Completed, "10:00").is_none());
    assert!(super::message(&prefs, "claude", Status::Approval, "10:00").is_none());
}

#[test]
#[ignore = "需先构建桌面程序，设置 TOKENMETER_TEST_EXE 指定待验证的可执行文件"]
fn packaged_codex_hook_roundtrip() {
    use std::process::{Command, Stdio};
    let dir = tempfile::tempdir().unwrap();
    let exe = dir.path().join("TokenMeter.exe");
    std::fs::copy(std::env::var_os("TOKENMETER_TEST_EXE").unwrap(), &exe).unwrap();
    install::change(dir.path(), &exe, true).unwrap();
    let config: serde_json::Value =
        serde_json::from_slice(&std::fs::read(dir.path().join("hooks.json")).unwrap()).unwrap();
    let inbox = Inbox::new(&inbox::name(&exe)).unwrap();
    for event in [
        "UserPromptSubmit",
        "PermissionRequest",
        "PostToolUse",
        "Stop",
    ] {
        let cmd = config["hooks"][event][0]["hooks"][0]["command"]
            .as_str()
            .unwrap();
        let mut child = Command::new("powershell.exe")
            .args(["-NoProfile", "-NonInteractive", "-Command", cmd])
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .spawn()
            .unwrap();
        let input = json!({
            "hook_event_name":event, "session_id":"test", "turn_id":"turn",
            "cwd":r"C:\test\示例项目", "tool_input":{"command":"not executed"}
        });
        child
            .stdin
            .take()
            .unwrap()
            .write_all(input.to_string().as_bytes())
            .unwrap();
        let result = child.wait_with_output().unwrap();
        assert!(result.status.success());
        assert_eq!(
            serde_json::from_slice::<serde_json::Value>(&result.stdout).unwrap(),
            json!({})
        );
        if !AVAILABLE {
            assert!(inbox.read::<Event>().is_none());
            continue;
        }
        let msg = inbox.read::<Event>().unwrap();
        assert_eq!(serde_json::to_value(msg.kind).unwrap(), event);
        assert_eq!(msg.project, "示例项目");
    }
}
