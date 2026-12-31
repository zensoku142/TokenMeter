//! 在 SQLite 快照中关联步骤、生成记录和会话元数据。只解出计量所需的 protobuf 字段。
use super::*;
use crate::usage::database::{bytes, number, varint};
use rusqlite::{Connection, OptionalExtension};

fn string(data: &[u8], key: u64) -> Option<&str> {
    std::str::from_utf8(bytes(data, key)?)
        .ok()
        .map(str::trim)
        .filter(|s| !s.is_empty() && s.len() <= 4096)
}

fn timestamp(data: &[u8]) -> Option<i64> {
    let seconds = i64::try_from(number(data, 1, None)?).ok()?;
    let nanos = number(data, 2, Some(0))?;
    if nanos >= 1_000_000_000 {
        return None;
    }
    seconds
        .checked_mul(1000)?
        .checked_add((nanos / 1_000_000) as i64)
        .filter(|&v| v > 0)
}

fn elapsed(chat: &[u8]) -> Option<i64> {
    let nanos = |part: &[u8]| {
        let seconds = number(part, 1, Some(0))?;
        let fraction = number(part, 2, Some(0))?;
        if fraction >= 1_000_000_000 {
            return None;
        }
        seconds.checked_mul(1_000_000_000)?.checked_add(fraction)
    };
    let total = nanos(bytes(chat, 11)?)?.checked_add(nanos(bytes(chat, 12)?)?)?;
    i64::try_from(total / 1_000_000).ok()
}

// 仅从会话创建前一小时至当前时间后一小时内选择可信时间，避免把普通数字当作纪元值。
fn inferred(payload: &[u8], created: i64) -> Option<i64> {
    let range = created.saturating_sub(3_600_000)..=Utc::now().timestamp_millis() + 3_600_000;
    let allowed =
        |ms: &i64| (1_577_836_800_000..=4_102_444_800_000).contains(ms) && range.contains(ms);
    if let Some(time) = timestamp(payload).filter(allowed) {
        return Some(time);
    }
    let epoch = |num: u64| {
        let t = i64::try_from(num).ok()?;
        [t.saturating_mul(1000), t, t / 1000, t / 1_000_000]
            .into_iter()
            .find(allowed)
    };
    if let Some(n) = number(payload, 1, None).and_then(epoch) {
        return Some(n);
    }
    let raw: [u8; 8] = payload
        .strip_prefix(&[9])
        .unwrap_or(payload)
        .try_into()
        .ok()?;
    let first = epoch(u64::from_le_bytes(raw));
    let second = epoch(u64::from_be_bytes(raw));
    match (first, second) {
        (Some(a), Some(b)) if a != b => None,
        _ => first.or(second),
    }
}

fn canonical(model: &str) -> String {
    let normalized = model_label(model);
    let tag = normalized
        .strip_prefix("model_placeholder_")
        .unwrap_or(&normalized);
    let name = match tag {
        "m16" | "m36" | "m37" | "gemini-pro-agent" | "gemini-pro-default" => "gemini-3.1-pro",
        "m18" | "m47" | "m84" => "gemini-3-flash-preview",
        "m132" | "m133" | "gemini-3-flash-agent" | "gemini-3-flash-b" => "gemini-3.5-flash-high",
        "m187" => "gemini-3.5-flash-extra-low",
        "m20" | "gemini-3.5-flash-low" => "gemini-3.5-flash-medium",
        "m26" => "claude-opus-4-6",
        "m35" => "claude-sonnet-4-6",
        "m669" | "m525" | "m526" | "m527" | "m528" | "gemini-flash-worker-agy" => {
            "gemini-4-hydrogen"
        }
        "m537" | "m532" | "m533" | "m534" | "m535" | "gemini-pro-orchestrator-neon" => {
            "gemini-4-neon"
        }
        "m668"
        | "m681"
        | "m417"
        | "m418"
        | "m419"
        | "gemini-pro-orchestrator-argon"
        | "gemini-pro-orchestrator-g1-pro" => "gemini-4-argon",
        "m667" | "m427" | "m437" | "m438" | "gemini-pro-orchestrator" => "gemini-4-carbon",
        name if name.starts_with("claude-") => {
            if let Some((base, "thinking" | "low" | "medium" | "high")) = name.rsplit_once('-') {
                base
            } else {
                name
            }
        }
        _ => return normalized,
    };
    name.to_owned()
}

#[derive(Default)]
struct Times {
    steps: HashMap<u64, i64>,
    responses: HashMap<String, i64>,
    generations: HashMap<u64, i64>,
}

fn step_times(db: &Connection) -> rusqlite::Result<Times> {
    let mut result = Times::default();
    let mut query =
        db.prepare("SELECT idx,step_type,metadata FROM steps WHERE length(metadata)<=1048576")?;
    let mut rows = query.query([])?;
    while let Some(row) = rows.next()? {
        let Ok(data) = row.get_ref(2)?.as_blob() else {
            continue;
        };
        let Some(at) = bytes(data, 1).and_then(timestamp) else {
            continue;
        };
        if let Ok(id) = row.get::<_, u64>(0) {
            result.steps.insert(id, at);
        }
        if row.get::<_, u64>(1).ok() != Some(15) {
            continue;
        }
        if let Some(id) = bytes(data, 9).and_then(|meta| string(meta, 11)) {
            result.responses.insert(id.into(), at);
        }
        if let Some(key) = bytes(data, 20).and_then(|meta| number(meta, 3, None)) {
            result.generations.insert(key, at);
        }
    }
    Ok(result)
}

struct Context {
    session: Arc<str>,
    dir: Arc<str>,
    created: Option<i64>,
    modified: i64,
    times: Times,
}

