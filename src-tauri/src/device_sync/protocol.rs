//! Javis603/token-monitor v0.115.0 的 hubProtocol / syncPayload / history。
//! 只实现用量快照。使用独立白名单，不能把整份 Dashboard、登录或账单对象交给 Hub。
use super::Profile;
use chrono::{DateTime, Datelike, Local, NaiveDate, Utc};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{BTreeMap, BTreeSet};

type Map = BTreeMap<String, Amount>;
pub(super) const INVALID: &str = "同步服务返回的数据无效";
pub(super) const TOO_LARGE: &str = "同步数据过大，请减少采集来源";
const MAX_UPLOAD: usize = 2 * 1024 * 1024;
const MAX_COUNT: u64 = (1 << 53) - 1;

fn zero(value: &u64) -> bool {
    *value == 0
}

#[derive(Default, Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Amount {
    pub tokens: u64,
    #[serde(default)]
    pub cost: f64,
    #[serde(default, skip_serializing_if = "zero")]
    pub unpriced_tokens: u64,
    #[serde(default, skip_serializing_if = "zero")]
    pub cache_read_tokens: u64,
    #[serde(default, skip_serializing_if = "zero")]
    pub cache_write_tokens: u64,
    #[serde(default, skip_serializing_if = "zero")]
    pub output_tokens: u64,
    // 旧 Hub 在工具和模型层分别判断。省略表示来源没有说明，明确的 0 表示分量完整。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub unclassified_tokens: Option<u64>,
}

impl Amount {
    fn valid(&self) -> bool {
        self.tokens <= MAX_COUNT
            && (0.0..=MAX_COUNT as f64).contains(&self.cost)
            && self.unpriced_tokens <= self.tokens
            && self
                .cache_read_tokens
                .saturating_add(self.cache_write_tokens)
                .saturating_add(self.output_tokens)
                .saturating_add(self.unclassified_tokens.unwrap_or_default())
                <= self.tokens
    }

    fn add(&mut self, other: &Self) {
        self.tokens = self.tokens.saturating_add(other.tokens);
        self.cost += other.cost;
        self.unpriced_tokens = self.unpriced_tokens.saturating_add(other.unpriced_tokens);
        self.cache_read_tokens = self
            .cache_read_tokens
            .saturating_add(other.cache_read_tokens);
        self.cache_write_tokens = self
            .cache_write_tokens
            .saturating_add(other.cache_write_tokens);
        self.output_tokens = self.output_tokens.saturating_add(other.output_tokens);
        if let Some(n) = other.unclassified_tokens {
            let total = self.unclassified_tokens.get_or_insert(0);
            *total = total.saturating_add(n);
        }
    }
}

#[derive(Default, Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Rollup {
    #[serde(flatten)]
    total: Amount,
    #[serde(default)]
    per_client: Map,
    #[serde(default)]
    per_model: Map,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub messages: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub active_time_ms: Option<u64>,
}

// 仅接受工具/模型标识。拒绝路径、凭据形式、控制字符及 JS 原型属性。
fn identifier(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 128
        && !matches!(
            id,
            "__proto__" | "constructor" | "prototype" | "toString" | "valueOf" | "hasOwnProperty"
        )
        && !id.starts_with(['/', '.'])
        && !id.contains("..")
        && !id.contains(":/")
        && id.matches('/').count() <= 1
        && !id.split('/').any(|v| {
            ["sk-", "ghp_", "github_pat_", "eyJ"]
                .iter()
                .any(|p| v.starts_with(p))
        })
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"-_.:/+".contains(&b))
}

impl Rollup {
    pub(crate) fn record(&mut self, provider: &str, model: &str, amount: &Amount) {
        self.total.add(amount);
        if identifier(provider) {
            self.per_client
                .entry(provider.into())
                .or_default()
                .add(amount);
        }
        if identifier(model) {
            self.per_model.entry(model.into()).or_default().add(amount);
        }
    }

    fn merge(&mut self, day: &Self) {
        self.total.add(&day.total);
        if let Some(value) = day.messages {
            self.messages = Some(self.messages.unwrap_or(0).saturating_add(value));
        }
        if let Some(value) = day.active_time_ms {
            self.active_time_ms = Some(self.active_time_ms.unwrap_or(0).saturating_add(value));
        }
        for (source, target) in [
            (&day.per_client, &mut self.per_client),
            (&day.per_model, &mut self.per_model),
        ] {
            for (key, value) in source {
                target.entry(key.clone()).or_default().add(value);
            }
        }
    }

