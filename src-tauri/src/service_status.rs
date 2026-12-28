//! 状态视图只按固定 ID 查询公开摘要。原版 serviceStatus.js 负责按来源解析和缓存。
use reqwest::{blocking::Client, redirect::Policy, StatusCode};
use serde::Deserialize;
use serde_json::Value;
use std::{io::Read, sync::LazyLock, time::Duration};
use tauri::WebviewWindow;

const UNAVAILABLE: &str = "服务状态不可用";
const MAX_BYTES: u64 = 2 * 1024 * 1024;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Source {
    id: String,
    page_url: String,
    summary_url: String,
    summary_format: Option<String>,
}

// 同一份随程序构建的名单供前端筛选和原生请求使用。页面无法传入 URL、请求头或正文。
fn source(id: &str) -> Result<&'static Source, &'static str> {
    static SOURCES: LazyLock<Vec<Source>> = LazyLock::new(|| {
        serde_json::from_str(include_str!(
            "../../third_party/token-monitor/src/electron/serviceStatusProviders.json"
        ))
        .unwrap_or_default()
    });
    SOURCES.iter().find(|s| s.id == id).ok_or(UNAVAILABLE)
}

fn body(source: &Source, status: StatusCode, reader: impl Read) -> Result<Value, &'static str> {
    // error_for_status 不会拒绝 3xx。重定向和错误页都不能解释为健康状态。
    if !status.is_success() {
        return Err(UNAVAILABLE);
    }
    if source.summary_format.as_deref() == Some("atom-feed") {
        let mut text = String::new();
        reader
            .take(MAX_BYTES + 1)
            .read_to_string(&mut text)
            .map_err(|_| UNAVAILABLE)?;
        if text.len() as u64 > MAX_BYTES {
            return Err(UNAVAILABLE);
        }
        return Ok(Value::String(text));
    }
    let data: Value = crate::providers::limited_json(reader, MAX_BYTES).map_err(|_| UNAVAILABLE)?;
    data.is_object().then_some(data).ok_or(UNAVAILABLE)
}

fn fetch(source: &Source) -> Result<Value, &'static str> {
    // 首次打开状态页才建立独立连接池，不复用登录会话。超时覆盖响应正文读取。
    static CLIENT: LazyLock<Result<Client, reqwest::Error>> = LazyLock::new(|| {
        crate::proxy::Setting::resolve()
            .apply(
                Client::builder()
                    .https_only(true)
                    .redirect(Policy::none())
                    .user_agent("TokenMeter")
                    .timeout(Duration::from_secs(5)),
            )
            .build()
    });
    let response = CLIENT
        .as_ref()
        .map_err(|_| UNAVAILABLE)?
        .get(&source.summary_url)
        .send()
        .map_err(|_| UNAVAILABLE)?;
    body(source, response.status(), response)
}

fn visible_main(window: &WebviewWindow) -> bool {
    window.label() == "main"
        && window.is_visible().unwrap_or(false)
        && !window.is_minimized().unwrap_or(true)
}

#[tauri::command]
pub async fn service_status(window: WebviewWindow, id: String) -> Result<Value, &'static str> {
    if !visible_main(&window) {
        return Err(UNAVAILABLE);
    }
    let item = source(&id)?;
    tauri::async_runtime::spawn_blocking(move || fetch(item))
        .await
        .map_err(|_| UNAVAILABLE)?
}

#[tauri::command]
pub fn open_service_status(window: WebviewWindow, id: String) -> Result<(), &'static str> {
    if !visible_main(&window) {
        return Err(UNAVAILABLE);
    }
    std::process::Command::new("explorer.exe")
        .arg(&source(&id)?.page_url)
        .spawn()
        .map(|_| ())
        .map_err(|_| "无法打开服务状态页")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn provider_ids_resolve_only_to_their_official_https_origin() {
        for id in [
            "claude",
            "openai",
            "opencode",
            "cursor",
            "factory",
            "kimi",
            "github",
            "zed",
            "deepseek",
            "devin",
            "minimax",
            "minimax-intl",
        ] {
            let item = source(id).unwrap();
            let page = reqwest::Url::parse(&item.page_url).unwrap();
            let summary = reqwest::Url::parse(&item.summary_url).unwrap();
            assert_eq!(page.scheme(), "https");
            assert_eq!(summary.origin(), page.origin());
            for url in [page, summary] {
                assert!(url.username().is_empty() && url.password().is_none());
                assert!(url.query().is_none() && url.fragment().is_none());
            }
        }
        for input in [
            "",
            "OPENAI",
            "https://status.openai.com",
            "openai/../",
            "openai?x=1",
        ] {
            assert!(source(input).is_err());
        }
    }

    #[test]
    fn only_successful_bounded_responses_reach_the_renderer() {
        let json = source("openai").unwrap();
        let atom = source("deepseek").unwrap();
        let raw = br#"{"status":{"indicator":"none"}}"#.as_slice();
        assert_eq!(
            body(json, StatusCode::OK, raw).unwrap()["status"]["indicator"],
            "none"
        );
        assert_eq!(
            body(atom, StatusCode::OK, "<feed/>".as_bytes()).unwrap(),
            "<feed/>"
        );
        assert!(body(json, StatusCode::OK, b"[]".as_slice()).is_err());
        assert!(body(json, StatusCode::OK, b"{".as_slice()).is_err());
        assert!(body(atom, StatusCode::OK, [0xff].as_slice()).is_err());
        for item in [json, atom] {
            assert!(body(item, StatusCode::FOUND, raw).is_err());
            assert!(body(item, StatusCode::FORBIDDEN, raw).is_err());
            let oversized = raw.chain(std::io::repeat(b' ').take(MAX_BYTES));
            assert!(body(item, StatusCode::OK, oversized).is_err());
        }
    }
}
