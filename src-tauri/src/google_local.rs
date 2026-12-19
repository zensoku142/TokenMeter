//! Antigravity 桌面端与 CLI 自行管理登录，TokenMeter 只请求用量与会员等级。
use crate::providers::{read, text, timestamp, Reading};
use chrono::Utc;
use serde_json::{json, Value};
use std::{
    fs,
    io::{Read, Write},
    net::{SocketAddr, TcpStream},
    os::windows::process::CommandExt,
    path::{Path, PathBuf},
    process::{Command, Stdio},
    thread,
    time::{Duration, Instant},
};
use windows_sys::Win32::{
    Foundation::CloseHandle,
    NetworkManagement::IpHelper::{GetExtendedTcpTable, TCP_TABLE_OWNER_PID_LISTENER},
    System::Threading::{
        OpenProcess, QueryFullProcessImageNameW, CREATE_NO_WINDOW,
        PROCESS_QUERY_LIMITED_INFORMATION,
    },
};
fn desktop(pid: u32) -> bool {
    let mut buf = vec![0u16; 32768];
    let mut len = buf.len() as u32;
    // 残留的 hub 文件可能指向已复用的 PID，须核对真实客户端安装目录。
    unsafe {
        let process = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
        if process.is_null() {
            return false;
        }
        let ok = QueryFullProcessImageNameW(process, 0, buf.as_mut_ptr(), &mut len);
        CloseHandle(process);
        if ok == 0 {
            return false;
        }
    }
    let image = PathBuf::from(String::from_utf16_lossy(&buf[..len as usize]));
    image
        .file_name()
        .is_some_and(|s| s.eq_ignore_ascii_case("language_server.exe"))
        && image
            .parent()
            .and_then(Path::file_name)
            .is_some_and(|s| s.eq_ignore_ascii_case("bin"))
        && image
            .ancestors()
            .nth(3)
            .is_some_and(|base| base.join("Antigravity.exe").is_file())
}
fn owns_listener(pid: u32, port: u16) -> bool {
    let mut size = 0;
    // 仅核对已公布的 IPv4 端口归属。连接建立后再核对，避免重启时将握手发往别的应用。
    let query =
        |ptr, len| unsafe { GetExtendedTcpTable(ptr, len, 0, 2, TCP_TABLE_OWNER_PID_LISTENER, 0) };
    if query(std::ptr::null_mut(), &mut size) != 122 || !(4..=4194304).contains(&size) {
        return false;
    }
    let mut buf = vec![0u32; size.div_ceil(4) as usize];
    if query(buf.as_mut_ptr().cast(), &mut size) != 0 {
        return false;
    }
    buf[1..].chunks_exact(6).take(buf[0] as usize).any(|row| {
        row[5] == pid && matches!(row[1], 0 | 0x0100007f) && u16::from_be(row[2] as u16) == port
    })
}
pub fn hub(root: &Path) -> Option<PathBuf> {
    let mut paths: Vec<_> = fs::read_dir(root.join("antigravity/daemon"))
        .ok()?
        .flatten()
        .filter(|entry| {
            entry.file_type().is_ok_and(|ty| ty.is_file())
                && entry.file_name().to_string_lossy().starts_with("hub_")
                && entry.path().extension().is_some_and(|s| s == "json")
        })
        .collect();
    paths.sort_by_key(|e| std::cmp::Reverse(e.metadata().and_then(|m| m.modified()).ok()));
    paths.into_iter().map(|e| e.path()).find(|path| {
        read(path.clone(), 8192)
            .ok()
            .and_then(|v| u32::try_from(v["pid"].as_u64()?).ok())
            .is_some_and(desktop)
    })
}
fn rpc(path: &Path, status: bool) -> Option<Value> {
    let descriptor = read(path.to_owned(), 8192).ok()?;
    let pid = u32::try_from(descriptor["pid"].as_u64()?).ok()?;
    let port = u16::try_from(descriptor["httpPort"].as_u64()?).ok()?;
    let token = text(&descriptor["csrfToken"]);
    if token.is_empty()
        || !token.bytes().all(|b| b.is_ascii_graphic())
        || port == 0
        || !desktop(pid)
    {
        return None;
    }
    let timeout = Duration::from_secs(if status { 2 } else { 5 });
    let mut stream =
        TcpStream::connect_timeout(&SocketAddr::from(([127, 0, 0, 1], port)), timeout).ok()?;
    if !owns_listener(pid, port) {
        return None;
    }
    stream.set_read_timeout(Some(timeout)).ok()?;
    stream.set_write_timeout(Some(timeout)).ok()?;
    let method = if status {
        "GetUserStatus"
    } else {
        "RetrieveUserQuotaSummary"
    };
    // HTTP/1.0 禁用分块传输，固定回环连接不使用环境代理或重定向。
    write!(stream,"POST /exa.language_server_pb.LanguageServerService/{method} HTTP/1.0\r\nHost: 127.0.0.1:{port}\r\nContent-Type: application/json\r\nConnect-Protocol-Version: 1\r\nX-Codeium-Csrf-Token: {token}\r\nContent-Length: 2\r\nConnection: close\r\n\r\n{{}}").ok()?;
    let mut raw = String::new();
    stream
        .take(1024 * 1024 + 8192)
        .read_to_string(&mut raw)
        .ok()?;
    let (headers, body) = raw.split_once("\r\n\r\n")?;
    if headers.split_whitespace().nth(1) != Some("200") {
        return None;
    }
    let mut data: Value = serde_json::from_str(body).ok()?;
    if data["response"].is_object() {
        Some(data["response"].take())
    } else {
        Some(data)
    }
}
fn tier(payload: &Value) -> String {
    let s = payload.get("userStatus").unwrap_or(payload);
    // Starter 账号的旧 planInfo 可能仍是 Pro，实际 userTier 优先。
    for v in [
        &s["userTier"],
        &s["g1Tier"],
        &s["planStatus"]["planInfo"],
        &s["planInfo"],
    ] {
        let label = v
            .as_str()
            .or_else(|| v["name"].as_str())
            .or_else(|| v["planName"].as_str())
            .unwrap_or_default()
            .trim();
        if !label.is_empty() && label.len() <= 128 && !label.chars().any(char::is_control) {
            return label.into();
        }
        if v["id"] == "free-tier" {
            return "Free".into();
        }
    }
    String::new()
}
pub fn cli() -> Option<PathBuf> {
    [
        dirs::data_local_dir()?.join("agy/bin/agy.exe"),
        dirs::home_dir()?.join(".local/bin/agy.exe"),
    ]
    .into_iter()
    .find(|p| p.is_file())
}
fn run(exe: &Path, args: &[&str]) -> Option<Vec<u8>> {
    let mut child = Command::new(exe)
        .args(args)
        .current_dir(dirs::home_dir()?)
        .creation_flags(CREATE_NO_WINDOW)
        .stdin(Stdio::null())
        .stderr(Stdio::null())
        .stdout(Stdio::piped())
        .spawn()
        .ok()?;
    let out = child.stdout.take()?;
    let reader = thread::spawn(move || {
        let mut data = Vec::new();
        out.take(1048577).read_to_end(&mut data).ok()?;
        (data.len() <= 1048576).then_some(data)
    });
    let start = Instant::now();
    loop {
        if let Some(status) = child.try_wait().ok()? {
            return if status.success() {
                reader.join().ok()?
            } else {
                None
            };
        }
        if start.elapsed() > Duration::from_secs(15) {
            let _ = child.kill();
            let _ = child.wait();
            return None;
        }
        thread::sleep(Duration::from_millis(40))
    }
}
fn cli_quota(
    current: &dyn Fn() -> bool,
    run_cli: impl Fn(&[&str]) -> Option<Vec<u8>>,
) -> Option<Value> {
    // 桌面端超时和版本检查期间都可能关闭显示，每次启动子进程前重新确认。
    if !current() {
        return None;
    }
    // 旧 CLI 会把未知命令视为提示词。先确认版本支持只读 usage 命令。
    let version = String::from_utf8(run_cli(&["--version"])?).ok()?;
    let v = version
        .split(|c: char| !c.is_ascii_digit() && c != '.')
        .find_map(|s| {
            let mut p = s.split('.');
            Some((
                p.next()?.parse::<u32>().ok()?,
                p.next()?.parse::<u32>().ok()?,
                p.next()?.parse::<u32>().ok()?,
            ))
        })?;
    if v < (1, 5, 22) || !current() {
        return None;
    }
    let mut reply: Value = serde_json::from_slice(&run_cli(&["usage", "--json"])?).ok()?;
    if reply["status"] != "SUCCESS" || reply["command"]["name"] != "usage" {
        return None;
    }
    Some(reply["command"]["data"].take())
}
fn buckets(data: &Value) -> Value {
    let mut quota = json!({});
    for group in data["groups"]
        .as_array()
        .into_iter()
        .flatten()
        .chain(std::iter::once(data))
    {
        for b in group["buckets"].as_array().into_iter().flatten() {
            let Some(id) = b["bucketId"].as_str().or_else(|| b["id"].as_str()) else {
                continue;
            };
            if id.is_empty() || id.len() > 160 {
                continue;
            }
            quota[id] = json!({"remaining_fraction":b.get("remainingFraction").unwrap_or(&b["remaining_fraction"]),
                "remaining_amount":b.get("remainingAmount").unwrap_or(&b["remaining_amount"]),
                "reset_time":b.get("resetTime").unwrap_or(&b["reset_time"]),"disabled":b["disabled"]});
        }
    }
    quota
}
pub fn usage(
    root: &Path,
    source: &str,
    current: &dyn Fn() -> bool,
) -> Option<Result<Value, &'static str>> {
    // 显式选择时只查询该来源，避免桌面程序和命令行登录不同账号时意外切换。
    let desktop = if source == "cli" { None } else { hub(root) };
    if let Some(path) = &desktop {
        if let Some(quota) = rpc(path, false).map(|v| buckets(&v)).filter(usable) {
            let plan = rpc(path, true).as_ref().map(tier).unwrap_or_default();
            return Some(Ok(
                json!({"quota":quota,"plan":plan,"source":"Antigravity Desktop"}),
            ));
        }
    }
    if source == "desktop" {
        return Some(Err("DESKTOP_ERROR"));
    }
    // agy 独立查询自己的登录会话。不能把桌面端的套餐或上次余额拼入 CLI 的返回值。
    if let Some(path) = cli() {
        let quota = cli_quota(current, |args| run(&path, args))
            .map(|v| buckets(&v))
            .filter(usable);
        return Some(
            quota
                .map(|v| json!({"quota":v,"source":"Antigravity CLI"}))
                .ok_or("AGY_ERROR"),
        );
    }
    if source == "cli" {
        return Some(Err("AGY_MISSING"));
    }
    desktop.map(|_| Err("DESKTOP_ERROR"))
}
fn usable(quota: &Value) -> bool {
    quota.as_object().is_some_and(|values| {
        values.values().any(|b| {
            b["disabled"] != true
                && (b["remaining_fraction"]
                    .as_f64()
                    .is_some_and(|n| (0.0..=1.).contains(&n))
                    || b["remaining_amount"].as_f64().is_some()
                    || b["remaining_amount"]
                        .as_str()
                        .is_some_and(|s| s.parse::<u64>().is_ok()))
        })
    })
}
// 只取同一来源、同一账号、同一额度周期的实测序列，不能用本机预测样本替代平台历史。
fn magpie_history(data: &Value, account: &str, window: &str) -> Vec<f64> {
    let Some((_, record)) = data
        .as_object()
        .into_iter()
        .flatten()
        .find(|(key, _)| key.replace('|', "/").eq_ignore_ascii_case(account))
    else {
        return vec![];
    };
    let series = record["lines"]
        .as_array()
        .and_then(|lines| lines.iter().find(|line| line["name"] == window))
        .map(|line| &line["points"])
        .unwrap_or(&record[window]);
    let mut points = series
        .as_array()
        .into_iter()
        .flatten()
        .rev()
        .take(96)
        .filter_map(|pt| {
            let remaining = pt["left"].as_f64()?;
            let time = timestamp(&pt["at"])?;
            (0.0..=100.)
                .contains(&remaining)
                .then_some((time, remaining))
        })
        .collect::<Vec<_>>();
    points.sort_by_key(|p| p.0);
    points.into_iter().map(|p| p.1).collect()
}

