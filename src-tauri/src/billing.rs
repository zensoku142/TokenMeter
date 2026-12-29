//! 平台用量单独采集。慢接口、分页中断或缺失数据不能把已刷新的余额替换成零。
use super::*;
use crate::{
    settings::Shared,
    usage::report::{ActivityRow, SharedScanner},
};
use chrono::{Datelike, FixedOffset, Local, Months, NaiveDate, NaiveDateTime, TimeZone, Timelike};
use rusqlite::{params, Connection, OpenFlags};
use std::{collections::HashSet, time::Instant};
use tauri::State;

#[derive(Default, Serialize, Deserialize, Clone, Debug)]
struct Point {
    tokens: u64,
    // 费用桶以及旧缓存的默认零都不能证明平台确实报告了零用量。
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    reported_tokens: bool,
    // DeepSeek 的用量和费用分两个接口返回。缺少费用桶不能当作平台明确返回零元。
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    reported_cost: bool,
    read: u64,
    output: u64,
    cost: f64,
    calls: u64,
    timed_output: u64,
    duration: u64,
}

impl Point {
    fn add(&mut self, other: &Self) {
        self.reported_tokens |= other.reported_tokens;
        self.reported_cost |= other.reported_cost;
        self.tokens += other.tokens;
        self.read += other.read;
        self.output += other.output;
        self.cost += other.cost;
        self.calls += other.calls;
        self.timed_output += other.timed_output;
        self.duration += other.duration;
    }
}
#[derive(Default, Serialize, Deserialize)]
pub struct History {
    at: i64,
    unit: String,
    stale: bool,
    days: BTreeMap<String, BTreeMap<String, Point>>,
    minutes: BTreeMap<String, BTreeMap<u32, Point>>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    activity: BTreeMap<String, Vec<ActivityRow>>,
    stats: BTreeMap<String, u64>,
    #[serde(default)]
    expires: Option<i64>,
    #[serde(default)]
    archives: usize,
    #[serde(default)]
    completed_months: std::collections::BTreeSet<NaiveDate>,
    #[serde(default)]
    cleared: Vec<(String, String)>,
}

impl History {
    // DeepSeek 和 MiMo 只返回按日累计值。仅在同一账号、同一自然日内按两次快照的增量估算。
    fn estimate_minutes(&mut self, previous: &mut Self) {
        let Some(now) = Local.timestamp_opt(self.at, 0).single() else {
            return;
        };
        let Some(before) = Local.timestamp_opt(previous.at, 0).single() else {
            return;
        };
        self.minutes = std::mem::take(&mut previous.minutes);
        if before.date_naive() != now.date_naive() || before > now {
            return;
        }
        let date = now.date_naive().to_string();
        let totals = |h: &Self| {
            let mut p = Point::default();
            for row in h.days.get(&date).into_iter().flat_map(|m| m.values()) {
                p.add(row)
            }
            (
                p.read,
                p.tokens.saturating_sub(p.read + p.output),
                p.output,
                p.cost,
            )
        };
        let (a, b, c, cost) = totals(self);
        let (x, y, z, old_cost) = totals(previous);
        // 平台回调累计值只更新基线，不能把负数或前一天的用量分摊到当前时段。
        if a < x || b < y || c < z || a + b + c == x + y + z {
            return;
        }
        let end = now.hour() * 60 + now.minute();
        let start = (before.hour() * 60 + before.minute() + 1).min(end);
        let span = u64::from(end - start + 1);
        let minutes = self.minutes.entry(date).or_default();
        for minute in start..=end {
            let share =
                |delta: u64| delta / span + u64::from(u64::from(minute - start) < delta % span);
            let (hit, miss, output) = (share(a - x), share(b - y), share(c - z));
            let row = minutes.entry(minute).or_default();
            row.read += hit;
            row.output += output;
            row.tokens += hit + miss + output;
            row.cost += (cost - old_cost).max(0.) / span as f64;
        }
    }
    fn merge(&mut self, mut previous: Self, estimate: bool) {
        if estimate {
            self.estimate_minutes(&mut previous);
        }
        // 同一天返回的是完整快照，覆盖该日即可。滚动窗口外的日期仍由本机保留。
        previous.days.append(&mut self.days);
        previous.minutes.append(&mut self.minutes);
        previous.activity.append(&mut self.activity);
        self.days = previous.days;
        self.minutes = previous.minutes;
        self.activity = previous.activity;
        self.completed_months.extend(previous.completed_months);
        self.cleared = previous.cleared;
        self.exclude_cleared();
    }
    fn exclude_cleared(&mut self) {
        // 平台会重复下发已清除的日期，按当前账户记录范围，防止刷新后重新写回。
        let keep = |day: &String| !self.cleared.iter().any(|(lo, hi)| lo <= day && day <= hi);
        self.days.retain(|day, _| keep(day));
        self.minutes.retain(|day, _| keep(day));
        self.activity.retain(|day, _| keep(day));
    }
    fn record(&mut self, day: NaiveDate, model: &str, usage: &Point) {
        self.days
            .entry(day.to_string())
            .or_default()
            .entry(model.to_owned())
            .or_default()
            .add(usage);
    }
    fn deepseek(&mut self, series: &Value, offset: FixedOffset, cost: bool) -> Result<()> {
        for s in series.as_array().ok_or(INVALID)? {
            for b in s["buckets"].as_array().ok_or(INVALID)? {
                let at = offset
                    .timestamp_opt(timestamp(&b["time"]).ok_or(INVALID)?, 0)
                    .single()
                    .ok_or(INVALID)?;
                let mut row = Point::default();
                if cost {
                    row.cost = number(&b["cost"]).ok_or(INVALID)?;
                    row.reported_cost = true;
                } else {
                    let usage = &b["usage"];
                    row.reported_tokens = [
                        "PROMPT_CACHE_HIT_TOKEN",
                        "PROMPT_CACHE_MISS_TOKEN",
                        "RESPONSE_TOKEN",
                    ]
                    .iter()
                    .all(|key| number(&usage[key]) == Some(0.));
                    let n = |key: &str| number(&usage[key]).unwrap_or_default() as u64;
                    row.read = n("PROMPT_CACHE_HIT_TOKEN");
                    row.output = n("RESPONSE_TOKEN");
                    row.tokens = row.read + row.output + n("PROMPT_CACHE_MISS_TOKEN");
                }
                self.record(at.date_naive(), text(&s["model"]), &row);
            }
        }
        Ok(())
    }
    fn nayuto(
        &mut self,
        v: &Value,
        seen: &mut HashSet<String>,
        start: NaiveDate,
    ) -> Result<NaiveDate> {
        let at = DateTime::parse_from_rfc3339(text(&v["created_at"]))
            .map_err(|_| INVALID)?
            .with_timezone(&shanghai());
        let day = at.date_naive();
        // 最后一页可能只有窗口外某天的少数请求，不能用它们覆盖整日缓存。
        if day < start {
            return Ok(day);
        }
        let n = |key: &str| {
            number(&v[key])
                .filter(|n| *n >= 0. && n.fract() == 0. && *n < 9e15)
                .map(|v| v as u64)
                .ok_or(INVALID)
        };
        let read = n("cache_read_tokens")?;
        let output = n("output_tokens")?;
        let cost = number(&v["actual_cost"])
            .filter(|n| *n >= 0.)
            .ok_or(INVALID)?;
        let tokens = n("input_tokens")? + read + output;
        let duration = v["duration_ms"]
            .as_u64()
            .filter(|ms| (100..=3600000).contains(ms))
            .unwrap_or_default();
        let id = if !text(&v["request_id"]).is_empty() {
            format!("request:{}", v["request_id"])
        } else if !v["id"].is_null() {
            format!("id:{}", v["id"])
        } else {
            format!(
                "{}:{}:{}:{}:{}:{tokens}:{read}:{output}:{cost}:{duration}",
                at, v["api_key_id"], v["model"], v["created_at"], v["input_tokens"]
            )
        };
        if !seen.insert(id) {
            return Ok(day);
        }
        // 保留原始耗时参与去重。未完成请求仍计费，分钟、日汇总和逐笔速度都排除其计时。
        let duration = if v["status"].is_null() || v["status"] == "completed" {
            duration
        } else {
            0
        };
        let row = Point {
            tokens,
            reported_tokens: false,
            reported_cost: true,
            read,
            output,
            cost,
            calls: 1,
            duration,
            timed_output: if duration > 0 { output } else { 0 },
        };
        self.record(day, text(&v["model"]), &row);
        self.activity
            .entry(day.to_string())
            .or_default()
            .push(ActivityRow {
                at: at.timestamp_millis(),
                minute: at.hour() * 60 + at.minute(),
                model: text(&v["model"]).into(),
                read,
                miss: tokens - output - read,
                output,
                cost: Some(cost),
                duration: (duration > 0).then_some(duration as i64),
                first: None,
            });
        self.minutes
            .entry(day.to_string())
            .or_default()
            .entry(at.hour() * 60 + at.minute())
            .or_default()
            .add(&row);
        Ok(day)
    }
    fn workbuddy(&mut self, v: &Value, seen: &mut HashSet<String>) -> Result<()> {
        let id = text(&v["requestId"]);
        if id.is_empty() {
            return Err(INVALID);
        }
        // 分页总数包含其他产品，但不能让同名请求抢占积分记录。两个产品别名共享去重空间。
        let credits = matches!(
            text(&v["appType"]).to_ascii_lowercase().as_str(),
            "workbuddy" | "codebuddy"
        );
        if !seen.insert(format!("{credits}:{id}")) || !credits {
            return Ok(());
        }
        let raw = text(&v["requestTime"]);
        let day = DateTime::parse_from_rfc3339(raw)
            .map(|t| t.with_timezone(&shanghai()).date_naive())
            .or_else(|_| {
                NaiveDateTime::parse_from_str(raw, "%Y-%m-%d %H:%M:%S%.f").map(|t| t.date())
            })
            .map_err(|_| INVALID)?;
        let cost = number(&v["credit"]).filter(|v| *v >= 0.).ok_or(INVALID)?;
        self.record(
            day,
            text(&v["model"]),
            &Point {
                cost,
                calls: 1,
                ..Default::default()
            },
        );
        Ok(())
    }
}
fn shanghai() -> FixedOffset {
    FixedOffset::east_opt(28800).unwrap()
}
fn date(value: &Value) -> Result<NaiveDate> {
    text(value).parse().map_err(|_| INVALID)
}

