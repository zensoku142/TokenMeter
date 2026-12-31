//! 只给已去重的请求附加编号、时间和已知工具类型，不保存问题、回复或调用参数。
use super::*;

#[derive(Clone, Debug, Default)]
pub(in crate::usage) struct Evidence {
    pub(super) read: Option<u64>,
    pub(super) write: Option<u64>,
    pub(super) reasoning: Option<u64>,
    pub(in crate::usage) prompt: Option<usize>,
    pub(in crate::usage) tools: BTreeSet<&'static str>,
}

#[derive(Default)]
enum Prompt {
    #[default]
    Unknown,
    Pending,
    Active(usize),
}

#[derive(Default)]
pub(in crate::usage) struct Inspection {
    number: usize,
    prompt: Prompt,
    tools: BTreeSet<&'static str>,
    pub(super) contexts: Vec<Context>,
}

#[derive(Clone, Serialize)]
pub(super) struct Context {
    pub(super) at: i64,
    used: u64,
    limit: Option<u64>,
    #[serde(skip)]
    session: String,
    #[serde(skip)]
    project: String,
    #[serde(skip)]
    model: String,
}

impl Context {
    pub(super) fn matches(&self, query: &Filter) -> bool {
        if query.session_key != self.session
            || (!query.project_key.is_empty() && query.project_key != self.project)
            || (!query.model.is_empty() && query.model != self.model)
        {
            return false;
        }
        let day = DateTime::from_timestamp_millis(self.at)
            .unwrap()
            .with_timezone(&Local)
            .date_naive()
            .to_string();
        day >= query.start && day <= query.end
    }
}

fn user_input(payload: &Value) -> bool {
    if payload["role"] != "user" {
        return false;
    }
    let Some(content) = payload["content"].as_array() else {
        return false;
    };
    let kinds =
        payload["internal_chat_message_metadata_passthrough"]["content_item_kinds"].as_array();
    for (index, part) in content.iter().enumerate() {
        // 有分类时，注入的上下文和没有对应分类的内容都不能开一轮新提问。
        if let Some(labels) = kinds {
            if !labels
                .get(index)
                .is_some_and(|v| text(v).starts_with("user."))
            {
                continue;
            }
        }
        match text(&part["type"]) {
            "input_image" | "input_audio" => return true,
            "input_text" if !text(&part["text"]).trim().is_empty() => return true,
            _ => {}
        }
    }
    false
}

fn injected(s: &str) -> bool {
    let input = s.trim_start();
    [
        "<system-reminder",
        "<local-command-",
        "<command-",
        "<bash-",
        "[Request interrupted",
        "Base directory for this skill:",
    ]
    .iter()
    .any(|prefix| input.starts_with(prefix))
}

fn claude_prompt(value: &Value) -> bool {
    match value {
        Value::String(line) => !line.trim().is_empty() && !injected(line),
        Value::Array(parts) => {
            let mut has_message = false;
            for part in parts {
                let line = text(&part["text"]);
                // 含工具返回值的混合消息仍是上一轮的延续。
                if part["type"] == "tool_result" || injected(line) {
                    return false;
                }
                has_message |=
                    part["type"] == "image" || (part["type"] == "text" && !line.trim().is_empty());
            }
            has_message
        }
        _ => false,
    }
}

fn context_count(value: &Value) -> Option<u64> {
    let count = match value {
        Value::String(s) => s.parse().ok()?,
        _ => value.as_u64()?,
    };
    (count > 0 && count < 1 << 53).then_some(count)
}

impl Inspection {
    pub(in crate::usage) fn context(
        &mut self,
        info: &Value,
        at: i64,
        session_key: &str,
        project: &str,
        model: &str,
    ) {
        // 压缩事件可能只有窗口读数。使用本条单次记录，不拿累计费用反推。
        let usage = info
            .get("last_token_usage")
            .or_else(|| info.get("lastTokenUsage"));
        let Some(used) = usage.and_then(|value| {
            ["total_tokens", "totalTokens"]
                .into_iter()
                .find_map(|field| context_count(&value[field]))
        }) else {
            return;
        };
        let limit = [
            "model_context_window",
            "modelContextWindow",
            "context_window",
            "contextWindow",
        ]
        .into_iter()
        .find_map(|field| context_count(&info[field]));
        self.contexts.push(Context {
            used,
            limit,
            at,
            session: session_key.into(),
            project: project.into(),
            model: model.into(),
        });
    }

    pub(in crate::usage) fn reset(&mut self) {
        self.prompt = Prompt::Unknown;
        self.tools.clear();
    }

