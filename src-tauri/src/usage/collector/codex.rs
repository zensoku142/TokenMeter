//! Codex 有累计计数、单次计数和提前落盘的结算记录。只从一处确认每笔用量。
use super::*;

type Count = [u64; 4];

fn counters(value: &Value) -> Option<Count> {
    // 旧日志允许省略分量。已给出的计数若非法，不能当作零重置下一笔的累计基线。
    value
        .get("input_tokens")
        .or_else(|| value.get("output_tokens"))?;
    let [input, output, cached, read, reasoning, _] = counts(
        value,
        [
            "input_tokens",
            "output_tokens",
            "cached_input_tokens",
            "cache_read_input_tokens",
            "reasoning_output_tokens",
            "total_tokens",
        ],
    )?;
    Some([input, output, cached.max(read), reasoning])
}

fn usage([input, output, read, reasoning]: Count) -> Tokens {
    Tokens {
        input,
        output,
        read: read.min(input),
        reasoning: reasoning.min(output),
        write: 0,
    }
}

// 续聊会带入整段历史。先看最后一笔，再考虑累计增量；无单笔证据的计数回退只更新基线。
fn advance(
    previous: &mut Option<Count>,
    total: Option<Count>,
    last: Option<Count>,
) -> Option<Count> {
    if total.is_some() && total == *previous {
        return None;
    }
    let prior = previous.unwrap_or_default();
    let mut next = total;
    let reading = if let Some(recent) = last {
        if let Some(end) = total {
            let sum = |v: Count| v.into_iter().map(u128::from).sum::<u128>();
            let (a, b, c) = (sum(prior), sum(end), sum(recent));
            // 上一轮的小幅回退通常是延迟写入的旧快照，不能把它当成新的上下文。
            if (0..4).any(|i| end[i] < prior[i])
                && a > 0
                && b > 0
                && c > 0
                && (100 * b >= 98 * a || b + 2 * c >= a)
            {
                return None;
            }
        } else {
            // 仅有单次读数时，首笔也要推进基线，后续累计快照不能再算一遍。
            next = Some(std::array::from_fn(|i| prior[i].saturating_add(recent[i])));
        }
        recent
    } else {
        let end = total?;
        if (0..4).any(|i| end[i] < prior[i]) {
            *previous = total;
            return None;
        }
        std::array::from_fn(|i| end[i] - prior[i])
    };
    if reading[0] == 0 && reading[1] == 0 {
        return None;
    }
    *previous = next;
    Some(reading)
}

// 有原生汇总的明细共用累计回退、单次优先和缓存别名规则。事件键仍按原始记录时间去重。
pub(in crate::usage) fn detail_count(
    previous: &mut Option<Count>,
    info: &Value,
) -> Option<([u64; 4], u64)> {
    let total = counters(&info["total_token_usage"]);
    let change = advance(previous, total, counters(&info["last_token_usage"]))?;
    let t = usage(change);
    let key = total.unwrap_or(change);
    Some(([t.input, t.output, t.read, t.total()], key[0] + key[1]))
}

#[derive(Clone, Default)]
struct Delivery {
    start: Option<i64>,
    last: Option<i64>,
    output: Option<(i64, i64)>,
    tool: Option<i64>,
    empty: bool,
}

impl Delivery {
    fn reset(&mut self, at: Option<i64>) {
        *self = Self {
            start: at,
            ..Self::default()
        };
    }

    fn response(&mut self, at: i64, data: &Value) {
        let kind = text(&data["type"]);
        if kind.ends_with("_output") || (kind == "message" && data["role"] != "assistant") {
            self.start = self.start.max(Some(at));
            if kind.ends_with("_output") && self.output.is_some() {
                self.tool = Some(at);
            }
            return;
        }
        if kind != "message" && kind != "reasoning" && !kind.ends_with("_call") {
            return;
        }
        if self.output.is_none() && self.last.is_some_and(|end| (0..=100).contains(&(at - end))) {
            return;
        }
        let blank = kind == "message"
            && data["content"].as_array().is_some_and(|parts| {
                parts
                    .iter()
                    .all(|part| part["type"] == "output_text" && part["text"] == "")
            });
        self.empty = blank && (self.output.is_none() || self.empty);
        if let Some(start) = self.output.map(|p| p.0).or(self.start) {
            self.output = Some((start, at));
        }
        self.tool = None;
    }

