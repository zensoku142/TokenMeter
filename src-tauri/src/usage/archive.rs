//! 仅保留 Codex 的会话日小计。不能把归档回灌进请求、账单或预估。
use super::*;
use crate::{
    history,
    settings::{Shared, Store},
};
use rusqlite::{params, Connection, Result, TransactionBehavior};
use sha2::{Digest, Sha256};
use tauri::State;

#[derive(Default, PartialEq, Debug, Serialize)]
pub struct Day {
    day: String,
    tokens: u64,
    calls: usize,
}

#[derive(Serialize)]
pub struct Archive {
    days: Vec<Day>,
    zone: String,
    failed: bool,
}

fn scope(root: &Path, zone: &str) -> String {
    // 目录哈希沿用工作区规则。切换时区后按新日历独立观察，不能重分桶或叠加旧日历。
    format!(
        "{:x}",
        Sha256::digest(format!(
            "codex\0{}\0{zone}",
            tokscale::project_key(&root.to_string_lossy())
        ))
    )
}

type Observations<'a> = BTreeMap<&'a str, BTreeMap<String, (u64, usize)>>;

fn observations(source: &tokscale::SourceData) -> Observations<'_> {
    let mut sessions = Observations::new();
    // 定制版还可能读到留在目录中的 .jsonl.disabled 等改名副本，并给它另一把键。
    // 只用本次清单能核实的文件身份更新摘要，避免将临时副本作为新会话永久保留。
    let verified = source
        .stamps
        .keys()
        .filter_map(|path| {
            let stem = match path.extension()?.to_str()? {
                "jsonl" => path.file_stem()?.to_str()?,
                "zst" | "zstd" => Path::new(path.file_stem()?).file_stem()?.to_str()?,
                _ => return None,
            };
            Some(tokscale::session_key("codex", stem))
        })
        .collect::<std::collections::HashSet<_>>();
    for g in &source.groups {
        if g.session.is_empty() || !verified.contains(&g.session) {
            continue;
        }
        let item = sessions
            .entry(&g.session)
            .or_default()
            .entry(g.day.clone())
            .or_default();
        item.0 += g.stats.total;
        item.1 += g.stats.calls;
    }
    sessions
}

fn reconcile(db: &mut Connection, scope: &str, live: Observations<'_>) -> Result<()> {
    use std::collections::btree_map::Entry;
    if live.is_empty() {
        return Ok(());
    }
    let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
    {
        // 只对仍可见的会话做差异更新。整场消失时保留日归档，重现后以本次完整分布为准。
        let mut existing =
            tx.prepare("SELECT day,tokens,calls FROM codex_days WHERE scope=? AND session=?")?;
        let mut remove =
            tx.prepare("DELETE FROM codex_days WHERE scope=? AND session=? AND day=?")?;
        let mut put = tx.prepare(
            "INSERT INTO codex_days(scope, session, day, tokens, calls)
             SELECT ?1, ?2, ?3, ?4, ?5
             WHERE NOT EXISTS (SELECT 1 FROM history_exclusions WHERE ?3 BETWEEN start AND end)
             ON CONFLICT(scope,session,day) DO UPDATE SET
               tokens=excluded.tokens, calls=excluded.calls",
        )?;
        let mut obsolete = Vec::new();
        for (session, mut days) in live {
            let mut records = existing.query(params![scope, session])?;
            while let Some(row) = records.next()? {
                // 直接消去一致项，不再分配第二份日期表，也不对未变记录执行写语句。
                match days.entry(row.get(0)?) {
                    Entry::Vacant(day) => obsolete.push(day.into_key()),
                    Entry::Occupied(day) => {
                        if *day.get() == (row.get(1)?, row.get(2)?) {
                            day.remove();
                        }
                    }
                }
            }
            for day in obsolete.drain(..) {
                remove.execute(params![scope, session, day])?;
            }
            for (day, (tokens, calls)) in days {
                put.execute(params![scope, session, day, tokens, calls])?;
            }
        }
    }
    tx.commit()
}

