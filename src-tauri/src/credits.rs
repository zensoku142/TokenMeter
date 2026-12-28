//! 仅手动操作和用户开启的签到计划可领取积分。余额刷新和连接测试仍为只读。
use super::{
    json, number, request, text, timestamp, value, Client, Reading, RequestBuilder, Result, Source,
    Value, INVALID, MISSING,
};
use crate::{
    monitor::SharedMonitor,
    settings::{Account, Config, Shared},
};
use chrono::{Datelike, FixedOffset, NaiveTime, Timelike, Utc};
use serde::{de::IgnoredAny, Deserialize, Serialize};
use std::{collections::BTreeMap, fs::File, io::Read, sync::Mutex};
use tauri::{AppHandle, Emitter, Manager};

const TRAE: &str = "https://api.trae.cn";
const QODER: &str = "https://openapi.qoder.com.cn";
const CAMPAIGNS: &str = "/sash/api/v1/me/campaigns";

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(tag = "state", rename_all = "snake_case")]
pub enum Checkin {
    Claimed { credits: Option<f64> },
    Already,
    Unavailable,
    Pending,
    Failed { code: String },
}

#[derive(Clone, Serialize, Deserialize)]
pub struct CheckinRecord {
    period: i64,
    auto_attempted: bool,
    #[serde(flatten)]
    result: Checkin,
}

impl CheckinRecord {
    pub fn recover_interrupted(&mut self) {
        // 退出时请求可能已经到达平台。保留本轮尝试记录，允许用户手动核实。
        if self.result == Checkin::Pending {
            self.result = Checkin::Failed {
                code: "CHECKIN_UNCONFIRMED".into(),
            };
        }
    }
}

fn period(provider: &str, now: i64) -> i64 {
    // 北京时间零点换日。Qoder 直到 10:00 才进入下一轮权益。
    let reset = if provider == "qoder" { 10 } else { 0 };
    (now + (8 - reset) * 3600).div_euclid(86400)
}

fn scheduled(config: &Config, provider: &str, now: i64) -> bool {
    if !config.prefs.auto_checkin {
        return false;
    }
    let Ok(time) = NaiveTime::parse_from_str(&config.prefs.checkin_time, "%H:%M") else {
        return false;
    };
    let Some(stamp) = chrono::DateTime::from_timestamp(now, 0) else {
        return false;
    };
    let beijing = stamp.with_timezone(&FixedOffset::east_opt(8 * 3600).unwrap());
    config
        .prefs
        .checkin_weekdays
        .contains(&beijing.weekday().num_days_from_monday())
        && beijing.time() >= time
        && (provider != "qoder" || beijing.hour() >= 10)
}

fn eligible(config: &Config, a: &Account) -> bool {
    config.enabled(a) && matches!(a.provider.as_str(), "workbuddy" | "trae" | "qoder")
}

fn due(config: &Config, a: &Account, now: i64) -> bool {
    eligible(config, a)
        && scheduled(config, &a.provider, now)
        && !a.checkin.as_ref().is_some_and(|r| {
            r.period == period(&a.provider, now)
                && (r.auto_attempted
                    || matches!(r.result, Checkin::Claimed { .. } | Checkin::Already))
        })
}

fn nonnegative(v: &Value) -> Result<f64> {
    number(v).filter(|n| *n >= 0.).ok_or(INVALID)
}

fn trae_balance(v: &Value, r: &mut Reading) -> Result<()> {
    if v["is_credits_billing"] == false || v["is_dollar_usage_billing"] == true {
        return Err("NO_DATA");
    }
    let summary = &v["usage_summary"];
    let total = nonnegative(&summary["total_amount"])?;
    let used = nonnegative(&summary["consumed_amount"])?;
    if used > total {
        return Err(INVALID);
    }
    let balance = total - used;
    r.money(&json!(balance), "credits")?;
    r.metrics.insert("credits".into(), balance);
    r.metric("credits_total", &summary["total_amount"]);
    r.metric("credits_used", &summary["consumed_amount"]);
    Ok(())
}