    fn finish(&mut self, at: i64, reasoning: u64, direct: bool) -> i64 {
        let mut end = at;
        if !direct
            && self
                .tool
                .is_some_and(|tool| (0..=100).contains(&(at - tool)))
        {
            end = self.output.map_or(at, |(_, ts)| ts)
        }
        let valid = (!self.empty || reasoning != 0)
            && (!direct || self.output.is_none_or(|(_, ts)| ts <= at));
        let begin = self.output.map(|p| p.0).or(self.start);
        let last = self.last.max(Some(at));
        self.reset(self.start.max(Some(at)));
        self.last = last;
        if valid {
            begin.map_or(0, |time| end.saturating_sub(time).max(0))
        } else {
            0
        }
    }
}

#[derive(Clone)]
struct Settlement {
    usage: Count,
    reading: Reading,
    turn: Option<String>,
}

#[derive(Clone, Default)]
pub(super) struct Cursor {
    boundary: [u8; 32],
    scopes: HashSet<String>,
    highest: u64,
    replay: bool,
    summary: Option<aggregate::Summary>,
    file_id: Arc<str>,
    owner: String,
    provider: Arc<str>,
    thread_fast: bool,
    request_fast: Option<bool>,
    parent: String,
    inherited: bool,
    skip: bool,
    folder: Arc<str>,
    model: Arc<str>,
    counts: Option<Count>,
    begin: Option<i64>,
    clock: Delivery,
    pending: Option<Settlement>,
    settled: Vec<Count>,
    unnamed: Vec<usize>,
}

fn accelerated(value: &Value) -> Option<bool> {
    let tier = value.as_str()?.trim();
    (!tier.is_empty())
        .then(|| tier.eq_ignore_ascii_case("fast") || tier.eq_ignore_ascii_case("priority"))
}

fn request_tier(payload: &Value) -> Option<bool> {
    let info = &payload["info"];
    [
        payload,
        info,
        &info["last_token_usage"],
        &info["total_token_usage"],
        &payload["usage"],
    ]
    .into_iter()
    .find_map(|v| accelerated(&v["service_tier"]))
}

fn extract_model(payload: &Value) -> Option<&str> {
    [
        &payload["model_info"]["slug"],
        &payload["model"],
        &payload["model_name"],
        &payload["info"]["model"],
        &payload["info"]["model_name"],
        &payload["state"]["model"],
    ]
    .into_iter()
    .filter_map(Value::as_str)
    .find(|s| !s.is_empty())
}

impl Cursor {
    fn choose_model(&mut self, name: &str, rows: &mut [Reading]) {
        if self.model.as_ref() != name {
            self.model = Arc::from(name);
        }
        for index in self.unnamed.drain(..) {
            rows[index].model = self.model.clone();
        }
    }

    fn make(&self, at: i64, tokens: Tokens) -> Reading {
        Reading {
            at,
            tokens,
            model: self.model.clone(),
            dir: self.folder.clone(),
            session: self.file_id.clone(),
            origin: self.provider.clone(),
            fast: self.request_fast.unwrap_or(self.thread_fast),
            ..Default::default()
        }
    }

    fn push(&mut self, rows: &mut Vec<Reading>, mut row: Reading) {
        if !self.skip && row.tokens.total() > 0 {
            if row.model.is_empty() {
                self.unnamed.push(rows.len());
                row.model = Arc::from("unknown");
            }
            rows.push(row);
        }
    }

    fn settle(&mut self, rows: &mut Vec<Reading>) {
        if let Some(entry) = self.pending.take() {
            self.replay = true;
            if self.settled.len() == 16 {
                self.settled.remove(0);
            }
            self.settled.push(entry.usage);
            self.push(rows, entry.reading);
        }
    }

    fn count(&mut self, time: Option<i64>, fallback: i64, info: &Value, rows: &mut Vec<Reading>) {
        let total = counters(&info["total_token_usage"]);
        let last = counters(&info["last_token_usage"]);
        let Some(change) = advance(&mut self.counts, total, last) else {
            return;
        };
        let at = self.begin.or(time).unwrap_or(fallback);
        let mut row = self.make(at, usage(change));
        // 累计输入和输出严格递增时，后续事件不会命中已折叠的记录。其余情况保留逐笔证据。
        let amount = total.map_or(0, |counts| counts[0] + counts[1]);
        self.replay |= amount <= self.highest;
        self.highest = self.highest.max(amount);
        let key = if let Some(value) = total {
            let id = if self.parent.is_empty() {
                &self.owner
            } else {
                &self.parent
            };
            if !self.scopes.contains(id) {
                self.scopes.insert(id.clone());
            }
            format!("{id}\0{}\0{}\0{value:?}", self.provider, self.model)
        } else {
            format!("{at}\0{}\0{}\0{change:?}", self.provider, self.model)
        };
        row.identity = Some(Sha256::digest(key.as_bytes()).into());
        if let Some(i) = self.settled.iter().position(|v| *v == change) {
            self.settled.remove(i);
            return;
        }
        row.span = time.map_or(0, |end| end.saturating_sub(at).max(0));
        row.measured = if let Some(s) = self.pending.take() {
            if last == Some(s.usage) {
                s.reading.measured
            } else {
                0
            }
        } else {
            time.map_or(0, |end| self.clock.finish(end, change[3], false))
        };
        self.begin = self.begin.max(time);
        self.push(rows, row)
    }

