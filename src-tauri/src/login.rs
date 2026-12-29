use crate::{
    providers::Source,
    settings::{self, Account, Shared},
};
use std::collections::BTreeMap;
use tauri::{AppHandle, Manager, State, Url, WebviewUrl, WebviewWindowBuilder};
pub mod openai;

const AGENT:&str="Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/149.0.0.0 Safari/537.36 TokenMeter";
struct Site {
    dashboard: &'static str,
    usage: &'static str,
    domains: &'static [&'static str],
}
fn site(id: &str) -> Result<Site, String> {
    match id {
        "mimo" => Ok(Site {
            dashboard: "https://platform.xiaomimimo.com/console/usage",
            usage: "https://platform.xiaomimimo.com/api/v1/balance",
            domains: &["xiaomimimo.com", "xiaomi.com", "mi.com"],
        }),
        "trae" => Ok(Site {
            dashboard: "https://www.trae.cn/dashboard#usage",
            usage: "https://api.trae.cn/cloudide/api/v3/common/GetUserToken",
            domains: &["trae.cn", "doubao.com", "feishu.cn", "qq.com"],
        }),
        "workbuddy" => Ok(Site {
            dashboard: "https://www.workbuddy.cn/profile/plans-usage",
            usage: "https://www.workbuddy.cn/billing/meter/get-user-resource-summary",
            domains: &[
                "workbuddy.cn",
                "qq.com",
                "tencent.com",
                "weixin.com",
                "codebuddy.cn",
            ],
        }),
        "deepseek" => Ok(Site {
            dashboard: "https://platform.deepseek.com/usage",
            usage: "https://platform.deepseek.com/api/v0/users/get_user_summary",
            domains: &["deepseek.com", "accounts.google.com"],
        }),
        _ => Err("该平台需要手动授权".into()),
    }
}
fn allowed(url: &Url, domains: &[&str]) -> bool {
    url.scheme() == "https"
        && url.port().is_none()
        && url.username().is_empty()
        && url.password().is_none()
        && url.host_str().is_some_and(|host| {
            domains
                .iter()
                .any(|d| host == *d || host.ends_with(&format!(".{d}")))
        })
}
#[tauri::command]
pub async fn start_login(app: AppHandle, provider: String) -> Result<(), String> {
    if provider == "openai" {
        return openai::start(&app);
    }
    let site = site(&provider)?;
    let label = format!("login-{provider}");
    if let Some(window) = app.get_webview_window(&label) {
        let _ = window.show();
        return window.set_focus().map_err(|_| "无法打开登录页".into());
    }
    // 使用本应用的独立临时会话，不访问浏览器已有资料。远端页面不具备桌面 IPC 权限。
    let dir = tempfile::tempdir().map_err(|_| "无法创建隔离会话")?;
    let domains = site.domains;
    let login = WebviewWindowBuilder::new(
        &app,
        label,
        WebviewUrl::External(site.dashboard.parse().map_err(|_| "登录地址无效")?),
    )
    .title(format!("TokenMeter · {provider}"))
    .inner_size(980., 720.)
    .center()
    .incognito(true)
    .data_directory(dir.path().to_owned())
    .user_agent(AGENT)
    .devtools(false)
    .on_navigation(move |url| allowed(url, domains))
    .on_new_window(|_, _| tauri::webview::NewWindowResponse::Deny)
    .build()
    .map_err(|_| "无法创建独立登录窗口")?;
    let dir = std::sync::Mutex::new(Some(dir));
    login.on_window_event(move |event| {
        if matches!(event, tauri::WindowEvent::Destroyed) {
            dir.lock().unwrap().take();
        }
    });
    Ok(())
}
#[tauri::command]
pub fn cancel_login(app: AppHandle, provider: String) {
    if provider == "openai" {
        if let Some(window) = openai::pending(&app) {
            let _ = window.destroy();
        }
        return;
    }
    if site(&provider).is_ok() {
        if let Some(w) = app.get_webview_window(&format!("login-{provider}")) {
            let _ = w.destroy();
        }
    }
}

