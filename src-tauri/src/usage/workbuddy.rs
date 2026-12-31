//! WorkBuddy 分组和逐笔明细共用字段规则。仅保留计量、身份和时间，不缓存正文或积分。
use super::*;

pub(super) fn visit(
    file: impl Read,
    mut take: impl FnMut(Value) -> std::io::Result<()>,
) -> std::io::Result<()> {
    let mut reader = BufReader::new(file);
    let mut line = Vec::new();
    loop {
        line.clear();
        let size = reader
            .by_ref()
            .take(MAX_LINE + 1)
            .read_until(b'\n', &mut line)?;
        if size == 0 {
            return Ok(());
        }
        if size as u64 > MAX_LINE || !line.ends_with(b"\n") {
            return Err(std::io::ErrorKind::InvalidData.into());
        }
        if line.iter().all(u8::is_ascii_whitespace) {
            continue;
        }
        let mut row: serde_json::Map<String, Value> = serde_json::from_slice(&line)?;
        row.retain(|key, _| {
            matches!(
                key.as_str(),
                "type"
                    | "id"
                    | "timestamp"
                    | "role"
                    | "status"
                    | "sessionId"
                    | "cwd"
                    | "durationMs"
                    | "message"
                    | "providerData"
            )
        });
        for key in ["message", "providerData"] {
            if let Some(obj) = row.get_mut(key).and_then(Value::as_object_mut) {
                obj.retain(|k, _| {
                    matches!(
                        k.as_str(),
                        "model" | "requestModelId" | "messageId" | "traceId" | "usage" | "rawUsage"
                    )
                });
                for key in ["usage", "rawUsage"] {
                    if let Some(usage) = obj.get_mut(key).and_then(Value::as_object_mut) {
                        usage.retain(|k, v| {
                            v.is_number() && k.to_ascii_lowercase().ends_with("tokens")
                        });
                        // 只有总数时缺少分量，整批交给逐笔读取器，保留未分类用量。
                        if usage.len() == 1
                            && (usage.contains_key("total_tokens")
                                || usage.contains_key("totalTokens"))
                        {
                            return Err(std::io::ErrorKind::InvalidData.into());
                        }
                    }
                }
            } else {
                row.remove(key);
            }
        }
        take(Value::Object(row))?;
    }
}

pub(super) fn workspace(dir: &str) -> Option<&str> {
    let path = Path::new(dir);
    // 无项目的编辑器会话有时把应用版本目录写成 cwd。
    let install = path.parent().is_some_and(|p| {
        p.to_string_lossy()
            .replace('\\', "/")
            .to_ascii_lowercase()
            .ends_with("/workbuddy/versions")
    });
    (path.is_absolute() && !install).then_some(dir)
}

pub(super) const INPUT: &[&str] = &["input_tokens", "inputTokens", "prompt_tokens"];
pub(super) const OUTPUT: &[&str] = &["output_tokens", "outputTokens", "completion_tokens"];
pub(super) const READ: &[&str] = &[
    "cache_read_input_tokens",
    "cacheReadInputTokens",
    "cacheTokens",
    "prompt_cache_hit_tokens",
    "cached_tokens",
];
pub(super) const WRITE: &[&str] = &[
    "cache_creation_input_tokens",
    "cacheCreationInputTokens",
    "cachedWriteTokens",
    "prompt_cache_write_tokens",
];

pub(super) fn usage(record: &Value) -> Option<&Value> {
    if !(record["type"] == "message" && record["role"] == "assistant"
        || record["type"] == "function_call")
        || record["status"].as_str().is_some_and(|s| s != "completed")
    {
        return None;
    }
    let meta = &record["providerData"];
    let message = &record["message"];
    [&message["usage"], &meta["usage"], &meta["rawUsage"]]
        .into_iter()
        .find(|u| u.is_object())
}

pub(super) fn message_id(record: &Value) -> Option<&str> {
    let meta = &record["providerData"];
    [&meta["messageId"], &meta["traceId"], &record["id"]]
        .into_iter()
        .find_map(|v| v.as_str().filter(|s| !s.is_empty()))
}