    fn accept(&mut self, record: Value, fallback: i64, rows: &mut Vec<Reading>) {
        let outer = text(&record["type"]);
        let payload = &record["payload"];
        let kind = text(&payload["type"]);
        let event = if outer == "event_msg" { kind } else { outer };
        let time = stamp(&record["timestamp"]);
        let turn = payload["turn_id"].as_str();
        if event == "session_meta" {
            if !self.parent.is_empty() && payload["id"] != self.owner {
                self.inherited = true;
                return;
            }
            self.owner = payload["id"].as_str().unwrap_or(&self.file_id).into();
            self.skip = text(&payload["originator"]).eq_ignore_ascii_case("openclaw");
            self.parent = payload["forked_from_id"]
                .as_str()
                .unwrap_or_else(|| {
                    text(&payload["source"]["subagent"]["thread_spawn"]["parent_thread_id"])
                })
                .into();
            self.provider = text(&payload["model_provider"]).into();
            let cwd = text(&payload["cwd"]);
            self.folder = if Path::new(cwd).is_absolute() {
                Arc::from(cwd)
            } else {
                Arc::default()
            };
            return;
        }
        if self.skip {
            return;
        }
        if self.inherited {
            // 子会话开头可能重放父会话。按 UUIDv7 的创建时间区分旧轮次，兼容没有 turn_id 的早期日志。
            let inherited_turn = turn
                .zip(uuid::Uuid::parse_str(&self.owner).ok())
                .is_some_and(|(id, owner)| {
                    let Some(at) = owner.get_timestamp() else {
                        return false;
                    };
                    uuid::Uuid::parse_str(id)
                        .ok()
                        .and_then(|v| v.get_timestamp())
                        .is_some_and(|t| t.to_unix() < at.to_unix())
                });
            if matches!(event, "task_started" | "turn_context") && !inherited_turn {
                self.inherited = false
            } else {
                if event == "token_count" {
                    if let Some(total) = counters(&payload["info"]["total_token_usage"]) {
                        self.counts = Some(total);
                    }
                }
                return;
            }
        }
        // 线程设置跨轮有效，单次请求可以显式覆盖为普通档。切换轮次时不继承上笔加速。
        if event == "thread_settings_applied" {
            if let Some(settings) = payload.get("thread_settings") {
                self.thread_fast = accelerated(&settings["service_tier"]).unwrap_or(false);
                if let Some(origin) = settings["model_provider_id"].as_str() {
                    self.provider = origin.into();
                }
            } else if let Some(fast) = request_tier(payload) {
                self.thread_fast = fast;
            }
        }
        if event == "turn_context" {
            self.request_fast = None;
        }
        if let Some(fast) = request_tier(payload) {
            self.request_fast = Some(fast);
        }
        if self.pending.as_ref().is_some_and(|s| match event {
            "token_usage_record" | "task_started" => true,
            "task_complete" | "turn_aborted" => turn.is_none() || turn == s.turn.as_deref(),
            "turn_context" => turn != s.turn.as_deref(),
            _ => false,
        }) {
            self.settle(rows)
        }
        if let Some(model) = extract_model(payload).or_else(|| extract_model(&record)) {
            self.choose_model(model, rows);
        }
        match event {
            "turn_context" | "task_started" => {
                self.begin = if event == "task_started" {
                    payload["started_at"]
                        .as_i64()
                        .and_then(|s| s.checked_mul(1000))
                        .or(time)
                } else {
                    time
                };
                self.clock.reset(time);
            }
            "turn_aborted" | "user_message" => self.clock.reset(time),
            "task_complete" => self.clock.reset(None),
            "response_item" => {
                if let Some(at) = time {
                    self.clock.response(at, payload)
                }
            }
            "token_usage_record" => {
                if payload["thread_id"]
                    .as_str()
                    .is_some_and(|id| id != self.owner)
                {
                    return;
                }
                if let Some(n) = counters(&payload["usage"]) {
                    let at = time.unwrap_or(fallback);
                    let mut reading = self.make(at, usage(n));
                    reading.measured = self.clock.finish(at, n[3], true);
                    let response = text(&payload["response_id"]);
                    let key = if response.is_empty() {
                        format!("{at}:{n:?}")
                    } else {
                        response.to_owned()
                    };
                    reading.identity = Some(Sha256::digest(format!("{}:{key}", self.owner)).into());
                    self.pending = Some(Settlement {
                        reading,
                        usage: n,
                        turn: turn.map(str::to_owned),
                    });
                }
            }
            "token_count" => self.count(time, fallback, &payload["info"], rows),
            _ => {
                let Some(raw) = [
                    &record,
                    &record["data"],
                    &record["result"],
                    &record["response"],
                ]
                .into_iter()
                .find_map(|v| v.get("usage")) else {
                    return;
                };
                let find =
                    |keys: [&str; 3]| keys.iter().find_map(|key| raw.get(key)).map_or(0, unsigned);
                let n = [
                    find(["input_tokens", "prompt_tokens", "input"]),
                    find(["output_tokens", "completion_tokens", "output"]),
                    find([
                        "cached_input_tokens",
                        "cache_read_input_tokens",
                        "cached_tokens",
                    ]),
                    0,
                ];
                self.push(rows, self.make(time.unwrap_or(fallback), usage(n)))
            }
        }
    }
}

