//! 第三方平台只读 Hook。固定配置路径和事件集合，不沿用 Codex 的审批协议。
use super::{activity, project, LocalTask, Status};
use serde::Deserialize;
use serde_json::{json, Value};
use std::{
    fs,
    io::{ErrorKind, Write},
    os::windows::fs::MetadataExt,
    path::{Path, PathBuf},
};
use toml_edit::{value, ArrayOfTables, DocumentMut, Item, Table};
use windows_sys::Win32::Storage::FileSystem::FILE_ATTRIBUTE_REPARSE_POINT;

pub(super) const PLATFORMS: &[(&str, &str)] = &[
    ("claude", "Claude Code"),
    ("cursor", "Cursor"),
    ("gemini", "Gemini CLI"),
    ("qoder", "Qoder"),
    ("qoder-cn", "Qoder CN"),
    ("trae", "TRAE"),
    ("trae-cn", "TRAE CN"),
    ("workbuddy", "WorkBuddy"),
    ("antigravity", "Antigravity"),
    ("zcode", "ZCode"),
    ("kimi", "Kimi Code CLI"),
];

const UNKNOWN: &str = "不支持该任务平台";
const HOME: &str = "无法定位用户目录";
const READ: &str = "无法读取任务钩子配置";
const INVALID: &str = "任务钩子配置格式无效，未修改文件";
const WRITE: &str = "无法保存任务钩子配置";
const BAD_EXE: &str = "TokenMeter 程序路径不支持注册扩展";

fn config(home: &Path, provider: &str) -> Result<PathBuf, String> {
    let name = match provider {
        "claude" => ".claude/settings.json",
        "cursor" => ".cursor/hooks.json",
        "gemini" => ".gemini/settings.json",
        "qoder" => ".qoder/settings.json",
        "qoder-cn" => ".qoder-cn/settings.json",
        "trae" => ".trae/hooks.json",
        "trae-cn" => ".trae-cn/hooks.json",
        "workbuddy" if home.join(".workbuddy-ai").is_dir() && !home.join(".workbuddy").is_dir() => {
            ".workbuddy-ai/settings.json"
        }
        "workbuddy" => ".workbuddy/settings.json",
        "antigravity" => ".gemini/config/hooks.json",
        "zcode" => ".zcode/cli/config.json",
        "kimi" if !home.join(".kimi-code").is_dir() && home.join(".kimi/config.toml").is_file() => {
            ".kimi/config.toml"
        }
        "kimi" => ".kimi-code/config.toml",
        _ => return Err(UNKNOWN.into()),
    };
    Ok(home.join(name))
}

fn events(provider: &str) -> &'static [&'static str] {
    match provider {
        "cursor" => &[
            "beforeSubmitPrompt",
            "postToolUse",
            "postToolUseFailure",
            "stop",
        ],
        "gemini" => &["BeforeAgent", "AfterTool", "Notification", "AfterAgent"],
        "trae" | "trae-cn" => &["UserPromptSubmit", "PostToolUse", "Notification", "Stop"],
        "antigravity" => &["PreInvocation", "PostToolUse", "Stop"],
        "workbuddy" => &[
            "UserPromptSubmit",
            "PermissionRequest",
            "PostToolUse",
            "Stop",
        ],
        "zcode" => &[
            "UserPromptSubmit",
            "PermissionRequest",
            "PostToolUse",
            "PostToolUseFailure",
            "Stop",
        ],
        "claude" | "qoder" | "qoder-cn" => &[
            "UserPromptSubmit",
            "PermissionRequest",
            "PostToolUse",
            "PostToolUseFailure",
            "Stop",
            "StopFailure",
        ],
        "kimi" => &[
            "TurnStarted",
            "UserPromptSubmit",
            "PostToolUse",
            "PostToolUseFailure",
            "PermissionRequest",
            "PermissionResult",
            "Stop",
            "StopFailure",
            "Interrupt",
        ],
        _ => &[],
    }
}

