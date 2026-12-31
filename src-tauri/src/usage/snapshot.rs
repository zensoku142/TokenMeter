//! 仪表盘默认按日联合分组，分时与速度按需读取逐笔明细。七个时间范围、趋势、归因和会话均从同一份快照派生。
use super::*;
use crate::tasks::activity;
use std::time::Instant;

#[path = "dashboard_preview.rs"]
mod preview;

#[derive(Clone, Default, Serialize)]
struct Bucket {
    #[serde(flatten)]
    parts: Parts,
    #[serde(flatten)]
    cost: pricing::Charge,
    at: i64,
}

#[derive(Clone, Serialize)]
struct Group {
    day: String,
    provider: String,
    project: String,
    session: String,
    model: String,
    #[serde(flatten)]
    usage: Bucket,
}

type DailyActivity = BTreeMap<String, (usize, Option<u64>)>;

#[derive(Clone, Serialize)]
pub struct Snapshot {
    last_scan: i64,
    #[serde(skip_serializing_if = "Option::is_none")]
    snapshot_id: Option<u64>,
    revalidate: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    verify_after_ms: Option<u64>,
    summary_only: bool,
    issues: usize,
    // 缓存和 IPC 同时持有同一批不可变数据。刷新状态和一次性会话跳转仍属于单次响应。
    groups: Arc<Vec<Group>>,
    // 完整快照第一次转小窗时才合并。摘要没有返回完整快照的引用，收起后可单独保留。
    #[serde(skip)]
    panel: Arc<std::sync::OnceLock<Snapshot>>,
    activity: Arc<DailyActivity>,
    partial_activity: bool,
    titles: Arc<BTreeMap<String, String>>,
    live: Arc<BTreeMap<String, SessionStatus>>,
    recent: Option<recent::Selection>,
}

pub(super) fn daily_activity(state: &Scanner) -> (Arc<DailyActivity>, bool) {
    let mut activity = BTreeMap::new();
    let mut partial_activity = !state.rows.is_empty();
    for source in state.collected.sources.values() {
        for (day, &(messages, ms)) in &source.activity {
            let entry = activity.entry(day.clone()).or_insert((0, None::<u64>));
            entry.0 += messages;
            if let Some(ms) = ms {
                entry.1 = Some(entry.1.unwrap_or_default().saturating_add(ms));
            } else {
                partial_activity = true;
            }
        }
    }
    (Arc::new(activity), partial_activity)
}

pub(super) fn build(state: &Scanner, recent: Option<recent::Selection>) -> Snapshot {
    let prices = &state.collected.prices;
    let (activity, partial_activity) = daily_activity(state);
    let mut groups = Vec::with_capacity(
        state
            .collected
            .sources
            .values()
            .map(|s| s.groups.len())
            .sum(),
    );
    let mut calendar = Calendar::default();
    for (provider, source) in &state.collected.sources {
        for g in &source.groups {
            let mut parts = Parts::default();
            parts.add(true, &g.stats);
            groups.push(Group {
                day: g.day.clone(),
                provider: provider.clone(),
                project: project_basename(&g.project, &g.project_key).to_owned(),
                session: g.session.clone(),
                model: display_model(&g.model),
                usage: Bucket {
                    parts,
                    cost: g.charge(prices, provider),
                    at: calendar.activity_at(g),
                },
            });
        }
    }

    // 回退读取器只有请求，不能补造消息数和活跃时间。按相同维度聚合后再过 IPC。
    let mut rows = BTreeMap::new();
    let filter = Filter::default();
    for (_, row, _, day) in filter.matching(state) {
        let totals = Totals::priced(row, prices, &day);
        let key = (
            day,
            &row.provider,
            project_basename(&row.project, &row.project_key),
            row.session_key.as_ref(),
            &row.model,
        );
        let entry = rows.entry(key).or_insert_with(Bucket::default);
        entry.parts.add(row.provider != "zcode", &totals);
        entry.cost.merge(totals.charge);
        entry.at = entry.at.max(row.at);
    }
    groups.extend(
        rows.into_iter()
            .map(|((day, provider, project, session, model), usage)| Group {
                day: day.to_string(),
                provider: provider.clone(),
                project: project.to_owned(),
                session: session.to_owned(),
                model: display_model(model),
                usage,
            }),
    );

    let mut titles = BTreeMap::new();
    let mut live = BTreeMap::new();
    codex_details(state, &groups, &mut titles, &mut live);
    if let Some(root) = state
        .scanned_roots
        .get("workbuddy")
        .filter(|_| groups.iter().any(|g| g.provider == "workbuddy"))
    {
        let sessions = workbuddy::sessions(root);
        for g in groups
            .iter_mut()
            .filter(|g| g.provider == "workbuddy" && !g.session.is_empty())
        {
            let Some((dir, name)) = sessions.get(&g.session) else {
                continue;
            };
            if let Some(label) = title(name) {
                titles.insert(g.session.clone(), label);
            }
            if let Some(dir) = workbuddy::workspace(dir).filter(|_| g.project.is_empty()) {
                g.project = state
                    .collected
                    .labels
                    .get(&collector::project_key(dir))
                    .cloned()
                    .unwrap_or_else(|| project(dir));
            }
        }
    }
    Snapshot {
        last_scan: state.last_scan,
        snapshot_id: Some(state.snapshot_id),
        revalidate: false,
        verify_after_ms: None,
        summary_only: false,
        issues: state.errors,
        groups: Arc::new(groups),
        panel: Default::default(),
        activity,
        partial_activity,
        titles: Arc::new(titles),
        live: Arc::new(live),
        recent,
    }
}

// 复用旧版分时逐笔读数。日小计不能判断请求是否达标，也不能确定时段内最后一笔。
type Intraday = BTreeMap<String, BTreeMap<String, Vec<ActivityRow>>>;

fn intraday(scanner: &mut Scanner, start: String, end: String) -> Result<Intraday, String> {
    use chrono::Timelike;
    check_range(&start, &end)?;
    if start.is_empty() {
        return Err("无效日期范围".into());
    }
    let single_day = start == end;
    let filter = Filter {
        start,
        end,
        ..Default::default()
    };
    let detail = scanner.detail_scanner("");
    let mut days = Intraday::new();
    for (_, row, stamp, date) in filter.matching(detail) {
        // 跨日查询只用于速度图，跳过未计时的请求，避免传输无用明细。
        if !single_day && row.duration.is_none() {
            continue;
        }
        let cost = if single_day {
            pricing::request(&detail.collected.prices, row, &date).complete()
        } else {
            None
        };
        let minute = stamp.hour() * 60 + stamp.minute();
        let mut point = ActivityRow::from_request(row, minute, cost);
        point.model = display_model(&row.model);
        update_cell(&mut days, &date, &row.provider, |points| points.push(point));
    }
    Ok(days)
}

#[tauri::command]
pub(crate) async fn dashboard_intraday(
    scanner: State<'_, SharedScanner>,
    store: State<'_, crate::settings::Shared>,
    start: String,
    end: String,
    last_scan: i64,
    snapshot_id: Option<u64>,
) -> Result<Intraday, String> {
    let scanner = scanner.inner().clone();
    let store = store.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let mut state = scanner.for_details()?;
        trend::check_snapshot(&state, &store, last_scan, snapshot_id)?;
        let result = intraday(&mut state, start, end)?;
        trend::check_snapshot(&state, &store, last_scan, snapshot_id)?;
        Ok(result)
    })
    .await
    .map_err(|_| "分时汇总失败")?
}

fn title(text: &str) -> Option<String> {
    let label = activity::clean(
        &text
            .split_whitespace()
            .take(96)
            .collect::<Vec<_>>()
            .join(" "),
        96,
    );
    (!label.is_empty() && !contains_path(&label)).then_some(label)
}

fn display_model(text: &str) -> String {
    let text = text.trim();
    if text.len() > 256 || text.chars().any(char::is_control) || contains_path(text) {
        String::new()
    } else if text.is_ascii() {
        // ASCII 名已通过长度和控制字符检查，不含需要 clean 过滤的双向文本标记。
        text.into()
    } else {
        activity::clean(text, 256)
    }
}

fn effort(text: &str) -> Option<String> {
    let text = text.trim();
    matches!(
        text,
        "none" | "minimal" | "low" | "medium" | "high" | "xhigh" | "ultra"
    )
    .then(|| text.to_owned())
}

fn agent_parent(source: &Value) -> Option<String> {
    source
        .pointer("/subagent/thread_spawn/parent_thread_id")
        .and_then(Value::as_str)
        .map(|id| collector::session_key("codex", id))
}

