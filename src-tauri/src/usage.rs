//! 本机日志只保留用量元数据。会话正文、工具参数和完整路径不进入前端。
use chrono::{DateTime, Local, Utc};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::sync::Arc;
use std::{
    collections::{BTreeMap, HashMap},
    fs::{self, File},
    io::{BufRead, BufReader, Read, Seek, SeekFrom},
    path::{Path, PathBuf},
    time::SystemTime,
};
use walkdir::WalkDir;
pub mod archive;
mod collector;
mod database;
pub mod pricing;
#[cfg(windows)]
pub mod rate;
pub mod report;
pub(crate) mod sources;
mod workbuddy;
const MAX_LINE: u64 = 2 * 1024 * 1024;

// 只在展开工具时检查已配置的采集目录。返回固定的相对子目录名，不泄露绝对路径或会话文件。
#[tauri::command]
pub async fn widget_sources(
    store: tauri::State<'_, crate::settings::Shared>,
    client: String,
) -> Result<Value, &'static str> {
    let prefs = store.snapshot().prefs;
    let root = prefs
        .roots
        .get(&client)
        .or_else(|| {
            if client == "gemini" {
                prefs.roots.get("antigravity")
            } else {
                None
            }
        })
        .filter(|path| path.is_absolute())
        .cloned()
        .ok_or("采集目录不可用")?;
    tauri::async_runtime::spawn_blocking(move || {
        let sources = collector::folders(&client, &root)
            .into_iter()
            .filter_map(|path| {
                let relative = path.strip_prefix(&root).ok()?.to_str()?;
                let id = if relative.is_empty() {
                    client.as_str()
                } else {
                    relative
                };
                Some(serde_json::json!({ "id": id, "exists": path.is_dir() }))
            })
            .collect::<Vec<_>>();
        serde_json::json!({ "sources": sources })
    })
    .await
    .map_err(|_| "采集目录不可用")
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
struct Row {
    // 仅供进程内统计分组，原始会话和日志路径不发送给 WebView。
    #[serde(skip)]
    session_tag: u64,
    // 同一日志往往有数千行。只在切换项目或会话时创建新键，旧行仍引用写入当时的值。
    #[serde(skip)]
    project_key: Arc<str>,
    #[serde(skip)]
    session_key: Arc<str>,
    provider: String,
    project: String,
    model: String,
    at: i64,
    input: u64,
    output: u64,
    read: u64,
    write: u64,
    total: u64,
    duration: Option<i64>,
    // 旧版 Codex 可能到工具返回时才结算，速率时效按实际输出结束时刻算。
    #[serde(skip)]
    timed_at: Option<i64>,
    #[serde(skip)]
    evidence: Option<Box<report::session::Evidence>>,
    first: Option<i64>,
}

#[derive(Default)]
struct Timing {
    boundary: Option<i64>,
    last: Option<i64>,
    started: Option<i64>,
    output: Option<i64>,
    tool: bool,
    end: Option<(i64, [u64; 3])>,
    first: Option<i64>,
}

impl Timing {
    fn observe(&mut self, record: &Value, at: i64) {
        let p = &record["payload"];
        let event = (text(&record["type"]), text(&p["type"]));
        match event {
            ("event_msg", "task_started" | "turn_aborted") => {
                *self = Self {
                    last: self.last,
                    boundary: Some(at.max(self.boundary.unwrap_or(at))),
                    ..Default::default()
                };
            }
            ("event_msg", "item_completed") => {
                if matches!(text(&p["item"]["type"]), "Reasoning" | "AgentMessage") {
                    if let Some(ms) = p["started_at_ms"]
                        .as_i64()
                        .filter(|v| *v > self.last.unwrap_or(0))
                    {
                        self.first = Some(self.first.unwrap_or(ms).min(ms));
                    }
                }
            }
            ("session_meta" | "turn_context", _) => {
                self.boundary = Some(at.max(self.boundary.unwrap_or(at)))
            }
            ("response_item", "message") if p["role"] != "assistant" => {
                self.boundary = Some(at.max(self.boundary.unwrap_or(at)))
            }
            ("response_item", "function_call_output" | "custom_tool_call_output") => {
                self.boundary = Some(at.max(self.boundary.unwrap_or(at)));
                self.tool = self.output.is_some();
            }
            ("response_item", "message" | "reasoning" | "function_call" | "custom_tool_call") => {
                // 旧日志有时会在结算之后补写同一轮的输出，不能沿用到下一轮。
                if self.started.is_none() && self.last.is_some_and(|last| at - last <= 100) {
                    return;
                }
                self.started = self.started.or(self.boundary);
                self.output = Some(at);
                self.tool = false;
            }
            ("token_usage_record", _) => {
                self.end = counts(
                    &p["usage"],
                    ["input_tokens", "output_tokens", "cached_input_tokens"],
                )
                .map(|v| (at, v));
            }
            _ => {}
        }
    }

