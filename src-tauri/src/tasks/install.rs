use serde_json::{json, Value};
use std::{
    fs,
    io::{ErrorKind, Write},
    path::{Path, PathBuf},
};

pub(super) const EVENTS: [&str; 4] = ["UserPromptSubmit", PERMISSION, "PostToolUse", "Stop"];
const INTERACTIVE: &str = " --interactive";
pub(super) const PERMISSION: &str = "PermissionRequest";
const READ: &str = "无法读取 Codex hooks.json";
const INVALID: &str = "Codex hooks.json 格式无效，未修改文件";
const SAVE: &str = "无法保存 Codex hooks.json";
const BAD_PATH: &str = "TokenMeter 程序路径不支持注册 Codex 扩展";

pub(super) fn group(exe: &Path) -> Result<Value, String> {
    command_group(exe, false)
}

pub(super) fn command_group(exe: &Path, interactive: bool) -> Result<Value, String> {
    // Windows 本地会话默认用 PowerShell。单引号内按字面值处理路径，拒绝智能引号和 cmd 回退时会被展开的字符。
    let path = exe.to_str().ok_or(BAD_PATH)?;
    if !exe.is_absolute()
        || path.chars().any(char::is_control)
        || path.contains(['‘', '’', '‚', '‛', '"', '%', '!', '&', '|', '<', '>', '^'])
    {
        return Err(BAD_PATH.into());
    }
    let (suffix, timeout) = if interactive {
        (INTERACTIVE, 35)
    } else {
        ("", 5)
    };
    let command = format!("& '{}' --codex-task-hook{suffix}", path.replace('\'', "''"));
    Ok(
        json!({"hooks":[{"type":"command","command":command,"timeout":timeout,"statusMessage":"TokenMeter"}]}),
    )
}

fn command_target(value: &Value) -> Option<(&str, bool)> {
    let command = value.as_str()?;
    let short = command.strip_suffix(INTERACTIVE);
    let encoded = short
        .unwrap_or(command)
        .strip_prefix("& '")?
        .strip_suffix("' --codex-task-hook")?;
    Some((encoded, short.is_some()))
}

fn owned_path(event: &str, value: &Value, exe: &Path) -> Option<(PathBuf, bool)> {
    let handler = &value["hooks"][0];
    let (encoded, interactive) = command_target(&handler["command"])?;
    if interactive && event != PERMISSION {
        return None;
    }
    let path = PathBuf::from(encoded.replace("''", "'"));
    if path != exe
        && !path
            .file_name()?
            .to_str()?
            .eq_ignore_ascii_case("TokenMeter.exe")
    {
        return None;
    }
    // 只有早期只读组没有名称。交互组、混合组和用户定制字段均需完整核对。
    let mut expected = command_group(&path, interactive).ok()?;
    if !interactive && handler.get("statusMessage").is_none() {
        expected["hooks"][0]
            .as_object_mut()?
            .remove("statusMessage");
    }
    (*value == expected).then_some((path, interactive))
}

// Windows 启动器可能改变路径大小写。保留已注册命令的原始拼写，避免无意义地重新审查。
pub(super) fn same_file(a: &Path, b: &Path) -> bool {
    a == b || a.as_os_str().eq_ignore_ascii_case(b.as_os_str())
}

pub(super) fn same_command(command: &Value, expected: &Value) -> bool {
    matches!((command_target(command), command_target(expected)),
        (Some((a, left)), Some((b, right))) if left == right && same_file(Path::new(a), Path::new(b)))
}

fn read(path: &Path) -> Result<Option<Vec<u8>>, String> {
    if !path.is_absolute() {
        return Err(READ.into());
    }
    match fs::symlink_metadata(path) {
        Ok(m) if m.is_file() => fs::read(path).map(Some).map_err(|_| READ.into()),
        Err(e) if e.kind() == ErrorKind::NotFound => Ok(None),
        _ => Err(READ.into()),
    }
}