fn pending_months(
    today: NaiveDate,
    cached: Option<&History>,
) -> impl Iterator<Item = NaiveDate> + '_ {
    let current = today.with_day(1).unwrap();
    let first = (today - chrono::Duration::days(364)).with_day(1).unwrap();
    (0..=12)
        .map(move |n| current - Months::new(n))
        .filter(move |month| {
            *month >= first
                && (*month == current
                    || !cached.is_some_and(|h| h.completed_months.contains(month)))
        })
}

impl Source<'_> {
    fn monthly(&self, client: &Client, month: NaiveDate) -> Result<History> {
        let next = month + Months::new(1);
        let f = |key| value(&self.fields, key);
        // 费用和 Token 两个请求都成功才合并，避免半份月账单覆盖原记录。
        let mut history = History::default();
        if self.provider == "mimo" {
            let body = json!({"year":month.year(),"month":month.month()});
            let rows = platform(
                self.current,
                self.mimo(client, "usage/detail/list", Some(body)),
            )?;
            for row in rows.as_array().ok_or(INVALID)? {
                let n = |key: &str| number(&row[key]).unwrap_or_default() as u64;
                let read = n("inputHitToken");
                let output = n("outputToken");
                let point = Point {
                    read,
                    output,
                    tokens: read + output + n("inputMissToken"),
                    cost: number(&row["consumedAmount"]).ok_or(INVALID)?,
                    reported_cost: true,
                    ..Default::default()
                };
                history.record(date(&row["date"])?, text(&row["model"]), &point);
            }
        } else {
            // DeepSeek 的月边界采用固定 15 分钟粒度的本地时差。
            let tz = (Local::now().offset().local_minus_utc() / 900 * 900).clamp(-43200, 50400);
            let offset = FixedOffset::east_opt(tz).unwrap();
            let unix = |day: NaiveDate| {
                day.and_hms_opt(0, 0, 0)
                    .unwrap()
                    .and_local_timezone(offset)
                    .unwrap()
                    .timestamp()
            };
            for endpoint in ["amount", "cost"] {
                let mut q = client
                    .get(format!(
                        "https://platform.deepseek.com/api/v0/usage/by_api_key/{endpoint}"
                    ))
                    .header("x-client-platform", "web")
                    .header("Referer", "https://platform.deepseek.com/usage")
                    .query(&[
                        ("start", unix(month)),
                        ("end", unix(next)),
                        ("tz", tz as i64),
                    ]);
                if !f("AUTH").is_empty() {
                    q = q.header("Authorization", bearer(f("AUTH")))
                }
                if !f("COOKIE").is_empty() {
                    q = q.header("Cookie", f("COOKIE"))
                }
                let payload = platform(self.current, q)?;
                let data = &payload["biz_data"];
                if endpoint == "amount" {
                    history.deepseek(&data["series"], offset, false)?
                } else if let Some(cny) = data["data"]
                    .as_array()
                    .ok_or(INVALID)?
                    .iter()
                    .find(|v| v["currency"] == "CNY")
                {
                    history.deepseek(&cny["series"], offset, true)?
                }
            }
        }
        Ok(history)
    }

    fn history(&self, cached: Option<&History>) -> Result<History> {
        let client = self.client()?;
        let f = |key| value(&self.fields, key);
        let today = Local::now().date_naive();
        let mut history = History {
            at: Utc::now().timestamp(),
            ..Default::default()
        };
        match self.provider.as_str() {
            "codex" => {
                let mut q = client
                    .get("https://chatgpt.com/backend-api/wham/profiles/me")
                    .bearer_auth(f("ACCESS_TOKEN"))
                    .header("originator", "Codex Desktop");
                if !f("ACCOUNT").is_empty() {
                    q = q.header("ChatGPT-Account-Id", f("ACCOUNT"))
                }
                let data = request(self.current, q)?;
                if !text(&data["metadata"]["stats_error"]).is_empty() {
                    return Err("NO_DATA");
                }
                // 套餐有效期与活动数据一同低频查询，辅助接口失败不影响主额度或日用量。
                if !f("ACCOUNT").is_empty() {
                    let subscription = request(
                        self.current,
                        client
                            .get("https://chatgpt.com/backend-api/subscriptions")
                            .timeout(Duration::from_secs(5))
                            .header("originator", "Codex Desktop")
                            .bearer_auth(f("ACCESS_TOKEN"))
                            .header("ChatGPT-Account-Id", f("ACCOUNT"))
                            .query(&[("account_id", f("ACCOUNT"))]),
                    );
                    if let Ok(info) = subscription {
                        history.expires = timestamp(&info["active_until"]);
                    }
                }
                let stats = &data["stats"];
                for b in stats["daily_usage_buckets"]
                    .as_array()
                    .into_iter()
                    .flatten()
                {
                    if let (Ok(day), Some(tokens)) = (date(&b["start_date"]), b["tokens"].as_u64())
                    {
                        history.record(
                            day,
                            "Codex",
                            &Point {
                                tokens,
                                ..Default::default()
                            },
                        );
                    }
                }
                for key in [
                    "lifetime_tokens",
                    "peak_daily_tokens",
                    "longest_running_turn_sec",
                    "current_streak_days",
                    "longest_streak_days",
                ] {
                    if let Some(n) = stats[key].as_u64() {
                        history.stats.insert(key.into(), n);
                    }
                }
            }
            "cursor" => {
                let end = (today + chrono::Duration::days(1))
                    .and_hms_opt(0, 0, 0)
                    .unwrap()
                    .and_local_timezone(Local)
                    .earliest()
                    .ok_or(INVALID)?;
                let begin = end - chrono::Duration::days(365);
                let data=request(self.current, client.post("https://api2.cursor.sh/aiserver.v1.DashboardService/GetDailySpendByCategory")
                    .bearer_auth(f("ACCESS_TOKEN")).header("Connect-Protocol-Version","1")
                    .json(&json!({"periodStartMs":begin.timestamp_millis().to_string(),"periodEndMs":end.timestamp_millis().to_string(),
                        "groupBy":"SPEND_GROUP_BY_CATEGORY_USAGE_TYPE","spendType":"SPEND_TYPE_ALL"})))?;
                for b in data["dailySpend"].as_array().ok_or(INVALID)? {
                    let day = Local
                        .timestamp_opt(timestamp(&b["day"]).ok_or(INVALID)?, 0)
                        .single()
                        .ok_or(INVALID)?
                        .date_naive();
                    history.record(
                        day,
                        "Cursor",
                        &Point {
                            tokens: number(&b["totalTokens"]).ok_or(INVALID)? as u64,
                            ..Default::default()
                        },
                    );
                }
            }
            "deepseek" | "mimo" => {
                history.unit = "CNY".into();
                if self.provider == "deepseek" && f("AUTH").is_empty() && f("COOKIE").is_empty() {
                    return Err("BALANCE_ONLY");
                }
                let timer = Instant::now();
                for month in pending_months(today, cached) {
                    // 先取本月，往前补齐年度日历。慢接口分轮补齐，失败月份下次重试。
                    if timer.elapsed().as_secs() >= 20 {
                        history.stale = true;
                        break;
                    }
                    match self.monthly(&client, month) {
                        Ok(rows) => {
                            history.days.extend(rows.days);
                            if month < today.with_day(1).unwrap() {
                                history.completed_months.insert(month);
                            }
                        }
                        Err(e) if e == MISSING || month == today.with_day(1).unwrap() => {
                            return Err(e)
                        }
                        Err(e) => {
                            history.stale = true;
                            if matches!(
                                e,
                                "AUTH_EXPIRED"
                                    | "RATE_LIMITED"
                                    | "NETWORK_TIMEOUT"
                                    | "NETWORK_ERROR"
                            ) {
                                break;
                            }
                        }
                    }
                }
            }
            "workbuddy" | "nayuto" => {
                let credits = self.provider == "workbuddy";
                history.unit = if credits { "credits" } else { "USD" }.into();
                let today = Utc::now().with_timezone(&shanghai()).date_naive();
                let start = today - chrono::Duration::days(30);
                let mut seen = HashSet::new();
                let timer = Instant::now();
                let mut done = false;
                for page in 1..=if credits { 20 } else { 200 } {
                    if timer.elapsed().as_secs() > 20 {
                        break;
                    }
                    if credits {
                        let data=platform(self.current, client.post("https://www.workbuddy.cn/billing/meter/get-user-request-usage")
                            .header("Cookie",f("COOKIE").trim_start_matches("Cookie:").trim()).header("User-Agent",f("USER_AGENT"))
                            .header("X-Client-Platform","web").json(&json!({"startTime":format!("{start} 00:00:00"),
                                "endTime":format!("{today} 23:59:59"),"pageNum":page,"pageSize":100,"appTypes":["codebuddy"]})))?;
                        let rows = data["data"].as_array().ok_or(INVALID)?;
                        for row in rows {
                            history.workbuddy(row, &mut seen)?
                        }
                        done = seen.len() >= data["total"].as_u64().ok_or(INVALID)? as usize;
                        if rows.is_empty() {
                            break;
                        }
                    } else {
                        let data = request(
                            self.current,
                            client
                                .get("https://nayutoai.xyz/portal/user/usage")
                                .header("Authorization", bearer(f("AUTH")))
                                .query(&[("page", page), ("page_size", 50)]),
                        )?;
                        let rows = data["items"].as_array().ok_or(INVALID)?;
                        for row in rows {
                            if history.nayuto(row, &mut seen, start)? < start {
                                done = true
                            }
                        }
                        done |= rows.len() < 50
                            || seen.len() >= data["total"].as_u64().ok_or(INVALID)? as usize;
                    }
                    if done {
                        break;
                    }
                }
                if !done {
                    return Err("SYNC_INCOMPLETE");
                }
            }
            _ => return Err("NO_DATA"),
        }
        Ok(history)
    }
}

