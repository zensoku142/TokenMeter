//! 只读当前任务的本机元数据。消息、推理、工具参数和结果不进入任务快照。
use chrono::{DateTime, NaiveDateTime};
use serde::{de::IgnoredAny, Deserialize, Serialize};
use std::{
    fs::{self, OpenOptions},
    io::{Read, Seek, SeekFrom},
    os::windows::fs::{MetadataExt, OpenOptionsExt},
    path::{Path, PathBuf},
};
use windows_sys::Win32::Storage::FileSystem::{
    FILE_ATTRIBUTE_REPARSE_POINT, FILE_FLAG_OPEN_REPARSE_POINT,
};

const TAIL: u64 = 256 * 1024;

pub(super) fn relative_path(path: &str) -> Option<(PathBuf, String)> {
    // Hook 的 transcript_path 只提供文件名线索，绝不把其绝对路径直接交给文件系统。
    let path = path.replace('\\', "/");
    if path.split('/').any(|p| matches!(p, "." | "..")) {
        return None;
    }
    let relative = path.rsplit_once("/sessions/").map_or_else(
        || path.strip_prefix("sessions/").unwrap_or(&path),
        |(_, tail)| tail,
    );
    let (date, thread) = rollout(relative.rsplit('/').next()?)?;
    let expected = format!(
        "{}-{thread}.jsonl",
        date.format("%Y/%m/%d/rollout-%Y-%m-%dT%H-%M-%S")
    );
    (relative == expected).then(|| (expected.into(), thread.to_owned()))
}

pub(crate) fn rollout(filename: &str) -> Option<(NaiveDateTime, &str)> {
    let name = filename.strip_prefix("rollout-")?.strip_suffix(".jsonl")?;
    let date = NaiveDateTime::parse_from_str(name.get(..19)?, "%Y-%m-%dT%H-%M-%S").ok()?;
    let thread = name.get(19..)?.strip_prefix('-')?;
    (uuid::Uuid::parse_str(thread).ok()?.to_string() == thread).then_some((date, thread))
}

pub(crate) fn plain_dir(path: &Path) -> bool {
    fs::symlink_metadata(path)
        .is_ok_and(|m| m.is_dir() && m.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT == 0)
}

#[derive(Clone, Default)]
struct Cursor {
    signature: Option<(u64, u64, u64)>,
    offset: u64,
}

impl Cursor {
    fn read(&mut self, home: &Path, relative: &Path) -> Option<(bool, Vec<u8>)> {
        let mut path = home.to_path_buf();
        for part in relative.components() {
            if !matches!(part, std::path::Component::Normal(_)) || !plain_dir(&path) {
                return None;
            }
            path.push(part);
        }
        let meta = fs::symlink_metadata(&path).ok()?;
        if !meta.is_file() || meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0 {
            return None;
        }
        let sig = (meta.creation_time(), meta.last_write_time(), meta.len());
        if self.signature == Some(sig) {
            return None;
        }
        let reset = self
            .signature
            .is_none_or(|old| sig.0 != old.0 || sig.2 <= old.2);
        let offset = if reset { 0 } else { self.offset };
        let start = offset.max(meta.len().saturating_sub(TAIL + 1));
        let mut file = OpenOptions::new()
            .read(true)
            .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT)
            .open(path)
            .ok()?;
        if file.metadata().ok()?.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0 {
            return None;
        }
        file.seek(SeekFrom::Start(start)).ok()?;
        let mut bytes = Vec::new();
        file.take(meta.len() - start).read_to_end(&mut bytes).ok()?;
        // 初次只读尾部；跨越预算时跳过前半行，写入中的尾行留到下次重读。
        bytes.truncate(bytes.iter().rposition(|&c| c == b'\n').map_or(0, |i| i + 1));
        self.signature = Some(sig);
        self.offset = start + bytes.len() as u64;
        if start > offset {
            if let Some(i) = bytes.iter().position(|&c| c == b'\n') {
                bytes.drain(..=i);
            }
        }
        Some((reset, bytes))
    }
}