    fn finish(&mut self, row: &mut Row) {
        let at = row.at;
        let end = if let Some((stamp, _)) = self
            .end
            .filter(|(_, v)| *v == [row.input, row.output, row.read])
        {
            stamp
        } else if self.tool && self.boundary.is_some_and(|v| at - v <= 100) {
            // 工具返回时才结算的旧日志需排除工具等待时间。
            self.output.unwrap_or(at)
        } else {
            at
        };
        if let Some(start) = self.started.or(self.boundary) {
            let duration = end - start;
            if (100..=3_600_000).contains(&duration) {
                row.duration = Some(duration);
                row.timed_at = Some(end);
                row.first = self
                    .first
                    .and_then(|v| v.checked_sub(start))
                    .filter(|ms| (0..=duration).contains(ms));
            }
        }
        *self = Self {
            last: Some(at),
            boundary: Some(at.max(self.boundary.unwrap_or(at))),
            ..Default::default()
        };
    }
}

#[derive(PartialEq, Eq)]
struct Signature {
    created: Option<SystemTime>,
    modified: SystemTime,
    size: u64,
    wal: Option<(SystemTime, u64)>,
}

fn open_log(path: &Path) -> Result<(File, fs::Metadata), &'static str> {
    crate::log_file::open(path).map_err(|_| "日志文件不可读")
}

#[derive(Default)]
enum Changes {
    #[default]
    None,
    Rebuild,
    Append(Vec<String>),
}

#[derive(Default)]
struct Source {
    signature: Option<Signature>,
    lagging_entry: bool,
    boundary: Option<[u8; 32]>,
    offset: u64,
    session: String,
    session_key: Arc<str>,
    project: String,
    project_key: Arc<str>,
    model: String,
    // 独立读取器的第四项是总量，原生计数的第四项是推理输出。模式切换必须重读文件。
    grouped_codex: bool,
    previous: Option<[u64; 4]>,
    events: HashMap<String, Arc<Row>>,
    changes: Changes,
    timing: Timing,
    inspection: Option<Box<report::session::Inspection>>,
    errors: usize,
}

fn text(value: &Value) -> &str {
    value.as_str().unwrap_or_default()
}
fn project(dir: &str) -> String {
    Path::new(dir)
        .file_name()
        .unwrap_or_default()
        .to_string_lossy()
        .into_owned()
}

// 标题和模型都可能夹带本机路径。保留 vendor/model 形式，拒绝盘符、根路径和反斜杠。
fn contains_path(s: &str) -> bool {
    s.contains('\\')
        || (s.contains('/')
            && s.split(|c: char| !c.is_alphanumeric() && !matches!(c, '/' | '-' | '_' | '.'))
                .any(|part| part.starts_with('/')))
}

fn safe_model(name: String) -> String {
    if contains_path(&name) {
        String::new()
    } else {
        name
    }
}