fn qoder_balance(v: &Value, r: &mut Reading) -> Result<()> {
    // 只累计个人套餐和附加包，组织共享额度不能重复计入个人余额。
    let mut balance = 0.;
    for (key, metric) in [("userQuota", "plan_base"), ("addOnQuota", "extra")] {
        let part = &v[key];
        if part.is_null() && key == "addOnQuota" {
            continue;
        }
        if !part["unit"].is_null() && !text(&part["unit"]).eq_ignore_ascii_case("credits") {
            return Err("NO_DATA");
        }
        let remaining = nonnegative(&part["remaining"])?;
        balance += remaining;
        r.metric(metric, &part["remaining"]);
        r.metric(&format!("{metric}_total"), &part["total"]);
    }
    r.money(&json!(balance), "credits")
}

fn trae_code(v: &Value) -> Result<()> {
    match number(&v["code"]) {
        Some(0.) => Ok(()),
        Some(401.) => Err("AUTH_EXPIRED"),
        Some(9095.) => Err("DEVICE_CLAIMED"),
        Some(_) => Err("API_ERROR"),
        None => Err(INVALID),
    }
}

fn trae_status(v: &Value) -> Result<Option<Checkin>> {
    trae_code(v)?;
    // checked_in 是账户到账状态，did_checked_in 只表示这台设备的名额已用。
    if v["checked_in"] == true {
        return Ok(Some(Checkin::Already));
    }
    if v["enable"] == false {
        return Ok(Some(Checkin::Unavailable));
    }
    if v["did_checked_in"] == true {
        return Err("DEVICE_CLAIMED");
    }
    if v["checked_in"] != false {
        return Err(INVALID);
    }
    Ok(None)
}

fn trae_checkin(has_device: bool, mut post: impl FnMut(&str) -> Result<Value>) -> Result<Checkin> {
    if let Some(result) = trae_status(&post("status")?)? {
        return Ok(result);
    }
    if !has_device {
        return Err("TRAE_DEVICE_REQUIRED");
    }
    let receipt = post("claim")?;
    trae_code(&receipt)?;
    // 领取回执可能只有 code，另查一次账户状态，不重发写请求。
    if receipt["checked_in"] != true
        && !matches!(
            post("status").and_then(|v| trae_status(&v)),
            Ok(Some(Checkin::Already))
        )
    {
        return Err("CHECKIN_UNCONFIRMED");
    }
    let credits = nonnegative(&receipt["credits"])
        .ok()
        .map(|n| n + nonnegative(&receipt["extra_credits"]).unwrap_or(0.));
    Ok(Checkin::Claimed { credits })
}

fn trae_device(reader: impl Read) -> Option<String> {
    // 只取 CN 客户端注册的设备号，跳过所有字段值，不读取客户端登录令牌。
    let keys: BTreeMap<String, IgnoredAny> =
        serde_json::from_reader(reader.take(8 * 1024 * 1024)).ok()?;
    keys.into_keys().find_map(|key| {
        let id = key.strip_prefix("iCubeAuthInfo://icube-dc:")?;
        ((12..=20).contains(&id.len()) && id.bytes().all(|b| b.is_ascii_digit()))
            .then(|| id.to_owned())
    })
}

fn local_device() -> Option<String> {
    let root = dirs::data_dir()?;
    ["Trae CN", "TRAE SOLO CN"].iter().find_map(|dir| {
        let file = File::open(root.join(dir).join("User/globalStorage/storage.json")).ok()?;
        trae_device(std::io::BufReader::new(file))
    })
}

fn workbuddy_status(v: &Value) -> Result<Option<Checkin>> {
    // 状态接口有时只返回“已签到”的业务码，不带 data。
    if !v["code"].is_null() {
        match number(&v["code"]) {
            Some(1001.) => return Ok(Some(Checkin::Already)),
            Some(401.) => return Err("AUTH_EXPIRED"),
            Some(0.) => {}
            _ => return Err("API_ERROR"),
        }
    }
    let data = v.get("data").unwrap_or(v);
    if !data["biz_code"].is_null() && number(&data["biz_code"]) != Some(0.) {
        return Err("API_ERROR");
    }
    match data
        .get("today_checked_in")
        .unwrap_or(&data["todayCheckedIn"])
    {
        flag if *flag == true || *flag == 1 => Ok(Some(Checkin::Already)),
        _ if data["active"] == false => Ok(Some(Checkin::Unavailable)),
        flag if *flag == false || *flag == 0 => Ok(None),
        _ => Err(INVALID),
    }
}