pub(super) fn command(provider: &str, exe: &Path) -> Result<String, String> {
    let path = exe.to_str().ok_or(BAD_EXE)?;
    if !exe.is_absolute()
        || path.as_bytes().get(1) != Some(&b':')
        || path.chars().any(char::is_control)
        || path.contains([
            '"', '%', '!', '&', '|', '<', '>', '^', '$', '\u{60}', '‘', '’', '‚', '‛', '“', '”',
            '„', '‟',
        ])
    {
        return Err(BAD_EXE.into());
    }
    let args = format!("--agent-task-hook {provider}");
    let ps = format!("& '{}' {args}", path.replace('\'', "''"));
    Ok(match provider {
        "trae" | "trae-cn" | "cursor" => ps,
        "antigravity" => format!("\"{path}\" {args}"),
        // 老版 Claude Code 及兼容工具可能经 Git Bash 运行，不能依赖新版 shell/args 字段。
        _ => format!("powershell.exe -NoProfile -NonInteractive -Command \"{ps}\""),
    })
}

fn group(provider: &str, event: &str, exe: &Path, command: &str) -> Value {
    let handler = match provider {
        "cursor" => return json!({"command":command, "timeout":5}),
        "zcode" => {
            json!({"type":"process","command":exe,"args":["--agent-task-hook",provider],"timeoutMs":5000})
        }
        "qoder" | "qoder-cn" => {
            json!({"type":"command","command":exe,"args":["--agent-task-hook",provider],"timeout":5})
        }
        "gemini" => json!({"type":"command","command":command,"name":"TokenMeter","timeout":5000}),
        _ => json!({"type":"command","command":command,"timeout":5}),
    };
    match (provider, event) {
        ("antigravity", "PreInvocation" | "Stop") => handler,
        ("trae" | "trae-cn", "Notification") => {
            json!({"matcher":"permission_prompt","hooks":[handler]})
        }
        _ => json!({"hooks":[handler]}),
    }
}

// None 表示仅查询。只增删完整匹配的独立组，保留同事件内其它工具和用户自定义字段。
fn json_config(
    raw: &[u8],
    provider: &str,
    exe: &Path,
    command: &str,
    change: Option<bool>,
) -> Result<(bool, Option<Vec<u8>>), String> {
    let mut doc: Value = serde_json::from_slice(raw).map_err(|_| INVALID)?;
    let root = doc.as_object_mut().ok_or(INVALID)?;
    if matches!(provider, "cursor" | "trae" | "trae-cn") {
        if root.get("version").is_some_and(|v| v.as_u64() != Some(1)) {
            return Err(INVALID.into());
        }
        if change == Some(true) && (provider == "cursor" || root.is_empty()) {
            root.entry("version").or_insert(json!(1));
        }
    }
    // Antigravity 在顶层按扩展名分组，ZCode 的默认开关也不能覆写已有显式禁用。
    let key = if provider == "antigravity" {
        "TokenMeter"
    } else {
        "hooks"
    };
    let mut groups = root
        .entry(key)
        .or_insert(json!({}))
        .as_object_mut()
        .ok_or(INVALID)?;
    if provider == "zcode" {
        if groups.get("enabled").is_some_and(|v| !v.is_boolean()) {
            return Err(INVALID.into());
        }
        if change == Some(true)
            && (groups.get("enabled") == Some(&Value::Bool(false))
                || (!groups.contains_key("enabled") && groups.contains_key("events")))
        {
            return Err("请先启用该平台的全局钩子".into());
        }
        if change == Some(true) {
            groups.insert("enabled".into(), json!(true));
        }
        groups = groups
            .entry("events")
            .or_insert(json!({}))
            .as_object_mut()
            .ok_or(INVALID)?;
    }
    let mut installed = true;
    let mut changed = false;
    for &event in events(provider) {
        if change == Some(false) && !groups.contains_key(event) {
            continue;
        }
        let entry = group(provider, event, exe, command);
        let values = groups
            .entry(event)
            .or_insert(json!([]))
            .as_array_mut()
            .ok_or(INVALID)?;
        let valid = |handler: &Value| {
            handler.is_object()
                && (!matches!(handler["type"].as_str(), None | Some("command" | "process"))
                    || handler["command"].is_string())
        };
        if !values.iter().all(|v| {
            if entry["command"].is_string() {
                valid(v) || v["prompt"].is_string()
            } else {
                v["hooks"]
                    .as_array()
                    .is_some_and(|list| list.iter().all(valid))
            }
        }) {
            return Err(INVALID.into());
        }
        let found = values.contains(&entry);
        installed &= found;
        match change {
            Some(true) if !found => {
                values.push(entry);
                changed = true;
            }
            Some(false) if found => {
                values.retain(|v| v != &entry);
                changed = true;
            }
            _ => {}
        }
        if found && values.is_empty() {
            groups.remove(event);
        }
    }
    if !changed {
        return Ok((installed, None));
    }
    if provider == "antigravity" && groups.is_empty() {
        root.remove(key);
    }
    let mut output = serde_json::to_vec_pretty(&doc).map_err(|_| WRITE)?;
    output.push(b'\n');
    Ok((installed, Some(output)))
}

