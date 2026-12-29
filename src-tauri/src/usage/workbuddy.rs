//! 与固定版 tokscale 的 Tencent Buddy 读取器共用字段口径，供逐笔明细和 CLI 不可用时回退。
use super::*;
use std::io::{BufWriter, Write};

// 临时目录只放采集器需要的元数据，不复制对话、工具参数、附件或用户正文。
pub(super) fn stage(file: impl Read, dest: &Path) -> std::io::Result<()> {
    fs::create_dir_all(dest.parent().unwrap())?;
    let mut out = BufWriter::new(File::create(dest)?);
    let mut reader = BufReader::new(file);
    let mut line = Vec::new();
    loop {
        line.clear();
        let size = reader
            .by_ref()
            .take(MAX_LINE + 1)
            .read_until(b'\n', &mut line)?;
        if size == 0 {
            return out.flush();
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
                        // 固定版会跳过仅有总数的记录。整批交给本机读取器，不能只漏掉其中几笔。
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
        serde_json::to_writer(&mut out, &row)?;
        out.write_all(b"\n")?;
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

pub(super) fn record(source: &mut Source, record: &Value) -> Option<()> {
    if !(record["type"] == "message" && record["role"] == "assistant"
        || record["type"] == "function_call")
        || record["status"].as_str().is_some_and(|s| s != "completed")
    {
        return Some(());
    }
    let meta = &record["providerData"];
    let message = &record["message"];
    let Some(usage) = [&message["usage"], &meta["usage"], &meta["rawUsage"]]
        .into_iter()
        .find(|u| u.is_object())
    else {
        return Some(());
    };
    let id = [&meta["messageId"], &meta["traceId"], &record["id"]]
        .into_iter()
        .find_map(|v| v.as_str().filter(|s| !s.is_empty()))?;
    let at = record["timestamp"].as_i64().filter(|n| *n > 0)?;
    DateTime::from_timestamp_millis(at)?;
    let n = |keys: &[&str]| {
        keys.iter()
            .find_map(|key| usage.get(*key))
            .map_or(Some(0), |v| v.as_u64().filter(|n| *n < 1 << 53))
    };
    let mut input = n(&["input_tokens", "inputTokens", "prompt_tokens"])?;
    let mut output = n(&["output_tokens", "outputTokens", "completion_tokens"])?;
    let read = n(&[
        "cache_read_input_tokens",
        "cacheReadInputTokens",
        "cacheTokens",
        "prompt_cache_hit_tokens",
        "cached_tokens",
    ])?;
    let write = n(&[
        "cache_creation_input_tokens",
        "cacheCreationInputTokens",
        "cachedWriteTokens",
        "prompt_cache_write_tokens",
    ])?;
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
    let model = [&meta["model"], &meta["requestModelId"], &message["model"]]
        .into_iter()
        .find_map(Value::as_str)
        .unwrap_or("workbuddy");
    source.put(
        format!("{session}:{id}"),
        Row {
            provider: "workbuddy".into(),
            session_key: tokscale::session_key("workbuddy", session).into(),
            project_key: tokscale::project_key(dir).into(),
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
            tokscale::session_key("workbuddy", &id),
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
    fn staging_drops_content_and_credits_and_falls_back_for_total_only() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("demo.jsonl");
        let line = serde_json::json!({"type":"message","role":"assistant","sessionId":"s","timestamp":1798423200000_i64,
            "providerData":{"messageId":"m","extra":"private"},
            "message":{"content":"private","usage":{"input_tokens":10,"total_tokens":10,"credit":165}}});
        stage(format!("{line}\n").as_bytes(), &path).unwrap();
        let result = fs::read_to_string(&path).unwrap();
        assert!(!result.contains("private") && !result.contains("credit"));
        assert!(result.contains("input_tokens"));
        let mut total = line;
        total["message"]["usage"] = serde_json::json!({"total_tokens":120});
        assert!(stage(format!("{total}\n").as_bytes(), &path).is_err());
        let mut source = Source::default();
        record(&mut source, &total).unwrap();
        let row = source.events.values().next().unwrap();
        assert_eq!((row.input, row.output, row.total), (0, 0, 120));
    }
}