#[derive(Deserialize)]
struct Name {
    id: String,
    thread_name: String,
}

pub(crate) fn read_tail(home: &Path, relative: &Path) -> Option<Vec<u8>> {
    Cursor::default()
        .read(home, relative)
        .map(|(_, bytes)| bytes)
}

pub(crate) fn session_titles(home: &Path) -> Vec<(String, String)> {
    let Some(data) = read_tail(home, Path::new("session_index.jsonl")) else {
        return vec![];
    };
    data.split(|&b| b == b'\n')
        .filter_map(|line| serde_json::from_slice::<Name>(line).ok())
        .map(|entry| (entry.id, entry.thread_name))
        .collect()
}

#[derive(Deserialize)]
struct Record {
    #[serde(rename = "type")]
    kind: String,
    timestamp: Option<String>,
    payload: Payload,
}

#[derive(Default, Deserialize)]
#[serde(default)]
struct Payload {
    #[serde(rename = "type")]
    kind: String,
    thread_id: Option<String>,
    turn_id: Option<String>,
    internal_chat_message_metadata_passthrough: Option<Turn>,
    model: Option<String>,
    effort: Option<String>,
    #[serde(alias = "approval_reviewer")]
    approvals_reviewer: Option<String>,
    name: Option<String>,
    info: Option<Usage>,
    thread_token_usage: Option<Tokens>,
    turn_token_usage: Option<Tokens>,
    usage: Option<Output>,
    response_id: Option<String>,
    item: Option<Item>,
    started_at_ms: Option<i64>,
    completed_at_ms: Option<i64>,
    content_token_count: Option<u64>,
    error: Option<IgnoredAny>,
}

#[derive(Deserialize)]
struct Turn {
    turn_id: Option<String>,
}

#[derive(Deserialize)]
struct Output {
    output_tokens: Option<u64>,
    total_tokens: Option<u64>,
}

#[derive(Deserialize)]
struct Usage {
    total_token_usage: Tokens,
}

#[derive(Deserialize)]
struct Tokens {
    total_tokens: u64,
}

#[derive(Deserialize)]
struct Item {
    #[serde(rename = "type")]
    kind: String,
}

// 只有确认是当前轮的 update_plan 才再次解析这一行。其余工具参数始终由 serde 跳过。
fn progress(line: &[u8], call: bool) -> Option<[usize; 2]> {
    #[derive(Deserialize)]
    struct Update {
        payload: Plan,
    }
    #[derive(Deserialize)]
    struct Plan {
        arguments: Option<String>,
        plan: Option<Vec<Step>>,
    }
    #[derive(Deserialize)]
    struct Step {
        status: String,
    }
    if line.len() > 16 * 1024 {
        return None;
    }
    let value = serde_json::from_slice::<Update>(line).ok()?.payload;
    let steps = if call {
        serde_json::from_str::<Plan>(&value.arguments?).ok()?.plan?
    } else {
        value.plan?
    };
    if !(1..=64).contains(&steps.len()) {
        return None;
    }
    let mut done = 0;
    for step in &steps {
        match step.status.as_str() {
            "completed" => done += 1,
            "pending" | "in_progress" => {}
            _ => return None,
        }
    }
    Some([done, steps.len()])
}

pub(crate) fn clean(text: &str, limit: usize) -> String {
    text.trim()
        .chars()
        .filter(|c| !c.is_control() && !matches!(c,'\u{2028}'..='\u{202e}'|'\u{2066}'..='\u{2069}'))
        .take(limit)
        .collect()
}

