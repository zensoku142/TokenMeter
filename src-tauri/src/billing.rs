//! 平台用量单独采集。慢接口、分页中断或缺失数据不能把已刷新的余额替换成零。
use super::*;
use crate::{settings::Shared, usage::report::ActivityRow};
use chrono::{Datelike, FixedOffset, Local, Months, NaiveDate, NaiveDateTime, TimeZone, Timelike};
use rusqlite::{params, Connection, OpenFlags};
use std::{collections::HashSet, time::Instant};
use tauri::State;

#[derive(Default, Serialize, Deserialize, Clone, Debug)]
struct Point {
    tokens: u64,
    read: u64,
    output: u64,
    cost: f64,
    calls: u64,
    timed_output: u64,
    duration: u64,
}

impl Point {
    fn add(&mut self, other: &Self) {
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
}

impl History {
    // DeepSeek 和 MiMo 只返回按日累计值。仅在同一账号、同一自然日内按两次快照的增量估算。
    fn estimate_minutes(&mut self, previous: &mut Self, days: u32) {
        let Some(now) = Local.timestamp_opt(self.at, 0).single() else {
            return;
        };
        let Some(before) = Local.timestamp_opt(previous.at, 0).single() else {
            return;
        };
        let cutoff =
            (now.date_naive() - chrono::Duration::days(days.max(1) as i64 - 1)).to_string();
        self.minutes = std::mem::take(&mut previous.minutes);
        self.minutes.retain(|date, _| date >= &cutoff);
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
                } else {
                    let usage = &b["usage"];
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
    fn nayuto(&mut self, v: &Value, seen: &mut HashSet<String>) -> Result<NaiveDate> {
        let at = DateTime::parse_from_rfc3339(text(&v["created_at"]))
            .map_err(|_| INVALID)?
            .with_timezone(&shanghai());
        let day = at.date_naive();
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
        let row = Point {
            tokens,
            read,
            output,
            cost,
            calls: 1,
            duration,
            timed_output: if duration > 0 { output } else { 0 },
        };
        self.record(day, text(&v["model"]), &row);
        // 未完成请求仍计入实际账单，但不参与速度估算。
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
                duration: (duration > 0 && (v["status"].is_null() || v["status"] == "completed"))
                    .then_some(duration as i64),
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

impl Source {
    fn history(&self) -> Result<History> {
        let client = self.client()?;
        let f = |key| value(&self.fields, key);
        let today = Local::now().date_naive();
        let start = today - chrono::Duration::days(30);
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
                let data = request(q)?;
                if !text(&data["metadata"]["stats_error"]).is_empty() {
                    return Err("NO_DATA");
                }
                // 套餐有效期与活动数据一同低频查询，辅助接口失败不影响主额度或日用量。
                if !f("ACCOUNT").is_empty() {
                    let subscription = request(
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
                let data=request(client.post("https://api2.cursor.sh/aiserver.v1.DashboardService/GetDailySpendByCategory")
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
                let mut month = start.with_day(1).unwrap();
                while month <= today {
                    let next = month + Months::new(1);
                    if self.provider == "mimo" {
                        let body = json!({"year":month.year(),"month":month.month()});
                        let rows = platform(self.mimo(&client, "usage/detail/list", Some(body)))?;
                        for row in rows.as_array().ok_or(INVALID)? {
                            let n = |key: &str| number(&row[key]).unwrap_or_default() as u64;
                            let read = n("inputHitToken");
                            let output = n("outputToken");
                            let point = Point {
                                read,
                                output,
                                tokens: read + output + n("inputMissToken"),
                                cost: number(&row["consumedAmount"]).ok_or(INVALID)?,
                                ..Default::default()
                            };
                            history.record(date(&row["date"])?, text(&row["model"]), &point);
                        }
                    } else {
                        // DeepSeek 的月边界采用固定 15 分钟粒度的本地时差。
                        let tz = (Local::now().offset().local_minus_utc() / 900 * 900)
                            .clamp(-43200, 50400);
                        let offset = FixedOffset::east_opt(tz).unwrap();
                        let unix = |day: NaiveDate| {
                            day.and_hms_opt(0, 0, 0)
                                .unwrap()
                                .and_local_timezone(offset)
                                .unwrap()
                                .timestamp()
                        };
                        for endpoint in ["amount", "cost"] {
                            let mut q=client.get(format!("https://platform.deepseek.com/api/v0/usage/by_api_key/{endpoint}"))
                                .header("x-client-platform","web").header("Referer","https://platform.deepseek.com/usage")
                                .query(&[("start",unix(month)),("end",unix(next)),("tz",tz as i64)]);
                            if !f("AUTH").is_empty() {
                                q = q.header("Authorization", bearer(f("AUTH")))
                            }
                            if !f("COOKIE").is_empty() {
                                q = q.header("Cookie", f("COOKIE"))
                            }
                            let payload = platform(q)?;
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
                    month = next;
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
                        let data=platform(client.post("https://www.workbuddy.cn/billing/meter/get-user-request-usage")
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
                            client
                                .get("https://nayutoai.xyz/portal/user/usage")
                                .header("Authorization", bearer(f("AUTH")))
                                .query(&[("page", page), ("page_size", 50)]),
                        )?;
                        let rows = data["items"].as_array().ok_or(INVALID)?;
                        for row in rows {
                            if history.nayuto(row, &mut seen)? < start {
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

#[tauri::command]
pub async fn billing_history(
    store: State<'_, Shared>,
    id: String,
    archive: bool,
    slot: Option<usize>,
    force: bool,
) -> Result<History> {
    let config = store.snapshot();
    let dir = store.dir.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let account = config
            .accounts
            .iter()
            .find(|a| a.id == id && config.enabled(a))
            .ok_or(MISSING)?;
        if account.fields.contains_key("CC_SWITCH_ACCOUNT_ID") {
            return Err("NO_DATA");
        }
        if archive {
            if account.profile {
                return Err("NO_DATA");
            }
            return legacy(&dir, &account.provider, slot.unwrap_or(0));
        }
        if !matches!(
            account.provider.as_str(),
            "deepseek" | "mimo" | "nayuto" | "workbuddy" | "cursor" | "codex"
        ) {
            return Err("NO_DATA");
        }
        let source = Source::resolve(account)?;
        let db = Connection::open(dir.join("monitor-v2.db")).map_err(|_| "CACHE_ERROR")?;
        db.execute_batch("CREATE TABLE IF NOT EXISTS billing(scope TEXT PRIMARY KEY,payload TEXT)")
            .map_err(|_| "CACHE_ERROR")?;
        let cached = db
            .query_row(
                "SELECT payload FROM billing WHERE scope=?",
                [&source.scope],
                |r| r.get::<_, String>(0),
            )
            .ok()
            .and_then(|s| serde_json::from_str::<History>(&s).ok());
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
        match source.history() {
            Ok(mut history) => {
                if matches!(account.provider.as_str(), "deepseek" | "mimo") {
                    if let Some(mut previous) = cached {
                        history.estimate_minutes(&mut previous, config.prefs.minute_days)
                    }
                }
                let payload = serde_json::to_string(&history).map_err(|_| INVALID)?;
                db.execute(
                    "INSERT OR REPLACE INTO billing VALUES(?,?)",
                    params![source.scope, payload],
                )
                .map_err(|_| "CACHE_ERROR")?;
                Ok(history)
            }
            Err(e) => {
                let mut previous = cached.ok_or(e)?;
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
        next.estimate_minutes(&mut before, 3);
        let samples = &next.minutes["2026-12-14"];
        assert_eq!((samples[&721].tokens, samples[&723].tokens), (2, 1));
        let mut corrected = snapshot(6, 450);
        corrected.estimate_minutes(&mut next, 3);
        assert_eq!(
            corrected.minutes["2026-12-14"]
                .values()
                .map(|p| p.tokens)
                .sum::<u64>(),
            5
        );
        let mut tomorrow = snapshot(8, 900);
        tomorrow.at += 86400;
        tomorrow.estimate_minutes(&mut corrected, 1);
        assert!(tomorrow.minutes.is_empty())
    }
    #[test]
    fn nayuto_duplicate_and_local_dates() {
        let mut h = History::default();
        let mut seen = HashSet::new();
        let row = json!({"created_at":"2026-11-30T17:00:00Z","model":"m","id":1,"input_tokens":4,"output_tokens":1,"cache_read_tokens":3,"actual_cost":0.02,"duration_ms":500});
        for _ in 0..2 {
            h.nayuto(&row, &mut seen).unwrap();
        }
        let point = &h.days["2026-12-01"]["m"];
        assert_eq!((point.tokens, point.calls, point.read), (8, 1, 3));
        assert_eq!(h.minutes["2026-12-01"][&60].duration, 500);
        assert_eq!(h.activity["2026-12-01"].len(), 1);
        let mut incomplete = row.clone();
        incomplete["id"] = json!(2);
        incomplete["status"] = json!("cancelled");
        incomplete["duration_ms"] = json!(4000);
        h.nayuto(&incomplete, &mut seen).unwrap();
        assert_eq!(h.activity["2026-12-01"][1].duration, None);
        assert_eq!(h.minutes["2026-12-01"][&60].calls, 2);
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
                h.estimate_minutes(&mut old, 1);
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