fn parse(bytes: Option<&[u8]>) -> Result<Value, String> {
    let mut doc: Value = serde_json::from_slice(bytes.unwrap_or(b"{}")).map_err(|_| INVALID)?;
    let hooks = doc
        .as_object_mut()
        .ok_or(INVALID)?
        .entry("hooks")
        .or_insert_with(|| json!({}))
        .as_object()
        .ok_or(INVALID)?;
    for groups in hooks.values() {
        for group in groups.as_array().ok_or(INVALID)? {
            for handler in group["hooks"].as_array().ok_or(INVALID)? {
                if !handler["type"].is_string()
                    || (handler["type"] == "command" && !handler["command"].is_string())
                {
                    return Err(INVALID.into());
                }
            }
        }
    }
    Ok(doc)
}

pub(super) struct Installation {
    pub(super) installed: bool,
    pub(super) present: bool,
    pub(super) interactive: bool,
    pub(super) positions: Vec<(&'static str, usize)>,
}

pub(super) fn inspect(home: &Path, exe: &Path) -> Result<Installation, String> {
    let doc = parse(read(&home.join("hooks.json"))?.as_deref())?;
    inspect_doc(&doc, exe)
}

fn inspect_doc(doc: &Value, exe: &Path) -> Result<Installation, String> {
    group(exe)?;
    let mut result = Installation {
        installed: true,
        present: false,
        interactive: false,
        positions: Vec::new(),
    };
    for event in EVENTS {
        let mut found = false;
        let mut position = 1;
        for item in doc["hooks"][event].as_array().into_iter().flatten() {
            if let Some((path, interactive)) = owned_path(event, item, exe) {
                result.present = true;
                result.installed &= !found
                    && same_file(&path, exe)
                    && item["hooks"][0]["statusMessage"] == "TokenMeter";
                found = true;
                if same_file(&path, exe) {
                    result.interactive |= interactive;
                    result.positions.push((event, position));
                }
            }
            // Codex 按事件展开每组中的所有 handler 后从 1 编号。
            position += item["hooks"].as_array().ok_or(INVALID)?.len();
        }
        result.installed &= found;
    }
    result.interactive &= result.installed;
    Ok(result)
}

pub(super) fn installed(home: &Path, exe: &Path) -> Result<bool, String> {
    Ok(inspect(home, exe)?.installed)
}

pub(super) fn set_interactive(home: &Path, exe: &Path, enabled: bool) -> Result<(), String> {
    let original = read(&home.join("hooks.json"))?;
    let mut doc = parse(original.as_deref())?;
    let info = inspect_doc(&doc, exe)?;
    if !info.installed {
        return Err("请先安装 Codex 任务监控扩展".into());
    }
    if info.interactive == enabled {
        return Ok(());
    }
    // 只改已安装的这个处理器，沿用路径大小写；新版本的信任状态由 Codex 重新判断。
    for item in doc["hooks"][PERMISSION].as_array_mut().ok_or(INVALID)? {
        if let Some((path, _)) = owned_path(PERMISSION, item, exe) {
            *item = command_group(&path, enabled)?;
            return save(home, original, &doc);
        }
    }
    Err(INVALID.into())
}

pub(super) fn change(home: &Path, exe: &Path, install: bool) -> Result<(), String> {
    let path = home.join("hooks.json");
    let original = read(&path)?;
    let mut doc = parse(original.as_deref())?;
    if install && inspect_doc(&doc, exe)?.installed {
        return Ok(());
    }
    let hooks = doc["hooks"].as_object_mut().ok_or(INVALID)?;
    let ours = group(exe)?;
    let mut changed = false;
    for event in EVENTS {
        if !install && !hooks.contains_key(event) {
            continue;
        }
        let groups = hooks
            .entry(event)
            .or_insert_with(|| json!([]))
            .as_array_mut()
            .ok_or(INVALID)?;
        // 信任记录包含组序号。原位更新首个自有组，只有缺失时才在末尾新增。
        let mut found = false;
        groups.retain_mut(|item| {
            let Some((path, interactive)) = owned_path(event, item, exe) else {
                return true;
            };
            let keep = install && !found;
            found = true;
            // 修复不完整配置或迁移到新程序时，不能从旧路径继承审批能力。
            if !keep
                || interactive
                || !same_file(&path, exe)
                || item["hooks"][0]["statusMessage"] != "TokenMeter"
            {
                changed = true;
                if keep {
                    *item = ours.clone();
                }
            }
            keep
        });
        if install && !found {
            groups.push(ours.clone());
            changed = true;
        } else if found && groups.is_empty() {
            hooks.remove(event);
        }
    }
    if !changed {
        return Ok(());
    }
    save(home, original, &doc)
}

fn save(home: &Path, original: Option<Vec<u8>>, doc: &Value) -> Result<(), String> {
    let path = home.join("hooks.json");
    fs::create_dir_all(home).map_err(|_| SAVE)?;
    let mut tmp = tempfile::NamedTempFile::new_in(home).map_err(|_| SAVE)?;
    serde_json::to_writer_pretty(&mut tmp, doc).map_err(|_| SAVE)?;
    tmp.write_all(b"\n")
        .and_then(|_| tmp.as_file().sync_all())
        .map_err(|_| SAVE)?;
    // 写入期间外部编辑器可能刚保存了配置，发现变化时保留其新版本。
    if original.is_some() {
        if read(&path)? != original {
            return Err(SAVE.into());
        }
        tmp.persist(path).map_err(|_| SAVE)?;
    } else {
        tmp.persist_noclobber(path).map_err(|_| SAVE)?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_explicit_opt_in_changes_the_one_installed_permission_group() {
        let dir = tempfile::tempdir().unwrap();
        let home = dir.path();
        let file = home.join("hooks.json");
        let exe = Path::new(r"C:\O'Brien 软件\TokenMeter.exe");
        let lower = Path::new(r"c:\o'brien 软件\tokenmeter.exe");
        assert!(set_interactive(home, exe, true).is_err());
        assert!(!file.exists());

        let interactive = command_group(exe, true).unwrap();
        let mut custom = interactive.clone();
        custom["hooks"][0]["timeout"] = json!(5);
        let mut mixed = interactive.clone();
        mixed["matcher"] = json!("Bash");
        // 交互命令出现在其它事件中、带有自定义配置、或来自其他工具，均不属于本程序。
        let users = json!({"hooks":{
            "Stop":[interactive],
            "PermissionRequest":[custom,mixed,{"hooks":[{"type":"command","command":"other --interactive"}]}]
        }});
        fs::write(&file, users.to_string()).unwrap();
        change(home, exe, true).unwrap();
        let original = fs::read(&file).unwrap();
        let info = inspect(home, exe).unwrap();
        assert!(info.installed && !info.interactive);
        let mut expected: Value = serde_json::from_slice(&original).unwrap();
        expected["hooks"][PERMISSION][3] = json!({"hooks":[{
            "type":"command","command":r"& 'C:\O''Brien 软件\TokenMeter.exe' --codex-task-hook --interactive",
            "timeout":35,"statusMessage":"TokenMeter"
        }]});
        set_interactive(home, lower, true).unwrap();
        let after = inspect(home, exe).unwrap();
        assert!(after.installed && after.interactive);
        assert_eq!(after.positions, info.positions);
        let enabled = fs::read(&file).unwrap();
        assert_eq!(serde_json::from_slice::<Value>(&enabled).unwrap(), expected);
        set_interactive(home, exe, true).unwrap();
        change(home, exe, true).unwrap();
        assert_eq!(fs::read(&file).unwrap(), enabled);
        set_interactive(home, lower, false).unwrap();
        assert_eq!(fs::read(&file).unwrap(), original);
        set_interactive(home, exe, true).unwrap();
        change(home, exe, false).unwrap();
        assert_eq!(
            serde_json::from_slice::<Value>(&fs::read(file).unwrap()).unwrap(),
            users
        );
    }

    #[test]
    fn interactive_mode_cannot_be_inherited_by_a_repair_or_migration() {
        let dir = tempfile::tempdir().unwrap();
        let home = dir.path();
        let file = home.join("hooks.json");
        let old = Path::new(r"C:\Old\TokenMeter.exe");
        let new = Path::new(r"D:\New\TokenMeter.exe");
        change(home, old, true).unwrap();
        set_interactive(home, old, true).unwrap();
        assert!(set_interactive(home, new, true).is_err());
        change(home, new, true).unwrap();
        assert!(!inspect(home, new).unwrap().interactive);
        set_interactive(home, new, true).unwrap();
        let mut partial: Value = serde_json::from_slice(&fs::read(&file).unwrap()).unwrap();
        partial["hooks"].as_object_mut().unwrap().remove("Stop");
        let partial = partial.to_string();
        fs::write(&file, &partial).unwrap();
        assert!(set_interactive(home, new, true).is_err());
        assert_eq!(fs::read_to_string(&file).unwrap(), partial);
        change(home, new, true).unwrap();
        let info = inspect(home, new).unwrap();
        assert!(info.installed && !info.interactive);
    }

    #[test]
    fn launcher_case_does_not_change_the_command_or_inbox() {
        let dir = tempfile::tempdir().unwrap();
        let home = dir.path();
        let exe = Path::new(r"C:\Tools\TokenMeter.exe");
        let lower = Path::new(r"c:\tools\tokenmeter.exe");
        change(home, exe, true).unwrap();
        let before = fs::read(home.join("hooks.json")).unwrap();
        let info = inspect(home, lower).unwrap();
        assert!(info.installed && info.positions.len() == 4);
        change(home, lower, true).unwrap();
        assert_eq!(fs::read(home.join("hooks.json")).unwrap(), before);
        assert_eq!(
            super::super::inbox::name(exe),
            super::super::inbox::name(lower)
        );
        let cmd = &group(exe).unwrap()["hooks"][0]["command"];
        assert!(same_command(
            cmd,
            &group(lower).unwrap()["hooks"][0]["command"]
        ));
        assert!(!same_command(
            cmd,
            &json!(r"& 'C:\Tools\TokenMeter.exe' --CODEX-TASK-HOOK")
        ));
    }

    fn legacy(exe: &Path) -> Value {
        let mut old = group(exe).unwrap();
        old["hooks"][0]
            .as_object_mut()
            .unwrap()
            .remove("statusMessage");
        old
    }

    #[test]
    fn migration_replaces_old_paths_and_deduplicates_at_the_first_owned_position() {
        let dir = tempfile::tempdir().unwrap();
        let home = dir.path();
        let file = home.join("hooks.json");
        let exe = Path::new(r"C:\New\TokenMeter.exe");
        let previous = Path::new(r"D:\O'Brien 软件\TokenMeter.exe");
        let current = group(exe).unwrap();
        let pair = json!({"matcher":"Bash","hooks":[
            {"type":"command","command":"first"},{"type":"command","command":"second"}
        ]});
        let original = json!({"hooks":{
            "Stop":[pair],
            "PostToolUse":[current, current],
            "PermissionRequest":[group(previous).unwrap(), pair],
            "UserPromptSubmit":[pair, legacy(previous), legacy(exe), current, pair]
        }});
        fs::write(&file, original.to_string()).unwrap();
        let before = inspect(home, exe).unwrap();
        assert!(before.present && !before.installed);
        assert_eq!(
            before.positions,
            [
                ("UserPromptSubmit", 4),
                ("UserPromptSubmit", 5),
                ("PostToolUse", 1),
                ("PostToolUse", 2),
            ]
        );

        change(home, exe, true).unwrap();
        let after = inspect(home, exe).unwrap();
        assert!(after.present && after.installed);
        assert_eq!(
            after.positions,
            [
                ("UserPromptSubmit", 3),
                ("PermissionRequest", 1),
                ("PostToolUse", 1),
                ("Stop", 3),
            ]
        );
        let first = fs::read(&file).unwrap();
        assert_eq!(
            serde_json::from_slice::<Value>(&first).unwrap(),
            json!({"hooks":{
                "UserPromptSubmit":[pair,current,pair], "PermissionRequest":[current,pair],
                "PostToolUse":[current], "Stop":[pair,current]
            }})
        );
        assert_eq!(current["hooks"][0]["statusMessage"], "TokenMeter");
        change(home, exe, true).unwrap();
        assert_eq!(fs::read(&file).unwrap(), first);

        // 即使没有先做迁移，也能一次清理同一程序在不同安装目录留下的组。
        fs::write(&file, original.to_string()).unwrap();
        change(home, exe, false).unwrap();
        assert!(!inspect(home, exe).unwrap().present);
        assert_eq!(
            serde_json::from_slice::<Value>(&fs::read(file).unwrap()).unwrap(),
            json!({"hooks":{
                "UserPromptSubmit":[pair,pair], "PermissionRequest":[pair], "Stop":[pair]
            }})
        );
    }

    #[test]
    fn installed_requires_one_current_group_per_event_without_stale_groups() {
        let dir = tempfile::tempdir().unwrap();
        let home = dir.path();
        let file = home.join("hooks.json");
        let exe = Path::new(r"C:\New\TokenMeter.exe");
        let previous = Path::new(r"D:\Old\TokenMeter.exe");
        change(home, exe, true).unwrap();
        let fresh: Value = serde_json::from_slice(&fs::read(&file).unwrap()).unwrap();
        let moved = inspect(home, previous).unwrap();
        assert!(moved.present && !moved.installed && moved.positions.is_empty());
        for groups in [
            json!([legacy(exe)]),
            json!([group(exe).unwrap(), group(previous).unwrap()]),
            json!([group(exe).unwrap(), group(exe).unwrap()]),
        ] {
            let mut doc = fresh.clone();
            doc["hooks"]["Stop"] = groups;
            fs::write(&file, doc.to_string()).unwrap();
            assert!(!installed(home, exe).unwrap());
        }
    }

    #[test]
    fn similarly_named_commands_and_user_edits_are_not_owned() {
        let dir = tempfile::tempdir().unwrap();
        let home = dir.path();
        let file = home.join("hooks.json");
        let exe = Path::new(r"C:\New\TokenMeter.exe");
        let handler = group(exe).unwrap()["hooks"][0].clone();
        let mut extra = handler.clone();
        extra["async"] = json!(false);
        let mut renamed = handler.clone();
        renamed["statusMessage"] = json!("Custom");
        let existing = json!({"hooks":{"Stop":[
            {"hooks":[handler,handler]},
            {"hooks":[handler],"matcher":""},
            {"hooks":[extra]},
            {"hooks":[renamed]},
            group(Path::new(r"C:\New\Other.exe")).unwrap(),
            {"hooks":[{"type":"command","command":"& 'TokenMeter.exe' --codex-task-hook","timeout":5}]},
            {"hooks":[{"type":"command","command":"& 'C:\\X.exe' ; echo 'C:\\TokenMeter.exe' --codex-task-hook","timeout":5}]}
        ]}});
        fs::write(&file, existing.to_string()).unwrap();
        let info = inspect(home, exe).unwrap();
        assert!(!info.present && !info.installed && info.positions.is_empty());
        change(home, exe, true).unwrap();
        assert_eq!(
            inspect(home, exe).unwrap().positions.last(),
            Some(&("Stop", 9))
        );
        change(home, exe, false).unwrap();
        assert_eq!(
            serde_json::from_slice::<Value>(&fs::read(file).unwrap()).unwrap(),
            existing
        );
    }

    #[test]
    fn install_and_remove_preserve_unrelated_commands_and_order() {
        let dir = tempfile::tempdir().unwrap();
        let home = dir.path();
        let file = home.join("hooks.json");
        let exe = Path::new(r"C:\O'Brien 软件\TokenMeter.exe").to_owned();
        let existing = json!({"hooks":{
            "Stop":[{"hooks":[{"type":"command","command":"other --codex-task-hook"}]}],
            "PreToolUse":[{"matcher":"Bash","hooks":[{"type":"command","command":"echo ok"}]}]
        }});
        fs::write(&file, existing.to_string()).unwrap();
        assert!(!installed(home, &exe).unwrap());
        change(home, &exe, true).unwrap();
        assert!(installed(home, &exe).unwrap());
        let first = fs::read(&file).unwrap();
        let doc: Value = serde_json::from_slice(&first).unwrap();
        assert_eq!(doc["hooks"]["Stop"][0], existing["hooks"]["Stop"][0]);
        assert_eq!(
            doc["hooks"]["Stop"][1]["hooks"][0]["command"],
            format!(
                "& '{}' --codex-task-hook",
                exe.display().to_string().replace('\'', "''")
            )
        );
        change(home, &exe, true).unwrap();
        assert_eq!(fs::read(&file).unwrap(), first);
        change(home, &exe, false).unwrap();
        change(home, &exe, false).unwrap();
        assert!(!installed(home, &exe).unwrap());
        assert_eq!(
            serde_json::from_slice::<Value>(&fs::read(&file).unwrap()).unwrap(),
            existing
        );
    }

    #[test]
    fn missing_home_and_partial_install_are_recoverable() {
        let dir = tempfile::tempdir().unwrap();
        let home = dir.path().join("codex");
        let exe = Path::new(r"C:\TokenMeter\TokenMeter.exe").to_owned();
        let file = home.join("hooks.json");
        change(&home, &exe, false).unwrap();
        assert!(!home.exists());
        change(&home, &exe, true).unwrap();
        let mut doc: Value = serde_json::from_slice(&fs::read(&file).unwrap()).unwrap();
        assert_eq!(doc["hooks"].as_object().unwrap().len(), 4);
        doc["hooks"]
            .as_object_mut()
            .unwrap()
            .remove("PermissionRequest");
        fs::write(&file, doc.to_string()).unwrap();
        assert!(!installed(&home, &exe).unwrap());
        change(&home, &exe, true).unwrap();
        assert!(installed(&home, &exe).unwrap());
        change(&home, &exe, false).unwrap();
        assert_eq!(
            parse(read(&file).unwrap().as_deref()).unwrap(),
            json!({"hooks":{}})
        );
    }

    #[test]
    fn unsafe_paths_and_broken_files_are_left_untouched() {
        let dir = tempfile::tempdir().unwrap();
        let home = dir.path();
        for path in ["%APPDATA%", "x’ ; echo bad", "x\ny", "a&b"] {
            assert!(change(
                home,
                &Path::new(r"C:\").join(path).join("TokenMeter.exe"),
                true
            )
            .is_err());
        }
        assert!(group(Path::new("TokenMeter.exe")).is_err());
        let file = home.join("hooks.json");
        assert!(!file.exists());
        let exe = Path::new(r"C:\TokenMeter\TokenMeter.exe").to_owned();
        for bad in [
            "{",
            "[]",
            r#"{"hooks":null}"#,
            r#"{"hooks":{"Stop":{}}}"#,
            r#"{"hooks":{"Stop":[{"hooks":[{"type":"command"}]}]}}"#,
        ] {
            fs::write(&file, bad).unwrap();
            assert!(installed(home, &exe).is_err());
            assert!(change(home, &exe, true).is_err());
            assert!(change(home, &exe, false).is_err());
            assert_eq!(fs::read_to_string(&file).unwrap(), bad);
        }
    }
}