pub(super) fn tool(name: &str) -> &'static str {
    match name {
        "Bash" | "shell" | "shell_command" | "exec_command" | "write_stdin"
        | "local_shell_call" => "shell",
        "Edit" | "Write" | "MultiEdit" | "apply_patch" | "write_file" | "edit_file" => "edit",
        "WebSearch" | "Grep" | "Glob" | "web_search_call" | "web_search" | "grep_files"
        | "search" => "search",
        "Read" | "read_file" | "view_image" | "list_dir" => "read",
        "" => "",
        name if name.starts_with("mcp__") => "mcp",
        _ => "other",
    }
}

#[derive(Default, Clone, Serialize)]
pub(super) struct Activity {
    pub(super) title: String,
    pub(super) model: String,
    pub(super) effort: String,
    pub(super) total: Option<u64>,
    pub(super) turn_total: Option<u64>,
    pub(super) plan: Option<[usize; 2]>,
    pub(super) speed: Option<f64>,
    pub(super) tool: String,
    #[serde(skip)]
    pub(super) ended: Option<&'static str>,
    #[serde(skip)]
    pub(super) reviewer: Option<String>,
    #[serde(skip)]
    hook_model: String,
    #[serde(skip)]
    index: Cursor,
    #[serde(skip)]
    log: Cursor,
    #[serde(skip)]
    in_turn: bool,
    #[serde(skip)]
    output_start: Option<i64>,
    #[serde(skip)]
    last_response: Option<String>,
}

impl Activity {
    pub(super) fn new(model: String) -> Self {
        let model = clean(&model, 64);
        Self {
            hook_model: model.clone(),
            model,
            ..Self::default()
        }
    }

    pub(super) fn refresh(
        &mut self,
        home: &Path,
        relative: &Path,
        thread: &str,
        turn: &str,
    ) -> bool {
        if !home.is_absolute()
            || turn.is_empty()
            || !relative_path(relative.to_str().unwrap_or_default())
                .is_some_and(|(verified, id)| verified == relative && id == thread)
        {
            return false;
        }
        let index = self.index.read(home, Path::new("session_index.jsonl"));
        let log = self.log.read(home, &Path::new("sessions").join(relative));
        if index.is_none() && log.is_none() {
            return false;
        }
        let visible = |a: &Self| {
            (
                a.title.clone(),
                a.model.clone(),
                a.effort.clone(),
                a.total,
                a.turn_total,
                a.plan,
                a.speed,
                a.tool.clone(),
                a.ended,
                a.reviewer.clone(),
            )
        };
        let before = visible(self);
        if let Some((reset, bytes)) = index {
            if reset {
                self.title.clear();
            }
            for line in bytes.split(|&b| b == b'\n').rev() {
                if !std::str::from_utf8(line).is_ok_and(|s| s.contains(thread)) {
                    continue;
                }
                if let Ok(row) = serde_json::from_slice::<Name>(line) {
                    if row.id == thread {
                        self.title = clean(&row.thread_name, 80);
                        break;
                    }
                }
            }
        }
        if let Some((reset, bytes)) = log {
            if reset {
                // Hook 通常早于日志落盘，截断或缺少 turn_context 时保留其模型。
                self.model.clone_from(&self.hook_model);
                self.effort.clear();
                self.total = None;
                self.turn_total = None;
                self.plan = None;
                self.speed = None;
                self.tool.clear();
                self.ended = None;
                self.reviewer = None;
                self.in_turn = false;
                self.output_start = None;
                self.last_response = None;
            }
            for line in bytes.split(|&c| c == b'\n') {
                if let Ok(record) = serde_json::from_slice::<Record>(line) {
                    self.observe(record, thread, turn, line);
                }
            }
        }
        before != visible(self)
    }