fn kimi_config(
    raw: &[u8],
    legacy: bool,
    command: &str,
    change: Option<bool>,
) -> Result<(bool, Option<Vec<u8>>), String> {
    // Kimi 的 TOML 文件可能含手工注释和模型配置，必须按表编辑，不重建其它设置。
    let mut doc = std::str::from_utf8(raw)
        .map_err(|_| INVALID)?
        .parse::<DocumentMut>()
        .map_err(|_| INVALID)?;
    if !doc.contains_key("hooks") {
        doc["hooks"] = Item::ArrayOfTables(ArrayOfTables::new());
    }
    let hooks = doc["hooks"].as_array_of_tables_mut().ok_or(INVALID)?;
    if hooks.iter().any(|t| {
        t.get("event").and_then(Item::as_str).is_none()
            || t.get("command").and_then(Item::as_str).is_none()
    }) {
        return Err(INVALID.into());
    }
    let mut installed = true;
    let mut changed = false;
    for &event in events("kimi") {
        // 老版不支持 TurnStarted/权限事件；新版不能把排队的 UserPromptSubmit 当作已开始。
        if (legacy
            && matches!(
                event,
                "TurnStarted" | "PermissionRequest" | "PermissionResult" | "Interrupt"
            ))
            || (!legacy && event == "UserPromptSubmit")
        {
            continue;
        }
        let ours = |row: &Table| {
            row.len() == 2
                && row.get("event").and_then(Item::as_str) == Some(event)
                && row.get("command").and_then(Item::as_str) == Some(command)
        };
        let found = hooks.iter().any(ours);
        installed &= found;
        match change {
            Some(true) if !found => {
                let mut table = Table::new();
                table["event"] = value(event);
                table["command"] = value(command);
                hooks.push(table);
                changed = true;
            }
            Some(false) if found => {
                hooks.retain(|row| !ours(row));
                changed = true;
            }
            _ => {}
        }
    }
    if hooks.is_empty() {
        doc.remove("hooks");
    }
    Ok((installed, changed.then(|| doc.to_string().into_bytes())))
}

fn configure(
    home: &Path,
    provider: &str,
    exe: &Path,
    change: Option<bool>,
) -> Result<bool, String> {
    let path = config(home, provider)?;
    let command = command(provider, exe)?;
    if !home.is_absolute() {
        return Err(HOME.into());
    }
    let parent = path.parent().ok_or(HOME)?;
    for dir in parent.ancestors().take_while(|d| d.starts_with(home)) {
        if fs::symlink_metadata(dir)
            .is_ok_and(|m| !m.is_dir() || m.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0)
        {
            return Err(READ.into());
        }
    }
    let original = match fs::symlink_metadata(&path) {
        Ok(m)
            if m.is_file()
                && m.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT == 0
                && m.len() <= 4 * 1024 * 1024 =>
        {
            Some(fs::read(&path).map_err(|_| READ)?)
        }
        Err(e) if e.kind() == ErrorKind::NotFound => None,
        _ => return Err(READ.into()),
    };
    if original.is_none() && change != Some(true) {
        return Ok(false);
    }
    let (installed, bytes) = if provider == "kimi" {
        kimi_config(
            original.as_deref().unwrap_or_default(),
            path.starts_with(home.join(".kimi")),
            &command,
            change,
        )?
    } else {
        json_config(
            original.as_deref().unwrap_or(b"{}"),
            provider,
            exe,
            &command,
            change,
        )?
    };
    if let Some(bytes) = bytes {
        fs::create_dir_all(parent).map_err(|_| WRITE)?;
        let mut tmp = tempfile::NamedTempFile::new_in(parent).map_err(|_| WRITE)?;
        tmp.write_all(&bytes)
            .and_then(|_| tmp.as_file().sync_all())
            .map_err(|_| WRITE)?;
        if let Some(previous) = original {
            if fs::read(&path).map_err(|_| READ)? != previous {
                return Err(WRITE.into());
            }
            tmp.persist(path).map_err(|_| WRITE)?;
        } else {
            tmp.persist_noclobber(path).map_err(|_| WRITE)?;
        }
    }
    Ok(installed)
}

