//! Claude 同一回复可能拆成多块。按消息和请求的组合合并计量，保留最早的开始时间。
use super::*;

fn amounts(raw: &Value) -> Tokens {
    let read = unsigned(&raw["cache_read_input_tokens"]);
    let write = unsigned(&raw["cache_creation_input_tokens"]);
    Tokens {
        input: unsigned(&raw["input_tokens"]) + read + write,
        read,
        write,
        output: unsigned(&raw["output_tokens"]),
        reasoning: 0,
    }
}

fn long_write(raw: &Value) -> u64 {
    unsigned(&raw["cache_creation"]["ephemeral_1h_input_tokens"])
}

fn combine(base: &mut Reading, other: &Reading) {
    let first = &mut base.tokens;
    let next = other.tokens;
    let old = first.input - first.write - first.read;
    let incoming = next.input - next.write - next.read;
    // 未上报缓存拆分的片段可能将读写也包含在 input 中。优先取明确拆分后的非缓存值。
    let net = match (first.read + first.write > 0, next.read + next.write > 0) {
        (true, false) if old > 0 => old,
        (false, true) if incoming > 0 => incoming,
        _ => old.max(incoming),
    };
    first.read = first.read.max(next.read);
    first.write = first.write.max(next.write);
    first.input = net + first.read + first.write;
    first.output = first.output.max(next.output);
    base.hourly = base.hourly.max(other.hourly);
    base.span = base.span.max(other.span);
    base.measured = base.span;
}

pub(super) fn merged(files: &Cache) -> Vec<Reading> {
    let mut rows = Vec::new();
    let mut known = HashMap::new();
    for log in files.values() {
        for row in &log.rows {
            if let Some(key) = row.identity {
                if let Some(&at) = known.get(&key) {
                    combine(&mut rows[at], row);
                    continue;
                }
                known.insert(key, rows.len());
            }
            rows.push(row.clone())
        }
    }
    rows
}

fn tool_input(record: &Value) -> (u64, Option<[u8; 32]>) {
    let mut tokens = 0;
    let mut first = None;
    let mut ids = HashSet::new();
    let message = &record["message"];
    let blocks = message
        .get("content")
        .unwrap_or(&record["content"])
        .as_array();
    let nodes = [
        (record["type"] == "tool_result").then_some(record),
        record.get("tool_result"),
        message.get("tool_result"),
    ];
    for node in nodes.into_iter().flatten().chain(
        blocks
            .into_iter()
            .flatten()
            .filter(|v| v["type"] == "tool_result"),
    ) {
        if let Some(id) = node["tool_use_id"].as_str().or_else(|| node["id"].as_str()) {
            if !ids.insert(id) {
                continue;
            }
            first.get_or_insert_with(|| Sha256::digest(format!("tool:{id}")).into());
        }
        for fields in [node, &node["tool_output"]] {
            if let Some(n) = ["input_tokens", "token_count", "tokens"]
                .iter()
                .find_map(|k| fields.get(*k))
                .or_else(|| fields["usage"].get("input_tokens"))
            {
                tokens += unsigned(n);
                break;
            }
        }
    }
    (tokens, first)
}