fn workbuddy_receipt(v: &Value) -> Result<Checkin> {
    let msg = text(&v["msg"]);
    match number(&v["code"]) {
        Some(1001. | 14001.) => Ok(Checkin::Already),
        Some(10001.) if msg.contains("已签到") => Ok(Checkin::Already),
        Some(401.) => Err("AUTH_EXPIRED"),
        Some(0.) if msg.contains("失败") || msg.contains("处理中") => {
            Err("CHECKIN_UNCONFIRMED")
        }
        Some(0.) => Ok(Checkin::Claimed {
            credits: Some(nonnegative(&v["data"]["credit"]).map_err(|_| "CHECKIN_UNCONFIRMED")?),
        }),
        Some(_) => Err("API_ERROR"),
        None => Err(INVALID),
    }
}

fn qoder_daily(c: &Value, now: i64) -> bool {
    // 权益中心还会下发订阅、兑换券和一次性活动。只领取当期的每日通用积分。
    let (Some(start), Some(end)) = (timestamp(&c["startAt"]), timestamp(&c["endAt"])) else {
        return false;
    };
    let benefit = &c["benefit"];
    let scope = &benefit["modelScope"];
    c["actionType"] == "CLAIM_BENEFIT"
        && benefit["kind"] == "CREDITS"
        && number(&benefit["amount"]).is_some_and(|n| n > 0.)
        && (scope.is_null() || scope["modelSeries"]["key"] == "ALL_MODELS")
        && start <= now
        && now < end
        // 北京时间 10 点开领。仅凭有效期一天无法排除其他限时活动。
        && start % 86400 == 2 * 3600
        && (86340..=86400).contains(&(end - start))
}

enum QoderOffer<'a> {
    Ready(&'a str),
    Closed(Checkin),
}

fn qoder_offer(v: &Value, now: i64) -> Result<QoderOffer<'_>> {
    let list = v["campaigns"].as_array().ok_or(INVALID)?;
    let mut daily = list.iter().filter(|c| qoder_daily(c, now));
    let Some(item) = daily.next() else {
        return Ok(QoderOffer::Closed(Checkin::Unavailable));
    };
    if daily.next().is_some() {
        return Err(INVALID);
    }
    match text(&item["claimStatus"]) {
        "CLAIMED" => return Ok(QoderOffer::Closed(Checkin::Already)),
        "CLAIMABLE" => {}
        "" => return Err(INVALID),
        _ => return Ok(QoderOffer::Closed(Checkin::Unavailable)),
    }
    let id = text(&item["campaignId"]);
    if id.is_empty()
        || !id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_'))
    {
        return Err(INVALID);
    }
    Ok(QoderOffer::Ready(id))
}

fn qoder_checkin(
    v: &Value,
    now: i64,
    claim: impl FnOnce(&str) -> Result<Value>,
) -> Result<Checkin> {
    let response = match qoder_offer(v, now)? {
        QoderOffer::Ready(id) => claim(id)?,
        QoderOffer::Closed(result) => return Ok(result),
    };
    let receipt = response.get("data").unwrap_or(&response);
    if receipt["result"] == "ALREADY_CLAIMED" || receipt["replayed"] == true {
        return Ok(Checkin::Already);
    }
    if receipt["status"] != "CLAIMED" {
        return Err("CHECKIN_UNCONFIRMED");
    }
    Ok(Checkin::Claimed {
        credits: nonnegative(&receipt["benefit"]["amount"]).ok(),
    })
}