fn counts<const N: usize>(value: &Value, fields: [&str; N]) -> Option<[u64; N]> {
    let object = value.as_object()?;
    let mut result = [0; N];
    for (index, field) in fields.iter().enumerate() {
        if let Some(v) = object.get(*field) {
            result[index] = v.as_u64().filter(|n| *n < 1 << 53)?;
        }
    }
    Some(result)
}

fn session_tag(session: &str) -> u64 {
    use std::hash::{DefaultHasher, Hash, Hasher};
    let mut hash = DefaultHasher::new();
    session.hash(&mut hash);
    hash.finish()
}

impl Source {
    fn for_file(path: &Path, grouped_codex: bool) -> Self {
        Self {
            session: path.to_string_lossy().into_owned(),
            grouped_codex,
            ..Default::default()
        }
    }

    fn set_session(&mut self, provider: &str, id: &str) {
        // Claude 每条消息都可能携带同一会话。文件路径只用于内部去重，不能构造可打开的会话。
        if self.session != id {
            id.clone_into(&mut self.session);
            self.session_key = if Path::new(id).is_absolute() {
                Arc::default()
            } else {
                collector::session_key(provider, id).into()
            };
        }
    }

    fn put(&mut self, event: String, mut row: Row) {
        if row.total == 0 {
            return;
        }
        let previous = self.events.get(&event);
        if previous.is_none_or(|old| old.total < row.total) {
            if row.session_tag == 0 {
                row.session_tag = session_tag(&self.session);
            }
            if row.project_key.is_empty() {
                row.project_key.clone_from(&self.project_key);
            }
            if row.session_key.is_empty() {
                row.session_key.clone_from(&self.session_key);
            }
            // 在建索引之前处理，筛选候选、分组、请求明细和导出都不会带上路径。
            row.model = safe_model(row.model);
            // 只有通过旧边界校验的 Codex 追加才需要逐笔追踪。覆盖既有事件时重做去重。
            if self.signature.is_none() || row.provider != "codex" || previous.is_some() {
                self.changes = Changes::Rebuild;
            } else {
                match &mut self.changes {
                    Changes::None => self.changes = Changes::Append(vec![event.clone()]),
                    Changes::Append(ids) => ids.push(event.clone()),
                    Changes::Rebuild => {}
                }
            }
            self.events.insert(event, Arc::new(row));
        }
    }

