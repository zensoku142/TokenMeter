//! 只保留本地 14 个自然日内的实测区间；窗口和账户都是不可展示的内部键。
use crate::{monitor::SharedMonitor, providers::Reading, settings::Shared};
use chrono::{DateTime, Local, NaiveDate};
use rusqlite::{params, Connection, Result, TransactionBehavior};
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::collections::BTreeMap;
use tauri::State;

#[derive(Debug, Serialize)]
pub struct Run {
    first: i64,
    last: i64,
    day: String,
    remaining: f64,
    reset: Option<i64>,
    minutes: u64,
    unit: String,
    cadence: u64,
    interrupted: bool,
}

fn window_key(title: &str) -> String {
    format!("{:x}", Sha256::digest(title.as_bytes()))
}

fn cutoff(today: NaiveDate) -> String {
    (today - chrono::Duration::days(13)).to_string()
}

fn samples(reading: &Reading, day: &str, cadence: u64) -> BTreeMap<String, Run> {
    let point = |remaining, reset, minutes, unit: &str| Run {
        first: reading.at,
        last: reading.at,
        day: day.to_owned(),
        remaining,
        reset,
        minutes,
        unit: unit.to_owned(),
        cadence,
        interrupted: false,
    };
    let mut result = BTreeMap::new();
    for window in &reading.windows {
        if !window.title.is_empty()
            && (0.0..=100.0).contains(&window.remaining)
            && window.reset.is_none_or(|end| end > reading.at)
        {
            result.insert(
                window_key(&window.title),
                point(window.remaining, window.reset, window.minutes, "%"),
            );
        }
    }
    // 空名称只给余额使用。显式积分优先，无法核实的积分不借用币种余额替代。
    let balance = match reading.metrics.get("Credits") {
        Some(&amount) if !reading.unlimited => Some((amount, "Credits")),
        _ if !reading.currency.is_empty() => {
            reading.balance.map(|n| (n, reading.currency.as_str()))
        }
        _ => None,
    };
    if let Some((amount, unit)) = balance.filter(|(n, _)| n.is_finite() && *n >= 0.) {
        result.insert(window_key(""), point(amount, None, 0, unit));
    }
    result
}

impl Run {
    fn continues(&self, newer: &Self) -> bool {
        if self.interrupted || self.day != newer.day || self.cadence != newer.cadence {
            return false;
        }
        // 合并只延长同一天的稳定区间。即使余量相同，周期或币种变了也要分开。
        let gap = newer.first - self.last;
        self.remaining == newer.remaining
            && self.unit == newer.unit
            && self.minutes == newer.minutes
            && self.reset == newer.reset
            && gap * 2 <= self.cadence as i64 * 5
    }
}

fn run(row: &rusqlite::Row<'_>) -> Result<Run> {
    Ok(Run {
        first: row.get(0)?,
        last: row.get(1)?,
        day: row.get(2)?,
        remaining: row.get(3)?,
        reset: row.get(4)?,
        minutes: row.get(5)?,
        unit: row.get(6)?,
        cadence: row.get(7)?,
        interrupted: row.get(8)?,
    })
}

pub fn observe(
    db: &mut Connection,
    scope: &str,
    reading: Option<&Reading>,
    cadence: u64,
    now: i64,
) -> Result<()> {
    let local_date =
        |at| DateTime::from_timestamp(at, 0).map(|t| t.with_timezone(&Local).date_naive());
    let Some(today) = local_date(now) else {
        return Ok(());
    };
    if let Some(data) = reading {
        let freshness = cadence.saturating_mul(2).max(90);
        if data.at <= 0 || data.at > now || now.abs_diff(data.at) > freshness {
            return Ok(());
        }
    }

    super::init(db)?;
    let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
    tx.execute("DELETE FROM quota_runs WHERE day < ?", [cutoff(today)])?;
    let mut tails = {
        // 同一账户任一窗口见过的时间都能阻止整份迟到快照覆盖当前状态。
        let mut query = tx.prepare_cached(
            "SELECT first,last,day,remaining,reset,minutes,unit,cadence,interrupted,window
             FROM quota_runs WHERE scope=?1 AND (window,first) IN
             (SELECT window,MAX(first) FROM quota_runs WHERE scope=?1 GROUP BY window)",
        )?;
        let rows = query.query_map([scope], |row| Ok((row.get::<_, String>(9)?, run(row)?)))?;
        rows.collect::<Result<BTreeMap<_, _>>>()?
    };

    if reading.is_some_and(|data| tails.values().any(|prior| prior.last >= data.at)) {
        return Ok(());
    }
    let usable = reading.filter(|data| data.warning.is_empty());
    if let Some((data, day)) = usable.and_then(|r| local_date(r.at).map(|d| (r, d.to_string()))) {
        let excluded: bool = tx.query_row(
            "SELECT EXISTS(SELECT 1 FROM history_exclusions WHERE ? BETWEEN start AND end)",
            [&day],
            |row| row.get(0),
        )?;
        if !excluded {
            for (key, value) in samples(data, &day, cadence) {
                let previous = tails.remove(&key);
                store_sample(&tx, scope, &key, previous.as_ref(), &value)?;
            }
        }
    }

    // 移除本轮已观测窗口后只剩缺报的窗口。失败、主动清除也要阻止下次跨断档合并。
    for (key, previous) in tails {
        if !previous.interrupted {
            tx.execute(
                "UPDATE quota_runs SET interrupted=1 WHERE scope=? AND window=? AND first=?",
                params![scope, key, previous.first],
            )?;
        }
    }
    tx.commit()
}