impl Source<'_> {
    pub(super) fn workbuddy_request(
        &self,
        client: &Client,
        action: &str,
    ) -> Result<RequestBuilder> {
        let ua = value(&self.fields, "USER_AGENT");
        let cookie = value(&self.fields, "COOKIE")
            .trim_start_matches("Cookie:")
            .trim();
        if ua.is_empty() || cookie.is_empty() {
            return Err(MISSING);
        }
        Ok(client
            .post(format!("https://www.workbuddy.cn/billing/meter/{action}"))
            .header("Cookie", cookie)
            .header("User-Agent", ua)
            .header("X-Client-Platform", "web")
            .json(&json!({})))
    }

    fn trae_token(&self, client: &Client) -> Result<String> {
        let session = value(&self.fields, "SESSION").trim_start_matches("X-Cloudide-Session=");
        if session.is_empty() || session.contains(';') {
            return Err(MISSING);
        }
        let v = request(
            self.current,
            client
                .post(format!("{TRAE}/cloudide/api/v3/common/GetUserToken"))
                .header("Origin", "https://www.trae.cn")
                .header("Referer", "https://www.trae.cn/")
                .header("Cookie", format!("X-Cloudide-Session={session}")),
        )?;
        let token = text(&v["Result"]["Token"]);
        if token.is_empty() {
            return Err("AUTH_EXPIRED");
        }
        Ok(format!("Cloud-IDE-JWT {token}"))
    }

    fn qoder_token(&self, client: &Client) -> Result<String> {
        let pat = value(&self.fields, "PAT");
        if !pat.starts_with("pt-") {
            return Err("INVALID_PAT");
        }
        let v = request(
            self.current,
            client
                .post(format!("{QODER}/api/v1/jobToken/exchange"))
                .header("Cosy-ClientType", "5")
                .json(&json!({"personal_token": pat})),
        )
        .map_err(|e| if e == "HTTP_ERROR" { "AUTH_EXPIRED" } else { e })?;
        let token = text(&v["token"]);
        if token.is_empty() {
            return Err("AUTH_EXPIRED");
        }
        Ok(token.to_owned())
    }

    pub(super) fn credit_balance(&self, client: &Client, r: &mut Reading) -> Result<()> {
        if self.provider == "trae" {
            let token = self.trae_token(client)?;
            let v = request(
                self.current,
                client
                    .post(format!("{TRAE}/trae/api/v2/pay/web_user_ent_usage"))
                    .header("Authorization", token)
                    .header("X-User-Region", "cn")
                    .json(&json!({"require_usage": true})),
            )?;
            if !v["code"].is_null() {
                trae_code(&v)?;
            }
            trae_balance(&v, r)
        } else {
            let token = self.qoder_token(client)?;
            let v = request(
                self.current,
                client
                    .get(format!("{QODER}/api/v2/quota/usage"))
                    .header("Cosy-ClientType", "10")
                    .bearer_auth(token),
            )?;
            qoder_balance(&v, r)
        }
    }

    fn workbuddy_checkin_status(&self, client: &Client) -> Result<Option<Checkin>> {
        workbuddy_status(&request(
            self.current,
            self.workbuddy_request(client, "checkin-activity-status")?,
        )?)
    }

    fn trae_checkin_request(&self, client: &Client, token: &str, action: &str) -> RequestBuilder {
        client
            .post(format!("{TRAE}/trae/api/v2/ug/checkin_credits/{action}"))
            .header("Authorization", token)
            .header("X-User-Region", "cn")
            .json(&json!({}))
    }

    fn qoder_campaigns(&self, client: &Client, token: &str) -> Result<Value> {
        request(
            self.current,
            client
                .get(format!("{QODER}{CAMPAIGNS}?clientType=10"))
                .header("Cosy-ClientType", "10")
                .bearer_auth(token),
        )
    }

    // 打开面板只查询账户状态，不读取 TRAE 本机设备号，也不进入领取流程。
    fn checkin_status(&self) -> Result<Option<Checkin>> {
        let client = self.client()?;
        match self.provider.as_str() {
            "workbuddy" => self.workbuddy_checkin_status(&client),
            "trae" => {
                let token = self.trae_token(&client)?;
                trae_status(&request(
                    self.current,
                    self.trae_checkin_request(&client, &token, "status"),
                )?)
            }
            "qoder" => {
                let token = self.qoder_token(&client)?;
                let list = self.qoder_campaigns(&client, &token)?;
                match qoder_offer(&list, Utc::now().timestamp())? {
                    QoderOffer::Ready(_) => Ok(None),
                    QoderOffer::Closed(result) => Ok(Some(result)),
                }
            }
            _ => Err(MISSING),
        }
    }

    fn checkin(&self) -> Result<Checkin> {
        let client = self.client()?;
        match self.provider.as_str() {
            "workbuddy" => {
                if let Some(result) = self.workbuddy_checkin_status(&client)? {
                    return Ok(result);
                }
                workbuddy_receipt(&request(
                    self.current,
                    self.workbuddy_request(&client, "daily-checkin")?,
                )?)
            }
            "trae" => {
                let device = local_device();
                let token = self.trae_token(&client)?;
                trae_checkin(device.is_some(), |action| {
                    let mut req = self.trae_checkin_request(&client, &token, action);
                    if let Some(id) = &device {
                        req = req.header("x-device-id", id);
                    }
                    request(self.current, req)
                })
            }
            "qoder" => {
                let token = self.qoder_token(&client)?;
                let list = self.qoder_campaigns(&client, &token)?;
                qoder_checkin(&list, Utc::now().timestamp(), |id| {
                    request(
                        self.current,
                        client
                            .post(format!("{QODER}{CAMPAIGNS}/{id}/claim"))
                            .header("Cosy-ClientType", "10")
                            .bearer_auth(&token),
                    )
                })
            }
            _ => Err(MISSING),
        }
    }
}