pub(super) fn read(
    path: &Path,
    (size, mtime): (u64, SystemTime),
    current: &dyn Fn() -> bool,
) -> Result<Log> {
    let name = path
        .file_name()
        .and_then(|p| p.to_str())
        .unwrap_or_default();
    let Some(id) = name
        .strip_suffix(".jsonl")
        .or_else(|| name.strip_suffix(".jsonl.zst"))
    else {
        return Ok(Log::default());
    };
    let mut session: Arc<str> = Arc::from(id);
    let mut folder: Arc<str> = Arc::default();
    let mut results = Log::default();
    let mut fragments = HashMap::<[u8; 32], usize>::new();
    let mut start = None;
    let mut stream: Option<Reading> = None;
    let mut last_model: Arc<str> = Arc::default();
    let mut lines = 0;
    let mut seen_bytes = 0;
    let mut split = HashSet::new();
    transcript(path, size, current, |v, bytes| {
        lines += 1;
        // 文件名只作为本机会话键。只有匹配会话的前段记录能证明工作区归属。
        if lines <= 32
            && !name.ends_with(".zst")
            && folder.is_empty()
            && seen_bytes + bytes <= 128 * 1024
        {
            seen_bytes += bytes;
            if v["sessionId"] == id && Path::new(text(&v["cwd"])).is_absolute() {
                folder = Arc::from(text(&v["cwd"]));
            }
        }
        if lines == 1 && v["isSidechain"] == true {
            if let Some(parent) = v["sessionId"].as_str() {
                session = parent.into()
            }
        }
        let kind = text(&v["type"]);
        let msg = &v["message"];
        let at = stamp(&v["timestamp"]);
        let model = v["model"].as_str().or_else(|| msg["model"].as_str());
        let synthetic = model.is_some_and(|s| s.trim().eq_ignore_ascii_case("<synthetic>"));
        let row = |usage: &Value, model: &str| Reading {
            at: at.unwrap_or_else(|| modified(mtime)),
            tokens: amounts(usage),
            hourly: long_write(usage),
            model: model.into(),
            session: session.clone(),
            dir: folder.clone(),
            origin: "anthropic".into(),
            ..Default::default()
        };
        match kind {
            "user" | "tool_result" => {
                if let Some(time) = at {
                    start = Some(time)
                }
                let (input, identity) = tool_input(&v);
                if input > 0 && !synthetic {
                    let mut item = row(
                        &Value::Null,
                        model.unwrap_or(if last_model.is_empty() {
                            "unknown"
                        } else {
                            &last_model
                        }),
                    );
                    item.tokens.input = input;
                    item.identity = identity;
                    item.supplement = true;
                    results.rows.push(item)
                }
            }
            "message_start" => {
                if let Some(last) = stream.take() {
                    results.rows.push(last)
                }
                if let Some(model) = model.filter(|_| !synthetic) {
                    stream = Some(row(msg.get("usage").unwrap_or(&v["usage"]), model));
                }
            }
            "message_delta" => {
                if let Some(entry) = &mut stream {
                    let usage = v.get("usage").unwrap_or(&v["delta"]["usage"]);
                    combine(entry, &row(usage, ""));
                }
            }
            "message_stop" => {
                if let Some(last) = stream.take() {
                    results.rows.push(last)
                }
            }
            "assistant" => {
                if synthetic {
                    start = None;
                    last_model = Arc::default();
                    return;
                }
                if let Some(name) = model {
                    last_model = name.into()
                }
                let usage = &msg["usage"];
                if !usage.is_object() {
                    return;
                }
                let key = msg["id"].as_str().map(|id| {
                    let pair = serde_json::to_vec(&(id, v["requestId"].as_str())).unwrap();
                    <[u8; 32]>::from(Sha256::digest(pair))
                });
                let detailed = usage.get("cache_read_input_tokens").is_some()
                    || usage.get("cache_creation_input_tokens").is_some();
                if let Some(index) = key.and_then(|k| fragments.get(&k)) {
                    let old = &mut results.rows[*index];
                    let prior = old.tokens;
                    combine(old, &row(usage, ""));
                    let net = if detailed && !split.contains(index) {
                        usage
                            .get("input_tokens")
                            .map(unsigned)
                            .unwrap_or(prior.input - prior.read - prior.write)
                    } else if detailed && split.contains(index) {
                        (prior.input - prior.read - prior.write)
                            .max(unsigned(&usage["input_tokens"]))
                    } else if split.contains(index) {
                        prior.input - prior.read - prior.write
                    } else {
                        prior.input.max(unsigned(&usage["input_tokens"]))
                    };
                    if detailed {
                        split.insert(*index);
                    }
                    old.tokens.input = net + old.tokens.read + old.tokens.write;
                    old.span = old.span.max(at.unwrap_or(old.at) - old.at);
                    old.measured = old.span;
                    return;
                }
                let Some(model) = model else { return };
                let mut item = row(usage, model);
                if let Some(begin) = start.take() {
                    item.at = begin;
                    item.span = (at.unwrap_or(begin) - begin).max(0);
                    item.measured = item.span;
                }
                if let Some(hash) = key {
                    if detailed {
                        split.insert(results.rows.len());
                    }
                    fragments.insert(hash, results.rows.len());
                    item.identity = Some(hash)
                }
                let begin = item.at;
                results.rows.push(item);
                // 工具与顾问用量是一次回复的一部分，不单独增加请求数。
                for (index, extra) in usage["iterations"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .enumerate()
                {
                    let name = text(&extra["model"]);
                    if extra["type"] != "advisor_message"
                        || name.trim().is_empty()
                        || name.eq_ignore_ascii_case("<synthetic>")
                    {
                        continue;
                    }
                    let mut item = row(extra, name);
                    item.at = begin;
                    item.supplement = true;
                    item.identity = key.map(|k| {
                        Sha256::new()
                            .chain_update(k)
                            .chain_update(index.to_le_bytes())
                            .finalize()
                            .into()
                    });
                    results.rows.push(item);
                }
            }
            _ => {
                if let Some(model) = model.filter(|_| !synthetic) {
                    if let Some(usage) = v.get("usage").or_else(|| msg.get("usage")) {
                        results.rows.push(row(usage, model))
                    }
                }
            }
        }
    })?;
    if let Some(last) = stream {
        results.rows.push(last)
    }
    if !folder.is_empty() {
        for entry in &mut results.rows {
            if entry.session.as_ref() == id {
                entry.dir = folder.clone()
            }
        }
    }
    Ok(results)
}
