//! OpenCode 数据库可能在迁移期间同时包含两套表，旧 JSON 也可能尚未清理。
use super::*;
use rusqlite::Connection;

fn message_id(s: &str) -> [u8; 32] {
    Sha256::digest(s.as_bytes()).into()
}

fn usage(
    raw: &Value,
    second: bool,
    session: Option<&str>,
    directory: Option<&str>,
    id: Option<&str>,
) -> Option<Reading> {
    let role = raw["role"].as_str();
    if role != Some("assistant") && !(second && role.is_none()) {
        return None;
    }
    let model = raw["modelID"]
        .as_str()
        .or_else(|| raw["model"]["id"].as_str())?;
    let provider = raw["providerID"]
        .as_str()
        .or_else(|| raw["model"]["providerID"].as_str())
        .unwrap_or_default();
    let data = &raw["tokens"];
    let amount = |n: &Value| n.as_i64().map(|v| v.clamp(0, (1 << 53) - 1) as u64);
    let read = amount(&data["cache"]["read"])?;
    let write = amount(&data["cache"]["write"])?;
    let reasoning = amount(&data["reasoning"]).unwrap_or_default();
    let input = amount(&data["input"])? + read + write;
    let output = amount(&data["output"])? + reasoning;
    let created = raw["time"]["created"].as_f64()?;
    let span = raw["time"]["completed"]
        .as_f64()
        .map_or(0, |finish| (finish - created).max(0.) as i64);
    let session = session
        .or_else(|| raw["sessionID"].as_str())
        .unwrap_or("unknown");
    let path = directory.or_else(|| raw["path"]["root"].as_str());
    let dir = path
        .filter(|s| Path::new(s).is_absolute())
        .unwrap_or_default();
    Some(Reading {
        at: created as i64,
        span,
        measured: span,
        session: session.into(),
        dir: dir.into(),
        model: model.into(),
        origin: provider.into(),
        identity: raw["id"].as_str().or(id).map(message_id),
        cost: raw["cost"]
            .as_f64()
            .filter(|&value| value > 0. && value.is_finite()),
        tokens: Tokens {
            input,
            output,
            read,
            write,
            reasoning,
        },
        ..Default::default()
    })
}

pub(super) fn read(path: &Path, (size, _): (u64, SystemTime), _: &dyn Fn() -> bool) -> Result<Log> {
    let mut log = Log::default();
    if path.extension().is_none_or(|ext| ext != "json") {
        return Ok(log);
    }
    let (input, _) = open_log(path)?;
    if let Ok(raw) = serde_json::from_reader(BufReader::new(input.take(size))) {
        if let Some(row) = usage(&raw, false, None, None, None) {
            log.rows.push(row)
        }
    }
    Ok(log)
}

fn queries(db: &Connection, new: bool) -> Option<rusqlite::Statement<'_>> {
    let (table, index, condition) = if new {
        ("session_message", "session_v2", "WHERE m.type='assistant'")
    } else {
        ("message", "session", "")
    };
    // 工作区表不是所有版本都有，缺少时仍可用消息自身的 path.root。表名全部来自这里的固定列表。
    for extra in [Some(index), Some("session"), None] {
        let (field, join) = match extra {
            Some(name) => (
                "nullif(s.directory,'')",
                format!("LEFT JOIN {name} s ON s.id=m.session_id"),
            ),
            None => ("NULL", String::new()),
        };
        let sql = format!("SELECT m.id,m.session_id,m.data,{field} FROM {table} m {join} {condition} ORDER BY m.id,m.session_id");
        if let Ok(statement) = db.prepare(&sql) {
            return Some(statement);
        }
    }
    None
}

#[derive(Default)]
struct Messages {
    log: Log,
    fingerprints: HashMap<[u8; 32], Vec<usize>>,
    explicit: HashSet<usize>,
    conflicts: HashSet<usize>,
}