#[derive(Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
struct SessionStatus {
    #[serde(skip_serializing_if = "Option::is_none")]
    last_activity_ms: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    archived: Option<bool>,
    turn_ended: Option<bool>,
    waiting_for_input: bool,
    #[serde(skip)]
    last_work_ms: Option<i64>,
    reasoning_effort: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    latest_model: Option<String>,
    session_kind: Option<&'static str>,
    context_tokens: Option<u64>,
    context_window: Option<u64>,
    parent_session_id: Option<String>,
}

// 与任务钩子的 Record 分开反序列化。这里只解码元数据，跳过正文、工具参数和输出。
#[derive(Deserialize)]
struct SessionRecord {
    #[serde(rename = "type")]
    kind: String,
    // 旧记录可能没有时间或时间字段格式有误，仍要识别其中的完成标志。
    #[serde(default)]
    timestamp: Value,
    #[serde(default, alias = "updatedAt")]
    updated_at: Value,
    #[serde(default, alias = "createdAt")]
    created_at: Value,
    payload: SessionPayload,
}

#[derive(Default, Deserialize)]
#[serde(default)]
struct SessionPayload {
    #[serde(rename = "type")]
    kind: String,
    id: Option<String>,
    thread_id: Option<String>,
    name: Option<String>,
    call_id: Option<String>,
    model: Option<String>,
    #[serde(alias = "reasoning_effort")]
    effort: Option<String>,
    source: Value,
    info: Value,
}

fn session_status(data: &[u8], thread: &str, status: &mut SessionStatus) -> bool {
    let mut pending = BTreeSet::new();
    let now = Utc::now().timestamp_millis();
    for line in data.split(|&b| b == b'\n') {
        // 沿用上游 sessionContext.js 的单条记录和待答问题上限。
        if line.is_empty() || line.len() > 64 * 1024 {
            continue;
        }
        let Ok(row) = serde_json::from_slice::<SessionRecord>(line) else {
            continue;
        };
        let p = row.payload;
        if p.thread_id.as_deref().is_some_and(|id| id != thread) {
            continue;
        }
        // 对照上游 lastJsonlTimestamp，新一轮可能尚未产生计费用量。只用同一会话
        // 完整事件的有效时间，不用文件复制时间或刷新时间给旧任务续期。
        if matches!(
            row.kind.as_str(),
            "event_msg" | "response_item" | "turn_context" | "token_usage_record"
        ) {
            if let Some(at) = [row.timestamp, row.updated_at, row.created_at]
                .iter()
                .find_map(|v| {
                    v.as_i64().or_else(|| {
                        DateTime::parse_from_rfc3339(v.as_str()?)
                            .ok()
                            .map(|t| t.timestamp_millis())
                    })
                })
            {
                if at > now {
                    continue;
                }
                if at > 0 {
                    status.last_activity_ms = Some(at);
                    // 长轮次起始记录可能已不在文件尾。仅用明确的工作事件补充细环状态。
                    if matches!(
                        (row.kind.as_str(), p.kind.as_str()),
                        (
                            "response_item",
                            "reasoning"
                                | "function_call"
                                | "function_call_output"
                                | "custom_tool_call"
                                | "custom_tool_call_output"
                        ) | ("event_msg", "agent_reasoning" | "exec_command_begin")
                    ) {
                        status.last_work_ms = Some(at);
                    }
                }
            }
        }
        match (row.kind.as_str(), p.kind.as_str()) {
            ("session_meta", _) => {
                if p.id.as_deref().is_some_and(|id| id != thread) {
                    return false;
                }
                if let Some(parent) = agent_parent(&p.source) {
                    status.parent_session_id = Some(parent);
                }
            }
            ("turn_context", _) => {
                status.reasoning_effort = p.effort.as_deref().and_then(effort);
                status.latest_model = p
                    .model
                    .as_deref()
                    .map(display_model)
                    .filter(|s| !s.is_empty());
            }
            ("event_msg", "task_started" | "turn_started") => {
                status.turn_ended = Some(false);
                status.reasoning_effort = None;
                pending.clear();
            }
            (
                "event_msg",
                "task_complete" | "turn_complete" | "turn_aborted" | "task_failed" | "turn_failed",
            ) => {
                status.turn_ended = Some(true);
                pending.clear();
            }
            ("response_item", "function_call" | "function_call_output") => {
                if let Some(id) = p.call_id.filter(|id| !id.is_empty() && id.len() <= 256) {
                    if p.kind == "function_call_output" {
                        pending.remove(&id);
                    } else if p.name.as_deref() == Some("request_user_input") && pending.len() < 32
                    {
                        pending.insert(id);
                    }
                }
            }
            ("event_msg", "token_count") => {
                // 窗口与最近一次请求必须来自同一条读数，累计消耗不代表上下文占用。
                let count = |value: &Value| {
                    value
                        .as_u64()
                        .or_else(|| value.as_str()?.trim().parse::<u64>().ok())
                        .filter(|n| (1..1 << 53).contains(n))
                };
                let tokens = count(&p.info["last_token_usage"]["total_tokens"])
                    .or_else(|| count(&p.info["lastTokenUsage"]["totalTokens"]));
                let window = [
                    "model_context_window",
                    "modelContextWindow",
                    "context_window",
                    "contextWindow",
                ]
                .iter()
                .find_map(|key| count(&p.info[*key]));
                if let Some((tokens, window)) = tokens.zip(window) {
                    status.context_tokens = Some(tokens);
                    status.context_window = Some(window);
                }
            }
            _ => {}
        }
    }
    status.waiting_for_input = status.turn_ended != Some(true) && !pending.is_empty();
    true
}

#[cfg(windows)]
pub(in crate::usage) fn ring_codex_turn(data: &[u8], relative: &Path) -> Option<(i64, bool, bool)> {
    // 桌面端也写入 <thread_id>_<session_id>.jsonl。事件归属用前一个 ID，
    // 只在细环解析时去掉已验证的会话后缀，不改变用量统计的文件键或实际读取路径。
    let normalized;
    let relative = if let Some((base, session)) = relative.file_stem()?.to_str()?.split_once('_') {
        if relative.extension()? != "jsonl"
            || uuid::Uuid::parse_str(session).ok()?.to_string() != session
        {
            return None;
        }
        normalized = relative.with_file_name(format!("{base}.jsonl"));
        &normalized
    } else {
        relative
    };
    let mut status = SessionStatus::default();
    if !session_status(data, session_file(relative)?, &mut status) {
        return None;
    }
    match status.turn_ended {
        Some(ended) => Some((status.last_activity_ms?, !ended, status.waiting_for_input)),
        None => Some((status.last_work_ms?, true, status.waiting_for_input)),
    }
}

// Codex 活动目录常按日期分层，归档和部分客户端也会直接平铺。只接受标准日志名。
fn session_file(relative: &Path) -> Option<&str> {
    let tail = relative
        .strip_prefix("sessions")
        .or_else(|_| relative.strip_prefix("archived_sessions"))
        .ok()?;
    let name = tail.file_name()?.to_str()?;
    let name = name
        .strip_suffix(".zst")
        .or_else(|| name.strip_suffix(".zstd"))
        .unwrap_or(name);
    let (date, id) = activity::rollout(name)?;
    let parent = tail.parent()?;
    (parent.as_os_str().is_empty() || parent == Path::new(&date.format("%Y/%m/%d").to_string()))
        .then_some(id)
}