    fn tool(&mut self, name: &str) {
        // 自定义工具名可能包含私有服务标识。只显示白名单类型。
        self.tools.insert(match name {
            "shell" | "shell_command" | "exec_command" | "Bash" | "write_stdin" => "Shell",
            "apply_patch" | "Edit" | "MultiEdit" => "Edit",
            "Read" | "read_file" => "Read",
            "Write" => "Write",
            "Grep" | "Glob" | "tool_search_call" | "search" => "Search",
            "web_search" | "web_search_call" | "WebSearch" | "WebFetch" => "Web",
            "update_plan" => "Plan",
            "MCP" => "MCP",
            s if s.starts_with("mcp__") => "MCP",
            _ => "Tool",
        });
    }

    fn start_prompt(&mut self) {
        // 客户端可能连续写入两种用户事件，第一笔实际入账的请求到来时才分配序号。
        self.tools.clear();
        self.prompt = Prompt::Pending;
    }

    pub(in crate::usage) fn observe(&mut self, provider: &str, record: &Value) {
        let kind = text(&record["type"]);
        if provider != "codex" {
            let body = &record["message"]["content"];
            match kind {
                "user" if record["isMeta"] != true && claude_prompt(body) => self.start_prompt(),
                "assistant" => {
                    for part in body.as_array().into_iter().flatten() {
                        if part["type"] == "tool_use" {
                            self.tool(text(&part["name"]));
                        }
                    }
                }
                _ => {}
            }
            return;
        }
        let payload = &record["payload"];
        let subtype = text(&payload["type"]);
        match kind {
            "session_meta" => self.reset(),
            "event_msg" => match subtype {
                "turn_aborted" | "task_complete" | "task_started" => self.reset(),
                "mcp_tool_call_end" => self.tool("MCP"),
                "user_message" => {
                    let message = !text(&payload["message"]).trim().is_empty()
                        || !text(&payload["text"]).trim().is_empty();
                    let attachments = ["images", "local_images"]
                        .into_iter()
                        .any(|field| payload[field].as_array().is_some_and(|a| !a.is_empty()));
                    if message || attachments {
                        self.start_prompt();
                    }
                }
                _ => {}
            },
            "response_item" => match subtype {
                "message" if user_input(payload) => self.start_prompt(),
                "function_call" | "custom_tool_call" | "tool_search_call" | "web_search_call" => {
                    let tool = payload["name"]
                        .as_str()
                        .or_else(|| payload["tool_name"].as_str());
                    self.tool(tool.unwrap_or(subtype));
                }
                _ => {}
            },
            _ => {}
        }
    }

    pub(in crate::usage) fn finish(&mut self, row: &Row, record: &Value) -> Evidence {
        let prompt = match self.prompt {
            Prompt::Unknown => None,
            Prompt::Pending => {
                self.number += 1;
                self.prompt = Prompt::Active(self.number);
                Some(self.number)
            }
            Prompt::Active(id) => Some(id),
        };
        let mut evidence = Evidence {
            prompt,
            tools: std::mem::take(&mut self.tools),
            ..Default::default()
        };
        if row.provider == "codex" {
            let last = &record["payload"]["info"]["last_token_usage"];
            // 只有单次计数与已入账的请求吻合才补分量，累计值与推理强度均不能代替。
            if last["total_tokens"].as_u64() == Some(row.total) {
                let cached = last["cached_input_tokens"]
                    .as_u64()
                    .max(last["cache_read_input_tokens"].as_u64());
                evidence.read = cached.filter(|&n| {
                    n == row.read
                        && n <= row.input
                        && last["input_tokens"].as_u64() == Some(row.input)
                });
                evidence.reasoning = last["reasoning_output_tokens"].as_u64().filter(|&n| {
                    n <= row.output && last["output_tokens"].as_u64() == Some(row.output)
                });
            }
        } else {
            let usage = &record["message"]["usage"];
            evidence.read = usage["cache_read_input_tokens"].as_u64();
            evidence.write = usage["cache_creation_input_tokens"].as_u64();
        }
        evidence
    }
}

#[derive(Deserialize)]
pub struct GroupView {
    pub(super) by_tokens: bool,
    pub(super) expanded: Option<usize>,
    pub(super) turn_page: usize,
}

#[derive(Clone, Default, Serialize)]
pub(super) struct Exchange {
    #[serde(skip)]
    start: usize,
    id: usize,
    prompt: Option<usize>,
    at: i64,
    total: u64,
    calls: usize,
    tools: BTreeSet<&'static str>,
}

pub(super) struct Index {
    entries: Vec<Exchange>,
    calls: Vec<usize>,
    by_tokens: OnceLock<Vec<usize>>,
}