const CACHE_ERROR: &str = "CACHE_ERROR";

fn open_billing(dir: &std::path::Path) -> Result<Connection> {
    let db = Connection::open(dir.join("monitor-v2.db")).map_err(|_| CACHE_ERROR)?;
    db.execute_batch("CREATE TABLE IF NOT EXISTS billing(scope TEXT PRIMARY KEY,payload TEXT)")
        .map_err(|_| CACHE_ERROR)?;
    Ok(db)
}

fn cached_history(db: &Connection, scope: &str) -> Result<Option<History>> {
    read_billing(db, scope)
}

fn read_billing<T: serde::de::DeserializeOwned>(db: &Connection, scope: &str) -> Result<Option<T>> {
    use rusqlite::OptionalExtension;
    // 每个账户可有一整年分钟明细。直接在 SQLite 行的生命周期内解析，避免复制整份 JSON。
    db.prepare_cached("SELECT payload FROM billing WHERE scope=?")
        .map_err(|_| CACHE_ERROR)?
        .query_row([scope], |row| {
            Ok(row
                .get_ref(0)?
                .as_str()
                .map_err(|_| CACHE_ERROR)
                .and_then(|s| serde_json::from_str(s).map_err(|_| CACHE_ERROR)))
        })
        .optional()
        .map_err(|_| CACHE_ERROR)?
        .transpose()
}

// 总览不反序列化逐笔活动和分钟明细。只取当前登录对应的日快照，旧档案不参与累加。
#[derive(Deserialize)]
struct DailyUsage {
    #[serde(default)]
    unit: String,
    at: i64,
    days: BTreeMap<String, BTreeMap<String, Point>>,
    #[serde(default)]
    cleared: Vec<(String, String)>,
}

pub(crate) fn overview_accounts(
    config: &crate::settings::Config,
) -> impl Iterator<Item = &Account> {
    config.accounts.iter().filter(|a| {
        // Claude、Antigravity 的面板也是本机日志；余额和积分不能作为 Token。
        config.enabled(a)
            && !a.fields.contains_key("CC_SWITCH_ACCOUNT_ID")
            && matches!(
                a.provider.as_str(),
                "cursor" | "deepseek" | "mimo" | "nayuto" | "codex"
            )
    })
}

fn billing_identity(source: &Source<'_>) -> Option<[u8; 32]> {
    // 缓存键包含连接 ID。同一登录可有多条连接，按实际账单凭据再分组一次，仅在内存中使用。
    let auth = value(&source.fields, "AUTH");
    let raw = match source.provider.as_str() {
        "codex" if !value(&source.fields, "ACCOUNT").is_empty() => value(&source.fields, "ACCOUNT"),
        "codex" => value(&source.fields, "ACCESS_TOKEN"),
        "cursor" => value(&source.fields, "ACCESS_TOKEN"),
        "nayuto" | "deepseek" if !auth.is_empty() => {
            return Some(Sha256::digest(bearer(auth)).into());
        }
        "mimo" | "deepseek" => value(&source.fields, "COOKIE")
            .trim_start_matches("Cookie:")
            .trim(),
        _ => return None,
    };
    (!raw.is_empty()).then(|| Sha256::digest(raw).into())
}

// 金额沿用面板已有账单缓存。没有真实货币金额的订阅、积分和余额一律不进入此视图。
#[derive(Default)]
pub(crate) struct Billed {
    pub amount: Option<f64>,
    pub tokens: u64,
    pub incomplete: bool,
}
pub(crate) type Bills = BTreeMap<(String, String, String, String), Billed>;

fn merge_cost_days(
    out: &mut Bills,
    provider: &str,
    mut snapshots: Vec<DailyUsage>,
    start: &str,
    end: &str,
) {
    // 同一登录的多条连接按天保留最新快照，任一连接清除的范围都不回填。
    snapshots.sort_by_key(|s| s.at);
    let mut excluded = Vec::new();
    let mut latest = BTreeMap::new();
    for snapshot in snapshots {
        excluded.extend(snapshot.cleared);
        if !matches!(snapshot.unit.as_str(), "USD" | "CNY") {
            continue;
        }
        for (day, models) in snapshot.days {
            if day.as_str() >= start && day.as_str() <= end && day.parse::<NaiveDate>().is_ok() {
                latest.insert((day, snapshot.unit.clone()), models);
            }
        }
    }
    for ((day, unit), models) in latest {
        if excluded.iter().any(|(lo, hi)| lo <= &day && &day <= hi) {
            continue;
        }
        for (model, p) in models {
            let v = out
                .entry((day.clone(), provider.to_owned(), model, unit.clone()))
                .or_default();
            v.tokens += p.tokens;
            // MiMo 和 NayutoAI 的旧解析器始终要求有金额。旧 DeepSeek 只有零而无费用桶标记时保留未知。
            if p.cost.is_finite()
                && p.cost >= 0.
                && (p.reported_cost || p.cost > 0. || provider != "deepseek")
            {
                *v.amount.get_or_insert(0.) += p.cost;
            } else {
                v.incomplete = true;
            }
        }
    }
}

