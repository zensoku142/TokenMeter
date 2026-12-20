use crate::providers::Reading;
use std::{path::PathBuf, sync::mpsc, time::Duration};
use tauri::{AppHandle, Manager, WebviewUrl, WebviewWindow, WebviewWindowBuilder};

const BILLING: &str = "https://platform.openai.com/settings/organization/billing/overview";
const DOMAINS: &[&str] = &[
    "openai.com",
    "chatgpt.com",
    "accounts.google.com",
    "login.live.com",
    "login.microsoftonline.com",
    "appleid.apple.com",
    "account.apple.com",
];
// 仅记录被授权窗口拦下的主机名，用于验证失败时给出可排查的提示，不包含路径或参数。
static BLOCKED: std::sync::Mutex<Option<String>> = std::sync::Mutex::new(None);

fn note_blocked(url: &tauri::Url) {
    if let Ok(mut slot) = BLOCKED.lock() {
        if slot.is_none() {
            *slot = url.host_str().map(str::to_owned);
        }
    }
}

pub fn blocked_host() -> Option<String> {
    BLOCKED.lock().ok().and_then(|slot| slot.clone())
}

fn directory(profile: &str) -> Option<PathBuf> {
    let id = uuid::Uuid::parse_str(profile).ok()?.simple().to_string();
    (profile == id).then_some(dirs::data_local_dir()?.join("TokenSpider/openai").join(id))
}

// WebView2 关闭后仍会短暂占用文件。只清理本应用生成且不再被任何账户引用的目录。
pub fn discard_unused(app: &AppHandle, profile: &str) {
    let Some(path) = directory(profile) else {
        return;
    };
    let store = app.state::<crate::settings::Shared>().inner().clone();
    let profile = profile.to_owned();
    std::thread::spawn(move || {
        for delay in [1, 3, 20] {
            std::thread::sleep(Duration::from_secs(delay));
            if store
                .snapshot()
                .accounts
                .iter()
                .any(|account| account.fields.get("OPENAI_PROFILE") == Some(&profile))
            {
                return;
            }
            if !path.exists() || std::fs::remove_dir_all(&path).is_ok() {
                return;
            }
        }
    });
}

pub fn pending(app: &AppHandle) -> Option<WebviewWindow> {
    app.webview_windows()
        .into_values()
        .find(|w| w.label().starts_with("login-openai-"))
}

fn browser(app: &AppHandle, profile: &str, visible: bool) -> Result<WebviewWindow, &'static str> {
    let dir = directory(profile).ok_or("NOT_CONFIGURED")?;
    if !visible && !dir.is_dir() {
        return Err("AUTH_EXPIRED");
    }
    let label = if visible {
        format!("login-openai-{profile}")
    } else {
        format!("login-balance-{}", uuid::Uuid::new_v4())
    };
    // 每次授权独立保存 WebView2 会话。仅读取账单页显示的金额，不导出登录令牌。
    WebviewWindowBuilder::new(app, label, WebviewUrl::External(BILLING.parse().unwrap()))
        .title("TokenMeter · OpenAI API")
        .inner_size(980., 720.)
        .visible(visible)
        .focused(visible)
        .data_directory(dir)
        .devtools(false)
        .on_navigation(move |url| {
            let ok = super::allowed(url, DOMAINS);
            if !ok && visible {
                note_blocked(url);
            }
            ok
        })
        .on_new_window(move |url, _| {
            if visible {
                note_blocked(&url);
            }
            tauri::webview::NewWindowResponse::Deny
        })
        .build()
        .map_err(|_| "NETWORK_ERROR")
}

pub fn start(app: &AppHandle) -> Result<(), String> {
    if let Some(window) = pending(app) {
        let _ = window.show();
        return window.set_focus().map_err(|_| "无法打开登录页".into());
    }
    let profile = uuid::Uuid::new_v4().simple().to_string();
    if let Ok(mut slot) = BLOCKED.lock() {
        *slot = None;
    }
    let window = browser(app, &profile, true).map_err(|_| "无法创建独立登录窗口")?;
    let app = app.clone();
    window.on_window_event(move |event| {
        if matches!(event, tauri::WindowEvent::Destroyed) {
            discard_unused(&app, &profile);
        }
    });
    Ok(())
}

pub fn balance(window: &WebviewWindow, wait: bool) -> Result<Reading, &'static str> {
    let start = std::time::Instant::now();
    loop {
        let (tx, rx) = mpsc::channel();
        window
            .eval_with_callback(include_str!("openai-balance.js"), move |value| {
                let _ = tx.send(value);
            })
            .map_err(|_| "NETWORK_ERROR")?;
        let value = rx
            .recv_timeout(Duration::from_secs(2))
            .map_err(|_| "NETWORK_TIMEOUT")?;
        if let Ok(amount) = serde_json::from_str::<f64>(&value) {
            return Ok(Reading {
                balance: Some(amount),
                currency: "USD".into(),
                at: chrono::Utc::now().timestamp(),
                ..Default::default()
            });
        }
        if value == "\"login\"" {
            return Err("AUTH_EXPIRED");
        }
        if !wait || start.elapsed() >= Duration::from_secs(20) {
            return Err("NO_DATA");
        }
        std::thread::sleep(Duration::from_millis(500));
    }
}

// 登录成功或仍需引导时可能离开账单页（例如进入 chatgpt.com）。验证前先回到账单页，
// 等待页面完成跳转与渲染；已停留在账单页则保持原有无等待的快速校验。
pub fn verify(window: &WebviewWindow) -> Result<Reading, &'static str> {
    let on_billing = window.url().ok().is_some_and(|url| {
        url.as_str().starts_with(BILLING) && url.host_str() == Some("platform.openai.com")
    });
    if on_billing {
        return balance(window, false);
    }
    let _ = window.navigate(BILLING.parse().unwrap());
    balance(window, true)
}

pub fn refresh(app: &AppHandle, profile: &str) -> Result<Reading, &'static str> {
    let window = browser(app, profile, false)?;
    let result = balance(&window, true);
    let _ = window.destroy();
    result
}

#[cfg(test)]
mod tests {
    #[test]
    fn profile_paths_are_isolated() {
        assert!(super::directory(&uuid::Uuid::new_v4().simple().to_string()).is_some());
        for invalid in ["", "../other", "C:/", ".."] {
            assert!(super::directory(invalid).is_none());
        }
    }

    #[test]
    fn login_domains_allow_chatgpt_redirects() {
        let ok = |url: &str| crate::login::allowed(&url.parse().unwrap(), super::DOMAINS);
        assert!(ok(
            "https://platform.openai.com/settings/organization/billing/overview"
        ));
        assert!(ok("https://auth.openai.com/log-in"));
        assert!(ok("https://chatgpt.com/auth/login"));
        for domain in super::DOMAINS {
            for host in [domain.to_string(), format!("auth.{domain}")] {
                assert!(ok(&format!("https://{host}/")));
                for url in [
                    format!("http://{host}/"),
                    format!("https://{host}.example/"),
                    format!("https://{host}:8443/"),
                    format!("https://user@{host}/"),
                    format!("https://{host}@unrelated.example/"),
                ] {
                    assert!(!ok(&url), "{url}");
                }
            }
        }
    }
}