impl Index {
    pub(super) fn new(rows: &[Arc<Row>], indices: &[usize]) -> Self {
        // 和原分页共用精筛结果。跨午夜的提问只合计命中范围的调用，不从汇总拆分。
        let mut entries = Vec::<Exchange>::new();
        let mut prompts = HashMap::new();
        let mut owners = Vec::with_capacity(indices.len());
        for &index in indices {
            let row = &rows[index];
            let info = row.evidence.as_deref().unwrap();
            // 没有明确起点的每次调用单独一行，即使时间相邻也不合并。
            let id = match info.prompt {
                None => entries.len(),
                Some(p) if entries.last().is_some_and(|last| last.prompt == Some(p)) => {
                    entries.len() - 1
                }
                Some(p) => *prompts.entry(p).or_insert(entries.len()),
            };
            if id == entries.len() {
                entries.push(Exchange {
                    id,
                    prompt: info.prompt,
                    at: row.at,
                    ..Default::default()
                });
            }
            owners.push(id);
            let item = &mut entries[id];
            item.calls += 1;
            item.total += row.total;
            item.tools.extend(&info.tools);
        }
        // 所有提问共用一段下标，避免为每个提问单独分配数组。先记各段末端，
        // 再倒序填入并退到起点，同一提问的请求即使交错出现也保持原顺序。
        let mut end = 0;
        for item in &mut entries {
            end += item.calls;
            item.start = end;
        }
        let mut calls = vec![0; indices.len()];
        for (id, &index) in owners.into_iter().zip(indices).rev() {
            let item = &mut entries[id];
            item.start -= 1;
            calls[item.start] = index;
        }
        Self {
            entries,
            calls,
            by_tokens: OnceLock::new(),
        }
    }

    pub(super) fn apply(
        &self,
        view: GroupView,
        result: &mut SessionPage,
        page: usize,
        request: impl FnMut(usize) -> Request,
    ) {
        if let Some(item) = view.expanded.and_then(|id| self.entries.get(id)) {
            result.records = self.calls[item.start..item.start + item.calls]
                .iter()
                .copied()
                .skip(view.turn_page.saturating_mul(50))
                .take(50)
                .map(request)
                .collect();
        }
        let count = self.entries.len();
        // 分组编号按首条请求时间递增，时间倒序直接反向读取。按用量只排一次编号，不移动分组。
        let order = view.by_tokens.then(|| {
            self.by_tokens.get_or_init(|| {
                let mut order = (0..count).collect::<Vec<_>>();
                order.sort_unstable_by_key(|&id| std::cmp::Reverse((self.entries[id].total, id)));
                order
            })
        });
        result.exchange_count = count;
        result.exchanges = (0..count)
            .skip(page.saturating_mul(50))
            .take(50)
            .map(|i| {
                let id = order.map_or(count - 1 - i, |ids| ids[i]);
                self.entries[id].clone()
            })
            .collect();
    }
}

#[test]
fn interleaved_prompts_partition_filtered_calls_in_source_order() {
    for stride in [1usize, 2, 5, 17, 127] {
        let rows = (0..257)
            .map(|i| {
                Arc::new(Row {
                    at: (i / 4) as i64,
                    total: (i + 1) as u64,
                    evidence: Some(Box::new(Evidence {
                        prompt: (i % 9 != 0).then_some(i % stride),
                        ..Default::default()
                    })),
                    ..Default::default()
                })
            })
            .collect::<Vec<_>>();
        for skip in [1, 2, 3, 11] {
            let selected = (0..rows.len())
                .filter(|i| i % skip != 0)
                .collect::<Vec<_>>();
            let index = Index::new(&rows, &selected);
            let mut all = index.calls.clone();
            all.sort_unstable();
            assert_eq!(all, selected);
            let mut cursor = 0;
            for group in &index.entries {
                assert_eq!(group.start, cursor);
                cursor += group.calls;
                let calls = &index.calls[group.start..cursor];
                if let Some(prompt) = group.prompt {
                    assert!(calls
                        .iter()
                        .copied()
                        .eq(selected.iter().copied().filter(|&i| {
                            rows[i].evidence.as_ref().unwrap().prompt == Some(prompt)
                        })));
                } else {
                    assert_eq!(calls.len(), 1);
                    assert!(rows[calls[0]].evidence.as_ref().unwrap().prompt.is_none());
                }
                assert_eq!(
                    group.total,
                    calls.iter().map(|&i| rows[i].total).sum::<u64>()
                );
            }
            assert_eq!(cursor, selected.len());
        }
    }
}
