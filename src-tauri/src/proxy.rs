//! 桌面端出站请求遵循用户实际生效的代理设置：环境变量优先，其次 Windows 系统代理。
use reqwest::{blocking::ClientBuilder, NoProxy, Proxy};

#[derive(Clone, Debug, Default, PartialEq, Eq)]
struct System {
    enabled: bool,
    server: String,
    bypass: String,
}

#[derive(Clone, Debug, Default)]
pub struct Setting {
    proxy: Option<String>,
    bypass: Option<String>,
}
impl Setting {
    fn new(proxy: Option<String>, bypass: Option<String>) -> Self {
        Self { proxy, bypass }
    }
    /// 缓存客户端时用于判断生效配置是否变化；系统代理开关或端口改变后需重建连接。
    pub fn key(&self) -> String {
        format!(
            "{}\n{}",
            self.proxy.as_deref().unwrap_or(""),
            self.bypass.as_deref().unwrap_or("")
        )
    }
    pub fn apply(&self, builder: ClientBuilder) -> ClientBuilder {
        let Some(url) = &self.proxy else {
            // 显式关闭 reqwest 自动读取的环境代理，避免与本模块的优先级判断不一致。
            return builder.no_proxy();
        };
        let Ok(proxy) = Proxy::all(url.as_str()) else {
            return builder.no_proxy();
        };
        let no_proxy = self.bypass.as_deref().and_then(NoProxy::from_string);
        builder.proxy(proxy.no_proxy(no_proxy))
    }
    pub fn resolve() -> Self {
        let env = |name: &str| {
            std::env::var(name)
                .ok()
                .filter(|value| !value.trim().is_empty())
        };
        let https = env("HTTPS_PROXY").or_else(|| env("https_proxy"));
        let all = env("ALL_PROXY").or_else(|| env("all_proxy"));
        let no = env("NO_PROXY").or_else(|| env("no_proxy"));
        resolve_with(
            https.as_deref(),
            all.as_deref(),
            no.as_deref(),
            read_system(),
        )
    }
}

fn read_system() -> System {
    use winreg::{enums::HKEY_CURRENT_USER, RegKey};
    let Ok(key) = RegKey::predef(HKEY_CURRENT_USER)
        .open_subkey(r"Software\Microsoft\Windows\CurrentVersion\Internet Settings")
    else {
        return System::default();
    };
    let enabled = key
        .get_value::<u32, _>("ProxyEnable")
        .map(|value| value != 0)
        .or_else(|_| {
            key.get_value::<String, _>("ProxyEnable")
                .map(|value| value.trim() == "1")
        })
        .unwrap_or(false);
    System {
        enabled,
        server: key.get_value::<String, _>("ProxyServer").unwrap_or_default(),
        bypass: key
            .get_value::<String, _>("ProxyOverride")
            .unwrap_or_default(),
    }
}

fn resolve_with(
    https_proxy: Option<&str>,
    all_proxy: Option<&str>,
    no_proxy: Option<&str>,
    system: System,
) -> Setting {
    let env_proxy = https_proxy
        .and_then(normalize_proxy)
        .or_else(|| all_proxy.and_then(normalize_proxy));
    let env_bypass = no_proxy.and_then(|value| normalize_bypass(value, ','));
    if let Some(proxy) = env_proxy {
        return Setting::new(Some(proxy), env_bypass);
    }
    if !system.enabled {
        return Setting::default();
    }
    let Some(proxy) = proxy_from_server(&system.server) else {
        return Setting::default();
    };
    let bypass = env_bypass.or_else(|| normalize_bypass(&system.bypass, ';'));
    Setting::new(Some(proxy), bypass)
}

/// Windows 的 ProxyServer 可能是 `host:port`，也可能是按协议分段的 `http=...;https=...;socks=...`。
/// 本地代理通常同时支持 HTTP CONNECT，因此 HTTPS 缺少独立配置时回退到通用或 HTTP 项。
fn proxy_from_server(server: &str) -> Option<String> {
    let mut common = None;
    let mut http = None;
    let mut https = None;
    for part in server.split(';') {
        let part = part.trim();
        if part.is_empty() {
            continue;
        }
        match part.split_once('=') {
            Some((key, value)) => {
                let value = value.trim();
                if value.is_empty() {
                    continue;
                }
                match key.trim().to_ascii_lowercase().as_str() {
                    "https" => https = Some(value.to_owned()),
                    "http" => http = Some(value.to_owned()),
                    _ => {}
                }
            }
            None if common.is_none() => common = Some(part.to_owned()),
            None => {}
        }
    }
    normalize_proxy(&https.or(common).or(http)?)
}