    fn usage(&mut self, p: Payload, at: Option<i64>) {
        if let Some(model) = p.model.filter(|s| !s.trim().is_empty()) {
            self.model = clean(&model, 64);
        }
        // 三项均为上游直接报告的计数，按快照替换，不能对同一轮的多次上报求和。
        let Some(total) = p.thread_token_usage.filter(|n| n.total_tokens < 1 << 53) else {
            return;
        };
        self.total = Some(total.total_tokens);
        let last = p
            .usage
            .as_ref()
            .and_then(|u| u.total_tokens)
            .unwrap_or_default();
        let Some(direct) = p
            .turn_token_usage
            .filter(|n| (last..=total.total_tokens).contains(&n.total_tokens))
        else {
            return;
        };
        self.turn_total = Some(direct.total_tokens);
        let response = p.response_id.filter(|id| !id.is_empty() && id.len() <= 128);
        if response.is_none() || self.last_response == response {
            return;
        }
        self.last_response = response;
        // 有明确的上一工具返回或本轮开始时间才回退到本次请求耗时，绝不用读取时间替代。
        if let (Some(start), Some(end), Some(output)) = (
            self.output_start.take(),
            at,
            p.usage.and_then(|u| u.output_tokens),
        ) {
            if (1000..=3_600_000).contains(&(end - start)) && (200..=last).contains(&output) {
                self.speed = Some(output as f64 * 1000. / (end - start) as f64);
            }
        }
    }