pub(super) fn installed(provider: &str, exe: &Path) -> Result<bool, String> {
    configure(&dirs::home_dir().ok_or(HOME)?, provider, exe, None)
}
pub(super) fn change(provider: &str, exe: &Path, install: bool) -> Result<(), String> {
    configure(&dirs::home_dir().ok_or(HOME)?, provider, exe, Some(install)).map(drop)
}

// 默认沉默成功；Gemini CLI 和 Antigravity 要求仅输出一个 JSON 对象。
pub(super) fn response(provider: &str) -> &'static str {
    if matches!(provider, "gemini" | "antigravity" | "cursor") {
        "{}"
    } else {
        ""
    }
}

// 只声明展示元数据。不要解析 prompt、last_assistant_message、tool_input 或任何工具输出。
#[derive(Deserialize)]
struct Hook {
    #[serde(alias = "hookEventName")]
    hook_event_name: String,
    session_id: Option<String>,
    #[serde(alias = "conversationId")]
    conversation_id: Option<String>,
    generation_id: Option<String>,
    prompt_id: Option<String>,
    request_set_id: Option<String>,
    turn_id: Option<Turn>,
    agent_id: Option<String>,
    cwd: Option<String>,
    #[serde(alias = "workspacePaths")]
    workspace_roots: Option<Vec<String>>,
    #[serde(alias = "modelName")]
    model: Option<String>,
    session_title: Option<String>,
    tool_name: Option<String>,
    #[serde(rename = "toolCall")]
    tool_call: Option<ToolCall>,
    notification_type: Option<String>,
    status: Option<String>,
    #[serde(rename = "invocationNum")]
    invocation: Option<u64>,
    #[serde(rename = "terminationReason")]
    termination: Option<String>,
    #[serde(rename = "fullyIdle")]
    idle: Option<bool>,
}

#[derive(Deserialize)]
#[serde(untagged)]
enum Turn {
    Text(String),
    Number(u64),
}

#[derive(Deserialize)]
struct ToolCall {
    name: String,
}

fn operation(name: &str) -> &'static str {
    match name {
        "RunCommand" | "Shell" | "PowerShell" | "run_shell_command" | "run_command" => "shell",
        "ReadFile" | "read_many_files" => "read",
        "WriteFile" | "EditFile" | "StrReplace" | "replace" => "edit",
        "SearchCodebase" | "WebFetch" | "google_web_search" | "grep_search" | "glob" => "search",
        n if n.starts_with("mcp_") => "mcp",
        _ => activity::tool(name),
    }
}