fn codex_details(
    state: &Scanner,
    groups: &[Group],
    titles: &mut BTreeMap<String, String>,
    live: &mut BTreeMap<String, SessionStatus>,
) {
    let Some(root) = state.scanned_roots.get("codex") else {
        return;
    };
    let known: BTreeSet<_> = groups
        .iter()
        .filter(|g| g.provider == "codex" && !g.session.is_empty())
        .map(|g| g.session.as_str())
        .collect();
    if known.is_empty() || !root.is_absolute() || !activity::plain_dir(root) {
        return;
    }

    let collected = state
        .collected
        .sources
        .get("codex")
        .into_iter()
        .flat_map(|source| {
            source
                .stamps
                .iter()
                .map(|(path, &(_, modified))| (path, modified, None))
        });
    let fallback = state.files.iter().filter_map(|((provider, path), source)| {
        if provider != "codex" || source.events.is_empty() {
            return None;
        }
        Some((
            path,
            source.signature.as_ref()?.modified,
            Some(source.session.as_str()),
        ))
    });
    // 同一会话可能既有明文又有压缩或归档副本。按上游顺序选择一份，避免旧副本覆盖当前状态。
    let mut files = BTreeMap::new();
    let mut verified = BTreeSet::new();
    for (path, modified, native_id) in collected.chain(fallback) {
        let Ok(relative) = path.strip_prefix(root) else {
            continue;
        };
        let Some(id) = session_file(relative) else {
            continue;
        };
        let key = collector::session_key("codex", id);
        if native_id.is_some_and(|native| native != id) || !known.contains(key.as_str()) {
            continue;
        }
        verified.insert(key);
        let plain = relative.extension().is_some_and(|ext| ext == "jsonl");
        let candidate = (plain, relative.starts_with("sessions"), modified, relative);
        let selected = files.entry(id).or_insert(candidate);
        *selected = (*selected).max(candidate);
    }
    if files.is_empty() {
        return;
    }
    for (id, name) in activity::session_titles(root) {
        if files.contains_key(id.as_str()) {
            let key = collector::session_key("codex", &id);
            if let Some(name) = title(&name) {
                titles.insert(key, name);
            } else {
                titles.remove(&key);
            }
        }
    }
    let ids = files.keys().copied().collect::<Vec<_>>();
    codex_metadata(root, &ids, titles, live);
    // 与上游相同，只读最近半小时变动的会话。历史、压缩文件仅使用索引和本机目录库。
    for (id, (plain, current, modified, relative)) in files {
        if !current {
            // 刚归档的日志仍可能带有十分钟内的用量，不能继续点亮实时连线。
            live.entry(collector::session_key("codex", id))
                .or_default()
                .archived = Some(true);
            continue;
        }
        if !plain || !modified.elapsed().is_ok_and(|age| age.as_secs() <= 1800) {
            continue;
        }
        let key = collector::session_key("codex", id);
        if live.get(&key).is_some_and(|s| s.session_kind.is_some()) {
            continue;
        }
        if let Some(data) = activity::read_tail(root, relative) {
            if !session_status(&data, id, live.entry(key.clone()).or_default()) {
                live.remove(&key);
                titles.remove(&key);
                verified.remove(&key);
            }
        }
    }
    for (id, status) in live {
        if status
            .parent_session_id
            .as_ref()
            .is_some_and(|parent| parent == id || !verified.contains(parent))
        {
            status.parent_session_id = None;
        }
    }
}

// 主目录优先于 sqlite 子目录，目录内只读编号最大的可用记录。忽略临时文件和链接。
fn state_databases(dir: &Path) -> Vec<PathBuf> {
    if !activity::plain_dir(dir) {
        return Vec::new();
    }
    let Ok(entries) = fs::read_dir(dir) else {
        return Vec::new();
    };
    let mut databases = Vec::new();
    for entry in entries.flatten() {
        let file = entry.file_name();
        let Some(number) = file
            .to_str()
            .and_then(|name| name.strip_suffix(".sqlite"))
            .and_then(|stem| stem.strip_prefix("state_"))
            .filter(|s| s.bytes().all(|ch| ch.is_ascii_digit()))
            .and_then(|s| s.parse::<u32>().ok())
        else {
            continue;
        };
        if entry.file_type().is_ok_and(|t| t.is_file()) {
            databases.push((std::cmp::Reverse(number), entry.path()));
        }
    }
    databases.sort_unstable_by_key(|item| item.0);
    databases.into_iter().map(|(_, path)| path).collect()
}

fn apply_thread_metadata(
    id: &str,
    row: &rusqlite::Row<'_>,
    titles: &mut BTreeMap<String, String>,
    live: &mut BTreeMap<String, SessionStatus>,
) {
    let key = collector::session_key("codex", id);
    let get = |field: &str| row.get::<_, String>(field).unwrap_or_default();
    let source = serde_json::from_str::<Value>(&get("source")).unwrap_or_default();
    let kind = get("thread_source").trim().to_ascii_lowercase();
    if kind == "guardian_review" || (kind != "user" && source["other"] == "guardian") {
        titles.remove(&key);
        live.entry(key).or_default().session_kind = Some("background-review");
        return;
    }
    if let Some(name) = title(&get("name")) {
        titles.entry(key.clone()).or_insert(name);
    }
    let model = display_model(&get("model"));
    let effort = effort(&get("reasoning_effort"));
    let parent = agent_parent(&source);
    if !model.is_empty() || effort.is_some() || parent.is_some() {
        let status = live.entry(key).or_default();
        if !model.is_empty() {
            status.latest_model = Some(model);
        }
        if let Some(value) = effort {
            status.reasoning_effort = Some(value);
        }
        if let Some(value) = parent {
            status.parent_session_id = Some(value);
        }
    }
}

fn codex_metadata(
    root: &Path,
    ids: &[&str],
    titles: &mut BTreeMap<String, String>,
    live: &mut BTreeMap<String, SessionStatus>,
) {
    if ids.is_empty() || !activity::plain_dir(root) {
        return;
    }
    // 先去重，再逐库消去已经命中的会话。新库的空记录也不能用旧库的字段补齐。
    let mut missing: BTreeSet<_> = ids.iter().copied().collect();
    let nested = root.join("sqlite");
    for dir in [root, &nested] {
        for file in state_databases(dir) {
            if missing.is_empty() {
                return;
            }
            let Ok(db) = database::open_readonly(&file, true) else {
                continue;
            };
            // 兼容缺少新列的数据库，只可查询固定名单。title 和预览字段可能包含问题正文。
            let Ok(info) = db.prepare("SELECT * FROM threads LIMIT 0") else {
                continue;
            };
            let columns = [
                "id",
                "name",
                "thread_source",
                "source",
                "reasoning_effort",
                "model",
            ]
            .into_iter()
            .filter(|name| info.column_index(name).is_ok())
            .collect::<Vec<_>>();
            if columns.first() != Some(&"id") {
                continue;
            }
            let fields = columns.join(",");
            let pending: Vec<_> = missing.iter().copied().collect();
            for batch in pending.chunks(400) {
                let placeholders = vec!["?"; batch.len()].join(",");
                let sql = format!("SELECT {fields} FROM threads WHERE id IN ({placeholders})");
                let Ok(mut statement) = db.prepare_cached(&sql) else {
                    continue;
                };
                let Ok(mut rows) = statement.query(rusqlite::params_from_iter(batch)) else {
                    continue;
                };
                while let Ok(Some(row)) = rows.next() {
                    let Ok(id) = row.get::<_, String>(0) else {
                        continue;
                    };
                    // SQLite 的列可配置为忽略大小写，仍须按请求中的原始身份匹配。
                    if batch.binary_search(&id.as_str()).is_ok() && missing.remove(id.as_str()) {
                        apply_thread_metadata(&id, row, titles, live);
                    }
                }
            }
        }
    }
}

// 只保留一份已经完成的本机快照。单独加锁，避免重开窗口排在正在读取日志的线程之后。
#[derive(Default)]
pub struct Cache {
    latest: Mutex<Option<Cached>>,
    saved: Arc<Mutex<u64>>,
}

struct Cached {
    roots: BTreeMap<String, PathBuf>,
    prices: pricing::Prices,
    zone: String,
    finished: Instant,
    data: Snapshot,
}

fn same_day(at: i64, now: DateTime<Local>) -> bool {
    DateTime::from_timestamp(at, 0)
        .is_some_and(|t| t <= now && t.with_timezone(&Local).date_naive() == now.date_naive())
}

impl Cache {
    // 大窗关闭后保留小窗复用的数字。汇总在后台完成，不能覆盖期间已经发布的新快照。
    #[cfg(any(windows, test))]
    pub(crate) fn compact(&self) {
        let Some(source) = self.latest.lock().ok().and_then(|slot| {
            slot.as_ref()
                .filter(|c| !c.data.summary_only && c.data.groups.len() > INLINE_GROUPS)
                .map(|c| c.data.clone())
        }) else {
            return;
        };
        let Some(panel) = preview::cached_panel(&source) else {
            return;
        };
        if let Ok(mut slot) = self.latest.lock() {
            if let Some(cached) = slot
                .as_mut()
                .filter(|c| Arc::ptr_eq(&c.data.groups, &source.groups))
            {
                cached.data = panel;
            }
        }
    }

    fn remember(&self, state: &Scanner, snapshot: &Snapshot) {
        let Some(finished) = state.collected.finished else {
            return;
        };
        if !state.full_scan || snapshot.issues != 0 {
            return;
        }
        let mut data = snapshot.clone();
        // 从细环转到指定会话属于一次点击，不能在下次打开时重新跳转。
        data.recent = None;
        if let Ok(mut slot) = self.latest.lock() {
            if data.summary_only
                && slot.as_ref().is_some_and(|c| {
                    !c.data.summary_only
                        && c.finished == finished
                        && c.prices == state.collected.prices
                })
            {
                return;
            }
            *slot = Some(Cached {
                roots: state.scanned_roots.clone(),
                prices: state.collected.prices.clone(),
                zone: state.collected.zone.clone(),
                finished,
                data,
            });
        }
    }