impl Messages {
    fn observe(&mut self, item: Reading, raw: &Value) {
        let explicit = raw["id"].is_string();
        let t = item.tokens;
        let agent = raw["mode"]
            .as_str()
            .or_else(|| raw["agent"].as_str())
            .unwrap_or_default();
        // SQLite 迁移可能只保留一侧的消息 ID。两边都有且不同，即使数值完全相同也分开计数。
        let key: [u8; 32] = Sha256::new()
            .chain_update(item.at.to_le_bytes())
            .chain_update(item.span.to_le_bytes())
            .chain_update(item.cost.unwrap_or_default().to_le_bytes())
            .chain_update(format!(
                "{}\0{}\0{agent}\0{}:{}:{}:{}:{}",
                item.model, item.origin, t.input, t.read, t.write, t.output, t.reasoning
            ))
            .finalize()
            .into();
        let bucket = self.fingerprints.entry(key).or_default();
        let previous = bucket.iter().copied().find(|i| {
            !explicit || !self.explicit.contains(i) || self.log.rows[*i].identity == item.identity
        });
        if let Some(i) = previous {
            let row = &mut self.log.rows[i];
            if explicit && self.explicit.insert(i) {
                row.identity = item.identity
            }
            if !item.dir.is_empty() && !self.conflicts.contains(&i) {
                if row.dir.is_empty() {
                    row.dir = item.dir
                } else if row.dir != item.dir {
                    row.dir = Arc::default();
                    self.conflicts.insert(i);
                }
            }
        } else {
            let index = self.log.rows.len();
            bucket.push(index);
            if explicit {
                self.explicit.insert(index);
            }
            self.log.rows.push(item)
        }
    }
}

pub(super) fn from_database(path: &Path, current: &dyn Fn() -> bool) -> Result<Log> {
    let name = path
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or_default();
    if name != "opencode"
        && !name.strip_prefix("opencode-").is_some_and(|s| {
            !s.is_empty()
                && s.bytes()
                    .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'-' | b'_'))
        })
    {
        return Ok(Log::default());
    }
    let db = database::open_readonly(path, false).map_err(|_| "数据库不可读")?;
    let mut data = Messages::default();
    for new in [true, false] {
        let Some(mut statement) = queries(&db, new) else {
            continue;
        };
        let mut rows = statement.query([]).map_err(|_| INVALID)?;
        while let Some(row) = rows.next().map_err(|_| INVALID)? {
            if !current() {
                return Err("采集已取消");
            }
            let Ok(session) = row.get_ref(1).map_err(|_| INVALID)?.as_str() else {
                continue;
            };
            let id = row.get_ref(0).map_err(|_| INVALID)?.as_str().ok();
            let Ok(json) = row.get_ref(2).map_err(|_| INVALID)?.as_str() else {
                continue;
            };
            let directory = row.get_ref(3).map_err(|_| INVALID)?.as_str().ok();
            let Ok(raw) = serde_json::from_str(json) else {
                continue;
            };
            if let Some(item) = usage(&raw, new, Some(session), directory, id) {
                data.observe(item, &raw)
            }
        }
    }
    Ok(data.log)
}

pub(super) fn distinct(files: &Cache) -> Vec<&Reading> {
    let mut rows = Vec::new();
    let mut locations = HashSet::new();
    for (path, file) in files {
        if path.extension().is_none_or(|s| s != "db") {
            continue;
        }
        for row in &file.rows {
            if let Some(key) = row.identity {
                locations.insert((row.session.as_ref(), key));
            }
            rows.push(row)
        }
    }
    // 先读数据库，再用目录中的会话和文件名识别已迁移的旧 JSON。
    // 其余历史文件仍参与统一的消息 ID 去重。
    for (path, file) in files {
        if path.extension().is_none_or(|s| s != "json") {
            continue;
        }
        let session = path
            .parent()
            .and_then(Path::file_name)
            .and_then(|s| s.to_str());
        let message = path.file_stem().and_then(|s| s.to_str());
        if session
            .zip(message)
            .is_some_and(|(sid, id)| locations.contains(&(sid, message_id(id))))
        {
            continue;
        }
        rows.extend(&file.rows);
    }
    rows
}
