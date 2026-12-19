//! 让 Codex 判断每个 Hook 的信任状态。只查询 hooks/list，不改写授权记录。
use super::install;
use serde::Serialize;
use serde_json::{json, Value};
use std::{
    io::{BufRead, BufReader, Read, Write},
    os::windows::process::CommandExt,
    path::{Path, PathBuf},
    process::{Command, Stdio},
    sync::mpsc,
    thread,
    time::Duration,
};
use windows_sys::Win32::System::Threading::CREATE_NO_WINDOW;

#[derive(Default, Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Trust {
    #[default]
    Missing,
    Repair,
    Checking,
    Pending,
    Trusted,
    Disabled,
    Unavailable,
}

fn cli() -> Option<PathBuf> {
    let path = std::env::var_os("PATH").unwrap_or_default();
    dirs::data_local_dir()
        .map(|dir| dir.join("Programs/OpenAI/Codex/bin/codex.exe"))
        .into_iter()
        .chain(
            std::env::split_paths(&path)
                .filter(|p| p.is_absolute())
                .map(|p| p.join("codex.exe")),
        )
        .find(|p| p.is_file())
}

fn status(result: &Value, home: &Path, exe: &Path) -> Option<Trust> {
    let entry = &result["data"][0];
    if !entry["errors"].as_array()?.is_empty() {
        return None;
    }
    let rows = entry["hooks"].as_array()?;
    let group = install::group(exe).ok()?;
    let expected = &group["hooks"][0];
    let file = home.join("hooks.json");
    let mut trust = Trust::Trusted;
    for event in install::EVENTS {
        // hooks.json 使用 PascalCase，App Server 用 camelCase。项目或插件里的同名命令不能代替用户项。
        let mut name = event.to_string();
        name[..1].make_ascii_lowercase();
        let hook = rows.iter().find(|row| {
            row["eventName"] == name
                && row["source"] == "user"
                && row["sourcePath"]
                    .as_str()
                    .is_some_and(|s| install::same_file(Path::new(s), &file))
                && row["handlerType"] == "command"
                && install::same_command(&row["command"], &expected["command"])
                && row["timeoutSec"] == expected["timeout"]
                && row["statusMessage"] == expected["statusMessage"]
                && row["matcher"].is_null()
        })?;
        if !hook["enabled"].as_bool()? {
            return Some(Trust::Disabled);
        }
        match hook["trustStatus"].as_str()? {
            "trusted" => {}
            "untrusted" | "modified" => trust = Trust::Pending,
            _ => return None,
        }
    }
    Some(trust)
}

fn response(input: &mut impl BufRead, id: u64) -> Option<Value> {
    let mut line = String::new();
    while input.read_line(&mut line).ok()? > 0 {
        let mut message: Value = serde_json::from_str(&line).ok()?;
        if message["id"] == id {
            return message.get_mut("result").map(Value::take);
        }
        line.clear();
    }
    None
}

fn query(mut writer: impl Write, reader: impl Read) -> Option<Value> {
    let mut input = BufReader::new(reader.take(2 * 1024 * 1024));
    let client =
        json!({"name":"tokenmeter","title":"TokenMeter","version":env!("CARGO_PKG_VERSION")});
    writeln!(
        writer,
        "{}",
        json!({"method":"initialize","id":1,"params":{"clientInfo":client}})
    )
    .ok()?;
    response(&mut input, 1)?;
    writeln!(writer, "{}", json!({"method":"initialized","params":{}})).ok()?;
    writeln!(
        writer,
        "{}",
        json!({"method":"hooks/list","id":2,"params":{"cwds":[]}})
    )
    .ok()?;
    response(&mut input, 2)
}