    fn observe(&mut self, record: Record, thread: &str, turn: &str, line: &[u8]) {
        let p = record.payload;
        if p.thread_id.as_deref().is_some_and(|id| id != thread) {
            return;
        }
        let timestamp = || {
            DateTime::parse_from_rfc3339(record.timestamp.as_deref()?)
                .ok()
                .map(|t| t.timestamp_millis())
        };
        let exact = p.turn_id.as_deref() == Some(turn);
        let event = (record.kind.as_str(), p.kind.as_str());
        if matches!(
            event,
            ("turn_context", _)
                | ("event_msg", "task_started" | "turn_started")
                | ("token_usage_record", _)
        ) {
            self.in_turn = exact;
            if !exact {
                self.output_start = None;
            }
        }
        let item_turn = p
            .internal_chat_message_metadata_passthrough
            .as_ref()
            .and_then(|meta| meta.turn_id.as_deref());
        if item_turn.is_some_and(|id| id != turn)
            || p.turn_id.as_deref().is_some_and(|id| id != turn)
            || (!exact && !self.in_turn && item_turn != Some(turn))
        {
            return;
        }
        match event {
            ("event_msg", "task_started" | "turn_started")
            | ("response_item", "function_call_output" | "custom_tool_call_output") => {
                self.output_start = timestamp()
            }
            ("turn_context", _) => {
                if let Some(model) = p.model.filter(|s| !s.trim().is_empty()) {
                    self.model = clean(&model, 64);
                }
                self.effort = clean(p.effort.as_deref().unwrap_or_default(), 16);
                self.reviewer = match p.approvals_reviewer.as_deref() {
                    Some("user") => Some("user".into()),
                    Some("auto_review" | "guardian_subagent") => Some("auto_review".into()),
                    _ => None,
                };
            }
            ("token_usage_record", _) if exact && p.thread_id.is_some() => {
                self.usage(p, timestamp())
            }
            ("event_msg", "token_count") if self.turn_total.is_none() => {
                if let Some(usage) = p
                    .info
                    .map(|i| i.total_token_usage)
                    .filter(|u| u.total_tokens < 1 << 53)
                {
                    self.total = Some(usage.total_tokens);
                }
            }
            ("response_item", "function_call") if p.name.as_deref() == Some("update_plan") => {
                self.plan = progress(line, true);
            }
            ("event_msg", "plan_update") => self.plan = progress(line, false),
            ("response_item", "function_call" | "custom_tool_call") => {
                self.tool = tool(p.name.as_deref().unwrap_or_default()).into()
            }
            ("response_item", "local_shell_call" | "web_search_call") => {
                self.tool = tool(&p.kind).into()
            }
            ("event_msg", "item_completed")
                if p.item.is_some_and(|item| item.kind == "AgentMessage") =>
            {
                // 仅用本条公开回复明确报告的 token 和耗时计算最近一次输出速度（tok/s）。
                if let (Some(tokens), Some(start), Some(end)) =
                    (p.content_token_count, p.started_at_ms, p.completed_at_ms)
                {
                    if start > 0 && end > start && (1..1 << 53).contains(&tokens) {
                        self.speed = Some(tokens as f64 * 1000. / (end - start) as f64);
                        self.output_start = None;
                    }
                }
            }
            ("event_msg", "task_complete" | "turn_complete") if exact => {
                self.ended = Some(if p.error.is_some() {
                    "failed"
                } else {
                    "completed"
                });
                self.in_turn = false;
            }
            ("event_msg", "turn_aborted") if exact => {
                self.ended = Some("aborted");
                self.in_turn = false;
            }
            ("event_msg", "task_failed" | "turn_failed") if exact => {
                self.ended = Some("failed");
                self.in_turn = false;
            }
            _ => {}
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::io::Write;

    const THREAD: &str = "019681d9-e00f-7145-9a05-e018f7f4a000";

    fn sample() -> PathBuf {
        format!("2026/12/20/rollout-2026-12-20T01-02-03-{THREAD}.jsonl").into()
    }

    fn feed(a: &mut Activity, event: &serde_json::Value) {
        let line = serde_json::to_vec(event).unwrap();
        a.observe(serde_json::from_slice(&line).unwrap(), THREAD, "one", &line);
    }

    #[test]
    fn unrelated_dashboard_fields_do_not_drop_task_events() {
        let mut a = Activity::default();
        feed(
            &mut a,
            &json!({"type":"event_msg","payload":{"type":"token_count","turn_id":"one",
            "info":{"total_token_usage":{"total_tokens":1234},"last_token_usage":{"total_tokens":"unknown"},
                "model_context_window":{"unavailable":true}}}}),
        );
        feed(
            &mut a,
            &json!({"type":"event_msg","payload":{"type":"task_complete","turn_id":"one","call_id":123}}),
        );
        assert_eq!(a.total, Some(1234));
        assert_eq!(a.ended, Some("completed"));
    }

    #[test]
    fn turn_usage_is_a_snapshot_with_source_timing_only() {
        let start = json!({"timestamp":"2026-12-20T01:02:03Z","type":"event_msg","payload":{"type":"task_started","turn_id":"one"}});
        let usage = json!({"timestamp":"2026-12-20T01:02:06Z","type":"token_usage_record","payload":{
            "thread_id":THREAD,"turn_id":"one","response_id":"private","thread_token_usage":{"total_tokens":8000},
            "turn_token_usage":{"total_tokens":1000},"usage":{"total_tokens":700,"output_tokens":240}
        }});
        let mut a = Activity::default();
        feed(&mut a, &start);
        feed(&mut a, &usage);
        feed(&mut a, &usage);
        assert_eq!(
            (a.total, a.turn_total, a.speed),
            (Some(8000), Some(1000), Some(80.0))
        );
        assert!(!serde_json::to_string(&a).unwrap().contains("private"));
        for (name, value) in [
            ("thread_id", json!("other")),
            ("turn_id", json!("two")),
            ("thread_id", json!(null)),
            ("turn_id", json!(null)),
        ] {
            let mut bad = usage.clone();
            bad["payload"][name] = value;
            bad["payload"]["turn_token_usage"]["total_tokens"] = json!(9999);
            bad["payload"]["thread_token_usage"]["total_tokens"] = json!(10000);
            feed(&mut a, &bad);
        }
        assert_eq!((a.total, a.turn_total), (Some(8000), Some(1000)));
        let mut direct = Activity::default();
        feed(&mut direct, &start);
        feed(
            &mut direct,
            &json!({"type":"event_msg","payload":{"type":"item_completed","turn_id":"one","item":{"type":"AgentMessage"},"content_token_count":600,"started_at_ms":1000,"completed_at_ms":3000}}),
        );
        feed(&mut direct, &usage);
        assert_eq!(direct.speed, Some(300.0));
        let mut late = Activity::default();
        feed(&mut late, &usage);
        assert_eq!(late.speed, None);
    }

    #[test]
    fn only_count_current_plan_statuses_without_text() {
        let mut a = Activity::default();
        let make = |steps: serde_json::Value| {
            json!({
            "type":"response_item","payload":{"type":"function_call","name":"update_plan",
                "arguments":json!({"explanation":"private","plan":steps}).to_string()}})
        };
        let event = make(
            json!([{"step":"private","status":"completed"},{"step":"secret","status":"in_progress"},{"status":"pending"}]),
        );
        feed(&mut a, &event);
        assert!(a.plan.is_none());
        feed(
            &mut a,
            &json!({"type":"turn_context","payload":{"turn_id":"one"}}),
        );
        let mut different = event.clone();
        different["payload"]["internal_chat_message_metadata_passthrough"] =
            json!({"turn_id":"another"});
        feed(&mut a, &different);
        assert!(a.plan.is_none());
        feed(&mut a, &event);
        assert_eq!(a.plan, Some([1, 3]));
        let output = serde_json::to_string(&a).unwrap();
        assert!(!output.contains("private") && !output.contains("secret"));
        feed(
            &mut a,
            &json!({"type":"event_msg","payload":{"type":"plan_update","plan":[{"status":"completed"}]}}),
        );
        assert_eq!(a.plan, Some([1, 1]));
        for bad in [
            json!([]),
            json!([{"status":"unexpected"}]),
            json!(vec![json!({"status":"pending"}); 65]),
            json!([{"status":"completed","step":"x".repeat(16*1024)}]),
        ] {
            feed(&mut a, &make(bad));
            assert!(a.plan.is_none());
        }
    }

    #[test]
    fn only_accept_canonical_session_paths() {
        let suffix = sample().display().to_string();
        let full = format!(r"C:\Codex\sessions\{}", suffix.replace('/', "\\"));
        assert_eq!(relative_path(&full), Some((sample(), THREAD.to_string())));
        for invalid in [
            format!("../{suffix}"),
            format!("sessions/other/{suffix}"),
            format!("C:/other/{suffix}"),
            suffix.replace("2026/12/20", "2026/12/19"),
            suffix.replace("T01", "T35"),
            suffix.replace(THREAD, "not-a-uuid"),
            format!("{suffix}:stream"),
        ] {
            assert!(relative_path(&invalid).is_none());
        }
    }

    #[test]
    fn read_tail_stays_under_home_and_skips_links() {
        let tmp = tempfile::tempdir().unwrap();
        let home = tmp.path().join("home");
        fs::create_dir(&home).unwrap();
        let other = tmp.path().join("other");
        fs::create_dir(&other).unwrap();
        let outside = other.join("log.jsonl");
        fs::write(&outside, "private\n").unwrap();
        assert!(read_tail(&home, &outside).is_none());
        assert!(read_tail(&home, Path::new("../other/log.jsonl")).is_none());

        // Windows 未启用开发人员模式时普通用户无法创建符号链接。
        let link = home.join("sessions");
        if let Err(error) = std::os::windows::fs::symlink_dir(&other, &link) {
            if error.raw_os_error() == Some(1314)
                || error.kind() == std::io::ErrorKind::PermissionDenied
            {
                eprintln!("无创建符号链接权限，已验证绝对路径和父目录限制");
                return;
            }
            panic!("{error}");
        }
        assert!(!plain_dir(&link));
        assert!(read_tail(&home, Path::new("sessions/log.jsonl")).is_none());
        std::os::windows::fs::symlink_file(&outside, home.join("session_index.jsonl")).unwrap();
        assert!(read_tail(&home, Path::new("session_index.jsonl")).is_none());
    }

    #[test]
    fn metadata_is_bounded_incremental_and_skips_private_fields() {
        let tmp = tempfile::tempdir().unwrap();
        let home = tmp.path();
        let index = home.join("session_index.jsonl");
        fs::write(
            &index,
            format!(
                "{}\n{}\n",
                json!({"id":THREAD,"thread_name":"候选"}),
                json!({"id":THREAD,"thread_name":"新\n标\u{202e}题"})
            ),
        )
        .unwrap();
        let path = home.join("sessions").join(sample());
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        let mut f = fs::File::create(&path).unwrap();
        writeln!(f, "{}", "x".repeat(TAIL as usize + 100)).unwrap();
        for row in [
            json!({"type":"turn_context","payload":{"turn_id":"one","model":"demo","effort":"high","approvals_reviewer":"guardian_subagent"}}),
            json!({"type":"response_item","payload":{"type":"function_call","name":"mcp__private","arguments":"private"}}),
            json!({"type":"event_msg","payload":{"type":"item_completed","turn_id":"one","item":{"type":"AgentMessage","content":"private"},"content_token_count":240,"started_at_ms":1000,"completed_at_ms":4000}}),
            json!({"type":"event_msg","payload":{"type":"token_count","info":{"total_token_usage":{"total_tokens":800}}}}),
            json!({"type":"token_usage_record","payload":{"turn_id":"one","thread_id":THREAD,"thread_token_usage":{"total_tokens":820}}}),
        ] {
            writeln!(f, "{row}").unwrap();
        }
        let mut a = Activity::new("fallback".into());
        let read = |item: &mut Activity| item.refresh(home, &sample(), THREAD, "one");
        assert!(read(&mut a));
        assert_eq!(a.reviewer.as_deref(), Some("auto_review"));
        assert_eq!(
            serde_json::to_value(&a).unwrap(),
            json!({"title":"新标题","model":"demo","effort":"high","tool":"mcp","speed":80.0,"total":820,"turn_total":null,"plan":null})
        );
        assert!(!read(&mut a));
        write!(f, "{}", json!({"type":"event_msg","payload":{"type":"task_complete","turn_id":"one","error":{"message":"private"}}})).unwrap();
        assert!(!read(&mut a));
        assert!(a.ended.is_none());
        writeln!(f).unwrap();
        assert!(read(&mut a));
        assert_eq!(a.ended, Some("failed"));
        assert!(!serde_json::to_string(&a).unwrap().contains("private"));
        drop(f);
        fs::write(&path, "").unwrap();
        assert!(read(&mut a));
        assert!(a.model == "fallback" && a.total.is_none() && a.ended.is_none());
    }

    #[test]
    fn missing_or_unrelated_turn_does_not_close_a_task() {
        let mut a = Activity::new("from-hook".into());
        for record in [
            json!({"type":"event_msg","payload":{"type":"task_complete","turn_id":"another"}}),
            json!({"type":"event_msg","payload":{"type":"task_complete","thread_id":"another","turn_id":"one"}}),
            json!({"type":"turn_context","payload":{"turn_id":"one","approval_reviewer":"user"}}),
            json!({"type":"event_msg","payload":{"type":"turn_aborted"}}),
            json!({"type":"event_msg","payload":{"type":"error","turn_id":"one"}}),
        ] {
            a.observe(serde_json::from_value(record).unwrap(), THREAD, "one", &[]);
        }
        assert!(a.ended.is_none());
        assert_eq!(a.reviewer.as_deref(), Some("user"));
        assert_eq!(a.model, "from-hook");
        for (name, state) in [
            ("task_complete", "completed"),
            ("turn_aborted", "aborted"),
            ("task_failed", "failed"),
        ] {
            let row =
                json!({"type":"event_msg","payload":{"type":name,"turn_id":"one","error":null}});
            a.observe(serde_json::from_value(row).unwrap(), THREAD, "one", &[]);
            assert_eq!(a.ended, Some(state));
        }
    }
}
