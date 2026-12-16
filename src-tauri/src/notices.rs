//! 公开重置消息与个人账户分开，峰谷时段固定使用北京时间。
use crate::{
    providers::{text, timestamp},
    settings::Shared,
};
use chrono::{DateTime, Datelike, FixedOffset, Local, NaiveDate, NaiveTime, Utc};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::{
    io::Read,
    sync::Mutex,
    thread,
    time::{Duration, Instant},
};
use tauri::{AppHandle, Emitter, Manager, State};
use tauri_plugin_notification::NotificationExt;

// 合并原来手填和新加入的连续区间。直接处理边界，不按天展开跨年范围。
#[tauri::command]
pub fn merge_holidays(current: String, addition: Option<String>) -> Result<String, String> {
    let mut pricing = Pricing::default();
    let extra = addition.unwrap_or_else(|| pricing.holidays.clone());
    pricing.holidays = format!("{current},{extra}");
    let mut dates = pricing.ranges().ok_or("请检查空闲日期格式及起止顺序")?;
    dates.sort_unstable();
    let mut merged: Vec<(NaiveDate, NaiveDate)> = Vec::new();
    for (start, end) in dates {
        if let Some(last) = merged.last_mut() {
            if (start - last.1).num_days() <= 1 {
                last.1 = last.1.max(end);
                continue;
            }
        }
        merged.push((start, end))
    }
    Ok(merged
        .into_iter()
        .map(|(a, b)| {
            if a == b {
                a.to_string()
            } else {
                format!("{a}..{b}")
            }
        })
        .collect::<Vec<_>>()
        .join(","))
}
#[cfg(test)]
#[test]
fn merges_dates_without_replacing_custom_ranges() {
    assert_eq!(
        merge_holidays(
            "2026-12-05,2026-12-02".into(),
            Some("2026-12-01..2026-12-03,2026-12-04".into())
        )
        .unwrap(),
        "2026-12-01..2026-12-05"
    );
    assert!(merge_holidays("2026-12-31".into(), None)
        .unwrap()
        .ends_with("2026-12-31"));
    assert!(merge_holidays("".into(), Some("2026-03-05..2026-02-05".into())).is_err());
}

