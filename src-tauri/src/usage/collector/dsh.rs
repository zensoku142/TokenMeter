//! DSH 一次 step 可能先报告尝试再报告最终用量，只有显式重试才另算一次。
use super::*;

fn session_file(path: &Path) -> bool {
    let Some(name) = path.file_name().and_then(|s| s.to_str()) else {
        return false;
    };
    let Some(stem) = name
        .strip_suffix(".zstd")
        .unwrap_or(name)
        .strip_suffix(".jsonl")
    else {
        return false;
    };
    stem == "session"
        || stem
            .strip_prefix("session.v")
            .is_some_and(|v| !v.is_empty() && v.bytes().all(|b| b.is_ascii_digit()))
}

fn nonempty(value: &Value) -> Option<&str> {
    value.as_str().map(str::trim).filter(|v| !v.is_empty())
}

fn settled<'a>(data: &'a Value, kind: &str, at: i64) -> Option<(&'a Value, i64)> {
    if kind != "assistant/attempt" {
        if let Some(usage) = data.get("usage") {
            return Some((usage, at));
        }
    }
    if kind == "compaction/summary" {
        return None;
    }
    let mut end = at;
    let mut reading = None;
    for entry in data["stream"].as_array()? {
        let part = &entry["chunk"];
        if matches!(text(&part["type"]), "usage" | "finish") {
            end = end.max(entry["time"].as_i64().unwrap_or_default());
        }
        if entry["type"] == "chunk" && part["type"] == "usage" && part.get("usage").is_some() {
            reading = part.get("usage")
        }
    }
    Some((reading?, end))
}

fn identity(kind: &str, session: &str, seq: Option<i64>, data: &Value) -> String {
    if kind == "assistant/attempt" {
        if let Some(id) = nonempty(data.get("attemptId").unwrap_or(&data["retryId"])) {
            return id.into();
        }
        return format!("{session}:{seq:?}:{}:{}", data["turn"], data["step"]);
    }
    if let Some(id) = nonempty(&data["message"]["id"]) {
        return id.to_owned();
    }
    if kind == "compaction/summary" {
        if let Some(id) = nonempty(&data["compactionId"]) {
            return id.to_owned();
        }
    }
    seq.map_or_else(|| session.to_owned(), |n| n.to_string())
}

pub(super) fn read(
    path: &Path,
    (size, _): (u64, SystemTime),
    current: &dyn Fn() -> bool,
) -> Result<Log> {
    if !session_file(path) {
        return Ok(Log::default());
    }
    let mut session: Arc<str> = path
        .parent()
        .and_then(Path::file_name)
        .and_then(|s| s.to_str())
        .unwrap_or("unknown")
        .into();
    let mut dir: Arc<str> = Arc::default();
    let mut provider = String::new();
    let mut model = String::new();
    let mut seeded = false;
    let mut cut = None;
    let mut starts = HashMap::new();
    let mut seen = HashSet::new();
    let mut previous = None;
    let mut rows = Vec::<(Option<i64>, Reading)>::new();
    transcript(path, size, current, |v, _| {
        let kind = text(&v["type"]);
        let seq = v["seq"].as_i64();
        let at = v["time"].as_i64().filter(|&t| t > 0);
        let data = &v["data"];
        let step = data["turn"].as_i64().zip(data["step"].as_i64());
        match kind {
            "session" => {
                if let Some(id) = v["id"].as_str() {
                    session = id.into()
                }
                if let Some(cwd) = v["cwd"].as_str().filter(|s| Path::new(s).is_absolute()) {
                    dir = cwd.into()
                }
                cut = v["seedLength"].as_i64().filter(|&k| k > 0);
                seeded = v["isSeeded"] == true && v["seedLength"].is_null();
            }
            "session/end-seed" if seeded && data["inherited"] == true && seq.is_some() => cut = seq,
            "request/header" => {
                provider = text(&data["header"]["config"]["provider"]).into();
                model = text(&data["header"]["config"]["model"]).into()
            }
            "step/start" | "llm/retry-started" => {
                if let Some(k) = step {
                    if let Some(time) = at {
                        starts.insert(k, time);
                    } else {
                        starts.remove(&k);
                    }
                    if kind == "llm/retry-started" && previous.is_some_and(|(prev, _)| prev == k) {
                        previous = None;
                    }
                }
            }
            "assistant/message" | "assistant/attempt" | "compaction/summary" => {
                let Some(time) = at else { return };
                let Some((event, end)) = settled(data, kind, time) else {
                    return;
                };
                let read = unsigned(&event["cacheReadTokens"]);
                let write = unsigned(&event["cacheWriteTokens"]);
                let reasoning = unsigned(&event["reasoningTokens"]);
                let input = unsigned(&event["inputTokens"]) + read + write;
                let output = unsigned(&event["outputTokens"]).max(reasoning);
                // 只有 totalTokens 的记录没有可核对的分量。总览仍由原有日表补齐，不能与明细相加。
                if input + output == 0 {
                    return;
                }
                let origin = &data["message"]["source"];
                let service = nonempty(&origin["provider"]).unwrap_or(&provider);
                let name = nonempty(&origin["replayState"]["response"]["responseModel"])
                    .filter(|s| !s.eq_ignore_ascii_case("keepalive"))
                    .or_else(|| nonempty(&origin["model"]))
                    .unwrap_or(if model.is_empty() { "unknown" } else { &model });
                let group = identity(kind, &session, seq, data);
                let key:[u8;32]=Sha256::digest(format!("{kind}\0{group}\0{time}\0{service}\0{name}\0{input}:{output}:{read}:{write}:{reasoning}")).into();
                if !seen.insert(key) {
                    return;
                }
                let summary = kind == "compaction/summary";
                let start = step
                    .and_then(|k| starts.get(&k).copied())
                    .filter(|&t| !summary && t < end);
                let span = start.map_or(0, |start| end - start);
                let row = Reading {
                    session: session.clone(),
                    dir: dir.clone(),
                    origin: service.into(),
                    model: name.into(),
                    identity: Some(key),
                    tokens: Tokens {
                        input,
                        output,
                        read,
                        write,
                        reasoning,
                    },
                    at: start.unwrap_or(time),
                    span,
                    measured: span,
                    ..Default::default()
                };
                if !summary {
                    if let Some((_, index)) = previous.filter(|(last, _)| Some(*last) == step) {
                        rows[index] = (seq, row);
                        return;
                    }
                    previous = step.map(|k| (k, rows.len()));
                }
                rows.push((seq, row))
            }
            _ => {}
        }
    })?;
    // 老格式的派生会话需要读到最后一个继承结束标记，缺失时不得重复计算父会话。
    if seeded && cut.is_none() {
        return Ok(Log::default());
    }
    let rows = rows
        .into_iter()
        .filter_map(|(seq, row)| {
            if seq.zip(cut).is_some_and(|(n, end)| n < end) {
                None
            } else {
                Some(row)
            }
        })
        .collect();
    Ok(Log {
        rows,
        ..Default::default()
    })
}