    fn period(&self) -> Value {
        let amount = &self.total;
        let unknown = amount.unclassified_tokens.unwrap_or_default();
        let mut out = json!({
            "totalTokens": amount.tokens, "costUsd": amount.cost, "unpricedTokens":amount.unpriced_tokens,
            "cacheReadTokens":amount.cache_read_tokens, "cacheWriteTokens":amount.cache_write_tokens,
            "outputTokens":amount.output_tokens, "unclassifiedTokens":unknown,
            "capabilities":{"tokenComponents":unknown == 0, "clientModels":false},
        });
        for (prefix, entries) in [("client", &self.per_client), ("model", &self.per_model)] {
            let entries = entries
                .iter()
                .map(|(id, v)| (id, json!(v)))
                .collect::<Vec<_>>();
            for (suffix, field) in [
                ("s", "tokens"),
                ("Costs", "cost"),
                ("CacheReads", "cacheReadTokens"),
                ("CacheWrites", "cacheWriteTokens"),
                ("Outputs", "outputTokens"),
                ("UnclassifiedTokens", "unclassifiedTokens"),
                ("UnpricedTokens", "unpricedTokens"),
            ] {
                let values = entries
                    .iter()
                    .filter_map(|(id, fields)| {
                        fields.get(field).map(|n| ((*id).clone(), n.clone()))
                    })
                    .collect();
                out[format!("{prefix}{suffix}")] = Value::Object(values);
            }
        }
        out
    }
}

pub(crate) type Days = BTreeMap<String, Rollup>;

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Day {
    pub date: String,
    #[serde(flatten)]
    pub data: Rollup,
    #[serde(default)]
    token_components_available: bool,
}

fn date(key: &str) -> Option<NaiveDate> {
    let day = key.parse::<NaiveDate>().ok()?;
    (key.len() == 10 && day.to_string() == key).then_some(day)
}

fn window(key: String, end: NaiveDate) -> Value {
    let ends_at = end
        .and_hms_opt(0, 0, 0)
        .and_then(|t| t.and_local_timezone(Local).earliest());
    json!({"key":key, "endsAt":ends_at.map(|v| v.with_timezone(&Utc))})
}