pub(super) fn model(record: &Value) -> &str {
    let meta = &record["providerData"];
    [
        &meta["model"],
        &meta["requestModelId"],
        &record["message"]["model"],
    ]
    .into_iter()
    .find_map(Value::as_str)
    .unwrap_or("workbuddy")
}

pub(super) fn record(source: &mut Source, record: &Value) -> Option<()> {
    let Some(usage) = usage(record) else {
        return Some(());
    };
    let id = message_id(record)?;
    let at = record["timestamp"].as_i64().filter(|n| *n > 0)?;
    DateTime::from_timestamp_millis(at)?;
    let n = |keys: &[&str]| {
        keys.iter()
            .find_map(|key| usage.get(*key))
            .map_or(Some(0), |v| v.as_u64().filter(|n| *n < 1 << 53))
    };
    let mut input = n(INPUT)?;
    let mut output = n(OUTPUT)?;
    let read = n(READ)?;
    let write = n(WRITE)?;
    let reported = n(&["total_tokens", "totalTokens"])?;
    if reported == 0 || reported > input + output {
        output += n(&[
            "completion_thinking_tokens",
            "completionThinkingTokens",
            "reasoning_tokens",
        ])?;
    }
    // 部分版本 input 已包含读缓存。总量可核对时只计一次，只有总量时保留未分类部分。
    if usage.get("cachedMissTokens").is_some() || usage.get("cacheMissTokens").is_some() {
        input = n(&["cachedMissTokens", "cacheMissTokens"])? + read + write;
    } else if reported != input + output {
        input += read + write;
    }
    let total = if reported > 0 {
        reported
    } else {
        input + output
    };
    let session = text(&record["sessionId"]);
    let dir = workspace(text(&record["cwd"])).unwrap_or_default();
    let model = model(record);
    source.put(
        format!("{session}:{id}"),
        Row {
            provider: "workbuddy".into(),
            session_key: collector::session_key("workbuddy", session).into(),
            project_key: collector::project_key(dir).into(),
            project: project(dir),
            model: model.into(),
            at,
            input,
            output,
            read,
            write,
            total,
            ..Default::default()
        },
    );
    Some(())
}

// 仅为已有用量的会话补充元数据。session_usage.used 可能只是上下文占用，不能补算日消耗。
pub(super) fn sessions(root: &Path) -> HashMap<String, (String, String)> {
    let mut sessions = HashMap::new();
    let path = root.join("workbuddy.db");
    if !crate::tasks::activity::plain_dir(root) || !path.is_file() {
        return sessions;
    }
    let Ok(db) = database::open_readonly(&path, true) else {
        return sessions;
    };
    let Ok(mut query) = db.prepare(
        "SELECT id, cwd, coalesce(nullif(custom_title,''),title) FROM sessions WHERE deleted_at IS NULL"
    ) else { return sessions };
    if let Ok(rows) = query.query_map([], |r| {
        let id: String = r.get(0)?;
        let dir: Option<String> = r.get(1)?;
        let name: Option<String> = r.get(2)?;
        Ok((
            collector::session_key("workbuddy", &id),
            (dir.unwrap_or_default(), name.unwrap_or_default()),
        ))
    }) {
        sessions.extend(rows.flatten());
    }
    sessions
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn usage_drops_content_and_credits_and_falls_back_for_total_only() {
        let line = serde_json::json!({"type":"message","role":"assistant","sessionId":"s","timestamp":1798423200000_i64,
            "providerData":{"messageId":"m","extra":"private"},
            "message":{"content":"private","usage":{"input_tokens":10,"total_tokens":10,"credit":165}}});
        let mut result = String::new();
        visit(format!("{line}\n").as_bytes(), |v| {
            result = v.to_string();
            Ok(())
        })
        .unwrap();
        assert!(!result.contains("private") && !result.contains("credit"));
        assert!(result.contains("input_tokens"));
        let mut total = line;
        total["message"]["usage"] = serde_json::json!({"total_tokens":120});
        assert!(visit(format!("{total}\n").as_bytes(), |_| Ok(())).is_err());
        let mut source = Source::default();
        record(&mut source, &total).unwrap();
        let row = source.events.values().next().unwrap();
        assert_eq!((row.input, row.output, row.total), (0, 0, 120));
    }
}