    fn record(&mut self, provider: &str, record: &Value) -> Option<()> {
        if let Some(inspection) = &mut self.inspection {
            inspection.observe(provider, record);
        }
        let kind = text(&record["type"]);
        let p = &record["payload"];
        let parse_time = || {
            DateTime::parse_from_rfc3339(text(&record["timestamp"]))
                .ok()
                .map(|v| v.timestamp_millis())
        };
        let mut row = Row::default();
        let id = match provider {
            "codex" => {
                let stamp = parse_time();
                if let Some(at) = stamp {
                    self.timing.observe(record, at)
                }
                match kind {
                    "session_meta" => {
                        if let Some(session) = p["id"].as_str() {
                            self.set_session(provider, session)
                        }
                        self.project = project(text(&p["cwd"]));
                        self.project_key = collector::project_key(text(&p["cwd"])).into();
                        return Some(());
                    }
                    "turn_context" => {
                        self.model = text(&p["model"]).into();
                        return Some(());
                    }
                    "event_msg" if p["type"] == "token_count" => {}
                    _ => return Some(()),
                }
                let info = &p["info"];
                if let (Some(at), Some(inspection)) = (stamp, &mut self.inspection) {
                    inspection.context(info, at, &self.session_key, &self.project_key, &self.model);
                }
                let total = &info["total_token_usage"];
                let (actual, tag) = if self.grouped_codex {
                    if !total.is_object() && !info["last_token_usage"].is_object() {
                        return Some(());
                    }
                    row.at = stamp?;
                    let Some(reading) = collector::detail_count(&mut self.previous, info) else {
                        return Some(());
                    };
                    reading
                } else {
                    // 仅独立旧读取器使用 total_tokens 差分。累计回退沿用新一段首笔的约定。
                    if !total.is_object() {
                        return Some(());
                    }
                    let fields = [
                        "input_tokens",
                        "output_tokens",
                        "cached_input_tokens",
                        "total_tokens",
                    ];
                    let current = counts(total, fields)?;
                    total["total_tokens"].as_u64()?;
                    let previous = self.previous.unwrap_or_default();
                    if current == previous {
                        return Some(());
                    }
                    row.at = stamp?;
                    let last = &info["last_token_usage"];
                    let actual = counts(last, fields)
                        .filter(|_| fields.iter().all(|k| last.get(*k).is_some()))
                        .unwrap_or_else(|| {
                            if current[3] < previous[3] {
                                current
                            } else {
                                std::array::from_fn(|i| current[i].saturating_sub(previous[i]))
                            }
                        });
                    self.previous = Some(current);
                    (actual, current[3])
                };
                [row.input, row.output, row.read, row.total] = actual;
                row.model = self.model.clone();
                row.project = self.project.clone();
                self.timing.finish(&mut row);
                format!("{}:{}:{tag}", self.session, text(&record["timestamp"]))
            }
            "claude" => {
                let msg = &record["message"];
                if kind != "assistant" || !msg["usage"].is_object() {
                    return Some(());
                }
                let id = msg["id"]
                    .as_str()
                    .filter(|v| !v.is_empty())
                    .or_else(|| record["uuid"].as_str())
                    .filter(|v| !v.is_empty())?;
                if let Some(session) = record["sessionId"].as_str() {
                    self.set_session(provider, session)
                }
                if let Some(dir) = record["cwd"].as_str() {
                    self.project = project(dir);
                    let key = collector::project_key(dir);
                    if self.project_key.as_ref() != key {
                        self.project_key = key.into();
                    }
                }
                row.at = parse_time()?;
                row.project = self.project.clone();
                row.model = text(&msg["model"]).into();
                [row.input, row.output, row.read, row.write] = counts(
                    &msg["usage"],
                    [
                        "input_tokens",
                        "output_tokens",
                        "cache_read_input_tokens",
                        "cache_creation_input_tokens",
                    ],
                )?;
                // Claude 的 input 不含缓存分项，Gemini 与 Codex 则已经包含。
                row.input += row.read + row.write;
                row.total = row.input + row.output;
                format!("{}:{}", self.session, id)
            }
            "workbuddy" => return workbuddy::record(self, record),
            "gemini" => {
                if !matches!(kind, "" | "gemini") {
                    return Some(());
                }
                let u = if record["tokens"].is_object() {
                    &record["tokens"]
                } else {
                    &record["tokensSummary"]
                };
                if !u.is_object() {
                    return Some(());
                }
                row.at = parse_time()?;
                row.model = text(&record["model"]).into();
                let [i, ii, o, oo, c, cc, t, tt, tool, thoughts] = counts(
                    u,
                    [
                        "input",
                        "inputTokens",
                        "output",
                        "outputTokens",
                        "cached",
                        "cachedTokens",
                        "total",
                        "totalTokens",
                        "tool",
                        "thoughts",
                    ],
                )?;
                let first = |a, b| if a == 0 { b } else { a };
                row.input = first(i, ii) + tool;
                row.output = first(o, oo) + thoughts;
                row.read = first(c, cc);
                row.total = first(first(t, tt), row.input + row.output);
                if row.read > row.input {
                    return None;
                }
                record["id"]
                    .as_str()
                    .filter(|id| !id.is_empty())
                    .map(String::from)
                    .unwrap_or_else(|| format!("{}:{}", self.session, row.at))
            }
            _ => return None,
        };
        row.provider = provider.into();
        if let Some(inspection) = &mut self.inspection {
            row.evidence = Some(Box::new(inspection.finish(&row, record)));
            if provider == "claude" {
                // Claude 可将同一条回复拆为多个块，计量只取一次，工具类型需要合并。
                if let Some(old) = self.events.get_mut(&id) {
                    if let (Some(a), Some(b)) =
                        (&mut Arc::make_mut(old).evidence, &mut row.evidence)
                    {
                        a.tools.extend(&b.tools);
                        b.tools.clone_from(&a.tools);
                        b.prompt = a.prompt;
                    }
                }
            }
        }
        self.put(id, row);
        Some(())
    }

