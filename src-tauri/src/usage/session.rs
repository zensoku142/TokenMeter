//! 按需查询一场会话。文件只从本次快照选择，页面不能指定路径或请求原始日志。
use super::*;
use std::sync::OnceLock;

#[path = "exchanges.rs"]
mod exchanges;
use exchanges::Exchange;
pub use exchanges::GroupView;
pub(in crate::usage) use exchanges::{Evidence, Inspection};

pub(in crate::usage) struct Session {
    provider: String,
    key: String,
    from_cli: bool,
    prices: pricing::Prices,
    pub(super) files: Vec<(PathBuf, u64, SystemTime)>,
    // 只缓存最近一次打开的会话。翻页和更改筛选复用排序索引，重扫即释放。
    detail: Mutex<Option<Detail>>,
}

struct Detail {
    scanner: Scanner,
    contexts: Vec<exchanges::Context>,
}

#[derive(Serialize)]
pub struct SessionPage {
    totals: Totals,
    available: Totals,
    breakdown: Breakdown,
    context: Option<exchanges::Context>,
    partial: bool,
    first_day: Option<String>,
    last_day: Option<String>,
    records: Vec<Request>,
    exchanges: Vec<Exchange>,
    exchange_count: usize,
}

#[derive(Serialize)]
struct Request {
    #[serde(flatten)]
    breakdown: Breakdown,
    #[serde(flatten)]
    charge: pricing::Charge,
    prompt: Option<usize>,
    at: i64,
    model: String,
    input: u64,
    output: u64,
    total: u64,
    duration: Option<i64>,
    first: Option<i64>,
    tools: BTreeSet<&'static str>,
}

impl Request {
    fn new(row: &Row, prices: &pricing::Prices, calendar: &mut Calendar) -> Self {
        // 行已通过日期筛选。逐笔估价沿用报表费率，保留免费、部分缺价与完全缺价的区别。
        let (_, day) = calendar.at(row.at).unwrap();
        Self {
            breakdown: Breakdown::request(row),
            charge: pricing::request(prices, row, &day),
            prompt: row.evidence.as_ref().and_then(|e| e.prompt),
            at: row.at,
            model: row.model.clone(),
            input: row.input,
            output: row.output,
            total: row.total,
            duration: row.duration,
            first: row.first,
            tools: row
                .evidence
                .as_ref()
                .map(|e| e.tools.clone())
                .unwrap_or_default(),
        }
    }
}

#[derive(Serialize, Default)]
struct Breakdown {
    read: Option<u64>,
    write: Option<u64>,
    reasoning: Option<u64>,
    uncached: Option<u64>,
    hit_rate: Option<f64>,
}

impl Breakdown {
    fn request(row: &Row) -> Self {
        let e = row.evidence.as_deref().unwrap();
        Self::new(&row.provider, row.input, e.read, e.write, e.reasoning)
    }

    fn new(
        provider: &str,
        input: u64,
        read: Option<u64>,
        write: Option<u64>,
        reasoning: Option<u64>,
    ) -> Self {
        // Codex 不单列写缓存，Claude 的 input 已由原读取器合入读写两项。
        let uncached = read.and_then(|n| input.checked_sub(n)).and_then(|n| {
            if provider == "codex" {
                Some(n)
            } else {
                n.checked_sub(write?)
            }
        });
        let hit_rate = read
            .filter(|&n| input > 0 && n <= input)
            .map(|n| n as f64 / input as f64);
        Self {
            read,
            write,
            reasoning,
            uncached,
            hit_rate,
        }
    }
}

// 仅保留当前筛选下能从明细核实的分量。是否采纳外部汇总由每次响应的覆盖情况决定。
pub(super) struct PageStats {
    read: Option<u64>,
    write: Option<u64>,
    reasoning: Option<u64>,
    measured_hit_rate: Option<f64>,
    context: Option<exchanges::Context>,
    exchanges: OnceLock<exchanges::Index>,
}