pub fn magpie(source: &str, user: &str, r: &mut Reading) -> bool {
    let Some(home) = dirs::home_dir() else {
        return false;
    };
    let Ok(data) = read(home.join(".config/magpie/quotas.json"), 4194304) else {
        return false;
    };
    let Some(entries) = data.as_object() else {
        return false;
    };
    let mut matching = entries.iter().filter(|(k, v)| {
        let Some((kind, account)) = k.split_once('/') else {
            return false;
        };
        let card = &v["quota"];
        kind.eq_ignore_ascii_case(source)
            && !account.is_empty()
            && (user.is_empty() || user.eq_ignore_ascii_case(account))
            && card["disabled"] != true
            && card["provider"].as_str().is_none_or(|v| v == source)
            && card["user"]
                .as_str()
                .is_none_or(|v| v.eq_ignore_ascii_case(account))
    });
    let Some((account, entry)) = matching.next() else {
        return false;
    };
    if matching.next().is_some() {
        return false;
    }
    let card = &entry["quota"];
    let Some(at) = timestamp(&card["readAt"]).or_else(|| timestamp(&entry["at"])) else {
        return false;
    };
    if !(-60..=900).contains(&(Utc::now().timestamp() - at)) || !text(&card["error"]).is_empty() {
        return false;
    }
    let count = r.windows.len();
    let history = read(home.join(".config/magpie/quota-history.json"), 4194304).ok();
    for (i, w) in card["windows"].as_array().into_iter().flatten().enumerate() {
        let label = text(&w["name"]);
        if label.is_empty() || w["isText"] == true {
            continue;
        }
        let Some(left) = w["used"]
            .as_f64()
            .map(|n| 100. - n)
            .or_else(|| w["remaining"].as_f64())
        else {
            continue;
        };
        let reset = timestamp(&w["resetsAt"]).or_else(|| at.checked_add(w["resetSecs"].as_i64()?));
        let mins = entry["spans"][i]["span"]
            .as_u64()
            .map(|v| v / 60_000_000_000)
            .unwrap_or_else(|| match label {
                "5 hours" => 300,
                "7 days" => 10080,
                _ => 0,
            });
        let pool = text(&w["pool"]);
        let key = if pool.is_empty() {
            label.to_string()
        } else {
            format!("{pool} · {label}")
        };
        let group = match pool {
            "Claude & GPT" | "Claude and GPT models" => "Claude/GPT",
            _ => pool,
        };
        let title = match (group, mins) {
            ("Claude/GPT" | "Gemini", 300) => format!("{group} · 5h"),
            ("Claude/GPT" | "Gemini", 10080) => format!("{group} · 7d"),
            _ => key.clone(),
        };
        let index = r.windows.len();
        r.window(&title, left, reset, mins);
        if let (Some(data), Some(window)) = (&history, r.windows.get_mut(index)) {
            window.remaining_history = magpie_history(data, account, &key);
        }
    }
    if count == 0 && !r.windows.is_empty() {
        r.quota_source = "local_snapshot".into()
    }
    if count < r.windows.len() && r.plan.is_empty() {
        r.plan = text(&card["plan"]).chars().take(100).collect()
    }
    count < r.windows.len()
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn hiding_during_version_check_skips_the_usage_command() {
        let visible = std::cell::Cell::new(true);
        let result = cli_quota(&|| visible.get(), |args| {
            assert_eq!(args, ["--version"]);
            visible.set(false);
            Some(b"1.5.22".to_vec())
        });
        assert!(!visible.get());
        assert!(result.is_none());
    }

    #[test]
    fn desktop_only_never_tries_cli() {
        let empty = tempfile::tempdir().unwrap();
        assert_eq!(
            usage(empty.path(), "desktop", &|| true),
            Some(Err("DESKTOP_ERROR"))
        );
        let data = buckets(
            &json!({"groups":[{"buckets":[{"id":"gemini-weekly","remaining_fraction":1,"reset_time":"2026-12-21T00:00:00Z"}]}]}),
        );
        assert!(usable(&data));
        assert!(!usable(
            &json!({"unknown":{"disabled":true,"remaining_fraction":1}})
        ));
    }
    #[test]
    fn history_matches_only_the_requested_series() {
        let data = json!({"source|one":{"lines":[{"name":"7d","points":[{"at":2000,"left":52},{"at":1000,"left":59},{"at":2100,"left":122}]}]},"source/two":{"5h":[{"at":1200,"left":20}]}});
        assert_eq!(magpie_history(&data, "source/one", "7d"), [59., 52.]);
        assert_eq!(magpie_history(&data, "source/two", "5h"), [20.]);
        assert!(magpie_history(&data, "source/two", "7d").is_empty());
    }
    #[test]
    fn desktop_and_cli_use_same_window_names() {
        let v = buckets(
            &json!({"groups":[{"buckets":[{"bucketId":"a","remainingFraction":0.8}]}],"buckets":[{"id":"b","remaining_fraction":0.9}]}),
        );
        assert_eq!(v["a"]["remaining_fraction"], 0.8);
        assert_eq!(v["b"]["remaining_fraction"], 0.9);
        assert_eq!(
            tier(
                &json!({"userStatus":{"userTier":{"name":"Starter"},"planInfo":{"planName":"Pro"}}})
            ),
            "Starter"
        )
    }
}
