use crate::settings::Account;
#[path = "billing.rs"]
pub mod billing;
#[path = "credits.rs"]
pub mod credits;
use chrono::{DateTime, Utc};
use reqwest::blocking::{Client, RequestBuilder};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{collections::BTreeMap, fs::File, path::PathBuf, time::Duration};

type Fields = BTreeMap<String, String>;
type Result<T> = std::result::Result<T, &'static str>;
const INVALID: &str = "INVALID_RESPONSE";
const MISSING: &str = "NOT_CONFIGURED";

#[derive(Clone, Serialize, Deserialize, Debug)]
pub struct Window {
    pub title: String,
    pub remaining: f64,
    pub reset: Option<i64>,
    pub minutes: u64,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub remaining_history: Vec<f64>,
}

#[derive(Clone, Serialize, Deserialize, Debug)]
pub struct BalanceLevel {
    pub full: f64,
    pub official: bool,
}

#[derive(Clone, Default, Serialize, Deserialize, Debug)]
#[serde(default)]
pub struct Reading {
    pub at: i64,
    pub plan: String,
    pub unlimited: bool,
    pub windows: Vec<Window>,
    pub balance: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub balance_level: Option<BalanceLevel>,
    pub currency: String,
    pub metrics: BTreeMap<String, f64>,
    pub warning: String,
    pub quota_source: String,
}

pub(crate) fn text(value: &Value) -> &str {
    value.as_str().unwrap_or_default().trim()
}
fn number(v: &Value) -> Option<f64> {
    v.as_f64()
        .or_else(|| text(v).parse().ok())
        .filter(|n| n.is_finite())
}
pub(crate) fn timestamp(v: &Value) -> Option<i64> {
    let n = number(v)
        .map(|x| {
            if x > 1e11 {
                (x / 1000.) as i64
            } else {
                x as i64
            }
        })
        .or_else(|| {
            DateTime::parse_from_rfc3339(text(v))
                .ok()
                .map(|t| t.timestamp())
        })?;
    DateTime::from_timestamp(n, 0)
        .map(|t| t.timestamp())
        .filter(|&t| t > 0)
}
pub(crate) use crate::http::limited_json;
pub(crate) fn read(path: PathBuf, limit: u64) -> Result<Value> {
    let file = File::open(path).map_err(|_| MISSING)?;
    if file.metadata().map_err(|_| MISSING)?.len() > limit {
        return Err(INVALID);
    }
    limited_json(file, limit).map_err(|_| INVALID)
}
fn request(current: &dyn Fn() -> bool, builder: RequestBuilder) -> Result<Value> {
    // 月账单、翻页和超时重试可能持续多次请求，隐藏账户后不要再发送下一次。
    if !current() {
        return Err(MISSING);
    }
    // 第三方错误可能含 URL 参数或回显请求头，只返回稳定错误码。
    let res = builder.send().map_err(|e| {
        if e.is_timeout() {
            "NETWORK_TIMEOUT"
        } else {
            "NETWORK_ERROR"
        }
    })?;
    match res.status().as_u16() {
        200..=299 => {}
        401 => return Err("AUTH_EXPIRED"),
        403 => return Err("PERMISSION_DENIED"),
        429 => return Err("RATE_LIMITED"),
        500..=599 => return Err("SERVER_ERROR"),
        _ => return Err("HTTP_ERROR"),
    }
    let data: Value = limited_json(res, 8 * 1024 * 1024)?;
    if !data.is_object() || !data["error"].is_null() {
        return Err(INVALID);
    }
    Ok(data)
}
// 仅用于只读额度查询。短暂断连时补试一次，连续失败交回监控调度退避。
fn quota_request(mut get: impl FnMut() -> Result<Value>) -> Result<Value> {
    match get() {
        Err("NETWORK_TIMEOUT" | "NETWORK_ERROR") => {
            std::thread::sleep(Duration::from_millis(500));
            get()
        }
        result => result,
    }
}
fn platform(current: &dyn Fn() -> bool, builder: RequestBuilder) -> Result<Value> {
    let mut v = request(current, builder)?;
    for code in [&v["code"], &v["data"]["biz_code"]] {
        if !code.is_null() && number(code) != Some(0.) {
            return Err(if number(code) == Some(401.) {
                "AUTH_EXPIRED"
            } else {
                "API_ERROR"
            });
        }
    }
    if !v["data"].is_object() && !v["data"].is_array() {
        return Err(INVALID);
    }
    Ok(v["data"].take())
}
fn bearer(value: &str) -> String {
    let token = value.strip_prefix("Authorization:").unwrap_or(value).trim();
    if token.to_ascii_lowercase().starts_with("bearer ") {
        token.into()
    } else {
        format!("Bearer {token}")
    }
}
fn value<'a>(fields: &'a Fields, name: &str) -> &'a str {
    fields
        .get(name)
        .map(String::as_str)
        .unwrap_or_default()
        .trim()
}

