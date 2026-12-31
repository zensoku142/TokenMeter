//! 本地用量采集。分组读取与明细查询共用路径和身份规则，按来源发布一致的结果。
use super::*;
use sha2::{Digest, Sha256};
use std::time::Instant;
use tempfile::TempDir;

mod aggregate;
mod files;
#[path = "../sqlite_snapshot.rs"]
mod sqlite_snapshot;
use aggregate::{model_label, rollup};
use files::inventory;
pub(super) use files::{boundary, folders, zcode_db_dir};

use std::collections::HashSet;

mod antigravity;
mod buddy;
mod claude;
mod codex;
pub(super) use codex::detail_count;
mod dsh;
mod gemini;
mod opencode;
#[cfg(test)]
mod tests;
mod zcode;

pub(super) fn compressed(path: &Path) -> bool {
    path.extension()
        .is_some_and(|ext| ext == "zstd" || ext == "zst")
}

// 清单、汇总和会话索引必须认可同一组文件。任意 .zst 文件不能当成会话日志。
pub(super) fn jsonl_stem(path: &Path) -> Option<&str> {
    let plain = if compressed(path) {
        Path::new(path.file_stem()?)
    } else {
        path
    };
    plain
        .file_name()?
        .to_str()?
        .strip_suffix(".jsonl")
        .filter(|id| !id.is_empty())
}

fn transcript(
    path: &Path,
    size: u64,
    current: &dyn Fn() -> bool,
    accept: impl FnMut(Value, usize),
) -> Result<()> {
    let (handle, info) = open_log(path)?;
    if info.len() < size {
        return Err(INVALID);
    }
    read_log(path, handle.take(size), |reader| {
        json_lines(reader, current, accept)
    })
}

// 调用方限定扫描时的文件长度，两种读取器共享同一解压上限；压缩文件不按解压后的游标续读。
pub(super) fn read_log(
    path: &Path,
    mut input: impl Read,
    parse: impl FnOnce(&mut dyn Read) -> Result<()>,
) -> Result<()> {
    if compressed(path) {
        let mut decoded = zstd::stream::read::Decoder::new(input)
            .map_err(|_| INVALID)?
            .take(1024 * 1024 * 1024 + 1);
        // 只有完整解码到 EOF 才补分隔符。归档末行允许没有换行，截断帧仍报错。
        parse(&mut decoded.by_ref().chain(&b"\n"[..]))?;
        if decoded.limit() == 0 {
            return Err(INVALID);
        }
        return Ok(());
    }
    parse(&mut input)
}

type Stamps = BTreeMap<PathBuf, (u64, SystemTime)>;
type Cache = BTreeMap<PathBuf, Arc<Log>>;

#[derive(Default, Clone)]
struct Log {
    rows: Vec<Reading>,
    codex: Option<Box<codex::Cursor>>,
    copies: Vec<(usize, [u8; 32])>,
}

#[derive(Clone, Copy, Default, PartialEq, Eq)]
struct Tokens {
    // 输入已含缓存，输出已含推理。换算只在各来源的读取边界做一次。
    input: u64,
    read: u64,
    write: u64,
    output: u64,
    reasoning: u64,
}

impl Tokens {
    fn total(self) -> u64 {
        self.input.saturating_add(self.output)
    }
}

#[derive(Default, Clone)]
struct Reading {
    at: i64,
    span: i64,
    measured: i64,
    tokens: Tokens,
    session: Arc<str>,
    dir: Arc<str>,
    model: Arc<str>,
    cost: Option<f64>,
    origin: Arc<str>,
    hourly: u64,
    split_input: bool,
    fast: bool,
    supplement: bool,
    identity: Option<[u8; 32]>,
}

fn stamp(raw: &Value) -> Option<i64> {
    DateTime::parse_from_rfc3339(text(raw))
        .ok()
        .map(|t| t.timestamp_millis())
}

fn unsigned(raw: &Value) -> u64 {
    raw.as_u64().filter(|&n| n < 1 << 53).unwrap_or_default()
}

fn modified(time: SystemTime) -> i64 {
    DateTime::<Utc>::from(time).timestamp_millis()
}