// 手动和自动共用同一把锁，余额采集不用等待签到网络请求。
static BUSY: Mutex<()> = Mutex::new(());

fn run(app: &AppHandle, id: &str, revision: &str, automatic: bool) -> Result<Checkin> {
    let _guard = BUSY.try_lock().map_err(|_| "CHECKIN_BUSY")?;
    let store = app.state::<Shared>();
    let config = store.snapshot();
    let account = config
        .accounts
        .iter()
        .find(|a| a.id == id && a.revision == revision && eligible(&config, a))
        .ok_or(MISSING)?;
    let now = Utc::now().timestamp();
    let cycle = period(&account.provider, now);
    let previous = account.checkin.as_ref().filter(|r| r.period == cycle);
    if let Some(r) =
        previous.filter(|r| matches!(r.result, Checkin::Claimed { .. } | Checkin::Already))
    {
        return Ok(r.result.clone());
    }
    let record = |result: Checkin| {
        let mut receipt = CheckinRecord {
            period: cycle,
            auto_attempted: automatic || previous.is_some_and(|r| r.auto_attempted),
            result,
        };
        let saved = store.update(app, |config| {
            let a = config
                .accounts
                .iter_mut()
                .find(|a| a.id == id && a.revision == revision)
                .ok_or(MISSING)?;
            a.checkin = Some(receipt.clone());
            Ok(())
        });
        if saved.is_err() {
            // 计划记录写入失败时不发起领取。若已拿到回执，至少在本次运行中解除忙碌状态。
            if receipt.result == Checkin::Pending {
                receipt.result = Checkin::Failed {
                    code: "CHECKIN_SAVE_FAILED".into(),
                };
            }
            let mut config = store.config.lock().unwrap();
            if let Some(a) = config
                .accounts
                .iter_mut()
                .find(|a| a.id == id && a.revision == revision)
            {
                a.checkin = Some(receipt);
                let _ = app.emit_to("main", "configuration", config.window_snapshot());
            }
        }
        saved
    };
    if automatic {
        if !due(&config, account, now) {
            return Err(MISSING);
        }
        // 先持久化本轮尝试。即使在领取后、回执到达前退出，重启也不会重复提交。
        record(Checkin::Pending).map_err(|_| "CHECKIN_SAVE_FAILED")?;
    }
    let current = || {
        let config = store.config.lock().unwrap();
        let now = Utc::now().timestamp();
        config.enabled_revision(id, revision)
            && period(&account.provider, now) == cycle
            && (!automatic || scheduled(&config, &account.provider, now))
    };
    let result = if current() {
        Source::resolve(account, &current).and_then(|source| source.checkin())
    } else {
        Err(MISSING)
    };
    if matches!(
        result,
        Ok(Checkin::Claimed { .. } | Checkin::Already) | Err("CHECKIN_UNCONFIRMED")
    ) {
        app.state::<SharedMonitor>().refresh_after_checkin(id);
    }
    // 只保存当前连接最近一次的状态、积分和稳定错误码，不记录平台返回的原文。
    let receipt = result
        .clone()
        .unwrap_or_else(|code| Checkin::Failed { code: code.into() });
    let _ = record(receipt);
    result
}

// 到点后再启动短任务。托盘运行、睡眠恢复和当天晚启动走同一条路径。
pub fn schedule(app: &AppHandle, config: &Config) {
    let now = Utc::now().timestamp();
    let targets: Vec<_> = config
        .accounts
        .iter()
        .filter(|a| due(config, a, now))
        .map(|a| (a.id.clone(), a.revision.clone()))
        .collect();
    if targets.is_empty() || BUSY.try_lock().is_err() {
        return;
    }
    let app = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        for (id, revision) in targets {
            let _ = run(&app, &id, &revision, true);
        }
    });
}