fn normalize_proxy(raw: &str) -> Option<String> {
    let raw = raw.trim().trim_matches('"');
    if raw.is_empty() || raw.chars().any(|c| c.is_control() || c.is_whitespace()) {
        return None;
    }
    let candidate = if raw.contains("://") {
        raw.to_owned()
    } else {
        format!("http://{raw}")
    };
    let url = reqwest::Url::parse(&candidate).ok()?;
    if !matches!(url.scheme(), "http" | "https") || url.host_str().is_none() {
        return None;
    }
    Some(url.to_string())
}

fn normalize_bypass(raw: &str, separator: char) -> Option<String> {
    fn push(items: &mut Vec<String>, item: &str) {
        if !item.is_empty() && !items.iter().any(|existing| existing == item) {
            items.push(item.to_owned());
        }
    }
    let mut items: Vec<String> = Vec::new();
    for part in raw.split(separator) {
        let part = part.trim();
        if part.is_empty() {
            continue;
        }
        if part.eq_ignore_ascii_case("<local>") {
            push(&mut items, "localhost");
            push(&mut items, "127.0.0.1");
            push(&mut items, "::1");
            continue;
        }
        push(&mut items, part.strip_prefix("*.").unwrap_or(part));
    }
    (!items.is_empty()).then(|| items.join(","))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn system(enabled: bool, server: &str, bypass: &str) -> System {
        System {
            enabled,
            server: server.into(),
            bypass: bypass.into(),
        }
    }

    #[test]
    fn windows_proxy_forms_and_bypass_are_normalized() {
        let plain = resolve_with(
            None,
            None,
            None,
            system(true, " 127.0.0.1:7890 ", r"<local>;*.openai.com;localhost"),
        );
        assert_eq!(plain.proxy.as_deref(), Some("http://127.0.0.1:7890/"));
        assert_eq!(
            plain.bypass.as_deref(),
            Some("localhost,127.0.0.1,::1,openai.com")
        );

        let scoped = resolve_with(
            None,
            None,
            None,
            system(
                true,
                "http=127.0.0.1:7890;https=127.0.0.1:7891;socks=127.0.0.1:1080",
                "",
            ),
        );
        assert_eq!(scoped.proxy.as_deref(), Some("http://127.0.0.1:7891/"));

        let http_only = resolve_with(
            None,
            None,
            None,
            system(true, "http=127.0.0.1:7890", ""),
        );
        assert_eq!(http_only.proxy.as_deref(), Some("http://127.0.0.1:7890/"));
    }

    #[test]
    fn disabled_or_invalid_proxy_falls_back_to_direct() {
        assert_eq!(
            resolve_with(
                None,
                None,
                None,
                system(false, "127.0.0.1:7890", "")
            )
            .proxy,
            None
        );
        assert_eq!(
            resolve_with(None, None, None, system(true, "socks=127.0.0.1:1080", "")).proxy,
            None
        );
        assert_eq!(
            resolve_with(None, None, None, system(true, "not a proxy", "")).proxy,
            None
        );
    }

    #[test]
    fn env_proxy_overrides_system_and_keeps_its_bypass() {
        let setting = resolve_with(
            Some("http://127.0.0.1:8888/"),
            Some("http://127.0.0.1:9999/"),
            Some("example.com, .internal"),
            system(true, "127.0.0.1:7890", "<local>"),
        );
        assert_eq!(setting.proxy.as_deref(), Some("http://127.0.0.1:8888/"));
        assert_eq!(setting.bypass.as_deref(), Some("example.com,.internal"));

        let all = resolve_with(
            None,
            Some("127.0.0.1:9999"),
            None,
            system(true, "127.0.0.1:7890", ""),
        );
        assert_eq!(all.proxy.as_deref(), Some("http://127.0.0.1:9999/"));

        let no_proxy = resolve_with(None, None, Some("example.com"), system(true, "127.0.0.1:7890", "<local>"));
        assert_eq!(no_proxy.proxy.as_deref(), Some("http://127.0.0.1:7890/"));
        assert_eq!(no_proxy.bypass.as_deref(), Some("example.com"));
    }

    #[test]
    fn invalid_env_proxy_falls_back_to_system_then_direct() {
        let setting = resolve_with(
            Some("socks5://127.0.0.1:1080"),
            None,
            None,
            system(true, "127.0.0.1:7890", ""),
        );
        assert_eq!(setting.proxy.as_deref(), Some("http://127.0.0.1:7890/"));
        let direct = resolve_with(Some("bad proxy"), None, None, System::default());
        assert_eq!(direct.proxy, None);
    }
}