fn json_lines(
    reader: impl Read,
    current: &dyn Fn() -> bool,
    mut accept: impl FnMut(Value, usize),
) -> Result<()> {
    let mut reader = BufReader::with_capacity(64 * 1024, reader);
    let mut buffer = Vec::new();
    // 逐行设上限，过长的单条记录跳到下一行，不把正文或未完成的尾行放入缓存。
    const MAX: u64 = 16 * 1024 * 1024;
    loop {
        if !current() {
            return Err("采集已取消");
        }
        buffer.clear();
        let n = (&mut reader)
            .take(MAX + 1)
            .read_until(b'\n', &mut buffer)
            .map_err(|_| INVALID)?;
        if n == 0 {
            return Ok(());
        }
        if n as u64 > MAX {
            if !buffer.ends_with(b"\n") {
                reader.skip_until(b'\n').map_err(|_| INVALID)?;
            }
        } else if let Ok(record) = serde_json::from_slice(&buffer) {
            accept(record, n);
        }
    }
}

type Result<T> = std::result::Result<T, &'static str>;
const INVALID: &str = "采集结果不完整";

// 旧报表和来源说明用它区分分组快照与逐笔回退，保留既有的显示文字和协议值。
pub(super) const GROUPED_TAG: &str = "tokscale";
pub(super) const CLIENTS: [&str; 8] = [
    "codex",
    "claude",
    "antigravity",
    "gemini",
    "zcode",
    "opencode",
    "dsh",
    "workbuddy",
];

pub(super) fn project_key(dir: &str) -> String {
    if !Path::new(dir).is_absolute() {
        return String::new();
    }
    let dir = dir
        .trim_end_matches(['/', '\\'])
        .replace('\\', "/")
        .to_lowercase();
    format!("{:x}", Sha256::digest(dir.as_bytes()))
}

pub(super) fn session_key(client: &str, session: &str) -> String {
    if session.is_empty() {
        return String::new();
    }
    format!("{:x}", session_digest(client, session))
}

pub(super) fn session_digest(client: &str, session: &str) -> sha2::digest::Output<Sha256> {
    // Codex 分组以 rollout 文件名为键，本机明细使用 session_meta.id。
    let id = if client == "codex" && session.starts_with("rollout-") {
        session
            .get(session.len().saturating_sub(36)..)
            .filter(|s| uuid::Uuid::parse_str(s).is_ok())
            .unwrap_or(session)
    } else {
        session
    };
    Sha256::new()
        .chain_update(client)
        .chain_update([0])
        .chain_update(id)
        .finalize()
}
#[derive(Clone, Default)]
pub(super) struct Snapshot {
    pub prices: pricing::Prices,
    pub finished: Option<Instant>,
    // 只有整批来源都命中原清单、且回退状态相同时，才允许保留上次的查询结果。
    pub unchanged: bool,
    pub zone: String,
    pub sources: BTreeMap<String, Arc<SourceData>>,
    pub fallback: BTreeMap<String, String>,
    pub labels: BTreeMap<String, String>,
    pub files: usize,
}

#[derive(Default, Clone)]
pub(super) struct SourceData {
    roots: Vec<PathBuf>,
    pub(super) stamps: Stamps,
    cache: Cache,
    // 报表依靠分组按本地日期升序排列，按时间范围二分查找。
    pub groups: Vec<Group>,
    pub activity: BTreeMap<String, (usize, Option<u64>)>,
}
#[derive(Clone)]
pub(super) struct Group {
    pub standard_cost: Option<f64>,
    pub day: String,
    pub project: String,
    pub project_key: String,
    pub session: String,
    pub model: String,
    pub stats: report::Totals,
    pub rate_key: Option<String>,
    pub last_active_ms: i64,
    pub timed_tokens: u64,
    pub timed_ms: i64,
    pub samples: usize,
}

impl SourceData {
    // 发布时已按本地日期排序，报表和测速共用同一段闭区间。空结束日期表示不设上限。
    pub(super) fn group_range(&self, start: &str, end: &str) -> std::ops::Range<usize> {
        let first = self.groups.partition_point(|g| g.day.as_str() < start);
        let stop = if end.is_empty() {
            self.groups.len()
        } else {
            self.groups.partition_point(|g| g.day.as_str() <= end)
        };
        first.min(stop)..stop
    }

