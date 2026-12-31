//! ZCode 项目记录与 CLI 库可并存。新旧 SQLite 路径的选择在清单生成时完成。
use super::*;

fn components(
    input: u64,
    output: u64,
    read: u64,
    write: u64,
    reasoning: u64,
    included: bool,
) -> Tokens {
    // 旧 schema 没有总量，输入和输出已含分项。有总量时用它判断缓存和推理是否重叠。
    let cached = read + write;
    Tokens {
        input: if included {
            input.max(cached)
        } else {
            input + cached
        },
        output: if included {
            output.max(reasoning)
        } else {
            output + reasoning
        },
        read,
        write,
        reasoning,
    }
}

fn reported(fields: &Value) -> Option<Tokens> {
    let find = |names: &[&str]| names.iter().find_map(|k| fields.get(*k)).map(unsigned);
    let input =
        find(&["input", "inputTokens", "input_tokens", "prompt_tokens"]).unwrap_or_default();
    let output = find(&[
        "output",
        "outputTokens",
        "output_tokens",
        "completion_tokens",
    ])
    .unwrap_or_default();
    let read = find(&[
        "cache_read",
        "input_cache_read",
        "cacheReadTokens",
        "cache_read_tokens",
    ])
    .unwrap_or_default();
    let write = find(&[
        "cache_write",
        "input_cache_creation",
        "cacheCreationTokens",
        "cache_write_tokens",
    ])
    .unwrap_or_default();
    let reasoning = find(&["reasoning", "reasoningTokens"]).unwrap_or_default();
    let total = find(&["total", "totalTokens"]);
    let tokens = components(
        input,
        output,
        read,
        write,
        reasoning,
        total == Some(input + output),
    );
    (tokens.total() > 0).then_some(tokens)
}

fn chars(value: &Value) -> u64 {
    match value {
        Value::Null => 0,
        Value::String(s) if s.is_empty() => 0,
        Value::Array(v) if v.is_empty() => 0,
        Value::Object(v) if v.is_empty() => 0,
        _ => value.to_string().chars().count() as u64,
    }
}

pub(super) fn read(
    path: &Path,
    (size, mtime): (u64, SystemTime),
    current: &dyn Fn() -> bool,
) -> Result<Log> {
    let mut log = Log::default();
    if path.extension().is_none_or(|ext| ext != "jsonl") {
        return Ok(log);
    }
    let default = path
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("unknown");
    // 项目日志目录仅作分组依据。相对目录名不能反推出用户工作区，也不能暴露给界面。
    let workspace: Arc<str> = path
        .ancestors()
        .find(|p| {
            p.parent()
                .and_then(Path::file_name)
                .is_some_and(|s| s == "projects")
        })
        .and_then(Path::file_name)
        .and_then(|s| s.to_str())
        .unwrap_or_default()
        .into();
    let mut session = None;
    let mut model: Arc<str> = "glm-5.2".into();
    let mut context = 0u64;
    transcript(path, size, current, |v, _| {
        if session.is_none() {
            session = v["sessionId"]
                .as_str()
                .filter(|s| !s.is_empty())
                .map(Arc::<str>::from);
        }
        if let Some(id) = v["model"].as_str().filter(|s| !s.is_empty()) {
            model = id.into()
        }
        let length = chars(&v["content"]);
        if v["role"] == "assistant" {
            // 仅在旧项目日志缺少计数时按原来的四字符折算规则估算，不持久化原文。
            let tokens = reported(&v["usage"])
                .or_else(|| reported(&v["token_usage"]))
                .unwrap_or_else(|| Tokens {
                    input: context.div_ceil(4),
                    output: length.div_ceil(4),
                    ..Default::default()
                });
            if tokens.total() > 0 {
                log.rows.push(Reading {
                    tokens,
                    model: model.clone(),
                    session: session.clone().unwrap_or_else(|| default.into()),
                    origin: "zhipu".into(),
                    dir: workspace.clone(),
                    at: stamp(&v["timestamp"]).unwrap_or_else(|| modified(mtime)),
                    ..Default::default()
                });
            }
        }
        context = context.saturating_add(length);
    })?;
    Ok(log)
}

pub(super) fn from_database(
    path: &Path,
    mtime: SystemTime,
    current: &dyn Fn() -> bool,
) -> Result<Log> {
    let db = database::open_readonly(path, false).map_err(|_| "数据库不可读")?;
    let modern = db
        .prepare("SELECT computed_total_tokens FROM model_usage LIMIT 0")
        .is_ok();
    let (project, join) = if modern {
        (
            "u.computed_total_tokens, coalesce(nullif(s.directory,''), s.path)",
            "LEFT JOIN session s ON s.id=u.session_id",
        )
    } else {
        ("NULL,NULL", "")
    };
    let sql=format!("SELECT u.session_id,u.model_id,u.started_at,u.completed_at,u.duration_ms,
        u.input_tokens,u.output_tokens,u.cache_read_input_tokens,u.cache_creation_input_tokens,u.reasoning_tokens,{project}
        FROM model_usage u {join} ORDER BY coalesce(u.completed_at,u.started_at,0),u.id");
    let mut query = db.prepare(&sql).map_err(|_| INVALID)?;
    let mut rows = query.query([]).map_err(|_| INVALID)?;
    let mut log = Log::default();
    while let Some(row) = rows.next().map_err(|_| INVALID)? {
        if !current() {
            return Err("采集已取消");
        }
        let number = |column: usize| row.get::<_, u64>(column).ok().filter(|&n| n < 1 << 53);
        let count = |column| number(column).unwrap_or_default();
        let input = count(5);
        let output = count(6);
        let tokens = components(
            input,
            output,
            count(7),
            count(8),
            count(9),
            !modern || number(10) == Some(input + output),
        );
        if tokens.total() == 0 {
            continue;
        }
        let text = |column: usize| row.get::<_, String>(column).ok().filter(|s| !s.is_empty());
        let dir = text(11)
            .filter(|s| Path::new(s).is_absolute())
            .unwrap_or_default();
        let duration = count(4) as i64;
        let at = number(2)
            .filter(|&t| t > 0)
            .map(|t| t as i64)
            .or_else(|| number(3).map(|n| (n as i64).saturating_sub(duration)))
            .unwrap_or_else(|| modified(mtime));
        log.rows.push(Reading {
            tokens,
            dir: dir.into(),
            model: text(1).as_deref().unwrap_or("glm-5.2").into(),
            session: text(0).as_deref().unwrap_or("unknown").into(),
            at,
            span: duration,
            measured: duration,
            origin: "zhipu".into(),
            ..Default::default()
        })
    }
    Ok(log)
}