impl Reading {
    pub(crate) fn window(&mut self, title: &str, remaining: f64, reset: Option<i64>, minutes: u64) {
        if (0.0..=100.).contains(&remaining) {
            self.windows.push(Window {
                title: title.into(),
                remaining,
                reset,
                minutes,
                remaining_history: Vec::new(),
            })
        }
    }
    fn money(&mut self, value: &Value, currency: &str) -> Result<()> {
        self.balance = Some(number(value).ok_or(INVALID)?);
        self.currency = currency.to_owned();
        Ok(())
    }
    fn metric(&mut self, name: &str, value: &Value) {
        if let Some(n) = number(value) {
            self.metrics.insert(name.into(), n);
        }
    }
    fn codex(&mut self, payload: &Value) {
        self.plan = text(&payload["plan_type"]).into();
        let credits = &payload["credits"];
        if credits["has_credits"] == true {
            self.unlimited = credits["unlimited"] == true;
            if !self.unlimited {
                self.metric("Credits", &credits["balance"])
            }
        }
        let mut push = |item: &Value, label: &str| {
            for name in ["primary_window", "secondary_window"] {
                let win = &item[name];
                let (Some(used), Some(reset)) =
                    (number(&win["used_percent"]), timestamp(&win["reset_at"]))
                else {
                    continue;
                };
                let mins = win["limit_window_seconds"].as_u64().unwrap_or_default() / 60;
                let period = match mins {
                    300 => "5h".into(),
                    10080 => "7d".into(),
                    0 => "Codex".into(),
                    n if n % 60 == 0 => format!("{}h", n / 60),
                    n => format!("{n}m"),
                };
                self.window(
                    format!("{label} {period}").trim(),
                    100. - used.clamp(0., 100.),
                    Some(reset),
                    mins,
                );
            }
        };
        push(&payload["rate_limit"], "");
        for extra in payload["additional_rate_limits"]
            .as_array()
            .into_iter()
            .flatten()
        {
            let label = extra["limit_name"]
                .as_str()
                .unwrap_or_else(|| text(&extra["metered_feature"]));
            push(&extra["rate_limit"], label);
        }
    }
    fn claude(&mut self, payload: &Value, snapshot: bool) {
        let limits = if snapshot {
            &payload["rate_limits"]
        } else {
            payload
        };
        for (key, label, mins) in [
            ("five_hour", "5h", 300),
            ("seven_day", "7d", 10080),
            ("seven_day_sonnet", "Sonnet · 7d", 10080),
            ("seven_day_opus", "Opus · 7d", 10080),
            ("seven_day_routines", "Routines · 7d", 10080),
            ("seven_day_cowork", "Routines · 7d", 10080),
        ] {
            let v = &limits[key];
            if let Some(used) = v[if snapshot {
                "used_percentage"
            } else {
                "utilization"
            }]
            .as_f64()
            {
                if !self.windows.iter().any(|w| w.title == label) {
                    self.window(label, 100. - used, timestamp(&v["resets_at"]), mins)
                }
            }
        }
        for limit in limits["limits"].as_array().into_iter().flatten() {
            if limit["kind"] != "weekly_scoped" || limit["is_active"] == false {
                continue;
            }
            let model = &limit["scope"]["model"];
            let name = model["display_name"]
                .as_str()
                .unwrap_or_else(|| text(&model["id"]));
            let label = if name.eq_ignore_ascii_case("all models") {
                "7d".into()
            } else {
                format!("{name} · 7d")
            };
            if !name.is_empty() && !self.windows.iter().any(|w| w.title == label) {
                if let Some(n) = limit["percent"].as_f64() {
                    self.window(&label, 100. - n, timestamp(&limit["resets_at"]), 10080)
                }
            }
        }
    }
    fn gemini(&mut self, payload: &Value) {
        let mut models: BTreeMap<String, (f64, Option<i64>)> = BTreeMap::new();
        for bucket in payload["buckets"].as_array().into_iter().flatten() {
            let model = text(&bucket["modelId"]);
            let Some(left) = bucket["remainingFraction"]
                .as_f64()
                .filter(|n| (0.0..=1.).contains(n))
            else {
                continue;
            };
            if model.is_empty() {
                continue;
            }
            let reset = timestamp(&bucket["resetTime"]);
            let old = models.entry(model.into()).or_insert((left, reset));
            // 同一模型多个资源桶取最紧限制，并列时须等所有限制恢复。
            if left < old.0
                || left == old.0 && (reset.is_none() || old.1.is_some() && reset > old.1)
            {
                *old = (left, reset)
            }
        }
        for (model, (left, reset)) in models {
            self.window(&model, left * 100., reset, 0)
        }
    }
    fn antigravity(&mut self, quota: &Value) {
        let Some(entries) = quota.as_object().filter(|v| v.len() <= 64) else {
            return;
        };
        let order = ["gemini-5h", "gemini-weekly", "3p-5h", "3p-weekly"];
        for key in order.into_iter().chain(
            entries
                .keys()
                .map(String::as_str)
                .filter(|id| !order.contains(id)),
        ) {
            let v = &quota[key];
            if v["disabled"] == true {
                continue;
            }
            let (name, minutes) = match key {
                "gemini-5h" => ("Gemini · 5h", 300),
                "gemini-weekly" => ("Gemini · 7d", 10080),
                "3p-5h" => ("Claude/GPT · 5h", 300),
                "3p-weekly" => ("Claude/GPT · 7d", 10080),
                _ => (key, 0),
            };
            if let Some(fraction) = v["remaining_fraction"].as_f64() {
                self.window(name, fraction * 100., timestamp(&v["reset_time"]), minutes)
            } else {
                self.metric(name, &v["remaining_amount"])
            }
        }
    }
}