    fn get(&self, scanner: &SharedScanner, config: &crate::settings::Config) -> Option<Snapshot> {
        let roots = config.prefs.usage_roots();
        let zone = iana_time_zone::get_timezone().unwrap_or_default();
        let now = Local::now();
        // 正在扫描时只用缓存，等前端首屏显示后再校验。
        let state = scanner.try_lock().ok();
        if state.as_ref().is_some_and(|s| s.pending_session.is_some()) {
            return None;
        }
        let slot = self.latest.lock().ok()?;
        let cached = slot.as_ref()?;
        if roots != cached.roots
            || config.model_prices != cached.prices
            || zone != cached.zone
            || !same_day(cached.data.last_scan, now)
        {
            return None;
        }
        let mut data = cached.data.clone();
        let age = now.timestamp() - data.last_scan;
        data.revalidate = age >= 30
            || state.is_none_or(|s| !s.full_scan || s.collected.finished != Some(cached.finished));
        // 两扇窗都关闭时没有日志通知，缓存的剩余有效期结束后仅补一次校验。
        if !data.revalidate {
            data.verify_after_ms = Some(((30 - age) * 1000) as u64);
        }
        Some(data)
    }
}

// 小历史一次交付，避免为少量会话反复跨进程请求。
const INLINE_GROUPS: usize = 2048;

#[derive(Serialize, Deserialize)]
pub(crate) struct DetailRange {
    start: String,
    end: String,
}

impl Snapshot {
    // 大历史只传当前范围的归属。其余日期的工具、模型和费用仍用于趋势和完整周期小计。
    // 不改共享缓存，切换到更宽的范围时可以直接从同一快照取回真实会话。
    fn narrow(&mut self, range: &DetailRange, now: i64) -> bool {
        if self.summary_only || self.groups.len() <= INLINE_GROUPS || range.start.is_empty() {
            return false;
        }
        let inside = |g: &Group| g.day >= range.start && g.day <= range.end;
        if self.groups.iter().all(inside) {
            return false;
        }
        // 昨天开始、今天仍在运行的会话要从月/全部周期补回。保留其全部分组，
        // 并让渲染器按自己的活跃时限判断状态，不能把历史 Token 记在今天。
        let cutoff = now - 30 * 60 * 1000;
        let recent: std::collections::HashSet<&str> = self
            .groups
            .iter()
            .filter(|g| !g.session.is_empty() && g.usage.at >= cutoff)
            .map(|g| g.session.as_str())
            .chain(self.live.iter().filter_map(|(id, live)| {
                live.last_activity_ms
                    .filter(|at| *at >= cutoff)
                    .map(|_| id.as_str())
            }))
            .collect();
        let mut compact = Vec::<Group>::new();
        let mut days = HashMap::new();
        let mut titles = BTreeMap::new();
        let mut live = BTreeMap::new();
        for g in self.groups.iter() {
            if inside(g) || recent.contains(g.session.as_str()) {
                if let Some(title) = self.titles.get(&g.session) {
                    titles.insert(g.session.clone(), title.clone());
                }
                if let Some(status) = self.live.get(&g.session) {
                    live.insert(g.session.clone(), status.clone());
                }
                compact.push(g.clone());
                continue;
            }
            // 沿用首见顺序，避免改变同额工具/模型的显示次序。
            let index = *days
                .entry((&g.day, &g.provider, &g.model))
                .or_insert_with(|| {
                    compact.push(Group {
                        day: g.day.clone(),
                        provider: g.provider.clone(),
                        project: String::new(),
                        session: String::new(),
                        model: g.model.clone(),
                        usage: Bucket::default(),
                    });
                    compact.len() - 1
                });
            let total = &mut compact[index].usage;
            total.parts.merge(&g.usage.parts);
            total.cost.merge(g.usage.cost);
        }
        self.groups = Arc::new(compact);
        self.titles = Arc::new(titles);
        self.live = Arc::new(live);
        true
    }
}

// 远端统计只在交给窗口时合入，绝不写回本机扫描缓存、归档或下一次上传。
#[derive(Serialize)]
pub(crate) struct WindowSnapshot {
    #[serde(flatten)]
    local: Snapshot,
    #[serde(skip_serializing_if = "Option::is_none")]
    sync: Option<crate::device_sync::Feed>,
    #[serde(skip_serializing_if = "Option::is_none")]
    detail_range: Option<DetailRange>,
}

#[tauri::command]
pub(crate) async fn dashboard_snapshot(
    window: tauri::WebviewWindow,
    scanner: State<'_, SharedScanner>,
    store: State<'_, crate::settings::Shared>,
    cache: State<'_, Arc<Cache>>,
    force: bool,
    prefer_cached: Option<bool>,
    detail_range: Option<DetailRange>,
) -> Result<WindowSnapshot, String> {
    use tauri::Manager;
    let dashboard = window.label() == crate::dashboard::LABEL;
    let detail_range = detail_range.filter(|_| dashboard);
    if let Some(r) = &detail_range {
        check_range(&r.start, &r.end)?;
    }
    let response = |mut local: Snapshot| WindowSnapshot {
        detail_range: detail_range.filter(|r| local.narrow(r, Utc::now().timestamp_millis())),
        local,
        sync: window.state::<crate::device_sync::Service>().feed(),
    };
    if prefer_cached == Some(true) && !force {
        // 大窗可用小窗的日汇总先显示数字。小窗只取匿名摘要，不接收会话和项目明细。
        if dashboard {
            if let Some(snapshot) = cache.get(&scanner, &store.snapshot()) {
                return Ok(response(snapshot));
            }
        }
        // 刚启动还没有内存快照时，先读当天上次完成的匿名统计。细环跳转始终走实时交接。
        let cold = cache.latest.lock().is_ok_and(|slot| slot.is_none())
            && scanner
                .try_lock()
                .ok()
                .is_none_or(|s| s.pending_session.is_none() && !s.full_scan);
        if cold {
            if let Some(data) = preview::load(store.inner().clone()).await {
                return Ok(response(data));
            }
        }
    }
    collect(
        scanner.inner().clone(),
        store.inner().clone(),
        cache.inner().clone(),
        force,
        Some(window.label()),
    )
    .await
    .map(response)
}

async fn collect(
    scanner: SharedScanner,
    store: crate::settings::Shared,
    cache: Arc<Cache>,
    force: bool,
    label: Option<&str>,
) -> Result<Snapshot, String> {
    let take_recent = label == Some(crate::dashboard::LABEL);
    // 启动预读没有会话消费者，只准备匿名日表。真实打开大窗时再解析标题和活动。
    let panel = label.is_none() || label == Some("main");
    // 快速收起再展开沿用同一轮的 30 秒有效期。强制刷新、扫描中或配置变化仍走正常采集。
    if panel && !force {
        if let Some(summary) = cache
            .get(&scanner, &store.snapshot())
            .as_ref()
            .and_then(preview::cached_panel)
        {
            return Ok(summary);
        }
    }
    let local = store.clone();
    with_dashboard(scanner, store, force, take_recent, move |state, recent| {
        let data = if panel {
            preview::build_panel(state)
        } else {
            build(state, recent)
        };
        cache.remember(state, &data);
        preview::save(&cache, &local, state, &data);
        data
    })
    .await
}