pub(crate) fn cached_costs(
    dir: &std::path::Path,
    config: &crate::settings::Config,
    start: &str,
    end: &str,
) -> Result<(Bills, usize)> {
    let mut out = Bills::new();
    let accounts = overview_accounts(config)
        .filter(|a| matches!(a.provider.as_str(), "deepseek" | "mimo" | "nayuto"));
    let (sources, issues) = daily_by_login(dir, accounts, end, |_| None)?;
    for ((provider, _), snapshots) in sources {
        merge_cost_days(&mut out, provider, snapshots, start, end)
    }
    Ok((out, issues))
}

type LoginDays<'a> = BTreeMap<(&'a str, [u8; 32]), Vec<DailyUsage>>;

// 费用和用量在同一只读事务内按平台、实际登录分组。只有用量会合入实时读数。
fn daily_by_login<'a>(
    dir: &std::path::Path,
    accounts: impl Iterator<Item = &'a Account>,
    end: &str,
    reading: impl Fn(&Account) -> Option<(i64, u64)>,
) -> Result<(LoginDays<'a>, usize)> {
    let file = dir.join("monitor-v2.db");
    let db = file
        .is_file()
        .then(|| Connection::open_with_flags(file, OpenFlags::SQLITE_OPEN_READ_ONLY))
        .transpose()
        .map_err(|_| CACHE_ERROR)?;
    let tx = db
        .as_ref()
        .map(Connection::unchecked_transaction)
        .transpose()
        .map_err(|_| CACHE_ERROR)?;
    let has_table = tx
        .as_ref()
        .map(|db| db.table_exists(None, "billing"))
        .transpose()
        .map_err(|_| CACHE_ERROR)?
        .unwrap_or(false);
    let mut issues = 0;
    let mut sources = LoginDays::new();
    // 时间戳只有秒精度。相同登录、相同秒的冲突固定由较小的连接 ID 胜出，
    // 后续按时间稳定排序时它在最后。同一连接仍由实时读数覆盖缓存。
    let mut accounts: Vec<_> = accounts.collect();
    accounts.sort_unstable_by_key(|a| std::cmp::Reverse(&a.id));
    for account in accounts {
        let today = reading(account);
        if today.is_none() && !has_table {
            continue;
        }
        let Ok(source) = Source::resolve(account, &|| true) else {
            issues += 1;
            continue;
        };
        let Some(identity) = billing_identity(&source) else {
            continue;
        };
        let snapshots = sources
            .entry((account.provider.as_str(), identity))
            .or_default();
        if let Some(db) = tx.as_ref().filter(|_| has_table) {
            match read_billing(db, &source.scope) {
                Ok(Some(snapshot)) => snapshots.push(snapshot),
                Ok(None) => {}
                Err(_) => {
                    issues += 1;
                    continue;
                }
            }
        }
        // 平台明确报告的今日 Token 与日账单是同一口径的两次快照。按时间覆盖，绝不再相加。
        if let Some((at, tokens)) = today {
            snapshots.push(DailyUsage {
                unit: String::new(),
                at,
                days: BTreeMap::from([(
                    end.to_string(),
                    BTreeMap::from([(
                        String::new(),
                        Point {
                            tokens,
                            ..Default::default()
                        },
                    )]),
                )]),
                cleared: Vec::new(),
            })
        }
    }
    Ok((sources, issues))
}

pub(crate) fn add_cached_tokens(
    dir: &std::path::Path,
    config: &crate::settings::Config,
    start: &str,
    end: &str,
    days: &mut BTreeMap<String, BTreeMap<String, u64>>,
    reading: impl Fn(&Account) -> Option<(i64, u64)>,
) -> (usize, bool) {
    let mut accounts = overview_accounts(config).peekable();
    if accounts.peek().is_none() {
        return (0, false);
    }
    let Ok((sources, issues)) = daily_by_login(dir, accounts, end, reading) else {
        return (1, false);
    };
    let mut codex_billing = false;
    for ((provider, _), mut snapshots) in sources {
        // 同一来源按日期取最新读数，缺失日期可以补齐；任一连接已清除的区间均不恢复。
        snapshots.sort_by_key(|s| s.at);
        let mut latest = BTreeMap::new();
        let mut cleared = Vec::new();
        for snapshot in snapshots {
            cleared.extend(snapshot.cleared);
            for (day, models) in snapshot.days {
                if day.len() == 10
                    && day.as_str() >= start
                    && day.as_str() <= end
                    && day.parse::<NaiveDate>().is_ok()
                {
                    let tokens = models.values().map(|p| p.tokens).sum::<u64>();
                    let explicit_zero =
                        provider == "deepseek" && models.values().any(|p| p.reported_tokens);
                    latest.insert(day, (tokens, explicit_zero));
                }
            }
        }
        // 首个可用的 Codex 账户日统计替换整段本机日志，其余不同账户再累加。
        // 日界线和设备范围可能不同，逐日补日志会重复计数或恢复已清除的日期。
        if provider == "codex" && !codex_billing && (!latest.is_empty() || !cleared.is_empty()) {
            days.remove("codex");
            codex_billing = true;
        }
        for (day, (tokens, explicit_zero)) in latest {
            if (tokens > 0 || provider == "codex" || explicit_zero)
                && !cleared.iter().any(|(lo, hi)| lo <= &day && &day <= hi)
            {
                *days
                    .entry(provider.to_owned())
                    .or_default()
                    .entry(day)
                    .or_default() += tokens;
            }
        }
    }
    (issues, codex_billing)
}

fn write_history(db: &Connection, scope: &str, history: &History) -> Result<()> {
    let payload = serde_json::to_string(history).map_err(|_| INVALID)?;
    db.execute(
        "INSERT OR REPLACE INTO billing VALUES(?,?)",
        params![scope, payload],
    )
    .map_err(|_| CACHE_ERROR)?;
    Ok(())
}

fn save_history(
    db: &mut Connection,
    scope: &str,
    mut history: History,
    estimate: bool,
) -> Result<History> {
    // 网络请求期间用户可能已清除数据或完成另一轮刷新，持写锁后重读最新快照。
    let tx = db
        .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
        .map_err(|_| CACHE_ERROR)?;
    if let Some(previous) = cached_history(&tx, scope)? {
        if previous.at > history.at && previous.at <= Utc::now().timestamp() {
            return Ok(previous);
        }
        history.merge(previous, estimate);
    }
    write_history(&tx, scope, &history)?;
    tx.commit().map_err(|_| CACHE_ERROR)?;
    Ok(history)
}

fn clear_range(db: &mut Connection, start: &str, end: &str) -> Result<()> {
    let today = Local::now().date_naive();
    let valid = |s: &str| {
        s.parse::<NaiveDate>()
            .is_ok_and(|d| s.len() == 10 && d.year() > 0 && d.to_string() == s && d <= today)
    };
    if !valid(start) || !valid(end) || start > end {
        return Err("INVALID_DATE");
    }
    let tx = db
        .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
        .map_err(|_| CACHE_ERROR)?;
    let scopes = tx
        .prepare("SELECT scope FROM billing")
        .map_err(|_| CACHE_ERROR)?
        .query_map([], |r| r.get::<_, String>(0))
        .map_err(|_| CACHE_ERROR)?
        .collect::<rusqlite::Result<Vec<_>>>()
        .map_err(|_| CACHE_ERROR)?;
    crate::history::clear(&tx, start, end).map_err(|_| CACHE_ERROR)?;
    for scope in scopes {
        let mut history = cached_history(&tx, &scope)?.ok_or(CACHE_ERROR)?;
        // 重复清除同一段日期不应无限增加缓存中的范围数。
        if !history
            .cleared
            .iter()
            .any(|(a, b)| a.as_str() <= start && b.as_str() >= end)
        {
            history
                .cleared
                .retain(|(a, b)| a.as_str() < start || b.as_str() > end);
            history.cleared.push((start.into(), end.into()));
        }
        history.exclude_cleared();
        write_history(&tx, &scope, &history)?;
    }
    tx.commit().map_err(|_| CACHE_ERROR)
}