    fn read_file(
        &mut self,
        provider: &str,
        path: &Path,
        signature: &mut Signature,
    ) -> Result<(), ()> {
        if matches!(provider, "zcode" | "antigravity") {
            return database::read(provider, path, self);
        }
        let (mut file, meta) = open_log(path).map_err(|_| ())?;
        // 写入方尚未关闭文件时，Windows 目录项中的长度可能仍为 0。以读句柄看到的前缀为准。
        let size = meta.len();
        let lagging_entry =
            size != signature.size || meta.modified().ok() != Some(signature.modified);
        signature.size = size;
        signature.created = meta.created().ok();
        signature.modified = meta.modified().map_err(|_| ())?;
        if self.signature.as_ref() == Some(signature) {
            return Ok(());
        }
        if collector::compressed(path) {
            return self.read_snapshot(provider, path, file, size);
        }
        if path.extension().is_some_and(|s| s == "json") {
            const LIMIT: u64 = 16 * 1024 * 1024;
            if size > LIMIT {
                return Err(());
            }
            let mut bytes = Vec::with_capacity(size as usize);
            file.take(LIMIT + 1)
                .read_to_end(&mut bytes)
                .map_err(|_| ())?;
            if bytes.len() as u64 > LIMIT {
                return Err(());
            }
            let chat: Value = serde_json::from_slice(&bytes).map_err(|_| ())?;
            for message in chat["messages"].as_array().ok_or(())? {
                if self.record(provider, message).is_none() {
                    self.errors += 1
                }
            }
            return Ok(());
        }
        let prior = self
            .signature
            .as_ref()
            .filter(|old| old.created == signature.created)
            .and_then(|old| Some((old.size, self.boundary?)));
        let (digest, appended) = collector::boundary(&mut file, size, prior).map_err(|_| ())?;
        if self.signature.is_some() && !appended {
            *self = Self::for_file(path, self.grouped_codex);
        }
        self.lagging_entry = lagging_entry;
        self.boundary = Some(digest);
        file.seek(SeekFrom::Start(self.offset)).map_err(|_| ())?;
        self.read_lines(
            provider,
            BufReader::with_capacity(65536, file.take(size - self.offset)),
        )
    }

    fn read_snapshot(
        &mut self,
        provider: &str,
        path: &Path,
        file: File,
        size: u64,
    ) -> Result<(), ()> {
        collector::read_log(path, file.take(size), |input| {
            self.read_lines(
                provider,
                BufReader::with_capacity(size.clamp(1, 65536) as usize, input),
            )
            .map_err(|_| "日志不可读")
        })
        .map_err(|_| ())
    }

    fn read_lines(&mut self, provider: &str, mut reader: impl BufRead) -> Result<(), ()> {
        let mut buf = Vec::new();
        loop {
            buf.clear();
            let n = reader
                .by_ref()
                .take(MAX_LINE + 1)
                .read_until(b'\n', &mut buf)
                .map_err(|_| ())?;
            if n == 0 {
                break;
            }
            if n as u64 > MAX_LINE {
                let mut skipped = n;
                // 单行可能含超大工具输出，分块跳过并等到换行后才提交游标。
                while buf.last() != Some(&b'\n') {
                    buf.clear();
                    let more = reader
                        .by_ref()
                        .take(MAX_LINE)
                        .read_until(b'\n', &mut buf)
                        .map_err(|_| ())?;
                    if more == 0 {
                        return Ok(());
                    }
                    skipped += more;
                }
                self.errors += 1;
                self.offset += skipped as u64;
                if let Some(inspection) = &mut self.inspection {
                    inspection.reset();
                }
                self.timing = Timing {
                    last: self.timing.last,
                    ..Default::default()
                };
                continue;
            }
            if !buf.ends_with(b"\n") {
                break;
            }
            self.offset += n as u64;
            if buf.iter().all(|v| v.is_ascii_whitespace()) {
                continue;
            }
            if serde_json::from_slice::<Value>(&buf)
                .ok()
                .and_then(|v| self.record(provider, &v))
                .is_none()
            {
                if let Some(inspection) = &mut self.inspection {
                    inspection.reset();
                }
                self.errors += 1;
            }
        }
        Ok(())
    }
}