fn store_sample(
    db: &Connection,
    scope: &str,
    key: &str,
    previous: Option<&Run>,
    value: &Run,
) -> Result<()> {
    if let Some(prior) = previous.filter(|p| p.continues(value)) {
        db.prepare_cached("UPDATE quota_runs SET last=? WHERE scope=? AND window=? AND first=?")?
            .execute(params![value.last, scope, key, prior.first])?;
    } else {
        db.prepare_cached(
            "INSERT INTO quota_runs(scope,window,first,last,day,remaining,reset,minutes,unit,cadence)
             VALUES(?1,?2,?3,?3,?4,?5,?6,?7,?8,?9)",
        )?
        .execute(params![
            scope, key, value.first, value.day, value.remaining, value.reset,
            value.minutes, value.unit, value.cadence
        ])?;
    }
    Ok(())
}

fn read(db: &Connection, scope: &str, title: &str, today: NaiveDate) -> Result<Vec<Run>> {
    let mut q = db.prepare(
        "SELECT first,last,day,remaining,reset,minutes,unit,cadence,interrupted
        FROM quota_runs WHERE scope=? AND window=? AND day BETWEEN ? AND ? ORDER BY first",
    )?;
    let points = q.query_map(
        params![scope, window_key(title), cutoff(today), today.to_string()],
        run,
    )?;
    points.collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn snapshot(at: i64, remaining: f64, reset: i64) -> Reading {
        let mut r = Reading {
            at,
            ..Default::default()
        };
        r.window("5h", remaining, Some(reset), 300);
        r.window("7d", 65., Some(reset + 360000), 10080);
        r
    }

    #[test]
    fn midnight_restart_refill_and_currency_change_preserve_only_observations() {
        let dir = tempfile::tempdir().unwrap();
        let day = "2024-03-01".parse::<NaiveDate>().unwrap();
        let zero = day
            .and_hms_opt(0, 0, 0)
            .unwrap()
            .and_local_timezone(Local)
            .unwrap()
            .timestamp();
        let save = |time, balance, unit: &str| {
            let mut db = super::super::open(dir.path()).unwrap();
            let at = zero + time;
            let r = Reading {
                at,
                balance: Some(balance),
                currency: unit.into(),
                ..Default::default()
            };
            observe(&mut db, "account", Some(&r), 60, at).unwrap();
        };
        save(-60, 5., "USD");
        save(0, 5., "USD");
        save(60, 10., "USD");
        save(120, 10., "EUR");
        save(86400 * 2, 9., "EUR");
        let db = super::super::open(dir.path()).unwrap();
        let rows = read(&db, "account", "", day + chrono::Duration::days(2)).unwrap();
        assert_eq!(rows.len(), 5);
        assert_eq!(rows[0].day, "2024-02-29");
        assert_eq!(rows[1].day, "2024-03-01");
        assert_eq!(rows[2].remaining, 10.);
        assert_eq!(rows[2].unit, "USD");
        assert_eq!(rows[3].unit, "EUR");
        assert!(rows.iter().all(|r| r.day != "2024-03-02"));
        let mut r = snapshot(zero, 77., zero + 3600);
        r.metrics.insert("Credits".into(), 0.);
        assert_eq!(samples(&r, "2024-03-01", 60)[&window_key("")].remaining, 0.);
    }

    #[test]
    fn fresh_points_only_compressed_and_isolated_across_restart() {
        let dir = tempfile::tempdir().unwrap();
        let mut db = super::super::open(dir.path()).unwrap();
        let day = "2024-02-29".parse::<NaiveDate>().unwrap();
        let at = day
            .and_hms_opt(12, 0, 0)
            .unwrap()
            .and_local_timezone(Local)
            .unwrap()
            .timestamp();
        let end = at + 7200;
        let save = |db: &mut Connection, scope: &str, t, n, reset| {
            observe(db, scope, Some(&snapshot(t, n, reset)), 60, t).unwrap()
        };
        save(&mut db, "A", at, 70., end);
        save(&mut db, "A", at + 60, 70., end);
        save(&mut db, "A", at + 60, 65., end);
        save(&mut db, "A", at + 3, 80., end);
        observe(
            &mut db,
            "A",
            Some(&snapshot(at + 61, 54., end)),
            60,
            at + 500,
        )
        .unwrap();
        let rows = read(&db, "A", "5h", day).unwrap();
        assert_eq!(rows.len(), 1);
        assert_eq!(
            (rows[0].first, rows[0].last, rows[0].remaining),
            (at, at + 60, 70.)
        );
        save(&mut db, "B", at, 46., end);
        save(&mut db, "A", at + 120, 60., end);
        observe(&mut db, "A", None, 60, at + 150).unwrap();
        drop(db);
        let mut db = super::super::open(dir.path()).unwrap();
        save(&mut db, "A", at + 180, 60., end);
        save(&mut db, "A", at + 240, 75., end);
        save(&mut db, "A", at + 300, 100., end + 18000);
        let rows = read(&db, "A", "5h", day).unwrap();
        assert_eq!(rows.len(), 5);
        assert!(rows[1].interrupted);
        assert_eq!(rows[4].reset, Some(end + 18000));
        assert_eq!(read(&db, "B", "5h", day).unwrap()[0].remaining, 46.);
        assert_eq!(read(&db, "A", "7d", day).unwrap()[0].remaining, 65.);
        let mut missing = snapshot(at + 360, 80., end + 18000);
        missing.windows.remove(0);
        observe(&mut db, "A", Some(&missing), 60, missing.at).unwrap();
        assert!(
            read(&db, "A", "5h", day)
                .unwrap()
                .last()
                .unwrap()
                .interrupted
        );
        assert!(
            !read(&db, "A", "7d", day)
                .unwrap()
                .last()
                .unwrap()
                .interrupted
        );
        let tx = db.transaction().unwrap();
        super::super::clear(&tx, "2024-02-29", "2024-02-29").unwrap();
        tx.commit().unwrap();
        save(&mut db, "A", at + 420, 80., end + 18000);
        assert!(read(&db, "A", "5h", day).unwrap().is_empty());
        assert!(read(&db, "B", "5h", day).unwrap().is_empty());
        let later = at + 86400;
        save(&mut db, "A", later, 78., later + 3600);
        save(
            &mut db,
            "A",
            later + 86400 * 14,
            45.,
            later + 86400 * 14 + 7200,
        );
        assert_eq!(
            db.query_row("SELECT COUNT(*) FROM quota_runs", [], |r| r
                .get::<_, usize>(0))
                .unwrap(),
            2
        );
    }
}

