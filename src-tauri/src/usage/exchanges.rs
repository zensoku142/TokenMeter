//! 移植 Token Monitor v0.111.0 sessionDetail.js 的事件边界和 groupEvents。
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
pub(in crate::usage) struct Inspection {
    number: usize,
    pending: bool,
    current: Evidence,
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
    let kinds =
        payload["internal_chat_message_metadata_passthrough"]["content_item_kinds"].as_array();
    payload["content"].as_array().is_some_and(|parts| {
        parts.iter().enumerate().any(|(i, part)| {
            // Codex 把注入的上下文也记成 user。提供语义类型时只认 user.*。
            kinds.is_none_or(|k| k.get(i).is_some_and(|v| text(v).starts_with("user.")))
                && match text(&part["type"]) {
                    "input_text" => !text(&part["text"]).trim().is_empty(),
                    "input_image" | "input_audio" => true,
                    _ => false,
                }
        })
    })
}

fn claude_prompt(value: &Value) -> bool {
    let injected = |s: &str| {
        [
            "<system-reminder",
            "<local-command-",
            "<command-",
            "<bash-",
            "[Request interrupted",
            "Base directory for this skill:",
        ]
        .iter()
        .any(|p| s.trim_start().starts_with(p))
    };
    if let Some(s) = value.as_str() {
        return !s.trim().is_empty() && !injected(s);
    }
    value.as_array().is_some_and(|parts| {
        !parts
            .iter()
            .any(|p| p["type"] == "tool_result" || injected(text(&p["text"])))
            && parts.iter().any(|p| {
                p["type"] == "image" || (p["type"] == "text" && !text(&p["text"]).trim().is_empty())
            })
    })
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
        // 上游 sessionContext.js 的 contextFromInfo。压缩可能只更新窗口快照，并不产生新费用。
        let count = |v: &Value| {
            v.as_u64()
                .or_else(|| v.as_str()?.parse().ok())
                .filter(|n| (1..1 << 53).contains(n))
        };
        let last = info
            .get("last_token_usage")
            .unwrap_or(&info["lastTokenUsage"]);
        let Some(used) = count(&last["total_tokens"]).or_else(|| count(&last["totalTokens"]))
        else {
            return;
        };
        let limit = [
            "model_context_window",
            "modelContextWindow",
            "context_window",
            "contextWindow",
        ]
        .iter()
        .find_map(|k| count(&info[*k]));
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
        self.current = Evidence::default();
        self.pending = false;
    }

    fn tool(&mut self, name: &str) {
        // 自定义工具名可能包含私有服务标识。只显示白名单类型。
        self.current.tools.insert(match name {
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

    pub(in crate::usage) fn observe(&mut self, provider: &str, record: &Value) {
        let p = &record["payload"];
        let msg = &record["message"];
        let kind = text(&record["type"]);
        let question = if provider == "codex" {
            match (kind, text(&p["type"])) {
                ("session_meta", _)
                | ("event_msg", "turn_aborted" | "task_complete" | "task_started") => {
                    self.reset();
                    false
                }
                ("event_msg", "user_message") => {
                    ["message", "text"]
                        .iter()
                        .any(|k| !text(&p[*k]).trim().is_empty())
                        || ["images", "local_images"]
                            .iter()
                            .any(|k| p[*k].as_array().is_some_and(|a| !a.is_empty()))
                }
                ("response_item", "message") => user_input(p),
                (
                    "response_item",
                    ty @ ("function_call" | "custom_tool_call" | "tool_search_call"
                    | "web_search_call"),
                ) => {
                    self.tool(
                        p["name"]
                            .as_str()
                            .or_else(|| p["tool_name"].as_str())
                            .unwrap_or(ty),
                    );
                    false
                }
                ("event_msg", "mcp_tool_call_end") => {
                    self.tool("MCP");
                    false
                }
                _ => false,
            }
        } else {
            if kind == "assistant" {
                for part in msg["content"].as_array().into_iter().flatten() {
                    if part["type"] == "tool_use" {
                        self.tool(text(&part["name"]));
                    }
                }
            }
            kind == "user" && record["isMeta"] != true && claude_prompt(&msg["content"])
        };
        if question {
            // 同一提问可能在两种格式各写一次。首笔真实请求到达后才分配编号。
            self.reset();
            self.pending = true;
        }
    }

    pub(in crate::usage) fn finish(&mut self, row: &Row, record: &Value) -> Evidence {
        if self.pending {
            self.number += 1;
            self.current.prompt = Some(self.number);
            self.pending = false;
        }
        let mut evidence = Evidence {
            prompt: self.current.prompt,
            tools: std::mem::take(&mut self.current.tools),
            ..Default::default()
        };
        if row.provider == "codex" {
            let last = &record["payload"]["info"]["last_token_usage"];
            // 只有单次计数与已入账的请求吻合才补分量，累计值与推理强度均不能代替。
            if last["total_tokens"].as_u64() == Some(row.total) {
                evidence.read = last["cached_input_tokens"].as_u64().filter(|&n| {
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
