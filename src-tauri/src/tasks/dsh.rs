//! DeepSeek Harness 的桌面端与 CLI 共用会话库。只读元数据，绝不打开凭据或写入 DSH 配置。
use super::{activity, project, LocalTask, Status};
use chrono::{DateTime, Local};
use serde::Deserialize;
use std::{
    collections::{BTreeMap, HashMap},
    fs::{self, OpenOptions},
    io::{self, BufRead, BufReader, Read, Seek, SeekFrom},
    os::windows::fs::{MetadataExt, OpenOptionsExt},
    path::{Path, PathBuf},
    time::{Duration, SystemTime},
};
use windows_sys::Win32::Storage::FileSystem::{
    FILE_ATTRIBUTE_REPARSE_POINT, FILE_FLAG_OPEN_REPARSE_POINT,
};

const MAX_BATCH: u64 = 32 * 1024 * 1024;
const MAX_COUNT: u64 = (1 << 53) - 1;
const LIVE_WINDOW: Duration = Duration::from_secs(30 * 60);

#[derive(Clone, Copy, PartialEq)]
struct Stamp {
    created: u64,
    modified: SystemTime,
    size: u64,
}

fn generation(name: &str) -> Option<u32> {
    let plain = name.strip_suffix(".zstd").unwrap_or(name);
    let base = plain.strip_suffix(".jsonl")?;
    if base == "session" {
        return Some(0);
    }
    let suffix = base.strip_prefix("session.v")?;
    let n = suffix.parse::<u32>().ok()?;
    (n > 0 && n.to_string() == suffix).then_some(n)
}

fn regular(path: &Path) -> bool {
    fs::symlink_metadata(path)
        .is_ok_and(|m| m.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT == 0)
}

fn logs(home: &Path, recent: bool) -> (Vec<(PathBuf, Stamp)>, usize) {
    let root = home.join("sessions");
    if !home.is_absolute() || !regular(home) || !root.exists() || !regular(&root) {
        return (vec![], 0);
    }
    let mut issues = 0;
    let mut files = HashMap::new();
    // 迁移后旧代仍会保留。每个会话只选最高代，不能把同一份历史累加多次。
    for entry in walkdir::WalkDir::new(root)
        .max_depth(3)
        .follow_root_links(false)
        .into_iter()
        .filter_entry(|e| !e.file_type().is_dir() || regular(e.path()))
    {
        let Ok(entry) = entry else {
            issues += 1;
            continue;
        };
        if entry.depth() != 3 || !entry.file_type().is_file() {
            continue;
        }
        let Some(version) = entry.file_name().to_str().and_then(generation) else {
            continue;
        };
        let Ok(meta) = entry.metadata() else {
            issues += 1;
            continue;
        };
        if meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0 {
            continue;
        }
        let stamp = Stamp {
            created: meta.creation_time(),
            modified: meta.modified().unwrap_or(SystemTime::UNIX_EPOCH),
            size: meta.len(),
        };
        let Some(session) = entry.path().parent().and_then(Path::file_name) else {
            continue;
        };
        let key = (version, stamp.modified);
        let current = files
            .entry(session.to_owned())
            .or_insert_with(|| (key, entry.path().to_owned(), stamp));
        if key > current.0 {
            *current = (key, entry.into_path(), stamp);
        }
    }
    let mut result: Vec<_> = files
        .into_values()
        .filter_map(|((version, _), path, stamp)| {
            if version > 4 {
                issues += 1;
                return None;
            }
            Some((path, stamp))
        })
        .collect();
    if recent {
        // 先选定每个会话的最高代，再排除过期日志，避免误读较新修改的旧代。
        result.retain(|(_, stamp)| stamp.modified.elapsed().unwrap_or_default() < LIVE_WINDOW);
        result.sort_unstable_by(|a, b| b.1.modified.cmp(&a.1.modified).then_with(|| a.0.cmp(&b.0)));
        result.truncate(128);
    }
    (result, issues)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Header {
    #[serde(rename = "type")]
    kind: String,
    version: u32,
    id: String,
    cwd: Option<String>,
    #[serde(default)]
    is_seeded: bool,
    seed_length: Option<u64>,
}

#[derive(Deserialize)]
struct Event<'a> {
    #[serde(rename = "type")]
    kind: &'a str,
    time: i64,
    seq: u64,
}