impl PageStats {
    fn measure(rows: &[Arc<Row>], pages: &RecordPages, contexts: &[exchanges::Context]) -> Self {
        let mut read = Some(0);
        let mut write = Some(0);
        let mut reasoning = Some(0);
        let (mut valid_input, mut hits) = (0, 0);
        for &index in &pages.indices {
            let row = &rows[index];
            let e = row.evidence.as_deref().unwrap();
            read = read.zip(e.read).map(|(a, b)| a + b);
            write = write.zip(e.write).map(|(a, b)| a + b);
            reasoning = reasoning.zip(e.reasoning).map(|(a, b)| a + b);
            if let Some(n) = e.read {
                valid_input += row.input;
                hits += n;
            }
        }
        Self {
            read,
            write,
            reasoning,
            measured_hit_rate: (valid_input > 0).then(|| hits as f64 / valid_input as f64),
            context: contexts
                .iter()
                .rev()
                .find(|c| c.matches(&pages.filter))
                .cloned(),
            exchanges: OnceLock::new(),
        }
    }

    fn breakdown(&self, session: &Session, totals: &Totals, partial: bool) -> Breakdown {
        let provider = session.provider.as_str();
        // 定制版部分来源会将缺项补成零。非零分量直接取汇总，零值须有完整明细佐证。
        let verified = |value: u64, measured: Option<u64>| {
            if value > 0 && session.from_cli {
                Some(value)
            } else {
                measured.filter(|_| !partial)
            }
        };
        let reasoning = if provider == "codex" {
            totals
                .reasoning
                .filter(|&v| v > 0)
                .or(self.reasoning.filter(|_| !partial))
        } else {
            None
        };
        let mut result = Breakdown::new(
            provider,
            totals.input,
            verified(totals.read, self.read),
            verified(totals.write, self.write),
            reasoning,
        );
        if !partial && self.read.is_none() {
            result.hit_rate = self.measured_hit_rate;
        }
        result
    }
}

impl Session {
    fn select(scanner: &Scanner, filter: &Filter) -> Self {
        let provider = filter.provider.clone();
        let key = filter.session_key.clone();
        let files = if let Some(source) = scanner.collected.sources.get(&provider) {
            // 定制版 Codex 使用 rollout 文件名，Claude 使用会话 ID。只对照清单，不遍历读取其他日志。
            source
                .stamps
                .iter()
                .filter_map(|(path, &(size, modified))| {
                    let stem = path.file_stem()?.to_str()?;
                    (path.extension()? == "jsonl" && tokscale::session_key(&provider, stem) == key)
                        .then(|| (path.clone(), size, modified))
                })
                .collect()
        } else {
            let mut files: Vec<_> = scanner
                .files
                .iter()
                .filter_map(|((client, path), source)| {
                    let sig = source.signature.as_ref()?;
                    (client == &provider && source.events.values().any(|r| r.session_key == key))
                        .then(|| (path.clone(), sig.size, sig.modified))
                })
                .collect();
            // 提问编号按文件读取顺序分配。回退清单来自 HashMap，需和 CLI 清单一样按路径固定顺序。
            files.sort_unstable_by(|a, b| a.0.cmp(&b.0));
            files
        };
        Self {
            from_cli: scanner.collected.sources.contains_key(&provider),
            prices: scanner.collected.prices.clone(),
            provider,
            key,
            files,
            detail: Mutex::new(None),
        }
    }

    fn read(&self) -> Detail {
        let mut detail = Scanner::default();
        detail.set_prices(&self.prices);
        let mut inspection = Box::<Inspection>::default();
        for (path, size, modified) in &self.files {
            inspection.reset();
            let before = inspection.contexts.len();
            let mut source = Source {
                inspection: Some(inspection),
                ..Default::default()
            };
            let read = || -> Result<File, ()> {
                if !fs::symlink_metadata(path).is_ok_and(|m| m.is_file()) {
                    return Err(());
                }
                let file = File::open(path).map_err(|_| ())?;
                let meta = file.metadata().map_err(|_| ())?;
                if meta.len() < *size
                    || (meta.len() == *size && meta.modified().ok() != Some(*modified))
                {
                    return Err(());
                }
                Ok(file)
            };
            // 追加中的文件也只看扫描时提交的前缀，避免把后续请求计入旧快照。
            let result = read().and_then(|file| {
                source.read_lines(
                    &self.provider,
                    BufReader::with_capacity(65536, file.take(*size)),
                )
            });
            inspection = source.inspection.take().unwrap();
            if result.is_err() {
                inspection.contexts.truncate(before);
                detail.errors += 1;
                continue;
            }
            detail.errors += source.errors;
            detail
                .files
                .insert((self.provider.clone(), path.clone()), source);
        }
        detail.index_files();
        detail.files.clear();
        inspection.contexts.sort_by_key(|c| c.at);
        Detail {
            scanner: detail,
            contexts: inspection.contexts,
        }
    }