pub(super) struct Capture {
    source: Arc<tokscale::SourceData>,
    root: PathBuf,
    zone: String,
    id: u64,
}

fn enabled(store: &Store, root: &Path) -> bool {
    store.config.lock().is_ok_and(|s| {
        s.prefs.codex_archive
            && s.prefs.collects("codex")
            && s.prefs.roots.get("codex").is_some_and(|p| p == root)
    })
}

impl Capture {
    pub(super) fn prepare(
        scanner: &mut Scanner,
        store: &Store,
        previous: Option<std::time::Instant>,
    ) -> Option<Self> {
        if previous == scanner.collected.finished {
            return None;
        }
        let root = scanner.scanned_roots.get("codex")?;
        if !enabled(store, root) {
            scanner.archived_snapshot = None;
            return None;
        }
        if scanner.archived_snapshot == Some(scanner.snapshot_id) {
            return None;
        }
        if scanner.collected.zone.is_empty() || scanner.collected.fallback.contains_key("codex") {
            // 残行或超时不能用残缺结果下修已保存的完整会话。
            scanner.archive_failed = true;
            return None;
        }
        Some(Self {
            source: scanner.collected.sources.get("codex")?.clone(),
            root: root.clone(),
            zone: scanner.collected.zone.clone(),
            id: scanner.snapshot_id,
        })
    }

    pub(super) fn save(&self, store: &Store) -> Result<Option<u64>> {
        let rows = observations(&self.source);
        let mut db = history::open(&store.dir)?;
        if !enabled(store, &self.root) {
            return Ok(None);
        }
        reconcile(&mut db, &scope(&self.root, &self.zone), rows)?;
        Ok(Some(self.id))
    }
}

pub(super) fn completed(scanner: &mut Scanner, saved: Result<Option<u64>>) {
    scanner.archive_failed = saved.is_err();
    scanner.archived_snapshot = saved.ok().flatten();
}

#[cfg(test)]
pub(super) fn capture(scanner: &mut Scanner, store: &Store, previous: Option<std::time::Instant>) {
    if let Some(job) = Capture::prepare(scanner, store, previous) {
        completed(scanner, job.save(store));
    }
}

fn read(db: &Connection, scope: &str) -> Result<Vec<Day>> {
    let mut statement = db.prepare("SELECT day,SUM(tokens),SUM(calls) FROM codex_days WHERE scope=? GROUP BY day ORDER BY day DESC")?;
    let rows = statement.query_map([scope], |row| {
        Ok(Day {
            day: row.get(0)?,
            tokens: row.get(1)?,
            calls: row.get(2)?,
        })
    })?;
    rows.collect()
}

#[cfg(test)]
pub(super) fn saved(dir: &Path, root: &Path, zone: &str) -> u64 {
    read(&history::open(dir).unwrap(), &scope(root, zone))
        .unwrap()
        .iter()
        .map(|d| d.tokens)
        .sum()
}

#[test]
fn exclusions_survive_replay_in_any_order_across_scopes() {
    let days = ["2024-02-28", "2024-02-29", "2024-03-01", "2024-03-02"];
    for mask in 0u32..16 {
        let mut db = Connection::open_in_memory().unwrap();
        history::init(&db).unwrap();
        let snapshot = |n| {
            BTreeMap::from([(
                "session",
                days.iter().map(|d| (d.to_string(), (n, 1usize))).collect(),
            )])
        };
        reconcile(&mut db, "before", snapshot(10)).unwrap();
        for (i, &date) in days.iter().enumerate() {
            if mask & (1 << i) != 0 {
                let tx = db.transaction().unwrap();
                history::clear(&tx, date, date).unwrap();
                tx.commit().unwrap();
            }
        }
        for scope in ["before", "after"] {
            for n in [3, 3, 12, 0, 9] {
                reconcile(&mut db, scope, snapshot(n)).unwrap();
                let saved = read(&db, scope).unwrap();
                assert_eq!(saved.len(), 4 - mask.count_ones() as usize);
                for (i, &day) in days.iter().enumerate() {
                    let actual = saved
                        .iter()
                        .find(|d| d.day == day)
                        .map(|d| (d.tokens, d.calls));
                    assert_eq!(actual, (mask & (1 << i) == 0).then_some((n, 1)));
                }
            }
        }
    }
}

