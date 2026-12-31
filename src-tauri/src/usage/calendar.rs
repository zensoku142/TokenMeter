//! 单次查询中的本地时间转换。Windows 上 chrono 按 UTC 年查询系统时区规则。
use chrono::{DateTime, Datelike, FixedOffset, Local, NaiveDate};
use std::rc::Rc;
#[cfg(windows)]
use windows_sys::Win32::System::Time::{GetTimeZoneInformationForYear, TIME_ZONE_INFORMATION};

#[derive(Default)]
pub(in crate::usage) struct Calendar {
    year: Option<i32>,
    fixed: Option<FixedOffset>,
    date: Option<NaiveDate>,
    day: Rc<str>,
}

#[cfg(windows)]
fn no_transitions(year: i32) -> bool {
    if !(1601..=30827).contains(&year) {
        return false;
    }
    let mut rules = TIME_ZONE_INFORMATION::default();
    // 空时区指针使用本机设置。仅当两条转换规则都为空时，才可复用该年的偏移。
    let ok = unsafe { GetTimeZoneInformationForYear(year as u16, std::ptr::null(), &mut rules) };
    ok != 0
        && [rules.StandardDate, rules.DaylightDate]
            .iter()
            .all(|t| t.wMonth == 0 && t.wYear == 0)
}

#[cfg(unix)]
fn no_transitions(_: i32) -> bool {
    // Mac 直接按事件时间使用 chrono 的本地规则。
    false
}

impl Calendar {
    pub(in crate::usage) fn at(&mut self, millis: i64) -> Option<(DateTime<Local>, Rc<str>)> {
        let utc = DateTime::from_timestamp_millis(millis)?;
        let year = utc.year();
        if self.year != Some(year) {
            self.year = Some(year);
            self.fixed = no_transitions(year).then(|| *utc.with_timezone(&Local).offset());
        }
        // 有夏令时、超出系统年份范围或查询失败时，保留逐笔转换，不能沿用今天的偏移。
        let local = match self.fixed {
            Some(offset) => DateTime::from_naive_utc_and_offset(utc.naive_utc(), offset),
            None => utc.with_timezone(&Local),
        };
        let date = local.date_naive();
        if self.date != Some(date) {
            self.date = Some(date);
            self.day = date.to_string().into();
        }
        Some((local, self.day.clone()))
    }

    // 最后活动时间属于整个会话，不能把另一天的时间放到本日模型上。
    pub(super) fn activity_at(&mut self, group: &super::collector::Group) -> i64 {
        self.at(group.last_active_ms)
            .filter(|(_, day)| day.as_ref() == group.day)
            .map_or(0, |_| group.last_active_ms)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::Utc;

    #[test]
    fn cached_calendar_matches_chrono_for_each_hour_across_years_and_in_reverse() {
        let mut calendar = Calendar::default();
        for year in [2024, 2025, 2023, 1970, 2000, 2024] {
            let jan = NaiveDate::from_ymd_opt(year, 1, 1)
                .unwrap()
                .and_hms_opt(0, 0, 0)
                .unwrap()
                .and_utc()
                .timestamp_millis();
            for hour in -24..=366 * 24 {
                let t = jan + hour * 3_600_000 - i64::from(hour % 2 == 0);
                let expected = DateTime::<Utc>::from_timestamp_millis(t)
                    .unwrap()
                    .with_timezone(&Local);
                let (actual, day) = calendar.at(t).unwrap();
                assert_eq!(actual.naive_local(), expected.naive_local());
                assert_eq!(actual.offset(), expected.offset());
                assert_eq!(&*day, expected.date_naive().to_string());
            }
        }
        assert!(calendar.at(i64::MAX).is_none());
        assert!(calendar.at(i64::MIN).is_none());
    }
}