#[derive(Deserialize)]
struct Row<T> {
    data: T,
}

// serde 忽略所有未声明的字段，包括消息、流式片段、工具参数和输出。
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Data {
    turn: Option<u64>,
    title: Option<String>,
    model: Option<String>,
    header: Option<Request>,
    name: Option<String>,
    tool_name: Option<String>,
    id: Option<String>,
    usage: Option<Usage>,
    inherited: Option<bool>,
}

#[derive(Deserialize)]
struct Request {
    config: Model,
}

#[derive(Deserialize)]
struct Model {
    model: Option<String>,
}

#[derive(Deserialize)]
struct End {
    turn: u64,
    reason: Reason,
}

#[derive(Deserialize)]
#[serde(untagged)]
enum Reason {
    Object { kind: String },
    Legacy(String),
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Usage {
    total_tokens: Option<u64>,
    input_tokens: Option<u64>,
    output_tokens: Option<u64>,
    cache_read_tokens: Option<u64>,
    cache_write_tokens: Option<u64>,
}

impl Usage {
    fn total(self) -> Option<u64> {
        // DSH 的 inputTokens 不含缓存，reasoningTokens 已算在输出内。缺失项目不能补零。
        let parts = [
            self.input_tokens,
            self.output_tokens,
            self.cache_read_tokens,
            self.cache_write_tokens,
        ];
        let sum = parts
            .iter()
            .flatten()
            .try_fold(0_u64, |s, n| s.checked_add(*n))?;
        let exact = parts.iter().all(Option::is_some);
        let count = self.total_tokens.or(exact.then_some(sum))?;
        (count <= MAX_COUNT && count >= sum && (!exact || count == sum)).then_some(count)
    }
}

fn tool(name: &str) -> &'static str {
    match name {
        "bash" | "pwsh" | "powershell" | "run_command" => "shell",
        "read" | "view" | "list" => "read",
        "str_replace_editor" | "write" | "edit" => "edit",
        "grep" | "glob" | "find" => "search",
        _ => activity::tool(name),
    }
}