fn probe(home: &Path, exe: &Path) -> Option<Trust> {
    // 空工作目录隔离项目配置。只用标准输入输出，不创建会话，不打开监听端口。
    let cwd = tempfile::tempdir().ok()?;
    let mut child = Command::new(cli()?)
        .args([
            "app-server",
            "--listen",
            "stdio://",
            "-c",
            "analytics.enabled=false",
            "-c",
            "check_for_update_on_startup=false",
            "-c",
            "cli_auth_credentials_store=\"file\"",
            "-c",
            "mcp_oauth_credentials_store=\"file\"",
        ])
        .current_dir(cwd.path())
        .env("CODEX_HOME", home)
        .creation_flags(CREATE_NO_WINDOW)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .ok()?;
    let (send, recv) = mpsc::channel();
    let writer = child.stdin.take()?;
    let reader = child.stdout.take()?;
    thread::spawn(move || {
        let _ = send.send(query(writer, reader));
    });
    // 旧版 CLI 或异常子进程可能一直不返回，超时后允许用户重试。
    let result = recv.recv_timeout(Duration::from_secs(10));
    let _ = child.kill();
    let _ = child.wait();
    status(&result.ok()??, home, exe)
}

pub(super) fn registration(home: &Path, exe: &Path) -> Result<Trust, String> {
    let info = install::inspect(home, exe)?;
    Ok(if info.installed {
        Trust::Checking
    } else if info.present {
        Trust::Repair
    } else {
        Trust::Missing
    })
}

pub(super) fn check(home: &Path, exe: &Path) -> Trust {
    match registration(home, exe) {
        Ok(Trust::Checking) => probe(home, exe).unwrap_or(Trust::Unavailable),
        Ok(status) => status,
        Err(_) => Trust::Unavailable,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn requires_all_four_user_hooks_with_matching_source_and_command() {
        let home = Path::new(r"C:\Example\.codex");
        let exe = Path::new(r"C:\Program Files\TokenMeter.exe");
        let command = install::group(exe).unwrap()["hooks"][0]["command"].clone();
        let rows = [
            "permissionRequest",
            "stop",
            "userPromptSubmit",
            "postToolUse",
        ]
        .map(|event| {
            json!({
                "eventName":event,"source":"user","sourcePath":home.join("hooks.json"),
                "handlerType":"command","command":command,"timeoutSec":5,"matcher":null,"statusMessage":"TokenMeter",
                "enabled":true,"trustStatus":"trusted"
            })
        });
        let mut result = json!({"data":[{"errors":[],"hooks":rows}]});
        assert_eq!(status(&result, home, exe), Some(Trust::Trusted));
        for (key, value, expected) in [
            ("trustStatus", json!("untrusted"), Some(Trust::Pending)),
            ("trustStatus", json!("modified"), Some(Trust::Pending)),
            ("enabled", json!(false), Some(Trust::Disabled)),
            ("source", json!("project"), None),
            ("sourcePath", json!("other"), None),
            ("command", json!("other.exe --codex-task-hook"), None),
            ("statusMessage", json!("Other"), None),
            ("eventName", json!("stop"), None),
            ("timeoutSec", json!(10), None),
            ("matcher", json!("Bash"), None),
        ] {
            let mut changed = result.clone();
            changed["data"][0]["hooks"][0][key] = value;
            assert_eq!(status(&changed, home, exe), expected, "{key}");
        }
        result["data"][0]["hooks"].as_array_mut().unwrap().pop();
        assert_eq!(status(&result, home, exe), None);
    }

    #[test]
    #[ignore = "需安装支持 hooks/list 的 Codex CLI。仅查询临时用户目录，不信任或执行 Hook"]
    fn isolated_codex_reports_pending() {
        let home = tempfile::tempdir().unwrap();
        let exe = Path::new(r"C:\Example\TokenMeter.exe");
        assert_eq!(check(home.path(), exe), Trust::Missing);
        install::change(home.path(), exe, true).unwrap();
        assert_eq!(check(home.path(), exe), Trust::Pending);
        install::change(home.path(), exe, false).unwrap();
        assert_eq!(check(home.path(), exe), Trust::Missing);
    }
}