// 每个任务独占自己的结果槽，按原清单顺序交付。主线程也消费队列，线程不足时仍能读完。
fn read_logs<T: Send>(items: &mut [T], limit: usize, parse: impl Fn(&mut T) + Sync) {
    if items.len() < 2 || limit < 2 {
        return items.iter_mut().for_each(parse);
    }
    let workers = std::thread::available_parallelism()
        .map_or(1, usize::from)
        .min(limit)
        .min(items.len());
    let jobs = std::sync::Mutex::new(items.iter_mut());
    let read = || loop {
        let Some(item) = jobs.lock().unwrap().next() else {
            break;
        };
        parse(item);
    };
    std::thread::scope(|scope| {
        for _ in 1..workers {
            if std::thread::Builder::new()
                .spawn_scoped(scope, read)
                .is_err()
            {
                break;
            }
        }
        read();
    });
}

#[derive(Default)]
pub struct Scanner {
    pending_session: Option<report::recent::Selection>,
    archive_failed: bool,
    archived_snapshot: Option<u64>,
    // 时间用于显示和判断新鲜度。同秒修改、未变重查都不能靠时间识别内容。
    snapshot_id: u64,
    // 采集分组与逐笔明细分开，不能将分组当作可翻页的请求。
    collected: collector::Snapshot,
    details: Option<Box<Scanner>>,
    details_stale: bool,
    detail_deadline: Option<std::time::Instant>,
    session: Option<Arc<report::session::Session>>,
    session_indices: BTreeMap<String, report::session::Index>,
    #[cfg(windows)]
    dsh: Arc<std::sync::Mutex<report::Harness>>,
    files: HashMap<(String, PathBuf), Source>,
    // 文件缓存与排序索引共享不可变读数，单次追加无需复制全部记录的模型和项目字符串。
    rows: Vec<Arc<Row>>,
    choices: std::sync::OnceLock<BTreeMap<String, report::Choices>>,
    pages: Option<report::RecordPages>,
    daily: Option<report::DailyUsage>,
    #[cfg(windows)]
    ring: BTreeMap<String, report::recent::Cached>,
    errors: usize,
    last_scan: i64,
    scanned_roots: BTreeMap<String, PathBuf>,
    // 完整快照还要检查曾经关闭、现在重新启用的来源。显式单平台扫描只校验子集。
    full_scan: bool,
}

impl Scanner {
    pub fn codex_since(&self, start: i64, end: i64) -> Option<u64> {
        if self.errors > 0 {
            return None;
        }
        // 第一个采样分钟内可能包含采样前的请求，保持和旧版分钟统计一致。
        let lower = (start / 60 + 1) * 60000;
        let upper = end * 1000;
        let first = self.rows.partition_point(|r| r.at < lower);
        let total = self.rows[first..]
            .iter()
            .take_while(|r| r.at <= upper)
            .filter(|r| r.provider == "codex")
            .map(|r| r.total)
            .sum::<u64>();
        (total > 0).then_some(total)
    }
    fn invalidate_queries(&mut self) {
        // 切目录或扫描中断会重置 Scanner，旧窗口仍可能持有之前的标识。
        static NEXT: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(1);
        self.snapshot_id = NEXT.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        self.pages = None;
        self.daily = None;
        #[cfg(windows)]
        self.ring.clear();
        self.session = None;
        self.session_indices.clear();
        self.choices.take();
    }

    pub fn scan(&mut self, roots: &BTreeMap<String, PathBuf>) {
        self.scan_details(roots, false);
    }