#[derive(Default)]
struct Cursor {
    stamp: Option<Stamp>,
    offset: u64,
    seq: Option<u64>,
    seeded: bool,
    inherited: u64,
    task: LocalTask,
    // 结束事件本身的序号和毫秒时间。之后修改标题等元数据不会更新这个标记。
    ended: Option<(u64, i64)>,
    pending: Vec<(String, &'static str)>,
    days: BTreeMap<String, u64>,
    issues: usize,
}

impl Cursor {
    fn event(&mut self, line: &[u8]) -> Option<bool> {
        let event: Event = serde_json::from_slice(line).ok()?;
        if self.seq.is_some_and(|seq| event.seq <= seq) {
            return Some(false);
        }
        self.seq = Some(event.seq);
        if event.seq < self.inherited {
            return Some(false);
        }
        if event.kind == "session/end-seed" {
            if serde_json::from_slice::<Row<Data>>(line)
                .ok()?
                .data
                .inherited
                == Some(true)
            {
                // 分叉会话可能含多个祖先的种子段。最后一个 inherited 标记之前均属于原会话。
                self.seeded = false;
                self.ended = None;
                self.task = LocalTask {
                    session: self.task.session.clone(),
                    project: self.task.project.clone(),
                    ..Default::default()
                };
                self.pending.clear();
                self.days.clear();
            }
            return Some(false);
        }
        if self.seeded {
            return Some(false);
        }
        let at = DateTime::from_timestamp_millis(event.time)?;
        let task = &mut self.task;
        if event.kind == "turn/end" {
            let end = serde_json::from_slice::<Row<End>>(line).ok()?.data;
            if task.turn != end.turn.to_string() || !task.state.active() {
                return Some(false);
            }
            let (Reason::Object { kind } | Reason::Legacy(kind)) = end.reason;
            task.state = match kind.as_str() {
                "completed" => Status::Completed,
                "aborted" | "interrupted" | "blocked" => Status::Interrupted,
                "error" | "max-tokens" => Status::Failed,
                _ => Status::Stale,
            };
            self.ended = Some((event.seq, event.time));
            self.pending.clear();
        } else {
            if !matches!(
                event.kind,
                "turn/start"
                    | "session/title"
                    | "request/header"
                    | "request/context"
                    | "model/selection"
                    | "assistant/message"
                    | "tool/call"
                    | "tool/result"
                    | "approval/asked"
                    | "approval/decided"
            ) {
                return Some(false);
            }
            let data = serde_json::from_slice::<Row<Data>>(line).ok()?.data;
            if event.kind != "turn/start" && data.turn.is_some_and(|n| n.to_string() != task.turn) {
                return Some(false);
            }
            match event.kind {
                "turn/start" => {
                    self.ended = None;
                    task.turn = data.turn?.to_string();
                    task.started = at.timestamp();
                    task.state = Status::Running;
                    task.turn_total = None;
                    task.tool.clear();
                    self.pending.clear();
                }
                "session/title" => {
                    // 改名不代表任务恢复运行，也不能延长已过期的活动时间。
                    task.title = activity::clean(&data.title?, 80);
                    return Some(true);
                }
                "request/header" | "request/context" | "model/selection" => {
                    let name = data.model.or_else(|| data.header?.config.model)?;
                    if name.len() <= 96
                        && name
                            .chars()
                            .all(|c| c.is_ascii_alphanumeric() || "-_.:/+".contains(c))
                    {
                        task.model = name;
                    }
                }
                "assistant/message" => {
                    let Some(usage) = data.usage else {
                        return Some(false);
                    };
                    let amount = usage.total()?;
                    let day = at.with_timezone(&Local).format("%Y-%m-%d").to_string();
                    let daily = self.days.entry(day).or_default();
                    *daily = daily.saturating_add(amount);
                    task.turn_total = Some(task.turn_total.unwrap_or(0).saturating_add(amount));
                    task.total = Some(task.total.unwrap_or(0).saturating_add(amount));
                }
                _ if !task.state.active() => return Some(false),
                "tool/call" if self.pending.is_empty() => task.tool = tool(&data.name?).into(),
                "approval/asked" => {
                    let id = data.id.filter(|id| !id.is_empty() && id.len() <= 256)?;
                    if self.pending.len() >= 64 {
                        return None;
                    }
                    self.pending.push((id, tool(&data.tool_name?)));
                    task.state = Status::Approval;
                    task.tool = self.pending.last()?.1.into();
                }
                "approval/decided" => {
                    // 审计事件没有 turn 字段，按 approval id 成对清理，不能用其他工具事件代替决定。
                    let id = data.id?;
                    self.pending.retain(|(known, _)| known != &id);
                    if let Some((_, name)) = self.pending.last() {
                        task.tool = (*name).into();
                    } else {
                        task.state = Status::Running;
                    }
                }
                _ => {}
            }
        }
        task.updated = task.updated.max(at.timestamp());
        Some(true)
    }

