use crate::settings::Account;
#[path = "billing.rs"]
pub mod billing;
use chrono::{DateTime, Utc};
use reqwest::blocking::{Client, RequestBuilder};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{collections::BTreeMap, fs::File, io::Read, path::PathBuf, time::Duration};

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

#[derive(Clone, Default, Serialize, Deserialize, Debug)]
#[serde(default)]
pub struct Reading {
    pub at: i64,
    pub plan: String,
    pub unlimited: bool,
    pub windows: Vec<Window>,
    pub balance: Option<f64>,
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
pub(crate) fn read(path: PathBuf, limit: u64) -> Result<Value> {
    let file = File::open(path).map_err(|_| MISSING)?;
    if file.metadata().map_err(|_| MISSING)?.len() > limit {
        return Err(INVALID);
    }
    serde_json::from_reader(file.take(limit)).map_err(|_| INVALID)
}
fn request(builder: RequestBuilder) -> Result<Value> {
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
    let data: Value = serde_json::from_reader(res.take(8 * 1024 * 1024)).map_err(|_| INVALID)?;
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
fn platform(builder: RequestBuilder) -> Result<Value> {
    let mut v = request(builder)?;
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

pub struct Source {
    provider: String,
    fields: Fields,
    snapshot: Option<Value>,
    pub scope: String,
}
impl Source {
    pub fn resolve(account: &Account) -> Result<Self> {
        Self::prepare(account, account.values())
    }
    pub(crate) fn verify(provider: &str, fields: Fields) -> Result<()> {
        if fields.contains_key("CC_SWITCH_ACCOUNT_ID") {
            return Err("CC_SWITCH_OFFLINE");
        }
        let account = Account {
            provider: provider.into(),
            ..Default::default()
        };
        Self::prepare(&account, fields)?.fetch().map(|_| ())
    }
    fn prepare(account: &Account, mut fields: Fields) -> Result<Self> {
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
                    if dir.ends_with("auth.json") {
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
                    .then(|| crate::google_local::usage(&dir, mode))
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
            "nayuto" if !fields.contains_key("AUTH") => return Err(MISSING),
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
            provider: account.provider.clone(),
            fields,
            snapshot,
            scope,
        })
    }
    fn client(&self) -> Result<Client> {
        // 复用轮询间的 HTTPS 连接。凭据只在单次请求上设置，不放进共享客户端。
        // 代理可能随系统设置切换，按生效配置缓存，配置变化时重建客户端。
        let openai = matches!(self.provider.as_str(), "codex" | "openai");
        let proxy = crate::proxy::Setting::resolve();
        let build = || {
            proxy
                .apply(
                    Client::builder()
                        .https_only(true)
                        .redirect(reqwest::redirect::Policy::none())
                        .user_agent("TokenMeter")
                        .timeout(Duration::from_secs(15))
                        .connect_timeout(Duration::from_secs(if openai { 8 } else { 4 })),
                )
                .build()
                .map_err(|_| "NETWORK_ERROR")
        };
        if openai {
            static OPENAI_CLIENT: std::sync::Mutex<Option<(String, Client)>> =
                std::sync::Mutex::new(None);
            let mut cached = OPENAI_CLIENT
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            if let Some((key, client)) = cached.as_ref() {
                if key == &proxy.key() {
                    return Ok(client.clone());
                }
            }
            let client = build()?;
            *cached = Some((proxy.key(), client.clone()));
            return Ok(client);
        }
        build()
    }
    fn mimo(&self, client: &Client, endpoint: &str, body: Option<Value>) -> RequestBuilder {
        let f = |key: &str| value(&self.fields, key);
        let mut cookie = f("COOKIE").trim_start_matches("Cookie:").trim().to_owned();
        let ph = cookie
            .split(';')
            .find_map(|v| v.trim().strip_prefix("api-platform_ph="))
            .unwrap_or_else(|| f("API_PLATFORM_PH"))
            .trim_matches('"')
            .replace("%2F", "/")
            .replace("%3D", "=");
        if !ph.is_empty() && !cookie.contains("api-platform_ph=") {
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
                request(q)
            })?),
            "claude" => {
                r.plan = f("PLAN").into();
                if let Some(s) = &self.snapshot {
                    r.claude(s, true)
                } else {
                    r.claude(
                        &request(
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
                    if let Err(e) = google(&client, token, f("PROJECT_ID"), &mut r) {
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
                        client
                            .get("https://api.openai.com/v1/dashboard/billing/credit_grants")
                            .header("Authorization", bearer(f("AUTH")))
                            .header("OpenAI-Organization", f("ORGANIZATION")),
                    )
                })?;
                r.money(&v["total_available"], "USD")?
            }
            "nayuto" => {
                let get = |endpoint: &str| {
                    request(
                        client
                            .get(format!("https://nayutoai.xyz/portal/{endpoint}"))
                            .header("Authorization", bearer(f("AUTH"))),
                    )
                };
                let v = get("auth/me")?;
                if v["status"] != "active" {
                    return Err("ACCOUNT_INACTIVE");
                }
                r.money(&v["balance"], "USD")?;
                if let Ok(stats) = get("user/dashboard/stats") {
                    for k in ["today_cost", "today_tokens", "total_cost", "total_tokens"] {
                        r.metric(k, &stats[k])
                    }
                }
            }
            "deepseek" => deepseek(&client, &self.fields, &mut r)?,
            "mimo" => {
                let get = |endpoint: &str| platform(self.mimo(&client, endpoint, None));
                let v = get("balance")?;
                r.money(&v["balance"], v["currency"].as_str().unwrap_or("CNY"))?;
                if let Ok(stats) = get("usage") {
                    r.metric("month_cost", &stats["costUsage"]["currentMonthCost"]);
                    r.metric("month_tokens", &stats["tokenUsage"]["totalToken"]);
                }
            }
            "workbuddy" => {
                if f("USER_AGENT").is_empty() {
                    return Err(MISSING);
                }
                let v = platform(
                    client
                        .post("https://www.workbuddy.cn/billing/meter/get-user-resource-summary")
                        .header("Cookie", f("COOKIE").trim_start_matches("Cookie:").trim())
                        .header("User-Agent", f("USER_AGENT"))
                        .header("X-Client-Platform", "web")
                        .json(&json!({})),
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

fn google(client: &Client, token: &str, project: &str, r: &mut Reading) -> Result<()> {
    let call = |method: &str, body: Value| {
        request(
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
fn deepseek(client: &Client, fields: &Fields, r: &mut Reading) -> Result<()> {
    let f = |key: &str| value(fields, key);
    let cny = |v: &Value, key: &str| {
        v.as_array()?
            .iter()
            .find(|o| o["currency"] == "CNY")
            .and_then(|o| number(&o[key]))
    };
    if !f("API_KEY").is_empty() {
        match request(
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
        match platform(q) {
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