pub struct Source<'a> {
    current: &'a dyn Fn() -> bool,
    provider: String,
    fields: Fields,
    snapshot: Option<Value>,
    pub scope: String,
}
impl<'a> Source<'a> {
    // 令牌轮换不应切断同一账户的曲线。身份缺失时沿用原有凭据缓存的隔离边界。
    pub(crate) fn codex_history_key(&self, id: &str) -> String {
        let identity = ["ACCOUNT", "CC_SWITCH_ACCOUNT_ID"]
            .into_iter()
            .find_map(|field| self.fields.get(field).filter(|s| !s.is_empty()))
            .unwrap_or(&self.scope);
        format!("{:x}", Sha256::digest(format!("codex\0{id}\0{identity}")))
    }

    pub fn resolve(account: &Account, current: &'a dyn Fn() -> bool) -> Result<Self> {
        Self::prepare(account, account.values(), current)
    }
    pub(crate) fn verify(provider: &str, fields: Fields) -> Result<()> {
        if fields.contains_key("CC_SWITCH_ACCOUNT_ID") {
            return Err("CC_SWITCH_OFFLINE");
        }
        let account = Account {
            provider: provider.into(),
            ..Default::default()
        };
        // 手动测试连接时账户可能尚未保存，没有对应的定时任务。
        Self::prepare(&account, fields, &|| true)?
            .fetch()
            .map(|_| ())
    }
    fn prepare(
        account: &Account,
        mut fields: Fields,
        current: &'a dyn Fn() -> bool,
    ) -> Result<Self> {
        let mut snapshot = None;
        let home = dirs::home_dir().ok_or(MISSING)?;
        let path =
            |name: &str, default: PathBuf| fields.get(name).map(PathBuf::from).unwrap_or(default);
        let mut cacheable = true;
        match account.provider.as_str() {
            "codex" if fields.contains_key("CC_SWITCH_ACCOUNT_ID") => {}
            "codex" => {
                let dir = path(
                    "HOME",
                    std::env::var_os("CODEX_HOME")
                        .map(PathBuf::from)
                        .unwrap_or_else(|| home.join(".codex")),
                );
                let json = read(
                    if dir
                        .file_name()
                        .is_some_and(|name| name.eq_ignore_ascii_case("auth.json"))
                        && !dir.is_dir()
                    {
                        dir
                    } else {
                        dir.join("auth.json")
                    },
                    2 * 1024 * 1024,
                )?;
                let tokens = &json["tokens"];
                if text(&tokens["access_token"]).is_empty() {
                    return Err(MISSING);
                }
                fields.insert("ACCESS_TOKEN".into(), text(&tokens["access_token"]).into());
                fields.insert("ACCOUNT".into(), text(&tokens["account_id"]).into());
            }
            "claude" | "antigravity" => {
                let claude = account.provider == "claude";
                let dir = if claude {
                    std::env::var_os("CLAUDE_CONFIG_DIR")
                        .map(PathBuf::from)
                        .unwrap_or_else(|| home.join(".claude"))
                } else {
                    home.join(".gemini")
                };
                let login = path(
                    "CREDENTIALS_FILE",
                    dir.join(if claude {
                        ".credentials.json"
                    } else {
                        "oauth_creds.json"
                    }),
                );
                let file = path(
                    "STATUSLINE_FILE",
                    dir.join(if claude {
                        "tokenmeter-usage.json"
                    } else {
                        "antigravity-cli/tokenmeter-usage.json"
                    }),
                );
                let explicit = fields.contains_key("STATUSLINE_FILE");
                let mode = value(&fields, "ANTIGRAVITY_SOURCE");
                let selected = !claude && matches!(mode, "cli" | "desktop");
                let automatic = !claude && !explicit && !fields.contains_key("MAGPIE_USER");
                // 桌面进程退出后 hub 文件可能尚在。只使用实际可读的来源，不能把别的会话当成缓存。
                let native = (selected || automatic)
                    .then(|| crate::google_local::usage(&dir, mode, current))
                    .flatten();
                // 可选 CLI 未登录时，保留原来已经配置好的本机快照或 Gemini CLI。
                let native = if !selected
                    && matches!(native, Some(Err(_)))
                    && (file.is_file()
                        || login.is_file()
                        || fields.contains_key("ACCESS_TOKEN")
                        || fields.contains_key("CREDENTIALS_FILE"))
                {
                    None
                } else {
                    native
                };
                if let Some(native) = native {
                    cacheable = false;
                    snapshot = Some(native?);
                } else if explicit
                    || file.is_file()
                        && ((!claude && !fields.contains_key("MAGPIE_USER"))
                            || claude
                                && !login.exists()
                                && !fields.contains_key("ACCESS_TOKEN")
                                && !fields.contains_key("CREDENTIALS_FILE"))
                {
                    let data = read(file, 65536)?;
                    let stamp = timestamp(&data["observed_at"]).ok_or(INVALID)?;
                    if data["schema_version"] != 1 || (!claude && data["product"] != "antigravity")
                    {
                        return Err(INVALID);
                    }
                    if !(-60..=900).contains(&(Utc::now().timestamp() - stamp)) {
                        return Err("STALE_DATA");
                    }
                    cacheable = !text(&data["account_scope"]).is_empty();
                    fields.insert("ACCOUNT".into(), text(&data["account_scope"]).into());
                    fields.insert("QUOTA_SOURCE".into(), "local_snapshot".into());
                    snapshot = Some(data)
                }
                let magpie = !claude && home.join(".config/magpie/quotas.json").is_file();
                if magpie {
                    cacheable = false
                }
                let cli_allowed = if selected {
                    false
                } else if claude {
                    snapshot.is_none()
                } else {
                    read(dir.join("settings.json"), 65536).map_or(true, |v| {
                        !matches!(
                            text(&v["security"]["auth"]["selectedType"]),
                            "api-key" | "gemini-api-key" | "vertex-ai"
                        )
                    })
                };
                if cli_allowed
                    && !fields.contains_key("ACCESS_TOKEN")
                    && (login.is_file() || snapshot.is_none() && !magpie)
                {
                    let data = read(login, 65536)?;
                    if data["expiry_date"]
                        .as_i64()
                        .is_some_and(|v| v <= Utc::now().timestamp_millis())
                        && snapshot.is_none()
                        && !magpie
                    {
                        return Err("AUTH_EXPIRED");
                    }
                    let token = if claude {
                        &data["claudeAiOauth"]["accessToken"]
                    } else {
                        &data["access_token"]
                    };
                    if text(token).is_empty() {
                        return Err(MISSING);
                    }
                    if claude {
                        fields.insert(
                            "PLAN".into(),
                            text(&data["claudeAiOauth"]["subscriptionType"]).into(),
                        );
                    }
                    fields.insert("ACCESS_TOKEN".into(), text(token).into());
                }
            }
            "cursor" => {
                let file = path(
                    "GLOBAL_STORAGE",
                    dirs::data_dir()
                        .ok_or(MISSING)?
                        .join("Cursor/User/globalStorage"),
                )
                .join("state.vscdb");
                let db = rusqlite::Connection::open_with_flags(
                    file,
                    rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY,
                )
                .map_err(|_| MISSING)?;
                let token: String = db
                    .query_row(
                        "SELECT value FROM ItemTable WHERE key='cursorAuth/accessToken'",
                        [],
                        |r| r.get(0),
                    )
                    .map_err(|_| MISSING)?;
                if token.trim().is_empty() {
                    return Err(MISSING);
                }
                fields.insert("ACCESS_TOKEN".into(), token);
            }
            "deepseek"
                if !["API_KEY", "AUTH", "COOKIE"]
                    .iter()
                    .any(|k| fields.contains_key(*k)) =>
            {
                return Err(MISSING)
            }
            "openai" if fields.contains_key("OPENAI_PROFILE") => {}
            "openai" if !fields.contains_key("AUTH") || !fields.contains_key("ORGANIZATION") => {
                return Err(MISSING)
            }
            "mimo" | "workbuddy" if !fields.contains_key("COOKIE") => return Err(MISSING),
            "trae" if value(&fields, "SESSION").is_empty() => return Err(MISSING),
            "qoder" if value(&fields, "PAT").is_empty() => return Err(MISSING),
            _ => {}
        }
        // 缓存键绑定实际认证来源，CLI 切号后不得沿用另一个账号的历史。
        let scope = if cacheable {
            let bytes = serde_json::to_vec(&(&account.id, &fields)).map_err(|_| INVALID)?;
            format!("{:x}", Sha256::digest(bytes))
        } else {
            String::new()
        };
        Ok(Self {
            current,
            provider: account.provider.clone(),
            fields,
            snapshot,
            scope,
        })
    }
    fn client(&self) -> Result<Client> {
        // 两种连接超时各保留一个连接池。凭据只在单次请求上设置，代理或绕过列表变化时重建。
        type Pool = std::sync::Mutex<Option<(crate::proxy::Setting, Client)>>;
        static OPENAI: Pool = Pool::new(None);
        static STANDARD: Pool = Pool::new(None);
        let openai = matches!(self.provider.as_str(), "codex" | "openai");
        let proxy = crate::proxy::Setting::resolve();
        let pool = if openai { &OPENAI } else { &STANDARD };
        let mut cached = pool.lock().unwrap_or_else(|e| e.into_inner());
        if let Some((setting, client)) = cached.as_ref() {
            if setting == &proxy {
                return Ok(client.clone());
            }
        }
        let client = proxy
            .apply(
                Client::builder()
                    .https_only(true)
                    .redirect(reqwest::redirect::Policy::none())
                    .user_agent("TokenMeter")
                    .timeout(Duration::from_secs(15))
                    .connect_timeout(Duration::from_secs(if openai { 8 } else { 4 })),
            )
            .build()
            .map_err(|_| "NETWORK_ERROR")?;
        *cached = Some((proxy, client.clone()));
        Ok(client)
    }
    fn mimo(&self, client: &Client, endpoint: &str, body: Option<Value>) -> RequestBuilder {
        let f = |key: &str| value(&self.fields, key);
        let mut cookie = f("COOKIE").trim_start_matches("Cookie:").trim().to_owned();
        let inline = cookie
            .split(';')
            .find_map(|v| v.trim().strip_prefix("api-platform_ph="));
        let ph = inline
            .unwrap_or_else(|| f("API_PLATFORM_PH"))
            .trim_matches('"')
            .replace("%2F", "/")
            .replace("%3D", "=");
        // 旧字段的名称或其他值也可能包含这个子串，只有完整同名项才优先于独立配置。
        if !ph.is_empty() && inline.is_none() {
            cookie.push_str(&format!("; api-platform_ph=\"{ph}\""))
        }
        let url = format!("https://platform.xiaomimimo.com/api/v1/{endpoint}");
        let mut q = if let Some(body) = body {
            client.post(url).json(&body)
        } else {
            client.get(url)
        }
        .header("Cookie", cookie)
        .header("Referer", "https://platform.xiaomimimo.com/console/usage")
        .header("x-timezone", "Asia/Shanghai");
        if !ph.is_empty() {
            q = q.query(&[("api-platform_ph", ph)])
        }
        q
    }
    pub fn fetch(&self) -> Result<Reading> {
        let client = self.client()?;
        let f = |key: &str| value(&self.fields, key);
        let token = f("ACCESS_TOKEN");
        let mut r = Reading {
            quota_source: f("QUOTA_SOURCE").to_owned(),
            ..Default::default()
        };
        match self.provider.as_str() {
            "codex" => r.codex(&quota_request(|| {
                let mut q = client
                    .get("https://chatgpt.com/backend-api/wham/usage")
                    .bearer_auth(token)
                    .header("originator", "Codex Desktop");
                if !f("ACCOUNT").is_empty() {
                    q = q.header("ChatGPT-Account-Id", f("ACCOUNT"))
                }
                request(self.current, q)
            })?),
            "claude" => {
                r.plan = f("PLAN").into();
                if let Some(s) = &self.snapshot {
                    r.claude(s, true)
                } else {
                    r.claude(
                        &request(
                            self.current,
                            client
                                .get("https://api.anthropic.com/api/oauth/usage")
                                .bearer_auth(token)
                                .header("anthropic-beta", "oauth-2025-04-20")
                                .header("User-Agent", "claude-code/2.1.0"),
                        )?,
                        false,
                    )
                }
            }
            "cursor" => {
                let rpc = |method: &str| {
                    request(
                        self.current,
                        client
                            .post(format!(
                                "https://api2.cursor.sh/aiserver.v1.DashboardService/{method}"
                            ))
                            .header("Connect-Protocol-Version", "1")
                            .bearer_auth(token)
                            .json(&json!({})),
                    )
                };
                let v = rpc("GetCurrentPeriodUsage")?;
                let p = &v["planUsage"];
                let used = number(&p["autoPercentUsed"])
                    .or_else(|| number(&p["totalPercentUsed"]))
                    .or_else(|| {
                        let limit = number(&p["limit"]).filter(|n| *n > 0.)?;
                        Some(number(&p["includedSpend"])? / limit * 100.)
                    })
                    .ok_or(INVALID)?;
                r.window(
                    "Monthly",
                    100. - used.clamp(0., 100.),
                    timestamp(&v["billingCycleEnd"]),
                    0,
                );
                if let Ok(plan) = rpc("GetPlanInfo") {
                    r.plan = text(&plan["planInfo"]["planName"]).into()
                }
                for key in ["autoPercentUsed", "apiPercentUsed"] {
                    if let Some(pct) = number(&p[key]) {
                        r.metrics.insert(key.into(), pct.clamp(0., 100.));
                    }
                }
                for key in [
                    "includedSpend",
                    "limit",
                    "bonusSpend",
                    "autoSpend",
                    "apiSpend",
                ] {
                    if let Some(n) = number(&p[key]) {
                        r.metrics.insert(key.into(), n / 100.);
                    }
                }
            }
            "antigravity" => {
                if let Some(s) = &self.snapshot {
                    if r.quota_source.is_empty() {
                        r.quota_source = text(&s["source"]).to_owned();
                    }
                    r.plan = text(&s["plan"]).into();
                    r.antigravity(&s["quota"]);
                } else {
                    crate::google_local::magpie("antigravity", f("MAGPIE_USER"), &mut r);
                }
                let selected = matches!(f("ANTIGRAVITY_SOURCE"), "cli" | "desktop");
                if !selected {
                    crate::google_local::magpie("gemini-web", f("WEB_MAGPIE_USER"), &mut r);
                }
                if !selected && !token.is_empty() {
                    if let Err(e) = google(self.current, &client, token, f("PROJECT_ID"), &mut r) {
                        if r.windows.is_empty() && r.metrics.is_empty() {
                            return Err(e);
                        }
                        r.warning = e.into();
                    }
                }
            }
            "openai" => {
                let v = quota_request(|| {
                    request(
                        self.current,
                        client
                            .get("https://api.openai.com/v1/dashboard/billing/credit_grants")
                            .header("Authorization", bearer(f("AUTH")))
                            .header("OpenAI-Organization", f("ORGANIZATION")),
                    )
                })?;
                r.money(&v["total_available"], "USD")?
            }
            "deepseek" => deepseek(self.current, &client, &self.fields, &mut r)?,
            "mimo" => {
                let get =
                    |endpoint: &str| platform(self.current, self.mimo(&client, endpoint, None));
                let v = get("balance")?;
                r.money(&v["balance"], v["currency"].as_str().unwrap_or("CNY"))?;
                if let Ok(stats) = get("usage") {
                    r.metric("month_cost", &stats["costUsage"]["currentMonthCost"]);
                    r.metric("month_tokens", &stats["tokenUsage"]["totalToken"]);
                }
            }
            "trae" | "qoder" => self.credit_balance(&client, &mut r)?,
            "workbuddy" => {
                let v = platform(
                    self.current,
                    self.workbuddy_request(&client, "get-user-resource-summary")?,
                )?;
                r.money(&v["TotalCredits"], "credits")?;
                for g in v["CreditGroups"].as_array().into_iter().flatten() {
                    let amount = number(&g["CycleRemainCapacity"]).ok_or(INVALID)?;
                    if amount < 0. || amount > number(&g["CycleTotalCapacity"]).ok_or(INVALID)? {
                        return Err(INVALID);
                    }
                    let kind = text(&g["Kind"]);
                    *r.metrics.entry(kind.into()).or_default() += amount;
                    *r.metrics.entry(format!("{kind}_total")).or_default() +=
                        number(&g["CycleTotalCapacity"]).ok_or(INVALID)?;
                }
            }
            _ => return Err(MISSING),
        }
        if !r.unlimited && r.balance.is_none() && r.windows.is_empty() && r.metrics.is_empty() {
            return Err("NO_DATA");
        }
        r.at = Utc::now().timestamp();
        Ok(r)
    }
}