    fn read(&mut self, path: &Path, stamp: Stamp) -> io::Result<bool> {
        if self.stamp == Some(stamp) {
            return Ok(false);
        }
        if self.offset > stamp.size
            || self
                .stamp
                .is_some_and(|old| old.created != stamp.created || old.size >= stamp.size)
        {
            *self = Self::default();
        }
        let mut file = OpenOptions::new()
            .read(true)
            .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT)
            .open(path)?;
        if file.metadata()?.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0 {
            return Err(io::ErrorKind::InvalidInput.into());
        }
        file.seek(SeekFrom::Start(self.offset))?;
        let mut input = BufReader::new(file.take(stamp.size - self.offset));
        let compressed = path.extension().is_some_and(|ext| ext == "zstd");
        let mut changed = false;
        let mut batch = Vec::new();
        while !input.fill_buf()?.is_empty() {
            let budget = MAX_BATCH + 1 - batch.len() as u64;
            if compressed {
                // 只提交完整 zstd 帧，校验和或尾帧尚未落盘时不能提前发出任务完成或重复计费。
                let mut frame = zstd::Decoder::with_buffer(&mut input)?.single_frame();
                frame.window_log_max(25)?;
                if let Err(e) = frame.take(budget).read_to_end(&mut batch) {
                    if e.kind() == io::ErrorKind::UnexpectedEof {
                        break;
                    }
                    return Err(e);
                }
            } else {
                (&mut input).take(budget).read_until(b'\n', &mut batch)?;
            }
            if batch.len() as u64 > MAX_BATCH {
                return Err(io::ErrorKind::InvalidData.into());
            }
            if !batch.ends_with(b"\n") {
                continue;
            }
            for line in batch.split(|&b| b == b'\n').filter(|l| !l.is_empty()) {
                if self.task.session.is_empty() {
                    let header: Header = serde_json::from_slice(line)?;
                    if header.kind != "session"
                        || header.id.is_empty()
                        || header.id.len() > 256
                        || Some(header.version)
                            != path.file_name().and_then(|s| generation(s.to_str()?))
                    {
                        return Err(io::ErrorKind::InvalidData.into());
                    }
                    self.task.session = header.id;
                    self.task.project = project(header.cwd.as_deref().unwrap_or_default());
                    self.seeded = header.is_seeded;
                    self.inherited = header.seed_length.unwrap_or_default();
                } else if let Some(update) = self.event(line) {
                    changed |= update;
                } else {
                    self.issues += 1;
                }
            }
            self.offset = stamp.size - input.get_ref().limit() - input.buffer().len() as u64;
            batch.clear();
        }
        self.stamp = Some(stamp);
        Ok(changed && !self.task.turn.is_empty())
    }
}

#[derive(Default)]
pub(crate) struct Scanner {
    files: HashMap<PathBuf, Cursor>,
    last_scan: Option<i64>,
}
impl Scanner {
    // 复用已有的增量解压和轮次判断。细环只取时间和状态，不返回会话信息。
    pub(crate) fn ring_turns(
        &mut self,
        home: &Path,
    ) -> impl Iterator<Item = (i64, bool, bool)> + '_ {
        self.scan(home);
        self.files.values().filter_map(|cursor| {
            let task = &cursor.task;
            (task.state != Status::Stale && !task.turn.is_empty()).then_some((
                task.updated * 1000,
                task.state.active(),
                task.state == Status::Approval,
            ))
        })
    }

    pub(super) fn scan(&mut self, home: &Path) -> Vec<LocalTask> {
        let now = Local::now().timestamp_millis();
        let since = self.last_scan.replace(now);
        let (files, _) = logs(home, true);
        let mut changed = Vec::new();
        let mut previous = std::mem::take(&mut self.files);
        for (path, stamp) in files {
            let mut cursor = previous.remove(&path).unwrap_or_default();
            let tracked = cursor.stamp.is_some_and(|old| old.created == stamp.created);
            let prior_end = cursor.ended;
            if cursor.read(&path, stamp).unwrap_or(false)
                && now / 1000 - cursor.task.updated < LIVE_WINDOW.as_secs() as i64
            {
                // 首扫只恢复活动任务。已有任务的收尾可能延迟落盘，短任务则可能在两次扫描间完整结束。
                let finished = since.is_some_and(|start| {
                    cursor.ended != prior_end
                        && cursor.ended.is_some_and(|(_, at)| tracked || at >= start)
                        && cursor.task.state != Status::Stale
                });
                if cursor.task.state.active() || finished {
                    changed.push(cursor.task.clone());
                }
            }
            self.files.insert(path, cursor);
        }
        changed
    }
}

// 顶部与主窗口共用只含日期和数量的缓存，避免每次展开都解压全部历史。
#[derive(Default)]
pub(crate) struct UsageCache {
    files: HashMap<PathBuf, Daily>,
}

struct Daily {
    stamp: Stamp,
    days: BTreeMap<String, u64>,
    issues: usize,
}