    #[cfg(windows)]
    // 测速不覆盖仪表盘、分页和导出仍在使用的已发布快照。
    pub(super) fn rate_window(
        &self,
        client: &str,
        today: &str,
        current: &(dyn Fn() -> bool + Sync),
    ) -> Result<std::borrow::Cow<'_, [Group]>> {
        use std::borrow::Cow;
        let stamps = inventory(client, &self.roots)?;
        if stamps == self.stamps {
            return Ok(Cow::Borrowed(&self.groups[self.group_range(today, today)]));
        }
        let mut refreshed = load(client, self.roots.clone(), stamps, Some(self), current)?;
        let range = refreshed.group_range(today, today);
        Ok(Cow::Owned(refreshed.groups.drain(range).collect()))
    }
}

impl Snapshot {
    pub fn status(&self) -> BTreeMap<String, String> {
        let mut result = self.fallback.clone();
        for tag in self.sources.keys() {
            result.insert(tag.clone(), GROUPED_TAG.into());
        }
        result
    }
    pub fn refresh(
        &mut self,
        roots: &BTreeMap<String, PathBuf>,
        zone: String,
        current: &(dyn Fn() -> bool + Sync),
    ) -> Result<BTreeMap<String, PathBuf>> {
        let mut legacy = roots.clone();
        let mut previous = std::mem::take(&mut self.sources);
        if self.zone != zone {
            previous.clear()
        }
        let prior_count = previous.len();
        let prior_fallback = std::mem::take(&mut self.fallback);
        let mut reused = 0;
        self.files = 0;
        self.zone = zone;
        let mut jobs = Vec::new();
        for provider in CLIENTS {
            let Some(root) = roots.get(provider) else {
                continue;
            };
            let dirs = folders(provider, root);
            if dirs.iter().any(|dir| dir.is_dir()) {
                jobs.push((provider, dirs, previous.remove(provider)));
            }
        }
        let collect = |client: &str, dirs: Vec<PathBuf>, old: Option<Arc<SourceData>>| {
            if self.zone.is_empty() {
                return Err("无法确定时区");
            }
            if !current() {
                return Err("采集已取消");
            }
            let stamps = inventory(client, &dirs)?;
            if let Some(cached) = &old {
                if cached.roots == dirs && cached.stamps == stamps {
                    return Ok((cached.clone(), true));
                }
            }
            let source = load(client, dirs, stamps, old.as_deref(), current)?;
            Ok::<_, &'static str>((Arc::new(source), false))
        };
        let mut apply = |provider: &str, result: Result<(Arc<SourceData>, bool)>| {
            if !current() {
                return Err("设置已变更，请刷新");
            }
            match result {
                Ok((source, hit)) => {
                    reused += usize::from(hit);
                    legacy.remove(provider);
                    self.files += source.stamps.len();
                    self.sources.insert(provider.into(), source);
                }
                Err(reason) => {
                    self.fallback.insert(provider.into(), reason.into());
                }
            }
            Ok(())
        };
        // Codex 与其他来源可以同时采集，各自独立校验和回退。文件级并行度为两路预留空间。
        std::thread::scope(|scope| {
            let parallel = jobs.len() > 1
                && jobs[0].0 == "codex"
                && std::thread::available_parallelism().is_ok_and(|n| n.get() >= 4);
            let codex = parallel.then(|| {
                let (client, dirs, old) = jobs.remove(0);
                let collect = &collect;
                scope.spawn(move || collect(client, dirs, old))
            });
            for (provider, dirs, old) in jobs {
                apply(provider, collect(provider, dirs, old))?;
            }
            if let Some(handle) = codex {
                apply("codex", handle.join().unwrap_or(Err("采集线程异常")))?;
            }
            Ok::<_, &'static str>(())
        })?;
        self.unchanged = reused == prior_count
            && reused == self.sources.len()
            && self.fallback == prior_fallback;
        Ok(legacy)
    }
}
#[cfg(test)]
pub(super) fn test_source(groups: Vec<Group>) -> Arc<SourceData> {
    Arc::new(SourceData {
        groups,
        ..Default::default()
    })
}