    fn scan_details(&mut self, roots: &BTreeMap<String, PathBuf>, grouped_codex: bool) {
        let different_roots = self.scanned_roots != *roots;
        if self.scan_files(roots, grouped_codex) || different_roots {
            self.invalidate_queries();
        }
    }

    fn scan_files(&mut self, roots: &BTreeMap<String, PathBuf>, grouped_codex: bool) -> bool {
        let mut changed = self.errors != 0;
        self.full_scan = false;
        let mut next = HashMap::with_capacity(self.files.len());
        let mut rebuild = false;
        let mut appended = Vec::new();
        let mut fresh_codex = Vec::new();
        self.errors = 0;
        for (provider, root) in roots {
            if !root.is_dir() {
                continue;
            }
            let folders = match provider.as_str() {
                "codex" | "claude" | "workbuddy" | "gemini" | "antigravity" => {
                    collector::folders(provider, root)
                }
                // 逐笔读取只支持当前生效的 ZCode 主库，不遍历项目日志。
                "zcode" => vec![collector::zcode_db_dir(root).join("db.sqlite")],
                _ => continue,
            };
            for dir in folders {
                if !dir.exists() {
                    continue;
                }
                let depth = match provider.as_str() {
                    "antigravity" => 1,
                    "gemini" => 4,
                    _ => usize::MAX,
                };
                for item in WalkDir::new(&dir).max_depth(depth).follow_root_links(false) {
                    let Ok(entry) = item else {
                        self.errors += 1;
                        continue;
                    };
                    if !entry.file_type().is_file() {
                        continue;
                    }
                    let path = entry.path();
                    let extension = path.extension().and_then(|s| s.to_str()).unwrap_or("");
                    let valid = match provider.as_str() {
                        "zcode" => extension == "sqlite",
                        "antigravity" => extension == "db",
                        "codex" | "claude" => {
                            extension == "jsonl" || collector::jsonl_stem(path).is_some()
                        }
                        "gemini" => {
                            path.strip_prefix(&dir)
                                .ok()
                                .and_then(|p| p.components().nth(1))
                                .is_some_and(|s| s.as_os_str() == "chats")
                                && (extension == "jsonl"
                                    || (extension == "json"
                                        && entry
                                            .file_name()
                                            .to_string_lossy()
                                            .starts_with("session-")))
                        }
                        _ => extension == "jsonl",
                    };
                    if !valid {
                        continue;
                    }
                    let Ok(meta) = entry.metadata() else {
                        self.errors += 1;
                        continue;
                    };
                    let Ok(modified) = meta.modified() else {
                        self.errors += 1;
                        continue;
                    };
                    let wal = if matches!(extension, "db" | "sqlite") {
                        fs::metadata(path.with_extension(format!("{extension}-wal")))
                            .ok()
                            .and_then(|m| Some((m.modified().ok()?, m.len())))
                    } else {
                        None
                    };
                    let mut signature = Signature {
                        created: meta.created().ok(),
                        modified,
                        size: meta.len(),
                        wal,
                    };
                    let key = (provider.clone(), path.to_owned());
                    let mut source = self.files.remove(&key).unwrap_or_default();
                    if provider == "codex" && source.grouped_codex != grouped_codex {
                        source.signature = None;
                    }
                    // 只对曾观察到目录滞后或仍有残行的文件补查属性，静止的历史日志只需一次目录枚举。
                    let pending = extension == "jsonl"
                        && (source.lagging_entry || source.offset < signature.size);
                    if source.signature.as_ref() != Some(&signature) || pending {
                        // 即使没有增加 Token，续写上下文或修复残行也可能改变会话明细。
                        changed = true;
                        let had_events = !source.events.is_empty();
                        let may_append = extension == "jsonl"
                            && source.signature.as_ref().is_some_and(|old| {
                                old.created == signature.created && signature.size >= old.size
                            });
                        if !may_append {
                            if provider == "codex" {
                                rebuild |= had_events;
                                fresh_codex.push((key, signature, None));
                                continue;
                            }
                            source = Source::for_file(path, false);
                        }
                        if source.read_file(provider, path, &mut signature).is_err() {
                            rebuild |= had_events;
                            self.errors += 1;
                            continue;
                        }
                        // 重写后即使没有有效记录也要移除旧记录。只有单文件且全晚于旧末行
                        // 才能跳过去重，按变更键取行，不再遍历该会话全部历史。
                        rebuild |= had_events && source.signature.is_none();
                        match std::mem::take(&mut source.changes) {
                            Changes::None => {}
                            Changes::Append(ids)
                                if !rebuild
                                    && appended.is_empty()
                                    && self.rows.last().is_some_and(|last| {
                                        ids.iter().all(|id| source.events[id].at > last.at)
                                    }) =>
                            {
                                appended.extend(ordered_events(
                                    ids.iter().map(|id| (id, &source.events[id])),
                                ));
                            }
                            _ => rebuild = true,
                        }
                        source.signature = Some(signature);
                    }
                    self.errors += source.errors;
                    next.insert(key, source);
                }
            }
        }
        if !fresh_codex.is_empty() {
            // 会话之间计时独立。先读大文件，文件内仍按原顺序处理，最后统一去重。
            fresh_codex.sort_unstable_by_key(|(_, sig, _)| std::cmp::Reverse(sig.size));
            read_logs(
                &mut fresh_codex,
                6,
                |((provider, path), signature, result)| {
                    let mut source = Source::for_file(path, grouped_codex);
                    if source.read_file(provider, path, signature).is_ok() {
                        *result = Some(source);
                    }
                },
            );
            for (key, signature, result) in fresh_codex {
                let Some(mut source) = result else {
                    self.errors += 1;
                    continue;
                };
                rebuild |= !source.events.is_empty();
                source.changes = Changes::None;
                source.signature = Some(signature);
                self.errors += source.errors;
                next.insert(key, source);
            }
        }
        rebuild |= !self.files.is_empty();
        self.files = next;
        self.scanned_roots.clone_from(roots);
        self.last_scan = Utc::now().timestamp();
        if rebuild {
            self.index_files();
        } else if !appended.is_empty() {
            self.choices.take();
            self.rows.extend(appended);
        }
        changed || rebuild || self.errors != 0
    }