impl Context {
    fn reading(&self, data: &[u8], index: Option<u64>) -> Result<Option<(Reading, String)>> {
        let Some(chat) = bytes(data, 1) else {
            return Ok(None);
        };
        let Some(usage) = bytes(chat, 4) else {
            return Ok(None);
        };
        let count = |key| number(usage, key, Some(0)).unwrap_or_default();
        let read = count(5);
        let write = count(4);
        let reasoning = count(9);
        let combined = count(3);
        let direct = count(10);
        if combined != 0 && direct == 0 && combined < reasoning {
            return Err(INVALID);
        }
        let output = if direct > 0 {
            direct + reasoning
        } else {
            combined.max(reasoning)
        };
        let tokens = Tokens {
            input: count(2) + read + write,
            output,
            read,
            write,
            reasoning,
        };
        if tokens.total() == 0 {
            return Ok(None);
        }
        let response = string(usage, 11);
        let step = number(data, 2, None).or_else(|| varint(&mut bytes(data, 2)?));
        let generation = bytes(chat, 9);
        let exact = generation
            .and_then(|gen| bytes(gen, 4))
            .and_then(timestamp)
            .or_else(|| self.times.steps.get(&step?).copied())
            .or_else(|| self.times.responses.get(response?).copied())
            .or_else(|| self.times.generations.get(&index?).copied());
        let at = exact
            .or_else(|| inferred(bytes(generation?, 10)?, self.created?))
            .or(self.created)
            .unwrap_or(self.modified);
        let span = exact.and_then(|_| elapsed(chat)).unwrap_or_default();
        let model = string(chat, 19).map(canonical).unwrap_or_default();
        let row = Reading {
            at,
            span,
            measured: span,
            tokens,
            session: self.session.clone(),
            dir: self.dir.clone(),
            identity: response.map(|id| Sha256::digest(id.as_bytes()).into()),
            model: model.into(),
            ..Default::default()
        };
        Ok(Some((
            row,
            string(chat, 21).unwrap_or_default().to_string(),
        )))
    }
}

fn known(row: &Reading) -> bool {
    !row.model.is_empty() && row.model.as_ref() != "gemini-default"
}

fn resolve_models(rows: Vec<(Reading, String)>) -> Log {
    let mut choices = HashMap::<String, Option<Arc<str>>>::new();
    let mut models = HashSet::new();
    for (r, label) in &rows {
        if !known(r) {
            continue;
        }
        models.insert(r.model.clone());
        if !label.is_empty() {
            let seen = choices
                .entry(label.clone())
                .or_insert_with(|| Some(r.model.clone()));
            if seen.as_ref() != Some(&r.model) {
                *seen = None;
            }
        }
    }
    // 显示名有冲突时不能猜测具体模型。只有全会话唯一且所有标签都能解释时才补无标签读数。
    let sole = if models.len() == 1
        && rows
            .iter()
            .all(|(r, s)| known(r) || s.is_empty() || choices.get(s).is_some_and(Option::is_some))
    {
        models.into_iter().next()
    } else {
        None
    };
    let mut log = Log::default();
    for (mut row, label) in rows {
        if !known(&row) {
            let found = if label.is_empty() {
                sole.clone()
            } else {
                choices.get(&label).cloned().flatten()
            };
            let fallback = match label.as_str() {
                "Gemini 3.5 Flash (Low)" => "gemini-3.5-flash-extra-low",
                "Gemini 3.5 Flash (Medium)" => "gemini-3.5-flash-medium",
                "Gemini 3.5 Flash (High)" => "gemini-3.5-flash-high",
                _ if !row.model.is_empty() => "gemini-default",
                _ => "unknown",
            };
            row.model = found.unwrap_or_else(|| Arc::from(fallback));
        }
        if row.model.starts_with("gemini-") {
            row.origin = Arc::from("google")
        }
        log.rows.push(row);
    }
    log
}

pub(super) fn read(path: &Path, mtime: SystemTime, current: &dyn Fn() -> bool) -> Result<Log> {
    let db = database::open_readonly(path, false).map_err(|_| "数据库不可读")?;
    let meta: Option<Vec<u8>> = db
        .query_row(
            "SELECT data FROM trajectory_metadata_blob WHERE length(data)<=1048576 LIMIT 1",
            [],
            |r| r.get(0),
        )
        .optional()
        .unwrap_or(None);
    let raw = meta.as_deref().unwrap_or_default();
    let dir = bytes(raw, 1)
        .and_then(|v| string(v, 1))
        .and_then(|s| tauri::Url::parse(s).ok())
        .and_then(|url| url.to_file_path().ok())
        .map(|p| p.to_string_lossy().into_owned())
        .unwrap_or_default();
    let context = Context {
        session: path
            .file_stem()
            .and_then(|k| k.to_str())
            .unwrap_or("unknown")
            .into(),
        dir: dir.into(),
        modified: modified(mtime),
        created: bytes(raw, 2).and_then(timestamp),
        times: step_times(&db).map_err(|_| INVALID)?,
    };
    if !db.table_exists(None, "gen_metadata").map_err(|_| INVALID)? {
        return Ok(Log::default());
    }
    let mut query = db
        .prepare("SELECT idx,data FROM gen_metadata WHERE length(data)<=16777216 ORDER BY idx")
        .map_err(|_| INVALID)?;
    let mut rows = query.query([]).map_err(|_| INVALID)?;
    let mut readings = Vec::new();
    while let Some(row) = rows.next().map_err(|_| INVALID)? {
        if !current() {
            return Err("采集已取消");
        }
        let Ok(data) = row.get_ref(1).map_err(|_| INVALID)?.as_blob() else {
            continue;
        };
        if let Some(item) = context.reading(data, row.get(0).ok())? {
            readings.push(item)
        }
    }
    Ok(resolve_models(readings))
}