#[tauri::command]
pub async fn checkin_status(
    store: tauri::State<'_, Shared>,
    id: String,
    revision: String,
) -> std::result::Result<Option<Checkin>, String> {
    let store = store.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let config = store.snapshot();
        let account = config
            .accounts
            .iter()
            .find(|a| a.id == id && a.revision == revision && eligible(&config, a))
            .ok_or(MISSING)?;
        let current = || {
            store
                .config
                .lock()
                .unwrap()
                .enabled_revision(&id, &revision)
        };
        Source::resolve(account, &current)?.checkin_status()
    })
    .await
    .map_err(|_| "NETWORK_ERROR")?
    .map_err(String::from)
}

#[tauri::command]
pub async fn daily_checkin(
    app: AppHandle,
    id: String,
    revision: String,
) -> std::result::Result<Checkin, String> {
    tauri::async_runtime::spawn_blocking(move || run(&app, &id, &revision, false))
        .await
        .map_err(|_| "NETWORK_ERROR")?
        .map_err(String::from)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sunday(hour: u32, minute: u32) -> i64 {
        use chrono::TimeZone;
        FixedOffset::east_opt(8 * 3600)
            .unwrap()
            .with_ymd_and_hms(2026, 12, 20, hour, minute, 0)
            .unwrap()
            .timestamp()
    }

    #[test]
    fn old_settings_default_to_daily_but_require_opt_in() {
        let mut config: Config =
            serde_json::from_value(json!({"prefs":{}, "accounts":[]})).unwrap();
        let account = Account {
            pinned: true,
            provider: "trae".into(),
            ..Default::default()
        };
        assert!(!due(&config, &account, sunday(12, 0)));
        config.prefs.auto_checkin = true;
        for day in 0..7 {
            assert!(!due(&config, &account, sunday(10, 4) + day * 86400 + 59));
            assert!(due(&config, &account, sunday(10, 5) + day * 86400));
        }
        config.prefs.checkin_time = "25:60".into();
        assert!(!due(&config, &account, sunday(23, 0)));
    }

    #[test]
    fn custom_sunday_schedule_uses_beijing_time_and_catches_up_only_that_day() {
        let mut config = Config::default();
        config.prefs.auto_checkin = true;
        config.prefs.checkin_time = "00:14".into();
        config.prefs.checkin_weekdays = vec![6];
        let mut account = Account {
            pinned: true,
            provider: "workbuddy".into(),
            ..Default::default()
        };
        assert!(!due(&config, &account, sunday(0, 14) - 1));
        assert!(due(&config, &account, sunday(0, 14)));
        assert!(due(&config, &account, sunday(23, 59)));
        assert!(!due(&config, &account, sunday(23, 59) + 3600));
        account.pinned = false;
        assert!(!due(&config, &account, sunday(10, 0)));
        account.pinned = true;
        account.profile = true;
        assert!(!due(&config, &account, sunday(10, 0)));
        config.prefs.multi = true;
        assert!(due(&config, &account, sunday(10, 0)));
        account.provider = "codex".into();
        assert!(!due(&config, &account, sunday(10, 0)));
    }

    #[test]
    fn qoder_waits_for_the_new_period_and_respects_later_user_times() {
        let mut config = Config::default();
        config.prefs.auto_checkin = true;
        config.prefs.checkin_time = "08:00".into();
        let mut account = Account {
            pinned: true,
            provider: "qoder".into(),
            ..Default::default()
        };
        let start = sunday(10, 0);
        account.checkin = Some(CheckinRecord {
            period: period("qoder", start - 1),
            auto_attempted: false,
            result: Checkin::Already,
        });
        assert_eq!(period("qoder", start - 1) + 1, period("qoder", start));
        assert!(!scheduled(&config, "qoder", start - 1));
        assert!(due(&config, &account, start));
        config.prefs.checkin_time = "17:45".into();
        assert!(!due(&config, &account, start));
        assert!(due(&config, &account, sunday(17, 45)));
    }

    #[test]
    fn receipts_survive_restart_and_prevent_duplicate_automatic_attempts() {
        let mut config = Config::default();
        config.prefs.auto_checkin = true;
        let now = sunday(14, 0);
        for (result, auto_attempted, expected) in [
            (Checkin::Claimed { credits: Some(30.) }, false, false),
            (Checkin::Already, false, false),
            (Checkin::Unavailable, false, true),
            (Checkin::Unavailable, true, false),
            (
                Checkin::Failed {
                    code: "NETWORK_TIMEOUT".into(),
                },
                true,
                false,
            ),
            (Checkin::Pending, true, false),
        ] {
            let a = Account {
                pinned: true,
                provider: "trae".into(),
                checkin: Some(CheckinRecord {
                    period: period("trae", now),
                    auto_attempted,
                    result,
                }),
                ..Default::default()
            };
            let mut restored: Account =
                serde_json::from_slice(&serde_json::to_vec(&a).unwrap()).unwrap();
            let record = restored.checkin.as_mut().unwrap();
            record.recover_interrupted();
            assert_ne!(record.result, Checkin::Pending);
            assert_eq!(due(&config, &restored, now), expected);
            assert!(due(&config, &restored, now + 86400));
        }
    }

    #[test]
    fn balances_keep_units_and_reject_partial_data() {
        let mut r = Reading::default();
        let summary = json!({"total_amount": "2000", "consumed_amount": 456.25});
        trae_balance(&json!({"usage_summary": summary}), &mut r).unwrap();
        assert_eq!(r.currency, "credits");
        assert_eq!(r.balance, Some(1543.75));
        assert_eq!(r.metrics["credits_used"], 456.25);
        assert!(trae_balance(&json!({"usage_summary":{"total_amount":300}}), &mut r).is_err());
        assert!(trae_balance(
            &json!({"usage_summary": summary, "is_dollar_usage_billing":true}),
            &mut r
        )
        .is_err());

        let mut r = Reading::default();
        let mut data = json!({"userQuota":{"remaining":0,"total":300,"unit":"credits"},
            "orgResourcePackage":{"remaining":700}});
        qoder_balance(&data, &mut r).unwrap();
        assert_eq!(r.balance, Some(0.));
        data["addOnQuota"] = json!({"remaining":"92.5","total":100});
        qoder_balance(&data, &mut r).unwrap();
        assert_eq!(r.currency, "credits");
        assert_eq!(r.balance, Some(92.5));
        assert_eq!(r.metrics["extra_total"], 100.);
        data["userQuota"]["remaining"] = Value::Null;
        assert!(qoder_balance(&data, &mut r).is_err());
        assert!(qoder_balance(&json!({}), &mut r).is_err());
    }

    #[test]
    fn device_is_read_from_registered_cn_key_only() {
        let id = "1234567890123456";
        let data = json!({format!("iCubeAuthInfo://icube-dc:{id}"): {"ignored": "value"}});
        assert_eq!(
            trae_device(data.to_string().as_bytes()).as_deref(),
            Some(id)
        );
        let data = json!({"iCubeAuthInfo://icube-dc:invalid": id, "deviceId": id});
        assert_eq!(trae_device(data.to_string().as_bytes()), None);
    }

    #[test]
    fn trae_requires_a_positive_account_confirmation_and_never_retries_claim() {
        let unsigned = json!({"code":0,"checked_in":false,"did_checked_in":false});
        let signed = json!({"code":0,"checked_in":true});
        let mut calls = Vec::new();
        let mut replies = [unsigned.clone(), json!({"code":0}), signed.clone()].into_iter();
        let result = trae_checkin(true, |path| {
            calls.push(path.to_string());
            Ok(replies.next().unwrap())
        });
        assert_eq!(calls, ["status", "claim", "status"]);
        assert_eq!(result, Ok(Checkin::Claimed { credits: None }));
        let mut replies = [unsigned.clone(), json!({"code":0}), unsigned.clone()].into_iter();
        assert_eq!(
            trae_checkin(true, |_| Ok(replies.next().unwrap())),
            Err("CHECKIN_UNCONFIRMED")
        );
        for (v, expected) in [
            (signed, Ok(Checkin::Already)),
            (unsigned, Err("TRAE_DEVICE_REQUIRED")),
            (json!({"code":0,"enable":false}), Ok(Checkin::Unavailable)),
            (
                json!({"code":0,"checked_in":false,"did_checked_in":true}),
                Err("DEVICE_CLAIMED"),
            ),
            (json!({"code":9074}), Err("API_ERROR")),
            (json!({"code":0}), Err(INVALID)),
        ] {
            assert_eq!(
                trae_checkin(false, |path| {
                    assert_eq!(path, "status");
                    Ok(v.clone())
                }),
                expected
            );
        }
    }

    #[test]
    fn workbuddy_reads_external_checkins_without_inferring_success_from_the_balance() {
        for response in [
            json!({"code":0,"data":{"today_checked_in":true}}),
            json!({"code":0,"data":{"todayCheckedIn":1}}),
            json!({"code":1001}),
            json!({"active":false,"today_checked_in":true}),
        ] {
            assert_eq!(workbuddy_status(&response), Ok(Some(Checkin::Already)));
        }
        assert_eq!(
            workbuddy_status(&json!({"code":0,"data":{"today_checked_in":0}})),
            Ok(None)
        );
        assert_eq!(
            workbuddy_status(&json!({"code":401,"data":{"today_checked_in":true}})),
            Err("AUTH_EXPIRED")
        );
        assert_eq!(
            workbuddy_status(&json!({"code":0,"data":{"TotalCredits":9900.86}})),
            Err(INVALID)
        );
        assert_eq!(workbuddy_status(&json!({"code":10001})), Err("API_ERROR"));
    }

    #[test]
    fn workbuddy_only_counts_a_confirmed_credit_receipt() {
        assert_eq!(
            workbuddy_status(&json!({"today_checked_in":true})),
            Ok(Some(Checkin::Already))
        );
        assert_eq!(
            workbuddy_status(&json!({"active":false})),
            Ok(Some(Checkin::Unavailable))
        );
        assert_eq!(
            workbuddy_status(&json!({"today_checked_in":false})),
            Ok(None)
        );
        assert_eq!(workbuddy_status(&json!({})), Err(INVALID));
        assert_eq!(
            workbuddy_receipt(&json!({"code":0,"data":{"credit":"15"}})),
            Ok(Checkin::Claimed { credits: Some(15.) })
        );
        assert_eq!(
            workbuddy_receipt(&json!({"code":10001,"msg":"今日已签到"})),
            Ok(Checkin::Already)
        );
        assert!(workbuddy_receipt(&json!({"code":0,"msg":"处理中","data":{"credit":0}})).is_err());
        assert!(workbuddy_receipt(&json!({"code":10001,"msg":"操作失败"})).is_err());
    }

    #[test]
    fn qoder_claims_only_the_current_daily_personal_credits_once() {
        let now = 20800 * 86400 + 2 * 3600 + 60;
        let mut daily = json!({"campaignId":"daily-1", "actionType":"CLAIM_BENEFIT",
            "claimStatus":"CLAIMABLE", "benefit":{"kind":"CREDITS","amount":80},
            "startAt":now - 60, "endAt":now + 86340});
        let skip = |_: &str| panic!("unexpected claim");
        let mut other = daily.clone();
        other["actionType"] = json!("VIEW_DETAILS");
        let mut voucher = daily.clone();
        voucher["benefit"]["kind"] = json!("COUPON");
        let mut limited = daily.clone();
        limited["benefit"]["modelScope"] = json!({"modelSeries":{"key":"SPECIAL"}});
        let mut promo = daily.clone();
        promo["startAt"] = json!(now - 3600);
        promo["endAt"] = json!(now + 82800);
        let mut items = vec![other, voucher, limited, promo];
        assert_eq!(
            qoder_checkin(&json!({"campaigns": items}), now, skip),
            Ok(Checkin::Unavailable)
        );
        items.push(daily.clone());
        let list = json!({"campaigns":items});
        assert_eq!(
            qoder_checkin(&list, now + 86340, skip),
            Ok(Checkin::Unavailable)
        );
        assert_eq!(
            qoder_checkin(&list, now - 61, skip),
            Ok(Checkin::Unavailable)
        );
        assert_eq!(
            qoder_checkin(&list, now, |id| {
                assert_eq!(id, "daily-1");
                Ok(json!({"data":{"status":"CLAIMED","benefit":{"amount":60}}}))
            }),
            Ok(Checkin::Claimed { credits: Some(60.) })
        );
        assert_eq!(
            qoder_checkin(&list, now, |_| Ok(json!({"replayed":true}))),
            Ok(Checkin::Already)
        );
        assert_eq!(
            qoder_checkin(&list, now, |_| Ok(json!({}))),
            Err("CHECKIN_UNCONFIRMED")
        );
        daily["claimStatus"] = json!("CLAIMED");
        assert_eq!(
            qoder_checkin(&json!({"campaigns":[daily]}), now, skip),
            Ok(Checkin::Already)
        );
        daily["claimStatus"] = json!("CLAIMABLE");
        daily["campaignId"] = json!("../bad");
        assert_eq!(
            qoder_checkin(&json!({"campaigns":[daily]}), now, skip),
            Err(INVALID)
        );
    }
}