#[test]
fn reconcile_does_not_rewrite_unchanged_days_and_rolls_back_failures() {
    let mut db = Connection::open_in_memory().unwrap();
    history::init(&db).unwrap();
    let old = BTreeMap::from([("a", BTreeMap::from([("2024-03-01".into(), (500, 3))]))]);
    reconcile(&mut db, "test", old.clone()).unwrap();
    let writes = db.total_changes();
    reconcile(&mut db, "test", old).unwrap();
    assert_eq!(db.total_changes(), writes);
    db.execute_batch(
        "CREATE TEMP TRIGGER fail_save BEFORE INSERT ON codex_days
        WHEN NEW.session='b' BEGIN SELECT RAISE(ABORT,'test'); END;",
    )
    .unwrap();
    let changed = BTreeMap::from([
        ("a", BTreeMap::from([("2024-03-02".into(), (2, 1))])),
        ("b", BTreeMap::from([("2024-03-01".into(), (20, 2))])),
    ]);
    assert!(reconcile(&mut db, "test", changed).is_err());
    assert_eq!(
        read(&db, "test").unwrap(),
        vec![Day {
            day: "2024-03-01".into(),
            tokens: 500,
            calls: 3
        }]
    );
}

#[test]
fn corrected_days_are_replaced_and_cleared_ranges_stay_empty() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    let key = scope(root, "Asia/Shanghai");
    let mut db = history::open(root).unwrap();
    let day = "2024-02-29";
    let observation =
        |stamp: &str, n| BTreeMap::from([("key", BTreeMap::from([(stamp.into(), (n, 1))]))]);
    reconcile(&mut db, &key, observation("2024-02-28", 1200)).unwrap();
    reconcile(&mut db, &key, observation(day, 600)).unwrap();
    assert_eq!(saved(root, root, "Asia/Shanghai"), 600);
    assert_eq!(saved(root, root, "America/New_York"), 0);
    assert_eq!(saved(root, &root.join("other"), "Asia/Shanghai"), 0);
    reconcile(&mut db, &key, observation(day, 0)).unwrap();
    assert_eq!(read(&db, &key).unwrap()[0].tokens, 0);
    let tx = db.transaction().unwrap();
    history::clear(&tx, day, "2024-03-01").unwrap();
    tx.commit().unwrap();
    drop(db);
    let mut db = history::open(root).unwrap();
    reconcile(&mut db, &key, observation(day, 600)).unwrap();
    assert!(read(&db, &key).unwrap().is_empty());
}

#[tauri::command]
pub async fn codex_archive(
    store: State<'_, Shared>,
    scanner: State<'_, report::SharedScanner>,
) -> std::result::Result<Archive, String> {
    let store = store.inner().clone();
    let scanner = scanner.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let config = store.snapshot();
        let root = config
            .prefs
            .roots
            .get("codex")
            .filter(|r| r.is_absolute())
            .ok_or("未设置日志目录")?;
        let zone = iana_time_zone::get_timezone().map_err(|_| "无法确定时区")?;
        let failed = scanner.lock().map_err(|_| "扫描器不可用")?.archive_failed;
        let days = history::open(&store.dir)
            .and_then(|db| read(&db, &scope(root, &zone)))
            .map_err(|_| "历史读取失败")?;
        if store.snapshot().prefs.roots.get("codex") != Some(root) {
            return Err("设置已变更，请刷新".into());
        }
        Ok(Archive { days, zone, failed })
    })
    .await
    .map_err(|_| "历史读取失败")?
}