fn google(
    current: &dyn Fn() -> bool,
    client: &Client,
    token: &str,
    project: &str,
    r: &mut Reading,
) -> Result<()> {
    let call = |method: &str, body: Value| {
        request(
            current,
            client
                .post(format!(
                    "https://cloudcode-pa.googleapis.com/v1internal:{method}"
                ))
                .bearer_auth(token)
                .json(&body),
        )
    };
    let mut project = project.to_owned();
    if project.is_empty() {
        let status = call(
            "loadCodeAssist",
            json!({"metadata":{"ideType":"IDE_UNSPECIFIED","platform":"PLATFORM_UNSPECIFIED","pluginType":"GEMINI"}}),
        )?;
        let p = &status["cloudaicompanionProject"];
        project = p
            .as_str()
            .or_else(|| p["id"].as_str())
            .or_else(|| p["projectId"].as_str())
            .ok_or("PROJECT_REQUIRED")?
            .into();
        let tier = if status["paidTier"].is_object() {
            &status["paidTier"]
        } else {
            &status["currentTier"]
        };
        if r.plan.is_empty() {
            r.plan = tier["name"]
                .as_str()
                .unwrap_or_else(|| text(&tier["id"]))
                .into()
        }
    }
    r.gemini(&call("retrieveUserQuota", json!({"project":project}))?);
    Ok(())
}
fn deepseek(
    current: &dyn Fn() -> bool,
    client: &Client,
    fields: &Fields,
    r: &mut Reading,
) -> Result<()> {
    let f = |key: &str| value(fields, key);
    let cny = |v: &Value, key: &str| {
        v.as_array()?
            .iter()
            .find(|o| o["currency"] == "CNY")
            .and_then(|o| number(&o[key]))
    };
    if !f("API_KEY").is_empty() {
        match request(
            current,
            client
                .get("https://api.deepseek.com/user/balance")
                .bearer_auth(f("API_KEY")),
        )
        .and_then(|v| cny(&v["balance_infos"], "total_balance").ok_or(INVALID))
        {
            Ok(n) => r.balance = Some(n),
            Err(e) if f("AUTH").is_empty() && f("COOKIE").is_empty() => return Err(e),
            Err(e) => r.warning = e.into(),
        }
    }
    r.currency = "CNY".into();
    if !f("AUTH").is_empty() || !f("COOKIE").is_empty() {
        let mut q = client
            .get("https://platform.deepseek.com/api/v0/users/get_user_summary")
            .header("x-client-platform", "web")
            .header("Referer", "https://platform.deepseek.com/usage");
        if !f("AUTH").is_empty() {
            q = q.header("Authorization", bearer(f("AUTH")))
        }
        if !f("COOKIE").is_empty() {
            q = q.header("Cookie", f("COOKIE"))
        }
        match platform(current, q) {
            Ok(data) => {
                let s = &data["biz_data"];
                if r.balance.is_none() {
                    r.balance = cny(&s["normal_wallets"], "balance")
                }
                if let Some(estimate) =
                    cny(&s["normal_wallets"], "token_estimation").filter(|n| *n > 0.)
                {
                    r.metrics.insert("balance_tokens".into(), estimate);
                }
                r.metric("month_cost", &s["monthly_costs"][0]["amount"]);
                r.metric("month_tokens", &s["monthly_token_usage"]);
                if let Some(cost) = cny(&s["total_costs"], "amount") {
                    r.metrics.insert("total_cost".into(), cost);
                }
            }
            Err(e) if r.balance.is_none() => return Err(e),
            Err(e) => r.warning = e.into(),
        }
    }
    r.balance.ok_or(INVALID)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Read;
    #[test]
    fn limited_json_matches_full_parse_for_all_splits_and_byte_limits() {
        for input in [
            r#"{"title":"余额😀","v":[1,2,null],"s":"a\nb"}"#,
            "[0,true] \n",
            "{}{}",
            "{}!",
            "{",
            "",
        ] {
            let bytes = input.as_bytes();
            let parsed = serde_json::from_slice::<Value>(bytes).map_err(|_| INVALID);
            for split in 0..=bytes.len() {
                for limit in 0..=bytes.len() + 1 {
                    let stream = bytes[..split].chain(&bytes[split..]);
                    let actual = limited_json::<Value>(stream, limit as u64);
                    if limit < bytes.len() {
                        assert_eq!(actual, Err(INVALID));
                    } else {
                        assert_eq!(actual, parsed);
                    }
                }
            }
        }
        let mut oversized = b"{} more bytes".as_slice();
        assert_eq!(limited_json::<Value>(&mut oversized, 2), Err(INVALID));
        assert_eq!(oversized, b"more bytes");
    }

    #[test]
    fn body_read_failures_are_distinct_from_malformed_json() {
        use std::io::{self, ErrorKind};
        struct Fail(ErrorKind);
        impl Read for Fail {
            fn read(&mut self, _: &mut [u8]) -> io::Result<usize> {
                Err(self.0.into())
            }
        }
        for (kind, code) in [
            (ErrorKind::TimedOut, "NETWORK_TIMEOUT"),
            (ErrorKind::ConnectionReset, "NETWORK_ERROR"),
            (ErrorKind::UnexpectedEof, "NETWORK_ERROR"),
        ] {
            for prefix in ["", "{", "{}"] {
                let stream = prefix.as_bytes().chain(Fail(kind));
                assert_eq!(limited_json::<Value>(stream, 2), Err(code));
            }
        }
    }

    #[test]
    #[ignore = "对比同一份合成 JSON 文件逐字节读取和分块读取的耗时"]
    fn local_json_performance() {
        use std::time::Instant;
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("synthetic.json");
        for count in [16, 1024] {
            let row = json!({"id":"sample","text":"x".repeat(480),"usage":42});
            let expected = Value::Array(vec![row; count]);
            let bytes = serde_json::to_vec(&expected).unwrap();
            std::fs::write(&path, &bytes).unwrap();
            let limit = 1024 * 1024;
            let mut times = [Vec::new(), Vec::new()];
            for round in 0..5 {
                for method in [round % 2, 1 - round % 2] {
                    let path = path.clone();
                    let start = Instant::now();
                    let data: Value = if method == 0 {
                        let file = File::open(path).unwrap();
                        assert!(file.metadata().unwrap().len() <= limit);
                        serde_json::from_reader(file.take(limit)).unwrap()
                    } else {
                        read(path, limit).unwrap()
                    };
                    times[method].push(start.elapsed().as_nanos());
                    assert_eq!(data, expected);
                }
            }
            for (mode, mut samples) in ["before", "after"].into_iter().zip(times) {
                samples.sort_unstable();
                println!(
                    "{} bytes {mode} median {} ns ({samples:?})",
                    bytes.len(),
                    samples[2]
                );
            }
        }
    }

    #[test]
    fn hidden_accounts_skip_followup_requests_before_sending() {
        let client = Client::builder().no_proxy().build().unwrap();
        // 故意使用无效地址，若绕过开关则会得到网络错误，测试本身不访问平台。
        assert_eq!(request(&|| false, client.get("invalid")), Err(MISSING));
        assert_eq!(platform(&|| false, client.get("invalid")), Err(MISSING));
    }

    #[test]
    fn quota_retries_network_failures_only_once() {
        let mut responses = [Err("NETWORK_TIMEOUT"), Ok(json!({"remaining": 60}))].into_iter();
        assert_eq!(
            quota_request(|| responses.next().unwrap()).unwrap()["remaining"],
            60
        );
        let mut failures = [Err("NETWORK_ERROR"), Err("NETWORK_TIMEOUT")].into_iter();
        assert_eq!(
            quota_request(|| failures.next().unwrap()),
            Err("NETWORK_TIMEOUT")
        );
        for code in ["AUTH_EXPIRED", "PERMISSION_DENIED", "RATE_LIMITED", INVALID] {
            let mut once = Some(Err(code));
            assert_eq!(quota_request(|| once.take().unwrap()), Err(code));
        }
    }
    #[test]
    fn mimo_cookie_and_query_follow_only_the_exact_field_of_each_account() {
        let client = Client::builder().no_proxy().build().unwrap();
        for id in ["first", "second", "first"] {
            for inline in ["", "api-platform_ph=\"new%2Fvalue%3D\"; "] {
                for outer in ["", "Cookie: "] {
                    let cookie = format!("{outer}{inline}account={id}; old_api-platform_ph=ignore");
                    let source = Source {
                        provider: "mimo".into(),
                        fields: Fields::from([
                            ("COOKIE".into(), cookie),
                            ("API_PLATFORM_PH".into(), format!("{id}/fallback")),
                        ]),
                        current: &|| true,
                        snapshot: None,
                        scope: id.into(),
                    };
                    for body in [None, Some(serde_json::json!({}))] {
                        let request = source.mimo(&client, "balance", body).build().unwrap();
                        let expected = if inline.is_empty() {
                            format!("{id}/fallback")
                        } else {
                            "new/value=".into()
                        };
                        assert_eq!(
                            request
                                .url()
                                .query_pairs()
                                .find(|(k, _)| k == "api-platform_ph")
                                .unwrap()
                                .1,
                            expected
                        );
                        let header = request.headers()["Cookie"].to_str().unwrap();
                        assert!(header.contains(&format!("account={id}")));
                        assert_eq!(
                            header
                                .split(';')
                                .filter(|p| p.trim().starts_with("api-platform_ph="))
                                .count(),
                            1
                        );
                        assert_eq!(request.headers()["x-timezone"], "Asia/Shanghai");
                    }
                }
            }
        }
    }

    #[test]
    fn codex_home_and_explicit_file_select_only_the_requested_fixture() {
        let temp = tempfile::tempdir().unwrap();
        let account = Account {
            provider: "codex".into(),
            ..Default::default()
        };
        for (name, id) in [("one", "a"), ("two 空格", "b"), ("auth.json", "c")] {
            let folder = temp.path().join(name);
            std::fs::create_dir(&folder).unwrap();
            for file in ["auth.json", "AUTH.JSON"] {
                let path = folder.join(file);
                let bytes = json!({"tokens":{"access_token":"synthetic","account_id":id}});
                std::fs::write(&path, bytes.to_string()).unwrap();
                for home in [&folder, &path] {
                    let fields =
                        Fields::from([("HOME".into(), home.to_string_lossy().into_owned())]);
                    let resolved = Source::prepare(&account, fields, &|| true).unwrap();
                    assert_eq!(resolved.fields["ACCOUNT"], id);
                }
            }
        }
    }

    #[test]
    fn codex_history_follows_account_not_rotating_access_token() {
        let mut source = Source {
            provider: "codex".into(),
            fields: Fields::from([("ACCOUNT".into(), "test-owner".into())]),
            current: &|| true,
            snapshot: None,
            scope: "first".into(),
        };
        let original = source.codex_history_key("slot");
        source.scope = "next".into();
        assert_eq!(source.codex_history_key("slot"), original);
        assert_ne!(source.codex_history_key("another-slot"), original);
        source.fields.insert("ACCOUNT".into(), "other-owner".into());
        assert_ne!(source.codex_history_key("slot"), original);
        source.fields.clear();
        let anonymous = source.codex_history_key("slot");
        source.scope = "different".into();
        assert_ne!(source.codex_history_key("slot"), anonymous);
    }

    #[test]
    fn codex_windows_do_not_treat_missing_as_full() {
        let mut r = Reading::default();
        r.codex(&json!({"rate_limit":{"primary_window":{"used_percent":32.5,"reset_at":1800000000,"limit_window_seconds":18000},"secondary_window":{"reset_at":1800000000}}}));
        assert_eq!(r.windows.len(), 1);
        assert_eq!(r.windows[0].remaining, 67.5);
        assert_eq!(r.windows[0].minutes, 300);
    }
    #[test]
    fn codex_unlimited_does_not_forge_percentages() {
        let mut r = Reading::default();
        r.codex(&json!({"credits":{"has_credits":true,"unlimited":true}}));
        assert!(r.unlimited && r.windows.is_empty() && r.metrics.is_empty());
    }
    #[test]
    fn google_uses_lowest_remaining_and_includes_snapshot() {
        let mut r = Reading::default();
        r.antigravity(&json!({"gemini-weekly":{"remaining_fraction":0.3},"gemini-5h":{"remaining_fraction":0.5}}));
        r.gemini(&json!({"buckets":[{"modelId":"a","remainingFraction":0.3},{"modelId":"a","remainingFraction":0.9},{"modelId":"b"}]}));
        assert_eq!(r.windows.len(), 3);
        assert_eq!(r.windows[0].remaining, 50.);
        assert_eq!(r.windows[2].remaining, 30.);
    }
    #[test]
    fn claude_missing_window_and_money_validation() {
        let mut r = Reading::default();
        r.claude(
            &json!({"five_hour":{"utilization":null},"seven_day":{"utilization":96}}),
            false,
        );
        assert_eq!(r.windows.len(), 1);
        assert_eq!(r.windows[0].remaining, 4.);
        assert!(r.money(&json!("NaN"), "USD").is_err());
        assert!(r.money(&json!(true), "USD").is_err());
        r.money(&json!("0.00"), "CNY").unwrap();
        assert_eq!(r.balance, Some(0.));
    }
}