#[derive(Serialize)]
pub struct History {
    runs: Vec<Run>,
    failed: bool,
}

#[tauri::command]
pub async fn codex_quota_history(
    store: State<'_, Shared>,
    monitor: State<'_, SharedMonitor>,
    id: String,
    revision: String,
    title: String,
) -> std::result::Result<History, String> {
    let store = store.inner().clone();
    let monitor = monitor.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        // 身份由已验证的监控任务提供，查询不打开凭据、不请求平台，也不接受前端传入数据库键。
        let current = || {
            let config = store.config.lock().ok()?;
            if !config.accounts.iter().any(|a| {
                a.provider == "codex" && a.id == id && a.revision == revision && config.enabled(a)
            }) {
                return None;
            }
            monitor.status(&id).filter(|s| s.revision == revision)
        };
        let status = current().ok_or("账户已变更")?;
        // 主面板和细环共用纯读取路径。未采样时不为查看历史创建库、表或索引。
        let path = store.dir.join("monitor-v2.db");
        let runs = if let Some(key) = status.quota_key.as_ref().filter(|_| path.is_file()) {
            Connection::open_with_flags(path, rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY)
                .and_then(|db| {
                    if !db.table_exists(None, "quota_runs")? {
                        return Ok(Vec::new());
                    }
                    read(&db, key, &title, Local::now().date_naive())
                })
                .map_err(|_| "历史读取失败")?
        } else {
            Vec::new()
        };
        if current().is_none_or(|s| s.quota_key != status.quota_key) {
            return Err("账户已变更".into());
        }
        Ok(History {
            runs,
            failed: status.quota_write_failed,
        })
    })
    .await
    .map_err(|_| "历史读取失败")?
}