#[derive(Serialize, Deserialize, Clone)]
#[serde(default)]
pub struct Pricing {
    pub enabled: bool,
    pub periods: [[String; 2]; 2],
    pub weekdays: Vec<u32>,
    pub holidays: String,
}
impl Default for Pricing {
    fn default() -> Self {
        Self{enabled:false,periods:[["09:00".into(),"12:00".into()],["14:00".into(),"18:00".into()]],
          weekdays:vec![0,1,2,3,4],
          holidays:"2026-01-01..2026-01-03,2026-02-15..2026-02-23,2026-04-04..2026-04-06,2026-05-01..2026-05-05,2026-06-19..2026-06-21,2026-09-25..2026-09-27,2026-10-01..2026-10-07".into()}
    }
}
impl Pricing {
    pub fn migrate(&mut self, old: &Value) {
        self.enabled = old["DEEPSEEK_PEAK_PRICING_ENABLED"] == true;
        if let Some(s) = old["DEEPSEEK_OFFPEAK_DATES"].as_str() {
            self.holidays = s.into();
        }
        if let Some(list) = old["DEEPSEEK_PEAK_WEEKDAYS"].as_array() {
            self.weekdays = list
                .iter()
                .filter_map(|n| n.as_u64().and_then(|v| v.try_into().ok()))
                .collect();
        }
        for (i, period) in self.periods.iter_mut().enumerate() {
            for (t, key) in period.iter_mut().zip(["START", "END"]) {
                if let Some(s) = old[format!("DEEPSEEK_PEAK_PERIOD_{}_{key}", i + 1)].as_str() {
                    *t = s.into()
                }
            }
        }
        if !self.valid() {
            *self = Self::default()
        }
    }
    fn ranges(&self) -> Option<Vec<(NaiveDate, NaiveDate)>> {
        let mut ranges = Vec::new();
        for entry in self
            .holidays
            .split([',', '，', ';', '；', '\n'])
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            let normalized = entry.replace(['~', '～', '至'], "..");
            let (a, b) = normalized
                .split_once("..")
                .unwrap_or((&normalized, &normalized));
            let start = a.trim().parse::<NaiveDate>().ok()?;
            let end = b.trim().parse::<NaiveDate>().ok()?;
            if start > end {
                return None;
            }
            ranges.push((start, end));
        }
        Some(ranges)
    }
    fn holiday(&self, day: NaiveDate) -> Option<bool> {
        Some(
            self.ranges()?
                .iter()
                .any(|(start, end)| start <= &day && &day <= end),
        )
    }
    pub fn valid(&self) -> bool {
        let [[a, b], [c, d]] = &self.periods;
        a < b
            && b <= c
            && c < d
            && [a, b, c, d]
                .iter()
                .all(|s| s.len() == 5 && NaiveTime::parse_from_str(s, "%H:%M").is_ok())
            && self.weekdays.iter().all(|n| *n <= 6)
            && !self.weekdays.is_empty()
            && self.holidays.len() <= 8192
            && self.holiday(Utc::now().date_naive()).is_some()
    }
    pub fn peak(&self, now: DateTime<Utc>) -> bool {
        let stamp = now.with_timezone(&FixedOffset::east_opt(28800).unwrap());
        let time = stamp.format("%H:%M").to_string();
        self.enabled
            && self
                .weekdays
                .contains(&stamp.weekday().num_days_from_monday())
            && self.holiday(stamp.date_naive()) == Some(false)
            && self
                .periods
                .iter()
                .any(|[start, end]| *start <= time && time < *end)
    }
}
#[derive(Clone, Serialize, Default, PartialEq)]
pub struct Notices {
    peak: Option<bool>,
    announced: Option<i64>,
    reference: Option<i64>,
    estimate: Option<(i64, i64)>,
    expires: Option<i64>,
}
fn news(v: &Value, now: i64) -> Option<Notices> {
    let data = v["data"].as_object()?;
    let mut out = Notices::default();
    if v["stale"] != false {
        return None;
    }
    let until = timestamp(&v["fresh_until"]).filter(|n| *n > now)?;
    out.expires = Some(until);
    out.announced = data
        .get("latest_reset")
        .and_then(|r| timestamp(&r["announced_at"]))
        .filter(|n| *n <= now);
    let assessment = &v["time_assessment"];
    let scheduled = data
        .get("scheduled_reset")
        .filter(|v| v.as_object().is_some_and(|m| !m.is_empty()));
    if let Some(event) = scheduled.filter(|_| {
        assessment["timeline_relation"]["retires_current_schedule"] != true
            && !matches!(
                text(&assessment["state"]),
                "newer_record" | "time_passed" | "window_passed" | "stale"
            )
    }) {
        out.reference = timestamp(&event["scheduled_for"]);
        if out.reference.is_some_and(|n| n <= now) {
            out.reference = None;
            return Some(out);
        }
        if assessment["mode"] == "estimated" && assessment["stale"] != true {
            out.estimate = timestamp(&assessment["window_start"])
                .zip(timestamp(&assessment["window_end"]))
                .filter(|(a, b)| a < b && *b > now);
        }
    }
    Some(out)
}
fn fetch() -> Option<Notices> {
    let client = crate::proxy::Setting::resolve()
        .apply(
            reqwest::blocking::Client::builder()
                .https_only(true)
                .redirect(reqwest::redirect::Policy::none())
                .timeout(Duration::from_secs(12)),
        )
        .build()
        .ok()?;
    let res = client
        .get("https://tibo.cc/api/v1/status")
        .send()
        .ok()?
        .error_for_status()
        .ok()?;
    let v = serde_json::from_reader(res.take(1024 * 1024)).ok()?;
    news(&v, Utc::now().timestamp())
}
#[tauri::command]
pub fn notices(state: State<Mutex<Notices>>) -> Notices {
    state.lock().unwrap().clone()
}
pub fn start(app: AppHandle) {
    thread::spawn(move || {
        let store = app.state::<Shared>();
        let shared = app.state::<Mutex<Notices>>();
        let mut next = Instant::now();
        let path = store.dir.join("reset-notices-v2.json");
        let mut previous: Option<(Option<i64>, Option<i64>)> = std::fs::read(&path)
            .ok()
            .and_then(|raw| serde_json::from_slice(&raw).ok());
        loop {
            let config = store.snapshot();
            let mut state = shared.lock().unwrap().clone();
            let enabled = config.prefs.reset_news
                && config
                    .accounts
                    .iter()
                    .any(|a| a.provider == "codex" && config.enabled(a));
            if !enabled
                || state
                    .expires
                    .is_some_and(|end| end <= Utc::now().timestamp())
            {
                state = Notices::default();
            }
            if enabled && Instant::now() >= next {
                next = Instant::now() + Duration::from_secs(300);
                if let Some(fresh) = fetch() {
                    let p = store.snapshot().prefs;
                    if !p.reset_news {
                        continue;
                    }
                    let reference = fresh.reference.or(fresh.estimate.map(|(a, _)| a));
                    let item = (fresh.announced, reference);
                    // 首次只记录历史基线。后续公开记录和新预告各提醒一次，不改变个人重置时间。
                    let notice = if reference.is_some()
                        && previous.is_none_or(|(_, before)| before != reference)
                    {
                        Some("Codex 有新的公开重置预告")
                    } else if fresh.announced.is_some()
                        && previous.is_some_and(|(before, _)| before != fresh.announced)
                    {
                        Some("Codex 有新的公开重置记录")
                    } else {
                        None
                    };
                    if let Some(body) = notice.filter(|_| {
                        !crate::monitor::silent(&p, &Local::now().format("%H:%M").to_string())
                    }) {
                        let _ = app
                            .notification()
                            .builder()
                            .title("TokenMeter")
                            .body(body)
                            .show();
                    }
                    if previous != Some(item) {
                        let _ = std::fs::write(&path, serde_json::to_vec(&item).unwrap());
                        previous = Some(item);
                    }
                    state = fresh;
                }
            }
            let pricing = &config.prefs.pricing;
            state.peak = pricing.enabled.then(|| pricing.peak(Utc::now()));
            let mut old = shared.lock().unwrap();
            if *old != state {
                *old = state.clone();
                for label in ["main", "floating", "ring-details"] {
                    let _ = app.emit_to(label, "notices", &state);
                }
            }
            drop(old);
            thread::sleep(Duration::from_secs(2));
        }
    });
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn peak_uses_beijing_and_excludes_holidays() {
        let mut p = Pricing {
            enabled: true,
            ..Default::default()
        };
        let peak = "2026-12-14T01:00:00Z".parse().unwrap();
        assert!(p.peak(peak));
        assert!(!p.peak("2026-12-14T04:00:00Z".parse().unwrap()));
        p.holidays = "2026-12-12..2026-12-14".into();
        assert!(!p.peak(peak));
        p.periods[1][0] = "10:00".into();
        assert!(!p.valid());
    }
    #[test]
    fn stale_or_retired_never_suggests_future_reset() {
        let mut v = serde_json::json!({"data":{"scheduled_reset":{"scheduled_for":"2026-12-14T01:00:00Z"}},"stale":false,"fresh_until":"2026-12-15T00:00:00Z"});
        assert!(news(&v, 10).unwrap().reference.is_some());
        v["time_assessment"] = serde_json::json!({"state":"newer_record"});
        assert!(news(&v, 10).unwrap().reference.is_none());
        v["stale"] = Value::Bool(true);
        assert!(news(&v, 10).is_none());
    }
}
