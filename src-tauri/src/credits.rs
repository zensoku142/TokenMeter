//! 余额采集和手动签到分开。验证连接、定时轮询和刷新都不能触发领取。
use super::{
    json, number, platform, request, text, timestamp, value, Client, Reading, RequestBuilder,
    Result, Source, Value, INVALID, MISSING,
};
use crate::{monitor::SharedMonitor, settings::Shared};
use chrono::Utc;
use serde::{de::IgnoredAny, Serialize};
use std::{collections::BTreeMap, fs::File, io::Read, sync::Mutex};
use tauri::State;

const TRAE: &str = "https://api.trae.cn";
const QODER: &str = "https://openapi.qoder.com.cn";
const CAMPAIGNS: &str = "/sash/api/v1/me/campaigns";

#[derive(Debug, PartialEq, Serialize)]
#[serde(tag = "state", rename_all = "snake_case")]
pub enum Checkin {
    Claimed { credits: Option<f64> },
    Already,
    Unavailable,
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
    if v["active"] == false {
        return Ok(Some(Checkin::Unavailable));
    }
    match &v["today_checked_in"] {
        flag if *flag == true || *flag == 1 => Ok(Some(Checkin::Already)),
        flag if *flag == false || *flag == 0 => Ok(None),
        _ => Err(INVALID),
    }
}

fn workbuddy_receipt(v: &Value) -> Result<Checkin> {
    let msg = text(&v["msg"]);
    match number(&v["code"]) {
        Some(14001.) => Ok(Checkin::Already),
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

fn qoder_checkin(
    v: &Value,
    now: i64,
    claim: impl FnOnce(&str) -> Result<Value>,
) -> Result<Checkin> {
    let list = v["campaigns"].as_array().ok_or(INVALID)?;
    let mut daily = list.iter().filter(|c| qoder_daily(c, now));
    let Some(item) = daily.next() else {
        return Ok(Checkin::Unavailable);
    };
    if daily.next().is_some() {
        return Err(INVALID);
    }
    match text(&item["claimStatus"]) {
        "CLAIMED" => return Ok(Checkin::Already),
        "CLAIMABLE" => {}
        "" => return Err(INVALID),
        _ => return Ok(Checkin::Unavailable),
    }
    let id = text(&item["campaignId"]);
    if id.is_empty()
        || !id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_'))
    {
        return Err(INVALID);
    }
    let response = claim(id)?;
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

    fn checkin(&self) -> Result<Checkin> {
        let client = self.client()?;
        match self.provider.as_str() {
            "workbuddy" => {
                let status = platform(
                    self.current,
                    self.workbuddy_request(&client, "checkin-activity-status")?,
                )?;
                if let Some(result) = workbuddy_status(&status)? {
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
                    let mut req = client
                        .post(format!("{TRAE}/trae/api/v2/ug/checkin_credits/{action}"))
                        .header("Authorization", &token)
                        .header("X-User-Region", "cn")
                        .json(&json!({}));
                    if let Some(id) = &device {
                        req = req.header("x-device-id", id);
                    }
                    request(self.current, req)
                })
            }
            "qoder" => {
                let token = self.qoder_token(&client)?;
                let send = |req: RequestBuilder| {
                    request(
                        self.current,
                        req.header("Cosy-ClientType", "10").bearer_auth(&token),
                    )
                };
                let list = send(client.get(format!("{QODER}{CAMPAIGNS}?clientType=10")))?;
                qoder_checkin(&list, Utc::now().timestamp(), |id| {
                    send(client.post(format!("{QODER}{CAMPAIGNS}/{id}/claim")))
                })
            }
            _ => Err(MISSING),
        }
    }
}

#[tauri::command]
pub async fn daily_checkin(
    store: State<'_, Shared>,
    monitor: State<'_, SharedMonitor>,
    id: String,
    revision: String,
) -> std::result::Result<Checkin, String> {
    let store = store.inner().clone();
    let monitor = monitor.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        // 批量领取逐个执行。同一时间只允许一个签到操作，避免重复点击造成并发写入。
        static BUSY: Mutex<()> = Mutex::new(());
        let _guard = BUSY.try_lock().map_err(|_| "CHECKIN_BUSY")?;
        let config = store.snapshot();
        let account = config
            .accounts
            .iter()
            .find(|a| {
                a.id == id
                    && a.revision == revision
                    && config.enabled(a)
                    && matches!(a.provider.as_str(), "workbuddy" | "trae" | "qoder")
            })
            .ok_or(MISSING)?;
        let current = || {
            store
                .config
                .lock()
                .unwrap()
                .enabled_revision(&id, &revision)
        };
        let result = Source::resolve(account, &current)?.checkin();
        if current()
            && matches!(
                result,
                Ok(Checkin::Claimed { .. } | Checkin::Already) | Err("CHECKIN_UNCONFIRMED")
            )
        {
            monitor.refresh_after_checkin(&id);
        }
        result
    })
    .await
    .map_err(|_| "NETWORK_ERROR")?
    .map_err(String::from)
}

#[cfg(test)]
mod tests {
    use super::*;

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