pub(super) fn read(
    path: &Path,
    (size, mtime): (u64, SystemTime),
    prior: Option<(&Arc<Log>, (u64, SystemTime))>,
    current: &dyn Fn() -> bool,
) -> Result<Log> {
    let Some(session) = jsonl_stem(path) else {
        return Ok(Log::default());
    };
    let (mut file, meta) = open_log(path)?;
    if meta.len() < size {
        return Err(INVALID);
    }
    let mut offset = 0;
    let mut log = Log::default();
    let mut fingerprint = [0; 32];
    if !compressed(path) {
        let previous = prior.and_then(|(log, (len, _))| Some((len, log.codex.as_ref()?.boundary)));
        let (digest, appended) = boundary(&mut file, size, previous).map_err(|_| INVALID)?;
        fingerprint = digest;
        if let Some((existing, (used, _))) = prior.filter(|_| appended) {
            offset = used;
            log = existing.as_ref().clone();
        }
        file.seek(SeekFrom::Start(offset)).map_err(|_| INVALID)?;
    }
    let mut state = log.codex.take().unwrap_or_else(|| {
        Box::new(Cursor {
            file_id: Arc::from(session),
            owner: session.to_owned(),
            ..Default::default()
        })
    });
    state.boundary = fingerprint;
    let fallback = modified(mtime);
    read_log(path, file.take(size - offset), |reader| {
        json_lines(reader, current, |record, _| {
            state.accept(record, fallback, &mut log.rows)
        })
    })?;
    log.codex = Some(state);
    Ok(log)
}

// 大文件按会话保留汇总和解析位置。小文件与存在跨文件重复的日志仍使用逐笔去重。
pub(super) fn summarize(
    files: &mut Cache,
    source: &mut SourceData,
    current: &dyn Fn() -> bool,
) -> Result<()> {
    let mut sessions = HashMap::new();
    let mut owners = HashMap::new();
    for log in files.values() {
        if let Some(info) = &log.codex {
            *sessions.entry(info.file_id.clone()).or_insert(0usize) += 1;
            for owner in &info.scopes {
                *owners.entry(owner.clone()).or_insert(0usize) += 1;
            }
        }
    }
    let mut batch = aggregate::Summary::default();
    for (file, cache) in files.iter_mut() {
        let Some(cursor) = &cache.codex else { continue };
        let unique = sessions[&cursor.file_id] == 1 && cursor.scopes.iter().all(|s| owners[s] == 1);
        let ordered = !cursor.replay && cursor.unnamed.is_empty();
        if !ordered || !unique {
            if cursor.summary.is_some() {
                // 后来新增的归档副本或累计回退会改变去重范围，不能在旧小计上叠加。
                *cache = Arc::new(read(file, source.stamps[file], None, current)?);
            }
            continue;
        }
        // 短日志直接复用原记录，避免给每个小文件额外分配多张汇总表。
        if cursor.summary.is_none() && cache.rows.len() < 64 {
            continue;
        }
        if !cache.rows.is_empty() {
            let log = Arc::make_mut(cache);
            let cursor = log.codex.as_mut().unwrap();
            let summary = cursor.summary.get_or_insert_with(Default::default);
            let rows = std::mem::take(&mut log.rows);
            summary.add("codex", rows.iter(), current)?;
        }
    }
    batch.add(
        "codex",
        files.values().flat_map(|log| log.rows.iter()),
        current,
    )?;
    for log in files.values() {
        if let Some(summary) = log.codex.as_ref().and_then(|state| state.summary.as_ref()) {
            batch.include(summary)
        }
    }
    batch.publish(source)
}