    pub(super) fn page(
        &self,
        filter: &Filter,
        totals: Totals,
        groups: Option<GroupView>,
    ) -> Result<SessionPage, String> {
        let mut guard = self.detail.lock().map_err(|_| "扫描器不可用")?;
        let Detail {
            scanner: detail,
            contexts,
        } = guard.get_or_insert_with(|| self.read());
        let (pages, rows) = record_pages(detail, filter);
        let stats = pages
            .session
            .get_or_init(|| Box::new(PageStats::measure(rows, pages, contexts)));
        let report = &pages.summary;
        let available = report.totals.clone();
        let partial =
            report.issues > 0 || totals.total != available.total || totals.calls != available.calls;
        let page = filter.record_page.unwrap_or_default();
        let mut calendar = Calendar::default();
        let mut request = |i: usize| Request::new(&rows[i], &self.prices, &mut calendar);
        let mut result = SessionPage {
            context: stats.context.clone(),
            breakdown: stats.breakdown(self, &totals, partial),
            first_day: report.daily.keys().next().cloned(),
            last_day: report.daily.keys().next_back().cloned(),
            totals,
            available,
            partial,
            records: vec![],
            exchanges: vec![],
            exchange_count: 0,
        };
        if let Some(view) = groups {
            let index = stats
                .exchanges
                .get_or_init(|| exchanges::Index::new(rows, &pages.indices));
            index.apply(view, &mut result, page, &mut request);
        } else {
            result.records = pages.page(page).map(request).collect();
        }
        Ok(result)
    }
}

const REFRESH: &str = "请在仪表盘刷新本机记录";

#[cfg(test)]
#[path = "session_tests.rs"]
mod tests;

pub(super) fn prepare(
    scanner: &mut Scanner,
    filter: &Filter,
    last_scan: i64,
) -> Result<(Arc<Session>, Totals), String> {
    check_range(&filter.start, &filter.end)?;
    let valid_key = |k: &str| k.len() == 64 && k.bytes().all(|b| b.is_ascii_hexdigit());
    if !matches!(filter.provider.as_str(), "codex" | "claude")
        || !valid_key(&filter.session_key)
        || (!filter.project_key.is_empty() && !valid_key(&filter.project_key))
        || filter.record_page.is_none()
    {
        return Err("无效会话".into());
    }
    if last_scan == 0 || last_scan != scanner.last_scan {
        return Err(REFRESH.into());
    }
    let (pages, _) = record_pages(scanner, filter);
    let totals = pages.summary.totals.clone();
    if totals.calls == 0 {
        return Err(REFRESH.into());
    }
    if let Some(old) = &scanner.session {
        if old.provider == filter.provider && old.key == filter.session_key {
            return Ok((old.clone(), totals));
        }
    }
    let session = Arc::new(Session::select(scanner, filter));
    scanner.session = Some(session.clone());
    Ok((session, totals))
}

#[tauri::command]
pub async fn dashboard_session(
    scanner: State<'_, SharedScanner>,
    store: State<'_, crate::settings::Shared>,
    last_scan: i64,
    filter: Filter,
    groups: Option<GroupView>,
) -> Result<SessionPage, String> {
    let scanner = scanner.inner().clone();
    let store = store.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let query = Filter {
            provider: filter.provider,
            session_key: filter.session_key,
            project_key: filter.project_key,
            start: filter.start,
            end: filter.end,
            model: filter.model,
            minutes: Some(false),
            record_page: filter.record_page,
            ..Default::default()
        };
        let (session, totals) = {
            let mut state = scanner.lock().map_err(|_| "扫描器不可用")?;
            if !roots_current(&state, &store) {
                return Err(REFRESH.into());
            }
            prepare(&mut state, &query, last_scan)?
        };
        // 大文件解析不占用总览的锁。配置变更或新一轮扫描时丢弃迟到的明细。
        let result = session.page(&query, totals, groups)?;
        let state = scanner.lock().map_err(|_| "扫描器不可用")?;
        if !roots_current(&state, &store)
            || !state
                .session
                .as_ref()
                .is_some_and(|s| Arc::ptr_eq(&session, s))
        {
            return Err(REFRESH.into());
        }
        Ok(result)
    })
    .await
    .map_err(|_| "汇总失败")?
}