    fn index_files(&mut self) {
        self.choices.take();
        // 单文件内已经按事件键去重。打开单个会话时可直接排序，不再分配同样大的去重表。
        if self.files.len() == 1 {
            let source = self.files.values().next().unwrap();
            self.rows = ordered_events(source.events.iter()).collect();
            return;
        }
        // 归档、分支和流式重放可重复同一条记录，只保留最大有效读数。
        let mut unique =
            HashMap::with_capacity(self.files.values().map(|file| file.events.len()).sum());
        // 相同事件且用量相同的副本按固定路径顺序选取，避免重扫时随机切换元数据。
        let mut files: Vec<_> = self.files.iter().collect();
        files.sort_unstable_by_key(|(key, _)| std::cmp::Reverse(*key));
        for (_, source) in files {
            for (id, row) in &source.events {
                let old = unique.entry((&row.provider, id)).or_insert(row);
                if row.total > old.total {
                    *old = row
                }
            }
        }
        self.rows = ordered_events(unique.into_iter().map(|((_, id), row)| (id, row))).collect();
    }
}

// 毫秒时间不是唯一键。全量去重和追加共用次序，同一条记录才不会在重建时换页。
fn ordered_events<'a>(
    events: impl Iterator<Item = (&'a String, &'a Arc<Row>)>,
) -> impl Iterator<Item = Arc<Row>> + 'a {
    let mut ordered: Vec<_> = events.collect();
    ordered.sort_unstable_by_key(|(id, row)| (row.at, &row.provider, *id));
    ordered.into_iter().map(|(_, row)| row.clone())
}

#[cfg(test)]
mod tests;