pub(super) fn parse(provider: &str, bytes: &[u8], now: i64) -> Option<LocalTask> {
    let hook: Hook = serde_json::from_slice(bytes).ok()?;
    let kind = hook.hook_event_name.as_str();
    if !events(provider).contains(&kind) || hook.agent_id.is_some() {
        return None;
    }
    let session = match provider {
        "cursor" | "antigravity" => hook.conversation_id?,
        _ => hook.session_id?,
    };
    if session.trim().is_empty() || session.len() > 256 || session.chars().any(char::is_control) {
        return None;
    }
    let turn = match provider {
        "cursor" => hook.generation_id,
        "claude" => hook.prompt_id,
        "qoder" | "qoder-cn" => hook.request_set_id,
        "kimi" => hook.turn_id.map(|v| match v {
            Turn::Text(s) => s,
            Turn::Number(n) => n.to_string(),
        }),
        _ => None,
    }
    .filter(|s| s.len() <= 256 && !s.chars().any(char::is_control))
    .unwrap_or_default();
    let state = match kind {
        "PermissionRequest" => Status::Approval,
        "Notification" => match (provider, hook.notification_type.as_deref()) {
            ("gemini", Some("ToolPermission"))
            | ("trae" | "trae-cn", Some("permission_prompt")) => Status::Approval,
            _ => return None,
        },
        "StopFailure" => Status::Failed,
        "Interrupt" => Status::Interrupted,
        "stop" => match hook.status.as_deref()? {
            "completed" => Status::Completed,
            "aborted" => Status::Interrupted,
            "error" => Status::Failed,
            _ => return None,
        },
        "Stop" if provider == "antigravity" => match hook.termination.as_deref() {
            Some("ERROR") => Status::Failed,
            Some("USER_CANCELED") => Status::Interrupted,
            _ if hook.idle == Some(false) => Status::Running,
            _ => Status::Completed,
        },
        "Stop" | "AfterAgent" => Status::Completed,
        // 单个工具失败不等同于整轮失败，Agent 可能继续执行其他操作。
        _ => Status::Running,
    };
    let start = matches!(
        kind,
        "UserPromptSubmit" | "beforeSubmitPrompt" | "BeforeAgent" | "TurnStarted"
    ) || (kind == "PreInvocation" && hook.invocation == Some(0));
    let cwd = hook
        .cwd
        .filter(|s| !s.is_empty())
        .or_else(|| hook.workspace_roots?.into_iter().next());
    let name = hook
        .tool_name
        .or_else(|| hook.tool_call.map(|s| s.name))
        .unwrap_or_default();
    Some(LocalTask {
        session,
        turn,
        state,
        project: cwd.as_deref().map(project).unwrap_or_default(),
        title: activity::clean(hook.session_title.as_deref().unwrap_or_default(), 80),
        model: activity::clean(hook.model.as_deref().unwrap_or_default(), 64),
        started: if start { now } else { 0 },
        updated: now,
        tool: operation(&name).into(),
        ..Default::default()
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn exe() -> &'static Path {
        Path::new(r"C:\O'Brien 软件\TokenMeter.exe")
    }

    #[test]
    fn only_merge_our_events_and_preserve_existing_content() {
        let tmp = tempfile::tempdir().unwrap();
        let home = tmp.path();
        for &(id, _) in PLATFORMS {
            let path = config(home, id).unwrap();
            let before = match id {
                "kimi" => "# user note\n[model]\nname = 'user'\n\n[[hooks]]\nevent = 'Stop'\ncommand = 'keep'\n",
                "cursor" => r#"{"version":1,"hooks":{"stop":[{"command":"keep"}]}}"#,
                "antigravity" => r#"{"custom":{"Stop":[{"command":"keep"}]}}"#,
                "zcode" => r#"{"hooks":{"enabled":true,"events":{"Stop":[{"hooks":[{"type":"command","command":"keep"}]}]}}}"#,
                _ => r#"{"hooks":{"Stop":[{"hooks":[{"type":"command","command":"keep"}]}]}}"#,
            };
            fs::create_dir_all(path.parent().unwrap()).unwrap();
            fs::write(&path, before).unwrap();
            let call = |action| configure(home, id, exe(), action);
            assert!(!call(None).unwrap());
            call(Some(true)).unwrap();
            assert!(call(None).unwrap(), "{id}");
            let first = fs::read_to_string(&path).unwrap();
            assert!(first.contains("--agent-task-hook") && first.contains(id));
            call(Some(true)).unwrap();
            assert_eq!(fs::read_to_string(&path).unwrap(), first);
            call(Some(false)).unwrap();
            call(Some(false)).unwrap();
            assert!(!call(None).unwrap());
            let after = fs::read_to_string(path).unwrap();
            if id == "kimi" {
                assert_eq!(after.trim(), before.trim());
            } else {
                let original: Value = serde_json::from_str(before).unwrap();
                assert_eq!(
                    serde_json::from_str::<Value>(&after).unwrap(),
                    original,
                    "{id}"
                );
            }
            assert!(matches!(response(id), "" | "{}"));
        }
    }

    #[test]
    fn refuse_bad_paths_and_invalid_or_disabled_configs() {
        let tmp = tempfile::tempdir().unwrap();
        let home = tmp.path();
        assert!(configure(home, "../other", exe(), Some(true)).is_err());
        for bad in [
            "TokenMeter.exe",
            r"C:\bad&name.exe",
            r"C:\$foo.exe",
            r"C:\%TEMP%\tool.exe",
        ] {
            assert!(configure(home, "claude", Path::new(bad), Some(true)).is_err());
        }
        for (provider, raw) in [
            ("claude", "{"),
            ("cursor", r#"{"version":2}"#),
            ("trae-cn", r#"{"hooks":{"Stop":[{}]}}"#),
            ("zcode", r#"{"hooks":{"enabled":false}}"#),
            ("kimi", "[[hooks]"),
        ] {
            let path = config(home, provider).unwrap();
            fs::create_dir_all(path.parent().unwrap()).unwrap();
            fs::write(&path, raw).unwrap();
            assert!(
                configure(home, provider, exe(), Some(true)).is_err(),
                "{provider}"
            );
            assert_eq!(fs::read_to_string(path).unwrap(), raw);
        }
    }

    #[test]
    fn translate_events_without_session_content_or_decisions() {
        let read = |provider: &str, event: Value| {
            parse(provider, &serde_json::to_vec(&event).unwrap(), 123)
        };
        let submit = json!({"hook_event_name":"UserPromptSubmit","session_id":"s","cwd":"C:/private/demo","prompt":"private", "prompt_id":"turn"});
        for id in [
            "claude",
            "trae",
            "trae-cn",
            "workbuddy",
            "zcode",
            "qoder",
            "qoder-cn",
        ] {
            let item = read(id, submit.clone()).unwrap();
            assert_eq!(
                (item.state, item.started, item.updated),
                (Status::Running, 123, 123)
            );
            assert_eq!(item.project, "demo");
            assert!(!serde_json::to_string(&item).unwrap().contains("private"));
        }
        let request = json!({"hook_event_name":"PermissionRequest","session_id":"s","tool_name":"Bash","tool_input":{"command":"private"}});
        let item = read("claude", request.clone()).unwrap();
        assert_eq!(
            (item.state, item.started, item.tool.as_str()),
            (Status::Approval, 0, "shell")
        );
        assert!(read("gemini", request).is_none());
        for (id, kind) in [
            ("gemini", "ToolPermission"),
            ("trae-cn", "permission_prompt"),
        ] {
            let event =
                json!({"hook_event_name":"Notification","session_id":"s","notification_type":kind});
            assert_eq!(read(id, event).unwrap().state, Status::Approval);
            assert!(read(id,json!({"hook_event_name":"Notification","session_id":"s","notification_type":"idle_prompt"})).is_none());
        }
        let cursor=read("cursor",json!({"hook_event_name":"stop","conversation_id":"s","generation_id":"g","status":"aborted","workspace_roots":["C:/space/repo"]})).unwrap();
        assert_eq!(
            (cursor.state, cursor.turn.as_str(), cursor.project.as_str()),
            (Status::Interrupted, "g", "repo")
        );
        let tool=read("antigravity",json!({"hookEventName":"PostToolUse","conversationId":"x","toolCall":{"name":"run_command","args":{"private":true}}})).unwrap();
        assert_eq!(tool.tool, "shell");
        assert_eq!(
            read(
                "antigravity",
                json!({"hookEventName":"Stop","conversationId":"x","fullyIdle":false})
            )
            .unwrap()
            .state,
            Status::Running
        );
        assert_eq!(
            read(
                "kimi",
                json!({"hook_event_name":"TurnStarted","session_id":"s","turn_id":9})
            )
            .unwrap()
            .turn,
            "9"
        );
        assert!(read("codex", submit).is_none());
    }
}