pub(super) fn payload(
    profile: &Profile,
    days: Days,
    at: DateTime<Local>,
    excluded: &[(String, String)],
) -> Result<Vec<u8>, &'static str> {
    let today = at.date_naive();
    let month = today.with_day(1).ok_or(INVALID)?;
    let next = month
        .checked_add_months(chrono::Months::new(1))
        .ok_or(INVALID)?;
    let mut months = BTreeMap::<String, Rollup>::new();
    let mut all = Rollup::default();
    let mut current = Rollup::default();
    let mut daily = Vec::new();
    let mut calendar = Vec::new();
    for (key, data) in days {
        let Some(day) = date(&key) else { continue };
        if day > today
            || excluded
                .iter()
                .any(|(start, end)| start <= &key && &key <= end)
        {
            continue;
        }
        if !data.total.valid() {
            return Err(INVALID);
        }
        if day == today {
            current = data.clone();
        }
        all.merge(&data);
        months.entry(key[..7].into()).or_default().merge(&data);
        calendar.push(
            json!({"date":key, "tokens":data.total.tokens, "cost":data.total.cost,
            "unpricedTokens":data.total.unpriced_tokens, "activeTimeMs":data.active_time_ms, "messages":data.messages}),
        );
        if (today - day).num_days() < 370 {
            daily.push(Day {
                date: key,
                token_components_available: data.total.unclassified_tokens == Some(0),
                data,
            });
        }
    }
    if !all.total.valid() {
        return Err(TOO_LARGE);
    }
    let month_key = today.format("%Y-%m").to_string();
    let current_month = months.get(&month_key).cloned().unwrap_or_default();
    let monthly = months
        .into_iter()
        .map(|(month, data)| {
            let mut item = json!(data);
            item["month"] = json!(month);
            item
        })
        .collect::<Vec<_>>();
    let mut upload = json!({
        "deviceId": profile.id, "hostname": profile.name, "updatedAt":at.with_timezone(&Utc),
        "platform": if cfg!(windows) {"win32-x64"} else {"darwin-arm64"},
        "osName": if cfg!(windows) {"Windows"} else {"macOS"},
        "agentVersion":env!("CARGO_PKG_VERSION"),
        "projectsEnabled":false, "historyAvailable": true,
        "today":current.period(), "month":current_month.period(), "allTime":all.period(),
        "periodWindows":{"timeZone":iana_time_zone::get_timezone().unwrap_or_default(),
            "today":window(today.to_string(), today.succ_opt().ok_or(INVALID)?),
            "month":window(month_key, next)},
        "history":{"daily":daily, "monthly":monthly, "dailyTotals":calendar,
            "summary":{"activeDays":calendar.len(),"activeDaysComplete":true,"totalTokens":all.total.tokens,
                "totalCost":all.total.cost, "messages":all.messages, "activeTimeMs":all.active_time_ms}}
    });
    let mut bytes = serde_json::to_vec(&upload).map_err(|_| INVALID)?;
    if bytes.len() > MAX_UPLOAD {
        // Hub 单条上限 2 MiB。大历史只舍弃按日模型明细，日期、费用及工具小计保持完整。
        if let Some(rows) = upload["history"]["daily"].as_array_mut() {
            for item in rows {
                item["perModel"] = json!({});
            }
        }
        bytes = serde_json::to_vec(&upload).map_err(|_| INVALID)?;
    }
    if bytes.len() > MAX_UPLOAD {
        return Err(TOO_LARGE);
    }
    Ok(bytes)
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Peer {
    pub device_id: String,
    pub hostname: String,
    pub platform: String,
    pub updated_at: DateTime<Utc>,
    pub daily: Vec<Day>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Record {
    device_id: String,
    #[serde(default)]
    hostname: String,
    #[serde(default)]
    platform: String,
    updated_at: DateTime<Utc>,
    history: Option<History>,
    #[serde(default)]
    periods: Value,
    #[serde(default)]
    period_windows: Value,
}

#[derive(Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
struct History {
    daily: Vec<Day>,
    daily_totals: Vec<Day>,
}

#[derive(Deserialize)]
pub(super) struct Devices {
    devices: Vec<Record>,
}

impl Devices {
    // Hub 上本机已发布的工具在重启后也可查。不能把其他设备的工具当成本机必选项。
    pub(super) fn published_clients(&self, id: &str) -> BTreeSet<String> {
        let mut clients = BTreeSet::new();
        if let Some(record) = self.devices.iter().find(|d| d.device_id == id) {
            if let Some(values) = record.periods["allTime"]["clients"].as_object() {
                for (key, value) in values {
                    if value.as_u64().is_some_and(|n| n > 0) {
                        clients.insert(key.clone());
                    }
                }
            } else if let Some(history) = &record.history {
                for day in &history.daily {
                    for (key, amount) in &day.data.per_client {
                        if amount.tokens > 0 {
                            clients.insert(key.clone());
                        }
                    }
                }
            }
        }
        clients
    }

    pub(super) fn has_snapshot(&self, id: &str, stamp: DateTime<Utc>) -> bool {
        self.devices
            .iter()
            .any(|d| d.device_id == id && d.updated_at == stamp && d.history.is_some())
    }

    pub(super) fn peers(self, local_id: &str) -> Result<Vec<Peer>, &'static str> {
        if self.devices.len() > 128 {
            return Err(INVALID);
        }
        let mut ids = BTreeSet::new();
        let mut peers = Vec::new();
        let mut total = Amount::default();
        for record in self.devices {
            if record.device_id == local_id {
                continue;
            }
            if !identifier(&record.device_id)
                || matches!(record.device_id.as_str(), "local" | "all")
                || !ids.insert(record.device_id.clone())
            {
                return Err(INVALID);
            }
            let history = record.history.unwrap_or_default();
            // 日历和详细日表有交集，详细值覆盖简表。拒绝同一层重复日期。
            let mut days = BTreeMap::new();
            for tier in [history.daily_totals, history.daily] {
                let mut seen = BTreeSet::new();
                for day in tier {
                    if date(&day.date).is_none() || !seen.insert(day.date.clone()) {
                        return Err(INVALID);
                    }
                    days.insert(day.date.clone(), day);
                }
            }
            // 原版 Hub 在两次 History 更新之间会单独更新今日数值，不能把它再累加一次。
            if let Some(key) = record.period_windows["today"]["key"]
                .as_str()
                .filter(|k| date(k).is_some())
            {
                let period = &record.periods["today"];
                if let Some(tokens) = period["totalTokens"].as_u64() {
                    if tokens == 0 {
                        days.remove(key);
                    } else if days.get(key).map(|d| d.data.total.tokens) != Some(tokens) {
                        let mut day = json!({"date":key, "tokens":tokens, "cost":period["costUsd"].as_f64().unwrap_or_default(),
                            "unpricedTokens":period["unpricedTokens"].as_u64().unwrap_or_default(),
                            "unclassifiedTokens":tokens});
                        for (field, keys, costs) in [
                            ("perClient", "clients", "clientCosts"),
                            ("perModel", "models", "modelCosts"),
                        ] {
                            if let Some(map) = period[keys].as_object() {
                                for (name, count) in map {
                                    day[field][name] = json!({"tokens":count,"cost":period[costs][name].as_f64().unwrap_or_default()});
                                }
                            }
                        }
                        days.insert(
                            key.into(),
                            serde_json::from_value(day).map_err(|_| INVALID)?,
                        );
                    }
                }
            }
            for day in days.values_mut() {
                let data = &mut day.data;
                total.add(&data.total);
                if !data.total.valid()
                    || !total.valid()
                    || data.messages.unwrap_or(0) > MAX_COUNT
                    || data.active_time_ms.unwrap_or(0) > MAX_COUNT
                {
                    return Err(INVALID);
                }
                for values in [&mut data.per_client, &mut data.per_model] {
                    values.retain(|key, _| identifier(key));
                    let mut sum = Amount::default();
                    for item in values.values() {
                        if !item.valid() {
                            return Err(INVALID);
                        }
                        sum.add(item);
                    }
                    if sum.tokens > data.total.tokens {
                        return Err(INVALID);
                    }
                }
            }
            let platform = if record.platform.starts_with("darwin") {
                "darwin"
            } else if record.platform.starts_with("win32") {
                "win32"
            } else {
                "other"
            };
            peers.push(Peer {
                device_id: record.device_id,
                platform: platform.into(),
                updated_at: record.updated_at,
                hostname: crate::tasks::activity::clean(&record.hostname, 48),
                daily: days.into_values().collect(),
            });
        }
        peers.sort_by(|a, b| a.device_id.cmp(&b.device_id));
        Ok(peers)
    }
}
