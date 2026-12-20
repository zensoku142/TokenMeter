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

mod database;
pub mod report;
const MAX_LINE: u64 = 2 * 1024 * 1024;

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
struct Row {
    // 仅供进程内统计分组，原始会话和日志路径不发送给 WebView。
    #[serde(skip)]
    session_tag: u64,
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

#[derive(Default)]
struct Source {
    signature: Option<Signature>,
    offset: u64,
    session: String,
    project: String,
    model: String,
    previous: [u64; 4],
    events: HashMap<String, Arc<Row>>,
    events_changed: bool,
    timing: Timing,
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
    fn put(&mut self, event: String, mut row: Row) {
        if row.total == 0 {
            return;
        }
        if self
            .events
            .get(&event)
            .is_none_or(|old| old.total < row.total)
        {
            if row.session_tag == 0 {
                row.session_tag = session_tag(&self.session);
            }
            self.events.insert(event, Arc::new(row));
            self.events_changed = true;
        }
    }

    fn record(&mut self, provider: &str, record: &Value) -> Option<()> {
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
                            self.session = session.into()
                        }
                        self.project = project(text(&p["cwd"]));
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
                let total = &info["total_token_usage"];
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
                if current == self.previous {
                    return Some(());
                }
                row.at = stamp?;
                let last = &info["last_token_usage"];
                // 续聊首条可能带入整段历史。优先采用完整的单次用量，再按累计值差分。
                let delta = if current[3] < self.previous[3] {
                    current
                } else {
                    std::array::from_fn(|i| current[i].saturating_sub(self.previous[i]))
                };
                let actual = counts(last, fields)
                    .filter(|_| fields.iter().all(|k| last.get(*k).is_some()))
                    .unwrap_or(delta);
                [row.input, row.output, row.read, row.total] = actual;
                self.previous = current;
                row.model = self.model.clone();
                row.project = self.project.clone();
                self.timing.finish(&mut row);
                format!(
                    "{}:{}:{}",
                    self.session,
                    text(&record["timestamp"]),
                    current[3]
                )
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
                    self.session = session.into()
                }
                if let Some(dir) = record["cwd"].as_str() {
                    self.project = project(dir)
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
        self.put(id, row);
        Some(())
    }

    fn read_file(&mut self, provider: &str, path: &Path) -> Result<(), ()> {
        if matches!(provider, "zcode" | "antigravity") {
            return database::read(provider, path, self);
        }
        let file = File::open(path).map_err(|_| ())?;
        if path.extension().is_some_and(|s| s == "json") {
            if file.metadata().map_err(|_| ())?.len() > 16 * 1024 * 1024 {
                return Err(());
            }
            let chat: Value = serde_json::from_reader(BufReader::new(file)).map_err(|_| ())?;
            for message in chat["messages"].as_array().ok_or(())? {
                if self.record(provider, message).is_none() {
                    self.errors += 1
                }
            }
            return Ok(());
        }
        let mut reader = BufReader::with_capacity(65536, file);
        reader.seek(SeekFrom::Start(self.offset)).map_err(|_| ())?;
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
                self.errors += 1;
            }
        }
        Ok(())
    }
}

#[derive(Default)]
pub struct Scanner {
    dsh: Arc<std::sync::Mutex<crate::tasks::dsh::UsageCache>>,
    files: HashMap<(String, PathBuf), Source>,
    // 文件缓存与排序索引共享不可变读数，单次追加无需复制全部记录的模型和项目字符串。
    rows: Vec<Arc<Row>>,
    choices: std::sync::OnceLock<BTreeMap<String, report::Choices>>,
    pages: Option<report::RecordPages>,
    daily: Option<report::DailyUsage>,
    errors: usize,
    last_scan: i64,
    scanned_roots: BTreeMap<String, PathBuf>,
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
    pub fn scan(&mut self, roots: &BTreeMap<String, PathBuf>) {
        // 只复用同一次扫描的结果，重扫时也要重新读取本地时区和异常数。
        self.pages = None;
        self.daily = None;
        let mut next = HashMap::new();
        let mut changed = false;
        self.errors = 0;
        for (provider, root) in roots {
            if !root.is_dir() {
                continue;
            }
            let folders: Vec<_> = match provider.as_str() {
                "codex" => vec![root.join("sessions"), root.join("archived_sessions")],
                "claude" => vec![root.join("projects")],
                "zcode" => vec![if root.join("cli/db/db.sqlite").is_file() {
                    root.join("cli/db/db.sqlite")
                } else {
                    root.join("db/db.sqlite")
                }],
                "gemini" => vec![root.join("tmp")],
                "antigravity" => [
                    "antigravity",
                    "antigravity-ide",
                    "antigravity-cli",
                    "antigravity-acp",
                ]
                .map(|c| root.join(c).join("conversations"))
                .to_vec(),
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
                    let signature = Signature {
                        created: meta.created().ok(),
                        modified,
                        size: meta.len(),
                        wal,
                    };
                    let key = (provider.clone(), path.to_owned());
                    let mut source = self.files.remove(&key).unwrap_or_default();
                    if source.signature.as_ref() != Some(&signature) {
                        let append = extension == "jsonl"
                            && source.signature.as_ref().is_some_and(|old| {
                                old.created == signature.created && signature.size > old.size
                            });
                        if !append {
                            changed |= !source.events.is_empty();
                            source = Source {
                                session: path.to_string_lossy().into_owned(),
                                ..Default::default()
                            }
                        }
                        if source.read_file(provider, path).is_err() {
                            changed |= !source.events.is_empty();
                            self.errors += 1;
                            continue;
                        }
                        // 工具输出、半行和重复结算只推进文件游标，无需对所有历史重新去重和排序。
                        changed |= std::mem::take(&mut source.events_changed);
                        source.signature = Some(signature);
                    }
                    self.errors += source.errors;
                    next.insert(key, source);
                }
            }
        }
        changed |= !self.files.is_empty();
        self.files = next;
        self.scanned_roots.clone_from(roots);
        self.last_scan = Utc::now().timestamp();
        if !changed {
            return;
        }
        // 归档、分支和流式重放可重复同一条记录，只保留最大有效读数。
        let mut unique =
            HashMap::with_capacity(self.files.values().map(|file| file.events.len()).sum());
        for source in self.files.values() {
            for (id, row) in &source.events {
                let old = unique.entry((&row.provider, id)).or_insert(row);
                if row.total > old.total {
                    *old = row
                }
            }
        }
        // 只有扫描结果改变才需要重建筛选选项，单纯的额度采样无需建立此索引。
        self.choices.take();
        self.rows = unique.into_values().cloned().collect();
        self.rows.sort_by_key(|row| row.at);
    }
}

#[cfg(test)]
mod tests;