// 已用过仪表盘且启用本机摘要时，启动后只预读一次，不创建窗口或启动常驻轮询。
// 与双窗共用扫描锁和缓存，恰好打开窗口时复用同一轮采集。预读不消费细环跳转。
#[cfg(windows)]
pub fn warm(app: &AppHandle) {
    use tauri::Manager;
    let store = app.state::<crate::settings::Shared>().inner().clone();
    let config = store.snapshot();
    if !config.dashboard.has_saved_window()
        || !config.prefs.codex_archive
        || config.prefs.usage_roots().is_empty()
    {
        return;
    }
    let scanner = app.state::<SharedScanner>().inner().clone();
    let cache = app.state::<Arc<Cache>>().inner().clone();
    tauri::async_runtime::spawn(async move {
        let _ = collect(scanner, store, cache, false, None).await;
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    const THREAD: &str = "019681d9-e00f-7145-9a05-e018f7f4a000";

    #[test]
    fn closing_large_dashboard_releases_identity_data_but_keeps_panel_totals() {
        let mut state = collector_tests::grouped_scanner(30, 100);
        state.full_scan = true;
        state.collected.finished = Some(Instant::now());
        let cache = Cache::default();
        let data = build(&state, None);
        let held = Arc::downgrade(&data.groups);
        cache.remember(&state, &data);
        drop(data);
        let panel = preview::build_panel(&state);
        cache.remember(&state, &panel);
        assert!(held.upgrade().is_some());
        cache.compact();
        assert!(held.upgrade().is_none());
        let slot = cache.latest.lock().unwrap();
        let cached = &slot.as_ref().unwrap().data;
        assert!(cached.summary_only && cached.titles.is_empty() && cached.live.is_empty());
        assert_eq!(json!(cached), json!(panel));
    }

    #[test]
    fn scoped_history_preserves_day_model_totals_and_live_cross_day_sessions() {
        let scanner = collector_tests::grouped_scanner(40, 100);
        let mut complete = build(&scanner, None);
        let now = complete.groups.last().unwrap().usage.at;
        let active = complete.groups[0].session.clone();
        let old = complete.groups[1].session.clone();
        Arc::make_mut(&mut complete.live).insert(
            active.clone(),
            SessionStatus {
                last_activity_ms: Some(now - 1_000),
                waiting_for_input: true,
                ..Default::default()
            },
        );
        complete.titles = Arc::new(BTreeMap::from([
            (active.clone(), "active".to_string()),
            (old.clone(), "old".to_string()),
        ]));
        // 反序清单也要保留完整工具、模型小计。范围外的旧标题不再交给窗口。
        Arc::make_mut(&mut complete.groups).reverse();
        let mut partial = complete.clone();
        let today = "2026-02-09".to_string();
        let range = DetailRange {
            start: today.clone(),
            end: today.clone(),
        };
        assert!(partial.narrow(&range, now));
        assert_eq!(complete.groups.len(), 4000);
        assert_eq!(
            partial.groups.iter().filter(|g| g.day == today).count(),
            100
        );
        assert!(partial.groups.iter().any(|g| g.session == active));
        assert!(!partial.groups.iter().any(|g| g.session == old));
        assert!(partial.live[&active].waiting_for_input);
        assert!(partial.titles.contains_key(&active) && !partial.titles.contains_key(&old));
        assert_eq!(complete.titles.len(), 2);
        let totals = |snapshot: &Snapshot| {
            let mut map = BTreeMap::new();
            for g in snapshot.groups.iter() {
                let key = (g.day.clone(), g.provider.clone(), g.model.clone());
                let entry = map.entry(key).or_insert_with(Bucket::default);
                entry.parts.merge(&g.usage.parts);
                entry.cost.merge(g.usage.cost);
            }
            map.into_iter()
                .map(|(k, v)| (k, json!(v)))
                .collect::<Vec<_>>()
        };
        assert_eq!(totals(&complete), totals(&partial));
        assert!(!complete.narrow(
            &DetailRange {
                start: String::new(),
                end: today
            },
            now
        ));
        assert_eq!(complete.groups.len(), 4000);
        assert!(!partial.narrow(&range, now));
    }

    #[test]
    #[ignore = "对照 365 天全部分组和当天投影的实际序列化开销"]
    fn dashboard_scope_benchmark() {
        let scanner = collector_tests::grouped_scanner(365, 100);
        let complete = build(&scanner, None);
        let now = complete.groups.last().unwrap().usage.at;
        let range = DetailRange {
            start: "2026-12-31".into(),
            end: "2026-12-31".into(),
        };
        let raw = serde_json::to_vec(&complete).unwrap();
        let mut times = Vec::new();
        for _ in 0..9 {
            let start = Instant::now();
            let mut partial = complete.clone();
            assert!(partial.narrow(&range, now));
            let bytes = serde_json::to_vec(&partial).unwrap();
            times.push(start.elapsed().as_micros());
            assert!(bytes.len() * 5 < raw.len());
            if times.len() == 1 {
                println!(
                    "groups {} -> {}, bytes {} -> {}",
                    complete.groups.len(),
                    partial.groups.len(),
                    raw.len(),
                    bytes.len()
                );
            }
        }
        times.sort_unstable();
        println!("scoped + serialize us {times:?}");
    }

    #[test]
    fn workbuddy_local_usage_deduplicates_and_only_uses_matched_metadata() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        let logs = root.join("projects/synthetic");
        fs::create_dir_all(&logs).unwrap();
        let db = rusqlite::Connection::open(root.join("workbuddy.db")).unwrap();
        db.execute_batch("CREATE TABLE sessions(id,cwd,title,custom_title,deleted_at);
            INSERT INTO sessions VALUES ('b','C:/private/wrong','deleted',NULL,1),('c','C:/private/extra','unused',NULL,NULL);").unwrap();
        db.execute(
            "INSERT INTO sessions VALUES ('a',?1,'old','Weekly report',NULL)",
            [collector_tests::fixture_path("private/TestRepo")],
        )
        .unwrap();
        drop(db);
        let entry = |session: &str, msg: &str, cwd: &str| {
            json!({
                "sessionId":session,"timestamp":1798423200000_i64,"type":"message","role":"assistant",
                "cwd":cwd,"providerData":{"messageId":msg,"model":"deepseek-v4-pro"},
                "message":{"content":"secret text","usage":{"input_tokens":80,"cache_read_input_tokens":50,"output_tokens":20,"total_tokens":100}}
            })
        };
        let a = entry("a", "first", "");
        let b = entry("b", "second", "D:/WorkBuddy/versions/5.13.2");
        fs::write(logs.join("a.jsonl"), format!("{a}\n{a}\n{b}\n")).unwrap();
        let mut scanner = Scanner::default();
        let roots = BTreeMap::from([("workbuddy".into(), root.to_owned())]);
        scanner.scan(&roots);
        let snap = build(&scanner, None);
        let id = collector::session_key("workbuddy", "a");
        assert_eq!(snap.groups.len(), 2);
        assert_eq!(snap.titles.len(), 1);
        assert_eq!(snap.titles[&id], "Weekly report");
        let g = snap.groups.iter().find(|g| g.session == id).unwrap();
        assert_eq!(g.project, "TestRepo");
        assert_eq!(
            (
                g.usage.parts.input,
                g.usage.parts.read,
                g.usage.parts.output
            ),
            (30, 50, 20)
        );
        let json = serde_json::to_string(&snap).unwrap();
        assert!(!["private", "secret text", "deleted", "5.13.2", "first"]
            .iter()
            .any(|s| json.contains(s)));
        scanner.scan(&BTreeMap::new());
        assert!(build(&scanner, None).groups.is_empty());
    }

    #[test]
    fn native_workbuddy_projects_and_details_agree() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        let logs = root.join("projects/demo");
        fs::create_dir_all(&logs).unwrap();
        let line = json!({"sessionId":"session-1","type":"function_call","id":"call-1","timestamp":1798423200000_i64,
            "cwd":collector_tests::fixture_path("private/Example"),"providerData":{"model":"deepseek-v4.1-flash","messageId":"m1",
            "rawUsage":{"prompt_tokens":100,"completion_tokens":10,"prompt_cache_hit_tokens":80,"total_tokens":110,"credit":2456}}});
        fs::write(logs.join("session-1.jsonl"), format!("{line}\n{line}\n")).unwrap();
        let roots = BTreeMap::from([("workbuddy".into(), root.to_owned())]);
        let mut scanner = Scanner::default();
        scan_roots(&mut scanner, roots, true, Instant::now(), &|| true).unwrap();
        assert!(
            scanner.collected.sources.contains_key("workbuddy"),
            "{:?}",
            scanner.collected.status()
        );
        let snap = build(&scanner, None);
        assert_eq!(snap.groups.len(), 1);
        let g = &snap.groups[0];
        assert_eq!(g.project, "Example");
        assert_eq!(g.session, collector::session_key("workbuddy", "session-1"));
        assert_eq!(g.model, "deepseek-v4.1-flash");
        assert_eq!(
            (
                g.usage.parts.input,
                g.usage.parts.read,
                g.usage.parts.output
            ),
            (20, 80, 10)
        );
        let report = scanner.query(&Filter {
            provider: "workbuddy".into(),
            record_page: Some(0),
            ..Default::default()
        });
        assert_eq!(report.totals.total, 110);
        assert_eq!(report.detail_calls, Some(1));
        assert!(!report.collectors.contains_key("detail"));
    }

    #[test]
    fn panel_matches_dashboard_for_grouped_usage_and_fallback_rows() {
        let mut state = collector_tests::grouped_scanner(3, 12);
        let source = Arc::make_mut(state.collected.sources.get_mut("codex").unwrap());
        let first = &mut source.groups[0];
        first.standard_cost = Some(1.25);
        source.activity.insert(first.day.clone(), (3, Some(1500)));
        for provider in ["zcode", "claude", "codex"] {
            state.rows.push(Arc::new(Row {
                at: first.last_active_ms,
                provider: provider.into(),
                session_key: "private-session".into(),
                model: "private-model".into(),
                input: 60,
                read: 20,
                write: 10,
                output: 10,
                total: 70,
                ..Default::default()
            }));
        }
        let full = build(&state, None);
        let panel = preview::build_panel(&state);
        assert_eq!(panel.groups.len(), 5);
        assert!(panel.partial_activity);
        assert_eq!(
            serde_json::to_value(&panel).unwrap(),
            serde_json::to_value(preview::cached_panel(&full).unwrap()).unwrap()
        );
        let cached = preview::cached_panel(&panel).unwrap();
        assert!(Arc::ptr_eq(&panel.groups, &cached.groups));
        state.errors = 2;
        assert_eq!(preview::build_panel(&state).issues, 2);
    }

    #[test]
    fn native_panel_then_dashboard_reuses_scan_and_keeps_session_details() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("迁移目录 Codex");
        collector_tests::sample(&root, 1, 3);
        let mut config = crate::settings::Config::default();
        config.prefs.roots = BTreeMap::from([("codex".into(), root.clone())]);
        config.prefs.codex_archive = false;
        let store = Arc::new(crate::settings::Store {
            dir: dir.path().to_owned(),
            config: Mutex::new(config),
        });
        let scanner = SharedScanner::default();
        let cache = Arc::new(Cache::default());
        let read = |label, force| {
            tauri::async_runtime::block_on(collect(
                scanner.clone(),
                store.clone(),
                cache.clone(),
                force,
                Some(label),
            ))
            .unwrap()
        };
        let panel = read("main", false);
        let scan = scanner.lock().unwrap().collected.finished.unwrap();
        assert_eq!(
            scanner.lock().unwrap().collected.status()["codex"],
            collector::GROUPED_TAG
        );
        assert!(panel.summary_only && panel.groups.iter().all(|g| g.session.is_empty()));
        assert!(Arc::ptr_eq(&panel.groups, &read("main", false).groups));
        let full = read(crate::dashboard::LABEL, false);
        assert_eq!(scanner.lock().unwrap().collected.finished, Some(scan));
        assert!(!full.summary_only && full.groups.iter().any(|g| !g.session.is_empty()));
        let total = |s: &Snapshot| s.groups.iter().map(|g| g.usage.parts.output).sum::<u64>();
        assert_eq!(total(&panel), 60);
        assert_eq!(total(&full), total(&panel));
        collector_tests::sample(&root, 2, 1);
        assert_eq!(total(&read("main", true)), 80);
    }

    #[test]
    #[ignore = "36,500 个合成会话分组，测量大窗、小窗、缓存及序列化，不访问用户目录"]
    fn dashboard_performance() {
        use std::hint::black_box;
        let dir = tempfile::tempdir().unwrap();
        let mut config = crate::settings::Config::default();
        config.prefs.roots.clear();
        config.prefs.codex_archive = false;
        let store = crate::settings::Store {
            dir: dir.path().to_owned(),
            config: Mutex::new(config.clone()),
        };
        let scanner = SharedScanner::default();
        let cache = Cache::default();
        let mut state = scanner.lock().unwrap();
        *state = collector_tests::grouped_scanner(365, 100);
        state.last_scan = Local::now().timestamp();
        state.full_scan = true;
        state.collected.finished = Some(Instant::now());
        state.collected.zone = iana_time_zone::get_timezone().unwrap_or_default();
        let mut times = [const { Vec::new() }; 8];
        for _ in 0..9 {
            let start = Instant::now();
            let data = black_box(build(&state, None));
            times[0].push(start.elapsed().as_nanos());
            assert_eq!(data.groups.len(), 36_500);
            let start = Instant::now();
            cache.remember(&state, &data);
            times[1].push(start.elapsed().as_nanos());
            let start = Instant::now();
            let cached = black_box(cache.get(&scanner, &config).unwrap());
            times[2].push(start.elapsed().as_nanos());
            assert_eq!(cached.groups.len(), data.groups.len());
            let start = Instant::now();
            let bytes = black_box(serde_json::to_vec(&cached).unwrap());
            times[3].push(start.elapsed().as_nanos());
            assert!(bytes.len() > 36_500 * 100);
            let start = Instant::now();
            let panel = black_box(preview::cached_panel(&data).unwrap());
            times[4].push(start.elapsed().as_nanos());
            assert_eq!(panel.groups.len(), 365);
            assert_eq!(panel.groups[0].usage.parts.output, 8000);
            let start = Instant::now();
            let direct = black_box(preview::build_panel(&state));
            preview::save(&cache, &store, &state, &direct);
            times[7].push(start.elapsed().as_nanos());
            assert_eq!(
                serde_json::to_vec(&panel).unwrap(),
                serde_json::to_vec(&direct).unwrap()
            );
            for (index, group) in [(5, "cost"), (6, "daily_model")] {
                let f = Filter {
                    group: group.into(),
                    ..Default::default()
                };
                let start = Instant::now();
                let report = black_box(aggregate(&state, &f, None));
                times[index].push(start.elapsed().as_nanos());
                if index == 5 {
                    assert_eq!(report.costs.len(), 365 * 4);
                } else {
                    assert_eq!(report.totals.total, 14_600_000);
                }
            }
        }
        for (name, mut values) in [
            "snapshot",
            "remember",
            "cached",
            "serialize",
            "panel_summary",
            "cost",
            "trend",
            "panel_direct",
        ]
        .into_iter()
        .zip(times)
        {
            values.sort_unstable();
            println!("dashboard {name}: median {} ns", values[4]);
        }
    }

    #[test]
    fn intraday_preserves_requests_and_local_minute_boundaries() {
        let mut scanner = Scanner::default();
        let day = "2026-12-10";
        let start = day
            .parse::<chrono::NaiveDate>()
            .unwrap()
            .and_hms_opt(0, 0, 0)
            .unwrap()
            .and_local_timezone(Local)
            .unwrap()
            .timestamp_millis();
        for (seconds, output, duration) in [
            (-1, 9, Some(1000)),
            (0, 200, Some(1000)),
            (30, 600, Some(2000)),
            (59, 500, None),
            (60, 0, Some(5000)),
            (86399, 8, Some(2000)),
            (86400, 9, Some(1000)),
        ] {
            scanner.rows.push(Arc::new(Row {
                at: start + seconds * 1000,
                provider: "codex".into(),
                model: "alpha".into(),
                session_key: "hidden-session".into(),
                project: "hidden-project".into(),
                output,
                input: 10,
                read: 13,
                total: output + 10,
                duration,
                first: Some(500),
                ..Default::default()
            }));
        }
        assert!(intraday(&mut scanner, "2026-02-30".into(), day.into()).is_err());
        let data = intraday(&mut scanner, day.into(), day.into()).unwrap();
        let points = &data[day]["codex"];
        assert_eq!(
            points.iter().map(|p| p.minute).collect::<Vec<_>>(),
            [0, 0, 0, 1, 1439]
        );
        assert_eq!((points[0].read, points[0].miss), (10, 0));
        assert_eq!(
            (points[1].duration, points[1].output, points[1].first),
            (Some(2000), 600, Some(500))
        );
        assert!(points[2].duration.is_none());
        assert!(!serde_json::to_string(&data).unwrap().contains("hidden-"));
        let speed = intraday(&mut scanner, day.into(), "2026-12-11".into()).unwrap();
        assert_eq!(speed[day]["codex"].len(), 4);
        assert_eq!(speed["2026-12-11"]["codex"][0].minute, 0);
    }

    #[test]
    fn native_speed_matches_minute_details() {
        let home = tempfile::tempdir().unwrap();
        collector_tests::sample(home.path(), 1, 53);
        let mut scanner = Scanner::default();
        let roots = BTreeMap::from([("codex".into(), home.path().to_owned())]);
        scan_roots(&mut scanner, roots.clone(), true, Instant::now(), &|| true).unwrap();
        let snapshot = build(&scanner, None);
        assert!(scanner.collected.sources.contains_key("codex"));
        assert!(scanner.details.is_none());
        assert_eq!(snapshot.activity.len(), 2);
        // 首日 52 笔超过单页上限，且包含两个模型。逐日和分时都必须拿到完整明细。
        let first = snapshot.activity.first_key_value().unwrap().0;
        let last = snapshot.activity.last_key_value().unwrap().0;
        let range = intraday(&mut scanner, first.clone(), last.clone()).unwrap();
        let daily = intraday(&mut scanner, first.clone(), first.clone()).unwrap();
        assert_eq!(daily[first]["codex"].len(), 52);
        assert_eq!(range[last]["codex"].len(), 1);
        for model in ["gpt-5.2", "gpt-5.4"] {
            let sum = |rows: &[ActivityRow]| {
                rows.iter()
                    .filter(|p| p.model == model)
                    .map(|p| (p.output, p.duration.unwrap()))
                    .reduce(|(a, b), (c, d)| (a + c, b + d))
            };
            assert_eq!(sum(&range[first]["codex"]), Some((520, 26000)));
            assert_eq!(sum(&daily[first]["codex"]), sum(&range[first]["codex"]));
        }

        // 新增同名项目会重新标注展示行，直接检查文件缓存中的原始事件是否复用。
        let detail = scanner.details.as_ref().unwrap();
        let (key, file) = detail.files.iter().next().unwrap();
        let (event, old) = file.events.iter().next().unwrap();
        let (key, event, old) = (key.clone(), event.clone(), old.clone());
        collector_tests::sample(home.path(), 2, 2);
        scan_roots(&mut scanner, roots, true, Instant::now(), &|| true).unwrap();
        assert!(scanner.details_stale);
        let refreshed = intraday(&mut scanner, first.clone(), last.clone()).unwrap();
        assert_eq!(refreshed[first]["codex"].len(), 53);
        assert!(!scanner.details_stale);
        let detail = scanner.details.as_ref().unwrap();
        assert!(Arc::ptr_eq(&detail.files[&key].events[&event], &old));
        assert!(detail.rows.iter().all(|r| r.project.starts_with("app · ")));

        scan_roots(&mut scanner, BTreeMap::new(), true, Instant::now(), &|| {
            true
        })
        .unwrap();
        assert!(scanner.details.is_none());
        assert!(intraday(&mut scanner, first.clone(), last.clone())
            .unwrap()
            .is_empty());
    }

    #[test]
    fn same_name_rolls_up_in_dashboard_but_stays_distinct_for_local_filters() {
        let mut scanner = Scanner::default();
        for (suffix, tokens) in [("private/one/app", 70), ("private/two/app", 30)] {
            let dir = &collector_tests::fixture_path(suffix);
            scanner.rows.push(Arc::new(Row {
                at: 1_798_000_000_000,
                provider: "codex".into(),
                project: project(dir),
                project_key: collector::project_key(dir).into(),
                session_key: collector::session_key("codex", dir).into(),
                input: tokens,
                total: tokens,
                ..Default::default()
            }));
        }
        scanner.label_projects();
        scanner.label_projects();
        let snapshot = build(&scanner, None);
        assert_eq!(snapshot.groups.len(), 2);
        assert!(snapshot.groups.iter().all(|g| g.project == "app"));
        assert_eq!(
            snapshot
                .groups
                .iter()
                .map(|g| g.usage.parts.input)
                .sum::<u64>(),
            100
        );
        assert_ne!(scanner.rows[0].project, scanner.rows[1].project);
        let filter = Filter {
            project_key: scanner.rows[0].project_key.to_string(),
            ..Default::default()
        };
        assert_eq!(scanner.query(&filter).totals.total, 70);
        assert_eq!(
            project_basename("real · 12345678", "abcdef0123456789"),
            "real · 12345678"
        );
        assert_eq!(project_basename("real · label", ""), "real · label");
    }

    #[test]
    fn only_recognize_rollouts_in_codex_session_folders() {
        let file = format!("rollout-2026-12-20T01-02-03-{THREAD}.jsonl");
        for path in [
            format!("sessions/2026/12/20/{file}"),
            format!("archived_sessions/{file}"),
            format!("sessions/{file}.zst"),
        ] {
            assert_eq!(session_file(Path::new(&path)), Some(THREAD));
        }
        for path in [
            format!("sessions/../{file}"),
            format!("sessions/2026/12/21/{file}"),
            format!("sessions/tmp/{file}"),
            format!("sessions/{file}.disabled"),
            format!("sessions/other-{THREAD}.jsonl"),
            format!("sessions/{file}:stream"),
            format!("other/{file}"),
        ] {
            assert_eq!(session_file(Path::new(&path)), None);
        }
    }

    #[test]
    fn fallback_matches_catalog_and_recent_status_to_collected_sessions_only() {
        let dir = tempfile::tempdir().unwrap();
        let home = dir.path();
        let child = "019681d9-e00f-7145-9a05-e018f7f4a001";
        let review = "019681d9-e00f-7145-9a05-e018f7f4a002";
        let unknown = "019681d9-e00f-7145-9a05-e018f7f4a003";
        let write = |folder: &str, id: &str, parent: &str, model: &str, event: &str| {
            let path = home.join(folder);
            fs::create_dir_all(&path).unwrap();
            let mut rows = String::new();
            for row in [
                json!({"type":"session_meta","payload":{"id":id,"cwd":"C:/private/app",
                    "source":{"subagent":{"thread_spawn":{"parent_thread_id":parent}}}}}),
                json!({"type":"turn_context","payload":{"model":model,"effort":"high","instructions":"private"}}),
                json!({"type":"event_msg","timestamp":"2026-12-20T10:00:00Z","payload":{"type":"token_count",
                    "info":{"total_token_usage":{"total_tokens":100,"input_tokens":100}}}}),
                json!({"type":"event_msg","payload":{"type":event,"message":"private"}}),
            ] {
                rows.push_str(&format!("{row}\n"));
            }
            fs::write(
                path.join(format!("rollout-2026-12-20T01-02-03-{id}.jsonl")),
                rows,
            )
            .unwrap();
        };
        write(
            "sessions/2026/12/20",
            THREAD,
            unknown,
            "/private/model",
            "task_complete",
        );
        write(
            "archived_sessions",
            THREAD,
            unknown,
            "/private/model",
            "task_started",
        );
        write("sessions", child, THREAD, "gpt-5.4", "turn_complete");
        write("sessions", review, THREAD, "gpt-5.4", "task_started");
        write("sessions/temp", unknown, THREAD, "gpt-5.4", "task_started");
        let mut index = String::new();
        for (id, name) in [
            (THREAD, "附件 C:/private/file"),
            (child, "子\n任务"),
            (review, "private"),
            (unknown, "private"),
        ] {
            index.push_str(&format!("{}\n", json!({"id":id,"thread_name":name})));
        }
        fs::write(home.join("session_index.jsonl"), index).unwrap();
        fs::write(home.join("sessions/invalid.jsonl"), "invalid\n").unwrap();
        fs::create_dir(home.join("sqlite")).unwrap();
        let db = rusqlite::Connection::open(home.join("sqlite/state_5.sqlite")).unwrap();
        db.execute_batch(&format!(
            "CREATE TABLE threads (id TEXT PRIMARY KEY, name TEXT, title TEXT, thread_source TEXT);
            INSERT INTO threads VALUES ('{THREAD}', '生成标题', 'private', 'user');
            INSERT INTO threads VALUES ('{review}', 'private', 'private', 'guardian_review');
            INSERT INTO threads VALUES ('{unknown}', 'private', 'private', 'user');"
        ))
        .unwrap();
        drop(db);
        let mut scanner = Scanner::default();
        scanner.scan(&BTreeMap::from([("codex".into(), home.to_owned())]));
        assert!(scanner.collected.sources.is_empty());
        let snapshot = build(&scanner, None);
        let key = |id| collector::session_key("codex", id);
        assert_eq!(snapshot.issues, 1);
        assert_eq!(snapshot.titles.len(), 2);
        assert_eq!(snapshot.titles[&key(THREAD)], "生成标题");
        assert_eq!(snapshot.titles[&key(child)], "子 任务");
        assert_eq!(snapshot.live.len(), 3);
        let main = &snapshot.live[&key(THREAD)];
        assert_eq!(main.turn_ended, Some(true));
        assert!(main.parent_session_id.is_none());
        assert!(main.latest_model.is_none());
        let sub = &snapshot.live[&key(child)];
        assert_eq!(sub.parent_session_id.as_ref(), Some(&key(THREAD)));
        assert_eq!(sub.latest_model.as_deref(), Some("gpt-5.4"));
        assert_eq!(
            snapshot.live[&key(review)].session_kind,
            Some("background-review")
        );
        let screen = serde_json::to_string(&snapshot).unwrap();
        assert!(!screen.contains("private") && !screen.contains("019681d9-"));
    }

    #[test]
    fn newer_thread_rows_win_even_after_multiple_batches_and_missing_columns() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        fs::create_dir(root.join("sqlite")).unwrap();
        let make_db = |name: &str, sql: &str| {
            rusqlite::Connection::open(root.join(name))
                .unwrap()
                .execute_batch(sql)
                .unwrap();
        };
        make_db(
            "state_12.sqlite",
            "CREATE TABLE threads(id TEXT PRIMARY KEY, name TEXT, title TEXT);
            INSERT INTO threads VALUES ('k805', NULL, 'private'), ('k001','keep',NULL);",
        );
        make_db(
            "state_9.sqlite",
            "CREATE TABLE threads(id TEXT PRIMARY KEY, name TEXT);
            INSERT INTO threads VALUES ('k805','old'), ('k001','other');",
        );
        make_db(
            "sqlite/state_14.sqlite",
            "CREATE TABLE threads(id TEXT PRIMARY KEY, name TEXT);
            INSERT INTO threads VALUES ('k001','nested'), ('k403','fallback');",
        );
        let keys: Vec<_> = (0..806).map(|i| format!("k{i:03}")).collect();
        let mut ids: Vec<_> = keys.iter().map(String::as_str).rev().collect();
        ids.push("k805");
        let mut titles = BTreeMap::new();
        let mut live = BTreeMap::new();
        codex_metadata(root, &ids, &mut titles, &mut live);
        let key = |id| collector::session_key("codex", id);
        assert_eq!(titles.len(), 2);
        assert_eq!(titles[&key("k001")], "keep");
        assert_eq!(titles[&key("k403")], "fallback");
        assert!(!titles.contains_key(&key("k805")));
        assert!(live.is_empty());
    }

    #[test]
    fn thread_metadata_is_read_only_and_never_substitutes_message_content() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("state_5.sqlite");
        let db = rusqlite::Connection::open(&path).unwrap();
        db.execute_batch(r#"
            CREATE TABLE threads (id TEXT PRIMARY KEY, name TEXT, title TEXT, source TEXT, thread_source TEXT, reasoning_effort TEXT);
            INSERT INTO threads VALUES ('a', '示例名称', 'private question', '', 'user', 'high');
            INSERT INTO threads VALUES ('b', '', 'private body', '{"subagent":{"thread_spawn":{"parent_thread_id":"a"}}}', '', '');
            INSERT INTO threads VALUES ('c', 'private', 'private', '', 'guardian_review', '');
            INSERT INTO threads VALUES ('d', 'private', 'private', '', 'user', '');
        "#).unwrap();
        drop(db);
        let mut titles = BTreeMap::new();
        let mut live = BTreeMap::new();
        codex_metadata(dir.path(), &["a", "b", "c"], &mut titles, &mut live);
        let key = |id| collector::session_key("codex", id);
        assert_eq!(titles.len(), 1);
        assert_eq!(titles[&key("a")], "示例名称");
        assert_eq!(live[&key("a")].reasoning_effort.as_deref(), Some("high"));
        assert_eq!(live[&key("b")].parent_session_id.as_ref(), Some(&key("a")));
        assert_eq!(live[&key("c")].session_kind, Some("background-review"));
        assert!(!serde_json::to_string(&live).unwrap().contains("private"));
        assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 1);
    }

    #[test]
    fn last_activity_uses_only_confirmed_session_events_without_refreshing_old_rows() {
        let mut status = SessionStatus::default();
        let lines = r#"{"type":"event_msg","timestamp":"2024-02-29T23:59:59+08:00","payload":{"type":"token_count"}}
{"type":"event_msg","timestamp":"2024-03-01T00:00:03.456+08:00","payload":{"type":"task_started","thread_id":"sample"}}
{"type":"event_msg","timestamp":"2024-03-01T00:04:12Z","payload":{"type":"task_complete","thread_id":"other"}}
{"type":"response_item","timestamp":"invalid","payload":{"type":"function_call","name":"request_user_input","call_id":"one"}}
{"type":"event_msg","timestamp":null,"payload":{"type":"token_count"}}
{"type":"event_msg","timestamp":-1,"payload":{"type":"token_count"}}
{"type":"response_item","timestamp":"2999-01-01T00:00:00Z","payload":{"type":"function_call_output","call_id":"one"}}
{"type":"event_msg","timestamp":"2024-04-01T00:00:00Z","payload":"#;
        assert!(session_status(lines.as_bytes(), "sample", &mut status));
        let expected = DateTime::parse_from_rfc3339("2024-02-29T16:00:03.456Z")
            .unwrap()
            .timestamp_millis();
        assert_eq!(status.last_activity_ms, Some(expected));
        assert_eq!(status.turn_ended, Some(false));
        assert!(status.waiting_for_input);
        assert_eq!(
            serde_json::to_value(&status).unwrap()["lastActivityMs"],
            expected
        );

        let mut old = SessionStatus::default();
        let lines =
            br#"{"type":"event_msg","timestamp":{"bad":1},"payload":{"type":"task_started"}}
{"type":"event_msg","payload":{"type":"task_complete"}}"#;
        assert!(session_status(lines, "sample", &mut old));
        assert_eq!(old.turn_ended, Some(true));
        assert!(serde_json::to_value(&old)
            .unwrap()
            .get("lastActivityMs")
            .is_none());
        let aliases = br#"{"type":"response_item","created_at":"2024-02-29T15:50:00Z","payload":{"type":"message"}}
{"type":"turn_context","updatedAt":1709222403456,"payload":{"model":"test"}}"#;
        assert!(session_status(aliases, "sample", &mut old));
        assert_eq!(old.last_activity_ms, Some(1709222403456));
    }

    #[test]
    fn archived_session_with_recent_usage_is_not_live() {
        let dir = tempfile::tempdir().unwrap();
        let folder = dir.path().join("archived_sessions");
        fs::create_dir(&folder).unwrap();
        let stamp = Utc::now().to_rfc3339();
        let rows = [
            json!({"type":"session_meta","payload":{"id":THREAD}}),
            json!({"type":"event_msg","timestamp":stamp,"payload":{"type":"task_started"}}),
            json!({"type":"event_msg","timestamp":stamp,"payload":{"type":"token_count",
                "info":{"total_token_usage":{"total_tokens":10,"input_tokens":10}}}}),
        ]
        .map(|row| format!("{row}\n"))
        .concat();
        fs::write(
            folder.join(format!("rollout-2026-12-20T01-02-03-{THREAD}.jsonl")),
            rows,
        )
        .unwrap();
        let mut scanner = Scanner::default();
        scanner.scan(&BTreeMap::from([("codex".into(), dir.path().to_owned())]));
        let snapshot = build(&scanner, None);
        let session = &snapshot.live[&collector::session_key("codex", THREAD)];
        assert_eq!(session.archived, Some(true));
        assert!(session.last_activity_ms.is_none());
        assert_eq!(snapshot.groups[0].usage.parts.input, 10);
    }

    #[test]
    fn waiting_and_completed_turns_keep_only_confirmed_usage_metadata() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("sample.jsonl");
        let rows = r#"{"type":"event_msg","payload":{"type":"task_started"}}
{"type":"turn_context","payload":{"effort":"high","instructions":"private"}}
{"type":"event_msg","payload":{"type":"token_count","info":{"total_token_usage":{"total_tokens":9000},"last_token_usage":{"total_tokens":3600},"model_context_window":10000}}}
{"type":"response_item","payload":{"type":"function_call","name":"request_user_input","call_id":"abc","arguments":"private"}}
"#;
        fs::write(&path, rows).unwrap();
        let read = || {
            let data = activity::read_tail(dir.path(), Path::new("sample.jsonl")).unwrap();
            let mut status = SessionStatus::default();
            assert!(session_status(&data, "sample", &mut status));
            serde_json::to_value(status).unwrap()
        };
        let waiting = read();
        assert_eq!(waiting["waitingForInput"], true);
        assert_eq!(waiting["contextTokens"], 3600);
        assert_eq!(waiting["contextWindow"], 10000);
        assert!(!waiting.to_string().contains("private"));
        let response = r#"{"type":"response_item","payload":{"type":"function_call_output","call_id":"abc","output":"private"}}
{"type":"event_msg","payload":{"type":"token_count","info":{"last_token_usage":{"total_tokens":7000}}}}
{"type":"event_msg","payload":{"type":"token_count","info":{"model_context_window":12000}}}
"#;
        fs::write(&path, format!("{rows}{response}")).unwrap();
        let answered = read();
        assert_eq!(answered["waitingForInput"], false);
        assert_eq!(answered["turnEnded"], false);
        assert_eq!(answered["contextTokens"], 3600);
        assert_eq!(answered["contextWindow"], 10000);
        fs::write(
            &path,
            format!(
                "{rows}{}\n",
                serde_json::json!({"type":"event_msg","payload":{"type":"task_complete"}})
            ),
        )
        .unwrap();
        let ended = read();
        assert_eq!(ended["waitingForInput"], false);
        assert_eq!(ended["turnEnded"], true);
    }
}

#[cfg(test)]
#[test]
#[ignore = "36,500 个分组，完整快照切换至匿名面板，另计序列化"]
fn dashboard_panel_projection_benchmark() {
    let scanner = collector_tests::grouped_scanner(365, 100);
    let data = build(&scanner, None);
    let expected = serde_json::to_vec(&preview::build_panel(&scanner)).unwrap();
    let mut view = vec![];
    let mut full = vec![];
    for _ in 0..51 {
        let start = Instant::now();
        let panel = std::hint::black_box(preview::cached_panel(&data)).unwrap();
        view.push(start.elapsed().as_nanos());
        let bytes = serde_json::to_vec(&panel).unwrap();
        full.push(start.elapsed().as_nanos());
        assert_eq!(bytes, expected);
    }
    for (name, mut ns) in [("summary", view), ("payload", full)] {
        let first = ns.remove(0);
        let total = first + ns.iter().sum::<u128>();
        ns.sort_unstable();
        println!(
            "panel {name} first={first} p50={} p95={} sum={total} ns",
            ns[24], ns[47]
        );
    }
}