#[tauri::command]
pub async fn clear_history(
    store: State<'_, Shared>,
    service: State<'_, crate::device_sync::Service>,
    start: String,
    end: String,
) -> Result<()> {
    let dir = store.dir.clone();
    tauri::async_runtime::spawn_blocking(move || {
        clear_range(&mut open_billing(&dir)?, &start, &end)
    })
    .await
    .map_err(|_| CACHE_ERROR)??;
    service.history_changed();
    Ok(())
}

fn legacy(dir: &std::path::Path, provider: &str, slot: usize) -> Result<History> {
    let db = Connection::open_with_flags(dir.join("usage.db"), OpenFlags::SQLITE_OPEN_READ_ONLY)
        .map_err(|_| "NO_DATA")?;
    // 1.x 的 provider 后可能追加账号哈希。仅把分组序号传给前端，绝不合并不同登录。
    let mut scopes=db.prepare("SELECT DISTINCT provider FROM daily_usage WHERE provider=?1 OR instr(provider,?1||':')=1 ORDER BY provider").map_err(|_|"NO_DATA")?;
    let keys = scopes
        .query_map([provider], |row| row.get::<_, String>(0))
        .map_err(|_| INVALID)?
        .collect::<rusqlite::Result<Vec<_>>>()
        .map_err(|_| INVALID)?;
    let scope = keys.get(slot).ok_or("NO_DATA")?;
    // 旧库可能同时存旧费用列与归一化的 cost_cny 行。按旧账户范围展示，不并入当前登录。
    let mut q=db.prepare("SELECT usage_date,model,
        SUM(CASE WHEN token_type IN ('PROMPT_CACHE_HIT_TOKEN','PROMPT_CACHE_MISS_TOKEN','RESPONSE_TOKEN') THEN token_amount ELSE 0 END),
        SUM(CASE WHEN token_type='PROMPT_CACHE_HIT_TOKEN' THEN token_amount ELSE 0 END),
        SUM(CASE WHEN token_type='RESPONSE_TOKEN' THEN token_amount ELSE 0 END),
        COALESCE(SUM(CASE WHEN token_type='cost_cny' THEN CAST(cost_cny AS REAL) END),TOTAL(CAST(cost_cny AS REAL)))
        FROM daily_usage WHERE provider=? GROUP BY usage_date,model ORDER BY usage_date DESC LIMIT 30000").map_err(|_|"NO_DATA")?;
    let rows = q
        .query_map([scope], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                Point {
                    tokens: r.get(2)?,
                    read: r.get(3)?,
                    output: r.get(4)?,
                    cost: r.get(5)?,
                    ..Default::default()
                },
            ))
        })
        .map_err(|_| INVALID)?;
    let mut history = History {
        archives: keys.len(),
        unit: if provider.starts_with("nayuto") {
            "USD"
        } else {
            "CNY"
        }
        .into(),
        ..Default::default()
    };
    for row in rows {
        let (key, model, point) = row.map_err(|_| INVALID)?;
        history.record(key.parse().map_err(|_| INVALID)?, &model, &point);
    }
    Ok(history)
}

// 仪表盘只接收积分小计。登录字段、真实账户 ID 和逐模型账单都留在原有额度面板边界内。
#[tauri::command]
pub async fn dashboard_workbuddy(
    store: State<'_, Shared>,
    scanner: State<'_, SharedScanner>,
    key: String,
) -> Result<(Option<f64>, bool)> {
    let config = store.snapshot();
    let account = config
        .accounts
        .iter()
        .find(|a| {
            a.provider == "workbuddy"
                && config.enabled(a)
                && format!("{:x}", Sha256::digest(a.id.as_bytes())) == key
        })
        .ok_or(MISSING)?;
    let report = billing_history(
        store.clone(),
        scanner,
        account.id.clone(),
        false,
        None,
        false,
    )
    .await?;
    if !store
        .snapshot()
        .enabled_revision(&account.id, &account.revision)
    {
        return Err(MISSING);
    }
    report.workbuddy_month(Utc::now().with_timezone(&shanghai()).date_naive())
}

impl History {
    fn workbuddy_month(&self, today: NaiveDate) -> Result<(Option<f64>, bool)> {
        let start = today.format("%Y-%m-01").to_string();
        let end = today.to_string();
        let at = DateTime::from_timestamp(self.at, 0)
            .ok_or(INVALID)?
            .with_timezone(&shanghai())
            .date_naive();
        if self.unit != "credits"
            || at.to_string() < start
            || at > today
            || self
                .cleared
                .iter()
                .any(|(lo, hi)| lo <= &end && hi >= &start)
        {
            return Err("NO_DATA");
        }
        // 没有账单和免费模型的零积分请求是两种状态。
        let total = self
            .days
            .range(start..=end)
            .flat_map(|(_, models)| models.values())
            .map(|p| p.cost)
            .reduce(|a, b| a + b);
        Ok((total, self.stale || at != today))
    }
}

