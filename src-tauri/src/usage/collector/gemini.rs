//! Gemini 有整份会话、逐条聊天记录和命令行的模型汇总三种形态。
use super::*;

fn number(value: &Value, keys: &[&str]) -> Option<u64> {
    keys.iter()
        .find_map(|k| value[*k].as_i64())
        .map(|n| n.clamp(0, (1 << 53) - 1) as u64)
}

fn chat(raw: &Value) -> Tokens {
    let input = number(
        raw,
        &[
            "input",
            "prompt",
            "input_tokens",
            "prompt_tokens",
            "promptTokenCount",
        ],
    )
    .unwrap_or(0);
    let output = number(
        raw,
        &[
            "output",
            "candidates",
            "output_tokens",
            "completion_tokens",
            "candidatesTokenCount",
        ],
    )
    .unwrap_or(0);
    let read = number(raw, &["cached", "cached_tokens", "cachedContentTokenCount"]).unwrap_or(0);
    let reasoning = number(raw, &["thoughts", "reasoning", "thoughts_tokens"]).unwrap_or(0);
    let tool = number(raw, &["tool", "tool_tokens"]).unwrap_or(0);
    let total = number(raw, &["total", "totalTokenCount", "total_tokens"]);
    // 部分版本将缓存命中也写入 input。只有合计能证实重叠时才扣除。
    let includes = total == Some(input + tool + output + reasoning);
    Tokens {
        input: tool
            + if includes {
                input.max(read)
            } else {
                input + read
            },
        output: output + reasoning,
        read,
        reasoning,
        write: 0,
    }
}

fn summary(raw: &Value) -> Tokens {
    let fields = raw.get("tokens").unwrap_or(raw);
    let prompt = number(fields, &["prompt", "input_tokens", "prompt_tokens"]);
    let input = prompt.or_else(|| number(fields, &["input"])).unwrap_or(0);
    let output = number(
        fields,
        &["candidates", "output", "output_tokens", "candidates_tokens"],
    )
    .unwrap_or(0);
    let read = number(fields, &["cached", "cached_tokens"]).unwrap_or(0);
    let reasoning = number(
        fields,
        &[
            "thoughts",
            "thoughts_tokens",
            "reasoning",
            "reasoning_tokens",
        ],
    )
    .unwrap_or(0);
    let inclusive = prompt.is_some() || raw.get("tokens").is_some();
    Tokens {
        input: if inclusive {
            input.max(read)
        } else {
            input + read
        },
        read,
        reasoning,
        output: output + reasoning,
        write: 0,
    }
}

#[derive(Default)]
struct Chat {
    session: Arc<str>,
    model: Arc<str>,
    rows: Vec<Reading>,
    messages: HashMap<String, usize>,
    fallback: i64,
}

impl Chat {
    fn at(&self, data: &Value) -> i64 {
        let time = data.get("timestamp").unwrap_or(&data["created_at"]);
        stamp(time)
            .or_else(|| {
                time.as_i64().and_then(|n| {
                    if n < 10_000_000_000 {
                        n.checked_mul(1000)
                    } else {
                        Some(n)
                    }
                })
            })
            .unwrap_or(self.fallback)
    }
    fn emit(&mut self, at: i64, model: &str, tokens: Tokens, id: Option<&str>) {
        let row = Reading {
            at,
            model: model.into(),
            session: self.session.clone(),
            tokens,
            origin: "google".into(),
            ..Default::default()
        };
        // 同一文件内相同 ID 会在回答完成时改写。不同文件的计数口径维持独立。
        if let Some(key) = id {
            if let Some(index) = self.messages.get(key) {
                self.rows[*index] = row;
                return;
            }
            self.messages.insert(key.to_string(), self.rows.len());
        }
        self.rows.push(row);
    }
    fn accept(&mut self, data: &Value, lines: bool) {
        let kind = text(&data["type"]);
        if lines {
            if let Some(id) = data["session_id"]
                .as_str()
                .or_else(|| data["sessionId"].as_str())
            {
                self.session = Arc::from(id)
            }
        }
        let at = self.at(data);
        if !lines || matches!(kind, "gemini" | "init") || data.get("tokens").is_some() {
            if let Some(name) = data["model"].as_str() {
                self.model = Arc::from(name)
            }
        }
        if kind == "init" {
            return;
        }
        let hint = self.model.clone();
        if let Some(raw) = data.get("tokens") {
            if !hint.is_empty() {
                self.emit(at, &hint, chat(raw), data["id"].as_str())
            }
            return;
        }
        let Some(stats) = data.get("stats").or_else(|| data["result"].get("stats")) else {
            return;
        };
        let before = self.rows.len();
        if let Some(by_model) = stats["models"].as_object() {
            for (name, value) in by_model {
                let tokens = summary(value);
                if tokens.total() > 0 {
                    self.emit(at, name, tokens, None)
                }
            }
        }
        if before == self.rows.len() {
            let tokens = summary(stats);
            if tokens.total() > 0 {
                self.emit(
                    at,
                    if hint.is_empty() { "unknown" } else { &hint },
                    tokens,
                    None,
                )
            }
        }
    }

    fn document(&mut self, data: Value) {
        let messages = data["messages"].as_array();
        if ["sessionId", "projectHash", "startTime", "lastUpdated"]
            .iter()
            .all(|k| data[*k].is_string())
            && messages.is_some_and(|list| {
                list.iter()
                    .all(|r| r["id"].is_string() && r["type"].is_string())
            })
        {
            self.session = Arc::from(text(&data["sessionId"]));
            for row in messages.into_iter().flatten() {
                if let (Some(model), Some(raw)) = (row["model"].as_str(), row.get("tokens")) {
                    self.emit(self.at(row), model, chat(raw), None);
                }
            }
        } else {
            self.accept(&data, false)
        }
    }
}

pub(super) fn read(
    path: &Path,
    (size, mtime): (u64, SystemTime),
    current: &dyn Fn() -> bool,
) -> Result<Log> {
    let id = path
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("unknown");
    let mut chat = Chat {
        session: id.into(),
        fallback: modified(mtime),
        ..Default::default()
    };
    if path.extension().is_some_and(|v| v == "jsonl") {
        transcript(path, size, current, |value, _| chat.accept(&value, true))?;
    } else if path.extension().is_some_and(|v| v == "json") {
        if !(id.starts_with("session-")
            || path
                .parent()
                .and_then(Path::file_name)
                .is_some_and(|name| name == "chats")
                && path
                    .ancestors()
                    .nth(3)
                    .and_then(Path::file_name)
                    .is_some_and(|n| n == "tmp"))
        {
            return Ok(Log::default());
        }
        let (file, _) = open_log(path)?;
        if let Ok(data) = serde_json::from_reader(BufReader::new(file.take(size))) {
            chat.document(data);
        } else {
            transcript(path, size, current, |value, _| chat.accept(&value, true))?;
        }
    }
    Ok(Log {
        rows: chat.rows,
        ..Default::default()
    })
}