impl UsageCache {
    pub(crate) fn usage(
        &mut self,
        home: &Path,
        start: &str,
        end: &str,
    ) -> (BTreeMap<String, u64>, usize) {
        let (files, mut issues) = logs(home, false);
        let mut days = BTreeMap::<String, u64>::new();
        let mut previous = std::mem::take(&mut self.files);
        for (path, stamp) in files {
            let snapshot = if let Some(cached) = previous.remove(&path).filter(|s| s.stamp == stamp)
            {
                cached
            } else {
                let mut cursor = Cursor::default();
                if cursor.read(&path, stamp).is_err() {
                    issues += 1;
                    continue;
                }
                Daily {
                    stamp,
                    days: cursor.days,
                    issues: cursor.issues,
                }
            };
            issues += snapshot.issues;
            for (date, amount) in &snapshot.days {
                if date.as_str() >= start && date.as_str() <= end {
                    let n = days.entry(date.clone()).or_default();
                    *n = n.saturating_add(*amount);
                }
            }
            self.files.insert(path, snapshot);
        }
        (days, issues)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{json, Value};
    use std::io::Write;

    // 同组事件使用刚过去的完整一分钟，保证在活动时间窗内且不跨本地日界线。
    static AT: std::sync::LazyLock<i64> =
        std::sync::LazyLock::new(|| (Local::now().timestamp() / 60 - 1) * 60_000);

    fn event(seq: u64, kind: &str, data: Value) -> Value {
        json!({"type":kind,"time":*AT + seq as i64 * 1000,"seq":seq,"data":data})
    }

    fn header(id: &str, version: u32) -> Value {
        json!({"type":"session","id":id,"version":version,"createdAt":*AT,
            "cwd":r"C:\private\项目","isSeeded":false,"delegationDepth":0})
    }

    fn lines(events: &[Value]) -> Vec<u8> {
        let mut buf = Vec::new();
        for entry in events {
            writeln!(&mut buf, "{entry}").unwrap();
        }
        buf
    }

    fn frame(events: &[Value]) -> Vec<u8> {
        zstd::stream::encode_all(lines(events).as_slice(), 1).unwrap()
    }

    fn append(file: &Path, data: &[u8]) {
        OpenOptions::new()
            .append(true)
            .open(file)
            .unwrap()
            .write_all(data)
            .unwrap();
    }

    #[test]
    fn live_scan_ignores_old_history_but_usage_still_spans_years() {
        use chrono::TimeZone;

        let home = tempfile::tempdir().unwrap();
        let dir = home.path().join("sessions/project/old");
        fs::create_dir_all(&dir).unwrap();
        let file = dir.join("session.v4.jsonl");
        let before = Local
            .with_ymd_and_hms(2023, 12, 31, 12, 0, 0)
            .unwrap()
            .timestamp_millis();
        let after = Local
            .with_ymd_and_hms(2024, 1, 1, 12, 0, 0)
            .unwrap()
            .timestamp_millis();
        fs::write(&file, lines(&[
            header("old",4),
            json!({"type":"turn/start","seq":0,"time":before,"data":{"turn":1}}),
            json!({"type":"assistant/message","seq":1,"time":before,"data":{"turn":1,"usage":{"totalTokens":17}}}),
            json!({"type":"assistant/message","seq":2,"time":after,"data":{"turn":1,"usage":{"totalTokens":31}}}),
        ])).unwrap();
        let set_age = |age| {
            OpenOptions::new()
                .write(true)
                .open(&file)
                .unwrap()
                .set_modified(SystemTime::now() - age)
                .unwrap()
        };
        set_age(Duration::from_secs(3600));
        let mut scanner = Scanner::default();
        assert!(scanner.scan(home.path()).is_empty());
        assert!(scanner.files.is_empty());
        set_age(Duration::ZERO);
        assert!(scanner.scan(home.path()).is_empty());
        append(
            &file,
            &lines(&[event(3, "session/title", json!({"title":"renamed"}))]),
        );
        assert!(scanner.scan(home.path()).is_empty());
        assert_eq!(
            UsageCache::default().usage(home.path(), "2023-12-31", "2024-01-01"),
            (
                BTreeMap::from([("2023-12-31".into(), 17), ("2024-01-01".into(), 31)]),
                0
            )
        );
    }

    #[test]
    fn baseline_skips_settled_turns_and_metadata_changes_do_not_replay_them() {
        let home = tempfile::tempdir().unwrap();
        let mut files = vec![];
        for id in ["completed", "error", "aborted"] {
            let dir = home.path().join("sessions/project").join(id);
            fs::create_dir_all(&dir).unwrap();
            let file = dir.join("session.v4.jsonl");
            fs::write(
                &file,
                lines(&[
                    header(id, 4),
                    event(0, "turn/start", json!({"turn":1})),
                    event(1, "turn/end", json!({"turn":1,"reason":{"kind":id}})),
                ]),
            )
            .unwrap();
            files.push(file);
        }
        let mut scanner = Scanner::default();
        assert!(scanner.scan(home.path()).is_empty());
        for file in files {
            append(
                &file,
                &lines(&[event(2, "session/title", json!({"title":"new title"}))]),
            );
        }
        assert!(scanner.scan(home.path()).is_empty());
    }

    #[test]
    fn turn_started_and_finished_between_polls_is_reported_once() {
        let home = tempfile::tempdir().unwrap();
        let mut scanner = Scanner::default();
        assert!(scanner.scan(home.path()).is_empty());
        let dir = home.path().join("sessions/project/short");
        fs::create_dir_all(&dir).unwrap();
        let file = dir.join("session.v4.jsonl.zstd");
        let now = Local::now().timestamp_millis();
        fs::write(&file,frame(&[
            header("short",4),
            json!({"type":"turn/start","seq":0,"time":now,"data":{"turn":1}}),
            json!({"type":"turn/end","seq":1,"time":now,"data":{"turn":1,"reason":{"kind":"completed"}}}),
        ])).unwrap();
        let rows = scanner.scan(home.path());
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0].state, Status::Completed);
        append(
            &file,
            &frame(&[event(2, "session/title", json!({"title":"renamed"}))]),
        );
        assert!(scanner.scan(home.path()).is_empty());
    }

    #[test]
    fn compressed_live_updates_wait_for_complete_frames_and_keep_approvals_separate() {
        let home = tempfile::tempdir().unwrap();
        let base = home.path().join("sessions/--project--/session-1");
        fs::create_dir_all(&base).unwrap();
        let file = base.join("session.v4.jsonl.zstd");
        fs::write(&file, frame(&[header("session-1", 4)])).unwrap();
        let mut scanner = Scanner::default();
        assert!(scanner.scan(home.path()).is_empty());
        append(
            &file,
            &frame(&[
                event(0, "session/title", json!({"title":"同时运行"})),
                event(1, "turn/start", json!({"turn":1})),
                event(
                    2,
                    "request/header",
                    json!({"header":{"config":{"model":"deepseek-v4"}}}),
                ),
                event(
                    3,
                    "assistant/message",
                    json!({"turn":1,"message":{"content":"private response"},"usage":{"totalTokens":123}}),
                ),
                event(
                    4,
                    "tool/call",
                    json!({"turn":1,"name":"bash","arguments":"private command"}),
                ),
                event(
                    5,
                    "approval/asked",
                    json!({"toolName":"bash","id":"a","reason":"private reason"}),
                ),
                event(6, "approval/asked", json!({"toolName":"read","id":"b"})),
                event(
                    7,
                    "approval/decided",
                    json!({"id":"b","outcome":"rejected"}),
                ),
                event(
                    8,
                    "tool/result",
                    json!({"turn":1,"message":{"content":"private output"}}),
                ),
            ]),
        );
        let task = scanner.scan(home.path()).pop().unwrap();
        assert_eq!(task.state, Status::Approval);
        assert_eq!(task.project, "项目");
        assert_eq!(task.title, "同时运行");
        assert_eq!(task.tool, "shell");
        assert_eq!(task.started, *AT / 1000 + 1);
        assert_eq!(task.model, "deepseek-v4");
        assert!(!serde_json::to_string(&task).unwrap().contains("private"));
        assert!(scanner.scan(home.path()).is_empty());

        append(
            &file,
            &frame(&[event(
                9,
                "approval/decided",
                json!({"id":"a","outcome":"allowed-once"}),
            )]),
        );
        assert_eq!(scanner.scan(home.path())[0].state, Status::Running);
        let last = frame(&[
            event(
                10,
                "assistant/message",
                json!({"turn":1,"usage":{"inputTokens":12,"outputTokens":3,"cacheReadTokens":2,"cacheWriteTokens":1,"reasoningTokens":1}}),
            ),
            event(
                11,
                "turn/end",
                json!({"turn":1,"reason":{"kind":"completed"}}),
            ),
        ]);
        let (partial, tail) = last.split_at(last.len() - 2);
        append(&file, partial);
        assert!(scanner.scan(home.path()).is_empty());
        append(&file, tail);
        let row = scanner.scan(home.path()).pop().unwrap();
        assert_eq!(
            (row.state, row.total, row.turn_total),
            (Status::Completed, Some(141), Some(141))
        );
        append(
            &file,
            &frame(&[
                event(12, "turn/start", json!({"turn":2})),
                event(
                    13,
                    "turn/end",
                    json!({"turn":1,"reason":{"kind":"aborted"}}),
                ),
                event(14, "turn/end", json!({"turn":2,"reason":{"kind":"error"}})),
            ]),
        );
        let row = scanner.scan(home.path()).pop().unwrap();
        assert_eq!(
            (row.state, row.total, row.turn_total),
            (Status::Failed, Some(141), None)
        );
        let day = DateTime::from_timestamp_millis(*AT)
            .unwrap()
            .with_timezone(&Local)
            .format("%Y-%m-%d")
            .to_string();
        assert_eq!(
            UsageCache::default().usage(home.path(), &day, &day),
            (BTreeMap::from([(day, 141)]), 0)
        );
    }

    #[test]
    fn plain_generation_fork_and_incomplete_line_do_not_duplicate_usage() {
        let home = tempfile::tempdir().unwrap();
        let dir = home.path().join("sessions/_no-cwd/session-child");
        fs::create_dir_all(&dir).unwrap();
        let file = dir.join("session.v4.jsonl");
        let old = [
            header("session-child", 3),
            event(0, "turn/start", json!({"turn":1})),
            event(
                1,
                "assistant/message",
                json!({"turn":1,"usage":{"totalTokens":77}}),
            ),
        ];
        fs::write(dir.join("session.v3.jsonl"), lines(&old)).unwrap();
        let mut fork = old.to_vec();
        fork[0]["version"] = json!(4);
        fork[0]["isSeeded"] = json!(true);
        fork.extend([
            event(2, "session/end-seed", json!({"inherited":true})),
            event(3, "turn/start", json!({"turn":2})),
            event(
                4,
                "assistant/message",
                json!({"turn":2,"usage":{"totalTokens":15}}),
            ),
            event(
                4,
                "assistant/message",
                json!({"turn":2,"usage":{"totalTokens":15}}),
            ),
        ]);
        fs::write(&file, lines(&fork)).unwrap();
        let mut scanner = Scanner::default();
        let first = scanner.scan(home.path()).pop().unwrap();
        assert_eq!(first.total, Some(15));
        assert_eq!(first.state, Status::Running);
        let end = lines(&[event(
            5,
            "turn/end",
            json!({"turn":2,"reason":{"kind":"interrupted"}}),
        )]);
        append(&file, &end[..end.len() - 1]);
        assert!(scanner.scan(home.path()).is_empty());
        append(&file, b"\n");
        assert_eq!(scanner.scan(home.path())[0].state, Status::Interrupted);
        let mut cache = UsageCache::default();
        assert_eq!(
            cache
                .usage(home.path(), "2000-01-01", "2099-12-31")
                .0
                .values()
                .sum::<u64>(),
            15
        );
        assert!(cache
            .usage(home.path(), "2000-01-01", "2000-01-01")
            .0
            .is_empty());
        fs::write(
            &file,
            lines(&[
                header("session-child", 4),
                event(0, "turn/start", json!({"turn":5})),
            ]),
        )
        .unwrap();
        let reset = scanner.scan(home.path()).pop().unwrap();
        assert_eq!((reset.turn.as_str(), reset.total), ("5", None));
        assert!(cache
            .usage(home.path(), "2000-01-01", "2099-12-31")
            .0
            .is_empty());
    }
}