#[tauri::command]
pub async fn finish_login(
    app: AppHandle,
    store: State<'_, Shared>,
    account_id: Option<String>,
    provider: String,
    name: String,
    pinned: Option<bool>,
) -> Result<(), String> {
    if provider == "openai" {
        let window = openai::pending(&app).ok_or("请重新打开登录窗口")?;
        let profile = window
            .label()
            .trim_start_matches("login-openai-")
            .to_owned();
        let check = window.clone();
        tauri::async_runtime::spawn_blocking(move || openai::verify(&check))
            .await
            .map_err(|_| "验证线程已中断")?
            .map_err(|_| match openai::blocked_host() {
                Some(host) => {
                    format!("会话验证未通过，请检查登录或手动填写（授权窗口无法访问 {host}）")
                }
                None => "会话验证未通过，请检查登录或手动填写".into(),
            })?;
        if app.get_webview_window(window.label()).is_none() {
            return Err("登录已取消".into());
        }
        settings::save_connection(
            app,
            store,
            account_id,
            provider,
            name,
            BTreeMap::from([("OPENAI_PROFILE".into(), profile)]),
            pinned,
        )?;
        let _ = window.destroy();
        return Ok(());
    }
    let site = site(&provider)?;
    let label = format!("login-{provider}");
    let window = app.get_webview_window(&label).ok_or("请重新打开登录窗口")?;
    let destination: Url = site.usage.parse().map_err(|_| "登录地址无效")?;
    let page = window.url().map_err(|_| "登录页不可用")?;
    let dashboard: Url = site.dashboard.parse().map_err(|_| "登录地址无效")?;
    if page.origin() != dashboard.origin() {
        return Err("请先在独立窗口完成平台登录".into());
    }
    // 仅在用户确认后读取平台接口对应的会话。TRAE 的用量页与接口分属两个子域。
    let cookies = window
        .cookies_for_url(destination)
        .map_err(|_| "无法获取本次会话")?;
    let (key, cookie) = if provider == "trae" {
        let session = cookies.iter().find(|c| c.name() == "X-Cloudide-Session");
        (
            "SESSION",
            session.map(|c| c.value().to_owned()).unwrap_or_default(),
        )
    } else {
        (
            "COOKIE",
            cookies
                .iter()
                .map(|c| format!("{}={}", c.name(), c.value()))
                .collect::<Vec<_>>()
                .join("; "),
        )
    };
    if cookie.is_empty() {
        return Err("请先在独立窗口完成平台登录".into());
    }
    let mut fields = BTreeMap::from([(key.into(), cookie)]);
    if provider == "workbuddy" {
        fields.insert("USER_AGENT".into(), AGENT.into());
    }
    if provider == "mimo" {
        fields.insert("API_PLATFORM_PH".into(), String::new());
    }
    if provider == "deepseek" {
        // 切换网页登录不能保留旧账号的手动密钥，避免验证与保存时使用不同来源。
        fields.insert("AUTH".into(), String::new());
        fields.insert("API_KEY".into(), String::new());
    }
    let check = fields.clone();
    let kind = provider.clone();
    tauri::async_runtime::spawn_blocking(move || Source::verify(&kind, check))
        .await
        .map_err(|_| "验证线程已中断")?
        .map_err(|_| "会话验证未通过，请检查登录或手动填写")?;
    if app.get_webview_window(&label).is_none() {
        return Err("登录已取消".into());
    }
    settings::save_connection(
        app.clone(),
        store,
        account_id,
        provider,
        name,
        fields,
        pinned,
    )?;
    let _ = window.destroy();
    Ok(())
}

#[tauri::command]
pub async fn test_connection(
    app: AppHandle,
    store: State<'_, Shared>,
    account_id: Option<String>,
    provider: String,
    fields: BTreeMap<String, String>,
) -> Result<(), String> {
    if !settings::PROVIDERS.contains(&provider.as_str()) {
        return Err("NOT_CONFIGURED".into());
    }
    let previous = store
        .snapshot()
        .accounts
        .into_iter()
        .find(|a| Some(&a.id) == account_id.as_ref() && a.provider == provider);
    tauri::async_runtime::spawn_blocking(move || {
        let mut input = previous.as_ref().map(Account::values).unwrap_or_default();
        if provider == "openai" {
            if let Some(profile) = input.remove("OPENAI_PROFILE") {
                if fields.get("OPENAI_PROFILE") == Some(&profile) {
                    return openai::refresh(&app, &profile)
                        .map(|_| ())
                        .map_err(String::from);
                }
            }
        }
        input.extend(fields);
        input.retain(|_, v| !v.trim().is_empty());
        Source::verify(&provider, input).map_err(String::from)
    })
    .await
    .map_err(|_| "NETWORK_ERROR")?
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn login_host_rules_hold_for_every_configured_site_and_subdomain() {
        for provider in ["mimo", "trae", "workbuddy", "deepseek"] {
            let s = site(provider).unwrap();
            for url in [s.dashboard, s.usage] {
                assert!(allowed(&url.parse().unwrap(), s.domains));
            }
            for domain in s.domains {
                for prefix in ["", "login.", "account.member."] {
                    let host = format!("{prefix}{domain}");
                    for (url, ok) in [
                        (format!("https://{host}/"), true),
                        (format!("http://{host}/"), false),
                        (format!("https://{host}.invalid/"), false),
                        (format!("https://{host}:444/"), false),
                    ] {
                        assert_eq!(allowed(&url.parse().unwrap(), s.domains), ok);
                    }
                }
            }
        }
    }

    #[test]
    fn only_trusted_first_party_navigation() {
        let d = site("mimo").unwrap().domains;
        assert!(allowed(
            &"https://account.xiaomi.com/login".parse().unwrap(),
            d
        ));
        for url in [
            "http://platform.xiaomimimo.com",
            "https://xiaomi.com.invalid",
            "https://tauri.localhost",
            "https://localhost:1420",
            "https://xiaomi.com@unrelated.invalid",
        ] {
            assert!(!allowed(&url.parse().unwrap(), d))
        }
        assert!(site("arbitrary").is_err());
    }
}