#[tauri::command]
pub async fn billing_history(
    store: State<'_, Shared>,
    scanner: State<'_, SharedScanner>,
    id: String,
    archive: bool,
    slot: Option<usize>,
    force: bool,
) -> Result<History> {
    let store = store.inner().clone();
    let scanner = scanner.inner().clone();
    let dir = store.dir.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let config = store.snapshot();
        let account = config
            .accounts
            .iter()
            .find(|a| a.id == id && config.enabled(a))
            .ok_or(MISSING)?;
        if account.fields.contains_key("CC_SWITCH_ACCOUNT_ID") {
            return Err("NO_DATA");
        }
        let current = || {
            store
                .config
                .lock()
                .unwrap()
                .enabled_revision(&account.id, &account.revision)
        };
        if archive {
            if account.profile {
                return Err("NO_DATA");
            }
            return legacy(&dir, &account.provider, slot.unwrap_or(0));
        }
        if matches!(account.provider.as_str(), "claude" | "antigravity") {
            // 日志无法确认平台登录身份，按平台和本机日志目录隔离，避免切换目录后混算。
            let provider = &account.provider;
            // 这里只读取本机用量。停采时不覆盖原来的日历史，也不影响账户额度或旧档案。
            if !config.prefs.collects(provider) {
                return Ok(History::default());
            }
            let root = config.prefs.roots.get(provider).ok_or(MISSING)?;
            let current_root = || {
                store.config.lock().is_ok_and(|s| {
                    s.enabled_revision(&account.id, &account.revision)
                        && s.prefs.collects(provider)
                        && s.prefs.roots.get(provider) == Some(root)
                })
            };
            let scope = format!(
                "local:{provider}:{:x}",
                Sha256::digest(root.as_os_str().as_encoded_bytes())
            );
            let mut history = History {
                at: Utc::now().timestamp(),
                ..Default::default()
            };
            let days = scanner
                .panel_days(config.prefs.usage_roots(), provider, force, &current_root)
                .map_err(|_| CACHE_ERROR)?;
            if !current_root() {
                return Err(MISSING);
            }
            for (day, (tokens, calls)) in days {
                history.record(
                    day.parse().map_err(|_| INVALID)?,
                    provider,
                    &Point {
                        tokens,
                        calls,
                        ..Default::default()
                    },
                );
            }
            return save_history(&mut open_billing(&dir)?, &scope, history, false);
        }
        if !matches!(
            account.provider.as_str(),
            "deepseek" | "mimo" | "nayuto" | "workbuddy" | "cursor" | "codex"
        ) {
            return Err("NO_DATA");
        }
        let source = Source::resolve(account, &current)?;
        let mut db = open_billing(&dir)?;
        let cached = cached_history(&db, &source.scope)?;
        let ttl = if matches!(account.provider.as_str(), "cursor" | "codex") {
            3600
        } else {
            300
        };
        if !force {
            if let Some(previous) = cached.as_ref() {
                if (0..ttl).contains(&(Utc::now().timestamp() - previous.at)) {
                    return Ok(cached.unwrap());
                }
            }
        }
        let history = source.history(cached.as_ref());
        if !current() {
            return Err(MISSING);
        }
        match history {
            Ok(history) => save_history(
                &mut db,
                &source.scope,
                history,
                matches!(account.provider.as_str(), "deepseek" | "mimo"),
            ),
            Err(e) => {
                let mut previous = cached_history(&db, &source.scope)?.ok_or(e)?;
                previous.stale = true;
                Ok(previous)
            }
        }
    })
    .await
    .map_err(|_| "HISTORY_ERROR")?
}
#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn deepseek_zero_survives_cache_but_cost_alone_does_not_claim_usage() {
        let dir = tempfile::tempdir().unwrap();
        let mut db = open_billing(dir.path()).unwrap();
        let mut config = crate::settings::Config::default();
        let account = Account {
            id: uuid::Uuid::new_v4().to_string(),
            provider: "deepseek".into(),
            pinned: true,
            fields: BTreeMap::from([("AUTH".into(), "synthetic".into())]),
            ..Default::default()
        };
        let scope = Source::resolve(&account, &|| true).unwrap().scope;
        config.accounts.push(account);
        let day = "2026-12-10";
        let offset = shanghai();
        let stamp = offset
            .with_ymd_and_hms(2026, 12, 10, 12, 0, 0)
            .single()
            .unwrap()
            .timestamp();
        for (case, expected) in [
            ("missing", None),
            ("cost", None),
            ("zero", Some(0)),
            ("positive", Some(5)),
            ("cleared", None),
        ] {
            let mut history = History {
                at: stamp,
                ..Default::default()
            };
            if case != "missing" && case != "cost" {
                history.deepseek(&json!([{"model":"m","buckets":[{"time":stamp,"usage":{
                    "PROMPT_CACHE_HIT_TOKEN":0,"PROMPT_CACHE_MISS_TOKEN":if case=="zero"{0}else{5},"RESPONSE_TOKEN":0
                }}]}]),offset,false).unwrap();
            }
            if case == "cost" || case == "zero" {
                history
                    .deepseek(
                        &json!([{"model":"m","buckets":[{"time":stamp,"cost":1}]}]),
                        offset,
                        true,
                    )
                    .unwrap();
            }
            if case == "cleared" {
                clear_range(&mut db, day, day).unwrap();
            }
            save_history(&mut db, &scope, history, true).unwrap();
            let mut days = BTreeMap::new();
            assert_eq!(
                add_cached_tokens(dir.path(), &config, day, day, &mut days, |_| None),
                (0, false)
            );
            assert_eq!(
                days.get("deepseek").and_then(|d| d.get(day)).copied(),
                expected,
                "{case}"
            );
        }
    }

    #[test]
    fn costs_and_tokens_agree_across_account_order_visibility_and_replay() {
        for other_time in [1, 3] {
            check_account_permutations(other_time);
        }
    }

    fn check_account_permutations(other_time: i64) {
        let dir = tempfile::tempdir().unwrap();
        let db = open_billing(dir.path()).unwrap();
        let mut config = crate::settings::Config::default();
        let day = "2024-02-29";
        for (id, login, at, tokens) in [
            ("a", "shared", 3, 5),
            ("b", "shared", other_time, 40),
            ("c", "separate", 2, 7),
        ] {
            let account = Account {
                id: id.into(),
                provider: "deepseek".into(),
                pinned: true,
                fields: BTreeMap::from([("AUTH".into(), login.into())]),
                ..Default::default()
            };
            let scope = Source::resolve(&account, &|| true).unwrap().scope;
            let mut h = History {
                at,
                unit: "CNY".into(),
                ..Default::default()
            };
            h.record(
                day.parse().unwrap(),
                "fixture",
                &Point {
                    tokens,
                    cost: tokens as f64 / 4.,
                    reported_tokens: true,
                    reported_cost: true,
                    ..Default::default()
                },
            );
            write_history(&db, &scope, &h).unwrap();
            config.accounts.push(account);
        }
        // 同一登录的新读数可以比旧读数小，独立登录才相加。覆盖全部排列和显示组合。
        for mask in 0..8 {
            for (i, a) in config.accounts.iter_mut().enumerate() {
                a.pinned = mask & (1 << i) != 0;
            }
            let expected = if mask & 1 != 0 {
                5
            } else if mask & 2 != 0 {
                40
            } else {
                0
            } + if mask & 4 != 0 { 7 } else { 0 };
            for _ in 0..2 {
                for _ in 0..3 {
                    config.accounts.rotate_left(1);
                    let mut days = BTreeMap::new();
                    assert_eq!(
                        add_cached_tokens(dir.path(), &config, day, day, &mut days, |_| None),
                        (0, false)
                    );
                    let (bills, issues) = cached_costs(dir.path(), &config, day, day).unwrap();
                    assert_eq!(issues, 0);
                    assert_eq!(
                        days.values().flat_map(|d| d.values()).sum::<u64>(),
                        expected
                    );
                    assert_eq!(bills.values().map(|b| b.tokens).sum::<u64>(), expected);
                    assert_eq!(
                        bills.values().filter_map(|b| b.amount).sum::<f64>(),
                        expected as f64 / 4.
                    );
                }
                config.accounts.reverse();
            }
        }
    }

    #[test]
    fn cached_costs_only_take_reported_money_and_separate_units() {
        let day = "2026-03-05";
        let snapshot = |at: i64, unit: &str, cost: f64, reported_cost: bool| DailyUsage {
            unit: unit.into(),
            at,
            days: BTreeMap::from([(
                day.into(),
                BTreeMap::from([(
                    "模型".into(),
                    Point {
                        tokens: 10,
                        cost,
                        reported_cost,
                        ..Default::default()
                    },
                )]),
            )]),
            cleared: vec![],
        };
        let mut bills = Bills::new();
        merge_cost_days(
            &mut bills,
            "deepseek",
            vec![
                snapshot(1, "CNY", 2., true),
                snapshot(2, "CNY", 0., true),
                snapshot(1, "USD", 1., true),
            ],
            day,
            day,
        );
        let key = |unit: &str| (day.into(), "deepseek".into(), "模型".into(), unit.into());
        assert_eq!(bills[&key("CNY")].amount, Some(0.));
        assert_eq!(bills[&key("CNY")].tokens, 10);
        assert_eq!(bills[&key("USD")].amount, Some(1.));
        let mut cleared = snapshot(3, "CNY", 90., true);
        cleared.cleared.push((day.into(), day.into()));
        let mut rows = Bills::new();
        merge_cost_days(
            &mut rows,
            "deepseek",
            vec![snapshot(1, "USD", 8., true), cleared],
            day,
            day,
        );
        assert!(rows.is_empty());
        merge_cost_days(
            &mut rows,
            "deepseek",
            vec![snapshot(2, "USD", 0., false)],
            day,
            day,
        );
        assert!(rows[&key("USD")].incomplete);
        assert_eq!(rows[&key("USD")].amount, None);
    }

    #[test]
    fn codex_daily_cache_takes_priority_over_partial_logs() {
        let dir = tempfile::tempdir().unwrap();
        let db = open_billing(dir.path()).unwrap();
        let mut config = crate::settings::Config::default();
        std::fs::write(
            dir.path().join("auth.json"),
            json!({"tokens":{"access_token":"fixture","account_id":"test"}}).to_string(),
        )
        .unwrap();
        let account = Account {
            provider: "codex".into(),
            id: "fixture".into(),
            pinned: true,
            fields: BTreeMap::from([("HOME".into(), dir.path().to_string_lossy().into_owned())]),
            ..Default::default()
        };
        let scope = Source::resolve(&account, &|| true).unwrap().scope;
        config.accounts.push(account);
        let mut snapshot = History::default();
        snapshot.record(
            "2026-01-01".parse().unwrap(),
            "Codex",
            &Point {
                tokens: 200,
                ..Default::default()
            },
        );
        let mut days =
            BTreeMap::from([("codex".into(), BTreeMap::from([("2026-01-02".into(), 50)]))]);
        let read = |days: &mut _| {
            add_cached_tokens(
                dir.path(),
                &config,
                "2026-01-01",
                "2026-12-31",
                days,
                |_| None,
            )
        };
        assert_eq!(read(&mut days), (0, false));
        assert_eq!(days["codex"]["2026-01-02"], 50);
        snapshot.stats.insert("lifetime_tokens".into(), 900);
        for reported in [200, 0, 1, 5000] {
            snapshot
                .days
                .get_mut("2026-01-01")
                .unwrap()
                .get_mut("Codex")
                .unwrap()
                .tokens = reported;
            write_history(&db, &scope, &snapshot).unwrap();
            for local in [0, 30, 10000] {
                days.insert(
                    "codex".into(),
                    BTreeMap::from([("2026-01-01".into(), local), ("2026-01-02".into(), 50)]),
                );
                for _ in 0..2 {
                    assert_eq!(read(&mut days), (0, true));
                    assert_eq!(
                        serde_json::to_value(&days).unwrap(),
                        json!({"codex":{"2026-01-01":reported}})
                    );
                }
            }
        }
    }

    #[test]
    fn overview_deduplicates_shared_logins_and_respects_switches_and_clearing() {
        let dir = tempfile::tempdir().unwrap();
        let mut config = crate::settings::Config::default();
        let read = |config: &crate::settings::Config| {
            let mut days = BTreeMap::new();
            let (issues, _) = add_cached_tokens(
                dir.path(),
                config,
                "2024-01-01",
                "2024-12-31",
                &mut days,
                |_| None,
            );
            (days, issues)
        };
        assert!(read(&config).0.is_empty());
        assert!(!dir.path().join("monitor-v2.db").exists());
        let mut db = open_billing(dir.path()).unwrap();
        // 用隔离的模拟 Cursor 数据库生成缓存键，避免测试接触系统凭据。
        for (id, login, at, total) in [
            ("new", "shared", 20, 30),
            ("old", "shared", 10, 80),
            ("other", "separate", 15, 9),
            ("hidden", "hidden", 15, 200),
        ] {
            let storage = dir.path().join(id);
            std::fs::create_dir(&storage).unwrap();
            let login_db = Connection::open(storage.join("state.vscdb")).unwrap();
            login_db
                .execute("CREATE TABLE ItemTable(key TEXT, value TEXT)", [])
                .unwrap();
            login_db
                .execute(
                    "INSERT INTO ItemTable VALUES('cursorAuth/accessToken',?)",
                    [login],
                )
                .unwrap();
            let account = Account {
                provider: "cursor".into(),
                id: id.into(),
                fields: BTreeMap::from([(
                    "GLOBAL_STORAGE".into(),
                    storage.to_string_lossy().into_owned(),
                )]),
                pinned: id != "hidden",
                ..Default::default()
            };
            let scope = Source::resolve(&account, &|| true).unwrap().scope;
            let mut snapshot = History {
                at,
                ..Default::default()
            };
            for (date, model, tokens) in [
                ("2024-09-01", "one", total),
                ("2024-09-01", "two", 2),
                ("2024-05-01", "cost", 0),
                ("2023-12-31", "older", 1000),
            ] {
                let point = Point {
                    tokens,
                    cost: 99.,
                    ..Default::default()
                };
                snapshot.record(date.parse().unwrap(), model, &point);
            }
            write_history(&db, &scope, &snapshot).unwrap();
            config.accounts.push(account);
        }
        for provider in ["antigravity", "workbuddy", "openai", "qoder"] {
            config.accounts.push(Account {
                provider: provider.into(),
                pinned: true,
                ..Default::default()
            });
        }
        let (days, issues) = read(&config);
        assert_eq!(issues, 0);
        assert_eq!(
            serde_json::to_value(days).unwrap(),
            json!({"cursor":{"2024-09-01":43}})
        );
        let other = Connection::open(dir.path().join("other/state.vscdb")).unwrap();
        other
            .execute("UPDATE ItemTable SET value='switched'", [])
            .unwrap();
        assert_eq!(read(&config).0["cursor"]["2024-09-01"], 32);
        let live = || {
            let mut totals = BTreeMap::new();
            add_cached_tokens(
                dir.path(),
                &config,
                "2024-01-01",
                "2024-09-01",
                &mut totals,
                |a| (a.id == "new").then_some((21, 52)),
            );
            totals
        };
        assert_eq!(live()["cursor"]["2024-09-01"], 52);
        clear_range(&mut db, "2024-09-01", "2024-09-01").unwrap();
        assert!(read(&config).0.is_empty());
        assert!(live().is_empty());
    }

    #[test]
    fn backfill_covers_calendar_then_only_requests_open_or_incomplete_months() {
        let today = NaiveDate::from_ymd_opt(2026, 12, 15).unwrap();
        let months: Vec<_> = pending_months(today, None).collect();
        assert_eq!(months.len(), 13);
        assert_eq!(months[0].to_string(), "2026-12-01");
        assert_eq!(months[12].to_string(), "2025-12-01");
        let mut h = History::default();
        h.completed_months.extend(&months[1..]);
        assert_eq!(
            pending_months(today, Some(&h)).collect::<Vec<_>>(),
            months[..1]
        );
        h.completed_months.remove(&months[5]);
        assert_eq!(
            pending_months(today, Some(&h)).collect::<Vec<_>>(),
            [months[0], months[5]]
        );
    }

    #[test]
    fn clearing_billing_includes_codex_days_and_quota_runs_atomically() {
        let dir = tempfile::tempdir().unwrap();
        let mut db = open_billing(dir.path()).unwrap();
        crate::history::init(&db).unwrap();
        db.execute_batch(
            "INSERT INTO codex_days VALUES('source','s','2024-02-29',90,1);
            INSERT INTO quota_runs VALUES('a','5h','2024-02-29',1,2,60,100,300,'%',60,0);
            INSERT INTO quota_runs VALUES('b','7d','2024-03-01',3,4,30,200,10080,'%',60,0);
            INSERT INTO billing VALUES('invalid','bad')",
        )
        .unwrap();
        let count = |db: &Connection, table: &str| {
            db.query_row(&format!("SELECT COUNT(*) FROM {table}"), [], |row| {
                row.get::<_, usize>(0)
            })
            .unwrap()
        };
        assert!(clear_range(&mut db, "2024-02-29", "2024-02-29").is_err());
        assert_eq!(count(&db, "codex_days"), 1);
        assert_eq!(count(&db, "quota_runs"), 2);
        assert_eq!(count(&db, "history_exclusions"), 0);
        db.execute("DELETE FROM billing", []).unwrap();
        clear_range(&mut db, "2024-02-29", "2024-02-29").unwrap();
        assert_eq!(count(&db, "codex_days"), 0);
        assert_eq!(count(&db, "quota_runs"), 1);
        assert_eq!(count(&db, "history_exclusions"), 1);
    }

    #[test]
    fn cleared_dates_stay_deleted_across_refresh_and_restart() {
        let dir = tempfile::tempdir().unwrap();
        let mut db = open_billing(dir.path()).unwrap();
        let snapshot = |dates: &[&str], tokens| {
            let mut h = History::default();
            for date in dates {
                h.record(
                    date.parse().unwrap(),
                    "m",
                    &Point {
                        tokens,
                        ..Default::default()
                    },
                );
                h.minutes
                    .entry(date.to_string())
                    .or_default()
                    .insert(42, Point::default());
                h.activity.insert(date.to_string(), vec![]);
            }
            h
        };
        let dates = ["2023-12-30", "2023-12-31", "2024-01-01", "2024-01-02"];
        for scope in ["one", "two"] {
            save_history(&mut db, scope, snapshot(&dates, 11), false).unwrap();
        }
        let updated = save_history(&mut db, "one", snapshot(&dates[1..], 15), false).unwrap();
        assert_eq!(updated.days[dates[0]]["m"].tokens, 11);
        assert_eq!(updated.days[dates[3]]["m"].tokens, 15);
        for (lo, hi) in [
            (dates[3], dates[1]),
            ("2023-02-29", dates[3]),
            ("", ""),
            ("9999-01-01", "9999-01-01"),
        ] {
            assert_eq!(clear_range(&mut db, lo, hi), Err("INVALID_DATE"));
        }
        clear_range(&mut db, dates[1], dates[2]).unwrap();
        drop(db);
        let mut db = open_billing(dir.path()).unwrap();
        save_history(&mut db, "one", snapshot(&dates[1..], 16), false).unwrap();
        for (scope, tokens) in [("one", 16), ("two", 11)] {
            let h = cached_history(&db, scope).unwrap().unwrap();
            assert_eq!(h.days[dates[3]]["m"].tokens, tokens);
            assert_eq!(h.days.len(), 2);
            for date in dates {
                let keep = date == dates[0] || date == dates[3];
                assert_eq!(h.days.contains_key(date), keep);
                assert_eq!(h.minutes.contains_key(date), keep);
                assert_eq!(h.activity.contains_key(date), keep);
            }
        }
        clear_range(&mut db, dates[0], dates[0]).unwrap();
        assert_eq!(cached_history(&db, "two").unwrap().unwrap().days.len(), 1);
    }

    #[test]
    fn daily_estimates_use_only_positive_same_day_deltas() {
        let day = NaiveDate::from_ymd_opt(2026, 12, 14).unwrap();
        let snapshot = |minute, read| {
            let mut h = History {
                at: day
                    .and_hms_opt(12, minute, 0)
                    .unwrap()
                    .and_local_timezone(Local)
                    .single()
                    .unwrap()
                    .timestamp(),
                ..Default::default()
            };
            h.record(
                day,
                "model",
                &Point {
                    tokens: read + 300,
                    read,
                    output: 100,
                    ..Default::default()
                },
            );
            h
        };
        let mut before = snapshot(0, 500);
        let mut next = snapshot(3, 505);
        next.estimate_minutes(&mut before);
        let samples = &next.minutes["2026-12-14"];
        assert_eq!((samples[&721].tokens, samples[&723].tokens), (2, 1));
        let mut corrected = snapshot(6, 450);
        corrected.estimate_minutes(&mut next);
        assert_eq!(
            corrected.minutes["2026-12-14"]
                .values()
                .map(|p| p.tokens)
                .sum::<u64>(),
            5
        );
        let mut tomorrow = snapshot(8, 900);
        tomorrow.at += 86400;
        tomorrow.estimate_minutes(&mut corrected);
        assert_eq!(tomorrow.minutes["2026-12-14"].len(), 3)
    }
    #[test]
    fn nayuto_duplicate_and_local_dates() {
        let mut h = History::default();
        let mut seen = HashSet::new();
        let row = json!({"created_at":"2026-11-30T17:00:00Z","model":"m","id":1,"input_tokens":4,"output_tokens":1,"cache_read_tokens":3,"actual_cost":0.02,"duration_ms":500});
        for _ in 0..2 {
            h.nayuto(&row, &mut seen, NaiveDate::MIN).unwrap();
        }
        let point = &h.days["2026-12-01"]["m"];
        assert_eq!((point.tokens, point.calls, point.read), (8, 1, 3));
        assert_eq!(h.minutes["2026-12-01"][&60].duration, 500);
        assert_eq!(h.activity["2026-12-01"].len(), 1);
        let mut incomplete = row.clone();
        incomplete["id"] = json!(2);
        incomplete["status"] = json!("cancelled");
        incomplete["duration_ms"] = json!(4000);
        h.nayuto(&incomplete, &mut seen, NaiveDate::MIN).unwrap();
        assert_eq!(h.activity["2026-12-01"][1].duration, None);
        assert_eq!(h.minutes["2026-12-01"][&60].calls, 2);
        for p in [&h.minutes["2026-12-01"][&60], &h.days["2026-12-01"]["m"]] {
            assert_eq!(
                (p.tokens, p.output, p.timed_output, p.duration),
                (16, 2, 1, 500)
            );
        }
    }
    #[test]
    fn workbuddy_month_only_returns_current_credit_totals() {
        let mut h = History {
            unit: "credits".into(),
            at: shanghai()
                .with_ymd_and_hms(2026, 12, 1, 0, 5, 0)
                .unwrap()
                .timestamp(),
            ..Default::default()
        };
        let mut seen = HashSet::new();
        let day = NaiveDate::from_ymd_opt(2026, 12, 1).unwrap();
        assert_eq!(h.workbuddy_month(day), Ok((None, false)));
        h.workbuddy(&json!({"requestId":"free","appType":"workbuddy","model":"free","credit":0,"requestTime":"2026-12-01 00:00:00"}),&mut seen).unwrap();
        assert_eq!(h.workbuddy_month(day), Ok((Some(0.), false)));
        for (id, time) in [("a", "2026-11-30T15:59:00Z"), ("b", "2026-11-30T16:01:00Z")] {
            h.workbuddy(&json!({"requestId":id,"appType":"workbuddy","model":"m","credit":2.5,"requestTime":time}),&mut seen).unwrap();
        }
        assert_eq!(h.workbuddy_month(day), Ok((Some(2.5), false)));
        assert_eq!(
            h.workbuddy_month(day.succ_opt().unwrap()),
            Ok((Some(2.5), true))
        );
        assert!(h.workbuddy_month(day + Months::new(1)).is_err());
        h.cleared.push((day.to_string(), day.to_string()));
        assert!(h.workbuddy_month(day).is_err());
    }
    #[test]
    fn workbuddy_excludes_other_products_and_repeats() {
        let mut h = History::default();
        let mut seen = HashSet::new();
        for app in ["other", "codebuddy", "codebuddy"] {
            h.workbuddy(&json!({"requestId":app,"appType":app,"model":"m","credit":"2.5","requestTime":"2026-12-01 09:11:00"}),&mut seen).unwrap()
        }
        assert_eq!(h.days["2026-12-01"]["m"].cost, 2.5);
    }
    #[test]
    fn workbuddy_replay_is_independent_of_other_products() {
        for position in 0..=4 {
            let mut h = History::default();
            let mut seen = HashSet::new();
            for i in 0..5 {
                let app = if i == position { "other" } else { "codebuddy" };
                h.workbuddy(&json!({"requestId":"same","appType":app,"model":"m","credit":2.5,"requestTime":"2026-12-01 09:11:00"}),&mut seen).unwrap();
            }
            assert_eq!(
                h.days.get("2026-12-01").map(|d| d["m"].cost),
                Some(2.5),
                "position={position}"
            );
            assert_eq!(seen.len(), 2);
        }
    }
    #[test]
    fn splitting_usage_conserves_all_components() {
        let day = NaiveDate::from_ymd_opt(2026, 12, 14).unwrap();
        let at = day
            .and_hms_opt(10, 0, 0)
            .unwrap()
            .and_local_timezone(Local)
            .single()
            .unwrap()
            .timestamp();
        for span in 0..=60 {
            for n in [1, 2, 59, 60, 61, 10001] {
                let mut old = History {
                    at,
                    ..Default::default()
                };
                let mut h = History {
                    at: at + span * 60,
                    ..Default::default()
                };
                h.record(
                    day,
                    "m",
                    &Point {
                        tokens: 6 * n,
                        read: n,
                        output: 2 * n,
                        cost: 2.5,
                        ..Default::default()
                    },
                );
                h.estimate_minutes(&mut old);
                let mut sum = Point::default();
                let rows = &h.minutes["2026-12-14"];
                assert_eq!(rows.len(), span.max(1) as usize);
                for r in rows.values() {
                    assert!(r.read + r.output <= r.tokens);
                    sum.add(r);
                }
                assert_eq!((sum.tokens, sum.read, sum.output), (6 * n, n, 2 * n));
                assert!((sum.cost - 2.5).abs() < 1e-10);
            }
        }
    }
    #[test]
    fn old_cost_not_doubled() {
        let tmp = tempfile::tempdir().unwrap();
        let db = Connection::open(tmp.path().join("usage.db")).unwrap();
        db.execute_batch("CREATE TABLE daily_usage(usage_date,model,provider,token_type,token_amount,cost_cny);
            INSERT INTO daily_usage VALUES ('2026-12-01','m','deepseek','RESPONSE_TOKEN',100,'1.2'),('2026-12-01','m','deepseek','cost_cny',0,'1.2');").unwrap();
        db.execute_batch("INSERT INTO daily_usage VALUES ('2026-12-01','m','deepseek:second','cost_cny',0,'9.7');").unwrap();
        let h = legacy(tmp.path(), "deepseek", 0).unwrap();
        assert_eq!(h.archives, 2);
        assert_eq!(
            legacy(tmp.path(), "deepseek", 1).unwrap().days["2026-12-01"]["m"].cost,
            9.7
        );
        assert_eq!(h.days["2026-12-01"]["m"].cost, 1.2);
    }
}
