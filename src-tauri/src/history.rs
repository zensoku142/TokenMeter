//! 与面板记录共用 monitor-v2.db，数据目录迁移仍由原有整库快照负责。
use rusqlite::{params, Connection, Result, Transaction};
use std::{path::Path, time::Duration};

#[cfg(windows)]
pub mod quota;

pub fn open(dir: &Path) -> Result<Connection> {
    let db = Connection::open(dir.join("monitor-v2.db"))?;
    db.busy_timeout(Duration::from_secs(3))?;
    init(&db)?;
    Ok(db)
}

pub fn init(db: &Connection) -> Result<()> {
    db.execute_batch(
        "
        CREATE TABLE IF NOT EXISTS history_exclusions(
            start TEXT NOT NULL, end TEXT NOT NULL, PRIMARY KEY(start,end));
        CREATE TABLE IF NOT EXISTS dashboard_preview(
            id INTEGER PRIMARY KEY CHECK(id=1), scope BLOB NOT NULL, at INTEGER NOT NULL, payload BLOB NOT NULL);
        CREATE TABLE IF NOT EXISTS codex_days(
            scope TEXT NOT NULL, session TEXT NOT NULL, day TEXT NOT NULL,
            tokens INTEGER NOT NULL, calls INTEGER NOT NULL, PRIMARY KEY(scope,session,day));
        CREATE TABLE IF NOT EXISTS quota_runs(
            scope TEXT NOT NULL, window TEXT NOT NULL, day TEXT NOT NULL,
            first INTEGER NOT NULL, last INTEGER NOT NULL, remaining REAL NOT NULL,
            reset INTEGER, minutes INTEGER NOT NULL, unit TEXT NOT NULL, cadence INTEGER NOT NULL,
            interrupted INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(scope,window,first));
        CREATE INDEX IF NOT EXISTS quota_run_day ON quota_runs(day);
    ",
    )
}

pub fn clear(tx: &Transaction, start: &str, end: &str) -> Result<()> {
    init(tx)?;
    // 旧版已承诺不再上传的日期继续排除。首次仅清本机前保留旧范围，后续本机操作不改变同步内容。
    tx.execute_batch(
        "CREATE TABLE IF NOT EXISTS legacy_sync_exclusions AS SELECT start,end FROM history_exclusions",
    )?;
    tx.execute("DELETE FROM dashboard_preview", [])?;
    // 与面板历史原子清除。即使首次扫描尚未发生，随后重扫或恢复日志也不能回填。
    tx.execute(
        "INSERT OR IGNORE INTO history_exclusions VALUES(?,?)",
        params![start, end],
    )?;
    tx.execute(
        "DELETE FROM codex_days WHERE day BETWEEN ? AND ?",
        params![start, end],
    )?;
    tx.execute(
        "DELETE FROM quota_runs WHERE day BETWEEN ? AND ?",
        params![start, end],
    )?;
    Ok(())
}