fn reader_limit() -> usize {
    (std::thread::available_parallelism().map_or(1, usize::from) / 2).clamp(1, 4)
}

fn load(
    client: &str,
    roots: Vec<PathBuf>,
    stamps: Stamps,
    old: Option<&SourceData>,
    current: &(dyn Fn() -> bool + Sync),
) -> Result<SourceData> {
    let mut source = SourceData {
        roots,
        stamps,
        ..Default::default()
    };
    let mut files = Cache::new();
    let mut pending = Vec::new();
    let mirrors = sqlite_snapshot::copy_databases(client, &source.roots, &source.stamps)?;
    let old = old.filter(|s| s.roots == source.roots);
    for (path, &stamp) in &source.stamps {
        if !current() {
            return Err("采集已取消");
        }
        if let Some(mirrors) = &mirrors {
            if let Some(copy) = mirrors.files.get(path) {
                // 只要 WAL 发生变化就重新读取与它配对的主库，不能仅以主库的修改时间命中缓存。
                let data = match client {
                    "zcode" => zcode::from_database(copy, stamp.1, current)?,
                    "opencode" => opencode::from_database(copy, current)?,
                    "antigravity" => antigravity::read(copy, stamp.1, current)?,
                    _ => return Err(INVALID),
                };
                files.insert(path.clone(), Arc::new(data));
                continue;
            }
            if path.extension().is_some_and(|ext| {
                ext == "db-wal" || ext == "sqlite-wal" || ext == "db" || ext == "sqlite"
            }) {
                continue;
            }
        }
        let prior = old.and_then(|s| Some((s.cache.get(path)?, *s.stamps.get(path)?)));
        if let Some((log, previous)) = prior {
            if previous == stamp {
                files.insert(path.clone(), log.clone());
                continue;
            }
        }
        let parsed = match client {
            "zcode" => zcode::read(path, stamp, current)?,
            "opencode" => opencode::read(path, stamp, current)?,
            "gemini" => gemini::read(path, stamp, current)?,
            "dsh" => dsh::read(path, stamp, current)?,
            "workbuddy" => buddy::read(path, stamp, current)?,
            "claude" | "codex" => {
                pending.push((path, stamp, prior, Err(INVALID)));
                continue;
            }
            _ => return Err(INVALID),
        };
        files.insert(path.clone(), Arc::new(parsed));
    }

    // 小批次不额外启动线程。解析彼此独立的日志后，仍按路径统一处理归档重放和分片。
    if !pending.is_empty() {
        let bytes = pending
            .iter()
            .map(|(_, stamp, _, _)| stamp.0)
            .fold(0, u64::saturating_add);
        let limit = if bytes < 1024 * 1024 || pending.len() == 1 {
            1
        } else {
            reader_limit()
        };
        read_logs(&mut pending, limit, |(path, stamp, prior, result)| {
            *result = if !current() {
                Err("采集已取消")
            } else if client == "codex" {
                codex::read(path, *stamp, *prior, current)
            } else {
                claude::read(path, *stamp, current)
            }
            .map(Arc::new);
        });
        for (path, _, _, result) in pending {
            files.insert(path.clone(), result?);
        }
    }
    if client == "codex" {
        codex::summarize(&mut files, &mut source, current)?;
    } else if client == "opencode" {
        rollup(
            client,
            opencode::distinct(&files).into_iter(),
            &mut source,
            current,
        )?;
    } else if client == "workbuddy" {
        if inventory(client, &source.roots)? != source.stamps {
            return Err(INVALID);
        }
        let rows = buddy::distinct(&files);
        rollup(client, rows.into_iter(), &mut source, current)?;
    } else if client == "claude" {
        let rows = claude::merged(&files);
        rollup(client, rows.iter(), &mut source, current)?;
    } else {
        rollup(
            client,
            files.values().flat_map(|f| f.rows.iter()),
            &mut source,
            current,
        )?;
    }
    // 数据库内容由主库与 WAL 共同决定，下次变化会重新读取整组副本，不能复用单个文件的行。
    if mirrors.is_some() {
        files.retain(|path, _| {
            path.extension()
                .is_some_and(|ext| ext == "json" || ext == "jsonl")
        });
    }
    source.cache = files;
    Ok(source)
}
