use super::*;
use rust_xlsxwriter::{Workbook, XlsxError};
use std::{
    collections::BTreeSet,
    rc::Rc,
    sync::{Arc, Mutex},
};
use tauri::{AppHandle, Emitter, State};
use tauri_plugin_dialog::DialogExt;

pub type SharedScanner = Arc<Mutex<Scanner>>;

#[path = "calendar.rs"]
mod calendar;
use calendar::Calendar;

#[path = "session.rs"]
pub mod session;

#[path = "recent.rs"]
pub mod recent;

#[path = "snapshot.rs"]
pub mod snapshot;

#[cfg(test)]
#[path = "collector_tests.rs"]
mod collector_tests;

#[path = "trend.rs"]
pub mod trend;

#[path = "costs.rs"]
pub mod costs;

#[derive(Clone, Default, Deserialize, PartialEq, Eq)]
#[serde(default)]
pub struct Filter {
    provider: String,
    model: String,
    project: String,
    project_key: String,
    session_key: String,
    start: String,
    end: String,
    interval: u32,
    activity: bool,
    minutes: Option<bool>,
    record_page: Option<usize>,
    group: String,
}

#[derive(Clone, Default, Serialize)]
pub(super) struct Totals {
    #[serde(flatten)]
    pub charge: pricing::Charge,
    pub calls: usize,
    pub input: u64,
    pub output: u64,
    pub read: u64,
    pub write: u64,
    pub total: u64,
    pub timed_output: u64,
    pub duration: i64,
    pub first: i64,
    pub first_count: usize,
    pub usd: Option<f64>,
    pub reasoning: Option<u64>,
}

impl From<&Row> for Totals {
    fn from(r: &Row) -> Self {
        let timed = r.duration.filter(|_| r.output > 0);
        let first = timed.and(r.first);
        Self {
            calls: 1,
            input: r.input,
            read: r.read,
            write: r.write,
            output: r.output,
            total: r.total,
            timed_output: if timed.is_some() { r.output } else { 0 },
            duration: timed.unwrap_or_default(),
            first: first.unwrap_or_default(),
            first_count: usize::from(first.is_some()),
            ..Default::default()
        }
    }
}

impl Totals {
    pub(super) fn priced(row: &Row, prices: &pricing::Prices, day: &str) -> Self {
        let mut totals = Self::from(row);
        totals.charge = pricing::charge(prices, &row.provider, &row.model, day, &totals, None);
        totals.usd = totals.charge.complete();
        totals
    }

    fn merge(&mut self, other: &Self) {
        self.charge.merge(other.charge);
        self.usd = self.charge.complete();
        self.reasoning = if self.calls == 0 {
            other.reasoning
        } else {
            self.reasoning.zip(other.reasoning).map(|(a, b)| a + b)
        };
        self.calls += other.calls;
        self.input += other.input;
        self.output += other.output;
        self.read += other.read;
        self.write += other.write;
        self.total += other.total;
        self.timed_output += other.timed_output;
        self.duration += other.duration;
        self.first += other.first;
        self.first_count += other.first_count;
    }
}

// 同一日期、模型或工具通常有很多条记录。只在首次出现时复制分组键。
fn update_group<T: Default>(map: &mut BTreeMap<String, T>, key: &str, update: impl FnOnce(&mut T)) {
    update(match map.get_mut(key) {
        Some(value) => value,
        None => map.entry(key.to_owned()).or_default(),
    });
}

fn update_cell<T: Default>(
    map: &mut BTreeMap<String, BTreeMap<String, T>>,
    row: &str,
    column: &str,
    update: impl FnOnce(&mut T),
) {
    update_group(map, row, |columns| update_group(columns, column, update));
}

// 分时和速度需要请求级的时间与模型。只传绘图所需的数字，不带项目路径、会话或正文。
#[derive(Clone, Serialize, Deserialize)]
pub(crate) struct ActivityRow {
    pub at: i64,
    pub minute: u32,
    pub model: String,
    pub read: u64,
    pub miss: u64,
    pub output: u64,
    pub duration: Option<i64>,
    pub first: Option<i64>,
    pub cost: Option<f64>,
}

impl ActivityRow {
    fn from_request(row: &Row, minute: u32, cost: Option<f64>) -> Self {
        // 输入已包含读缓存，逐笔限幅，避免异常记录影响同一时段的其他请求。
        let read = row.read.min(row.input);
        Self {
            at: row.at,
            minute,
            model: row.model.clone(),
            read,
            miss: row.input - read,
            output: row.output,
            duration: row.duration,
            first: row.first,
            cost,
        }
    }
}

#[derive(Clone, Default, Serialize)]
pub struct Report {
    #[serde(skip)]
    costs: BTreeMap<(String, String, String), Totals>,
    #[serde(skip)]
    parts: Parts,
    #[serde(skip)]
    day_sources: BTreeMap<String, BTreeMap<String, u64>>,
    #[serde(skip_serializing_if = "BTreeMap::is_empty")]
    collectors: BTreeMap<String, String>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    relations: Vec<Relation>,
    #[serde(skip_serializing_if = "Option::is_none")]
    detail_calls: Option<usize>,
    last_scan: i64,
    files: usize,
    issues: usize,
    models: BTreeSet<String>,
    projects: BTreeSet<String>,
    totals: Totals,
    by_model: BTreeMap<String, Totals>,
    by_project: BTreeMap<String, Totals>,
    daily: BTreeMap<String, Totals>,
    minutes: BTreeMap<u32, Totals>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    activity: Vec<ActivityRow>,
    grouped: BTreeMap<String, BTreeMap<String, Totals>>,
    eligible_input: u64,
    eligible_read: u64,
    records: Vec<Row>,
}

// 按笔（或已校准的 CLI 分组）拆分，避免一笔异常缓存侵占另一笔的普通输入。
#[derive(Clone, Default, Serialize, Deserialize)]
struct Parts {
    input: u64,
    read: u64,
    write: u64,
    output: u64,
    unknown: u64,
}

impl Parts {
    fn add(&mut self, cache_known: bool, t: &Totals) {
        let Totals {
            input,
            read,
            write,
            output,
            total,
            ..
        } = *t;
        if output > total {
            self.unknown += total;
            return;
        }
        self.output += output;
        let available = total - output;
        // CLI 输入已按不含缓存的分量校准。仅旧 ZCode 回退库仍可能无法核实缓存是否重叠。
        if input > available
            || read > input
            || write > input - read
            || (!cache_known && (read > 0 || write > 0))
        {
            self.unknown += available;
            return;
        }
        self.input += input - read - write;
        self.read += read;
        self.write += write;
        self.unknown += available - input;
    }
}

#[derive(Clone, Debug, PartialEq, Serialize)]
struct Relation {
    provider: String,
    project_key: String,
    project: String,
    session_key: String,
    total: u64,
    #[serde(skip_serializing_if = "BTreeMap::is_empty")]
    models: BTreeMap<String, ModelUsage>,
}

#[derive(Clone, Default, Debug, PartialEq, Serialize)]
struct ModelUsage {
    total: u64,
    calls: usize,
    day: String,
    at: Option<i64>,
}

#[derive(Default)]
struct LinkUsage {
    total: u64,
    models: BTreeMap<String, ModelUsage>,
}
type Relations<'a> = BTreeMap<(&'a str, &'a str, &'a str, &'a str), LinkUsage>;

impl LinkUsage {
    // 保留联合维度，模型筛选不能拿整场会话的用量代替。没有会话身份时仍只做流向小计。
    fn add(&mut self, session: &str, model: &str, day: &str, at: i64, calls: usize, total: u64) {
        self.total += total;
        if session.is_empty() {
            return;
        }
        update_group(&mut self.models, model, |item| {
            item.total += total;
            item.calls += calls;
            if day > item.day.as_str() {
                day.clone_into(&mut item.day);
                item.at = None;
            }
            if day == item.day && at > item.at.unwrap_or_default() {
                item.at = Some(at);
            }
        });
    }
}

#[derive(Default)]
pub(super) struct Choices {
    models: BTreeSet<String>,
    projects: BTreeSet<String>,
}

impl Choices {
    fn add(&mut self, model: &str, project: &str) {
        for (set, key) in [(&mut self.models, model), (&mut self.projects, project)] {
            if !key.is_empty() && !set.contains(key) {
                set.insert(key.to_owned());
            }
        }
    }
}

pub(super) struct RecordPages {
    filter: Filter,
    offset: chrono::FixedOffset,
    summary: Report,
    indices: Vec<usize>,
    // 只在查看一场会话时建立，和明细共用筛选、时区、重扫及改价失效条件。
    session: std::sync::OnceLock<Box<session::PageStats>>,
}

impl RecordPages {
    fn page(&self, page: usize) -> impl Iterator<Item = usize> + '_ {
        self.indices
            .iter()
            .rev()
            .skip(page.saturating_mul(50))
            .take(50)
            .copied()
    }
}

impl Filter {
    // 日志按 UTC 毫秒有序。任意本地偏移都小于一天，两侧各留一天再按本地日期精筛，
    // 避免夏令时的重复/缺失午夜。非标准日期沿用原有的字符串比较。
    fn candidates(&self, rows: &[Arc<Row>]) -> std::ops::Range<usize> {
        const DAY: i64 = 86_400_000;
        // 超出四位年份的日期带符号，字典序不再等于时间序，保留原有完整筛选。
        if rows
            .first()
            .is_some_and(|r| r.at < -62_167_219_200_000 + DAY)
            || rows
                .last()
                .is_some_and(|r| r.at >= 253_402_300_800_000 - DAY)
        {
            return 0..rows.len();
        }
        let midnight = |s: &str| {
            let day = s.parse::<chrono::NaiveDate>().ok()?;
            (s.len() == 10 && day.to_string() == s).then(|| {
                day.and_time(chrono::NaiveTime::MIN)
                    .and_utc()
                    .timestamp_millis()
            })
        };
        let start = midnight(&self.start).map_or(0, |t| rows.partition_point(|r| r.at < t - DAY));
        let end = midnight(&self.end)
            .map_or(rows.len(), |t| rows.partition_point(|r| r.at < t + 2 * DAY));
        start.min(end)..end
    }

    // 采集器按 BTreeMap 的日期顺序逐批追加。与逐笔记录共用所有维度，不能只筛日期。
    fn groups<'a>(
        &'a self,
        scanner: &'a Scanner,
    ) -> impl Iterator<Item = (&'a str, &'a tokscale::Group)> {
        let project = self.project.trim().to_lowercase();
        scanner
            .collected
            .sources
            .iter()
            .filter(|(client, _)| self.provider.is_empty() || self.provider == **client)
            .flat_map(move |(client, source)| {
                let groups = &source.groups;
                let start = groups.partition_point(|g| g.day < self.start);
                let end = if self.end.is_empty() {
                    groups.len()
                } else {
                    groups.partition_point(|g| g.day <= self.end)
                };
                groups[start.min(end)..end]
                    .iter()
                    .map(move |g| (client.as_str(), g))
            })
            .filter(move |(_, g)| {
                self.matches(&g.model, &g.project_key, &g.session, &g.project, &project)
            })
    }

    fn matches(
        &self,
        model: &str,
        project_key: &str,
        session: &str,
        label: &str,
        query: &str,
    ) -> bool {
        (self.model.is_empty() || self.model == model)
            && (self.project_key.is_empty() || self.project_key == project_key)
            && (self.session_key.is_empty() || self.session_key == session)
            && (query.is_empty() || label.to_lowercase().contains(query))
    }

    fn matching<'a>(
        &'a self,
        scanner: &'a Scanner,
    ) -> impl Iterator<Item = (usize, &'a Row, DateTime<Local>, Rc<str>)> + 'a {
        let project = self.project.trim().to_lowercase();
        let mut calendar = Calendar::default();
        self.candidates(&scanner.rows).filter_map(move |index| {
            let row = &scanner.rows[index];
            if (!self.provider.is_empty() && row.provider != self.provider)
                || !self.matches(
                    &row.model,
                    &row.project_key,
                    &row.session_key,
                    &row.project,
                    &project,
                )
            {
                return None;
            }
            let (stamp, day) = calendar.at(row.at)?;
            (day.as_ref() >= self.start.as_str()
                && (self.end.is_empty() || day.as_ref() <= self.end.as_str()))
            .then_some((index, row.as_ref(), stamp, day))
        })
    }
}

fn record_pages<'a>(
    scanner: &'a mut Scanner,
    filter: &Filter,
) -> (&'a RecordPages, &'a [Arc<Row>]) {
    // 用量记录按时间倒序。只留最近一次筛选的正序下标，翻页不再重算全部历史。
    let key = Filter {
        record_page: None,
        ..filter.clone()
    };
    let offset = *Local::now().offset();
    if scanner
        .pages
        .as_ref()
        .is_none_or(|pages| pages.filter != key || pages.offset != offset)
    {
        let mut indices = Vec::new();
        // 混合采集由独立明细扫描器负责翻页，主扫描器只缓存汇总，不保存第二份下标。
        let rows = scanner.collected.sources.is_empty().then_some(&mut indices);
        let summary = aggregate(scanner, &key, rows);
        scanner.pages = Some(RecordPages {
            filter: key,
            offset,
            summary,
            indices,
            session: Default::default(),
        });
    }
    (scanner.pages.as_ref().unwrap(), &scanner.rows)
}

fn summarize(scanner: &mut Scanner, filter: &Filter) -> Report {
    // 趋势和记录页的统计口径相同，可共用同一个槽。分时逐笔图、会话关系等大结果不额外留存。
    if filter.record_page.is_none() && (filter.activity || !filter.group.is_empty()) {
        return aggregate(scanner, filter, None);
    }
    let (pages, rows) = record_pages(scanner, filter);
    let mut report = pages.summary.clone();
    if let Some(page) = filter.record_page {
        report.records = pages.page(page).map(|i| rows[i].as_ref().clone()).collect();
    }
    report
}

fn aggregate(scanner: &Scanner, filter: &Filter, mut indices: Option<&mut Vec<usize>>) -> Report {
    use chrono::Timelike;
    let mut report = Report {
        last_scan: scanner.last_scan,
        files: scanner.files.len() + scanner.collected.files,
        issues: scanner.errors,
        collectors: scanner.collected.status(),
        ..Default::default()
    };
    // 下拉列表按平台列出完整历史的选项，不能随日期、选中模型或项目关键字缩小。
    let choices = scanner.choices.get_or_init(|| {
        let mut by_provider = BTreeMap::<&str, Choices>::new();
        for row in &scanner.rows {
            by_provider
                .entry(&row.provider)
                .or_default()
                .add(&row.model, &row.project);
        }
        for (provider, source) in &scanner.collected.sources {
            let options = by_provider.entry(provider).or_default();
            for g in &source.groups {
                options.add(&g.model, &g.project);
            }
        }
        by_provider
            .into_iter()
            .map(|(p, v)| (p.to_owned(), v))
            .collect()
    });
    for (provider, options) in choices {
        if filter.provider.is_empty() || filter.provider == *provider {
            report.models.extend(options.models.iter().cloned());
            report.projects.extend(options.projects.iter().cloned());
        }
    }
    let mut links = Relations::new();
    for (index, row, stamp, day) in filter.matching(scanner) {
        if let Some(ref mut matches) = indices {
            matches.push(index);
        }
        let totals = Totals::priced(row, &scanner.collected.prices, &day);
        report.include(
            filter,
            &mut links,
            &day,
            &totals,
            Contribution::Request(row),
        );
        if filter.group != "cost"
            && filter.minutes != Some(false)
            && !filter.start.is_empty()
            && filter.start == filter.end
        {
            let interval = filter.interval.clamp(1, 60);
            let minute = stamp.hour() * 60 + stamp.minute();
            if filter.activity && filter.provider == "codex" {
                report
                    .activity
                    .push(ActivityRow::from_request(row, minute, None));
            }
            let minute = minute / interval * interval;
            report.minutes.entry(minute).or_default().merge(&totals);
        }
    }
    let mut calendar = Calendar::default();
    let sessions = matches!(filter.group.as_str(), "session" | "dashboard");
    for (client, g) in filter.groups(scanner) {
        let mut totals = g.stats.clone();
        totals.charge = pricing::charge(
            &scanner.collected.prices,
            client,
            &g.model,
            &g.day,
            &totals,
            g.cli_cost,
        );
        report.include(
            filter,
            &mut links,
            &g.day,
            &totals,
            Contribution::Group(
                client,
                g,
                if sessions { calendar.activity_at(g) } else { 0 },
            ),
        );
    }
    report.relations = links
        .into_iter()
        .map(|((p, k, n, s), usage)| Relation {
            provider: p.into(),
            project_key: k.into(),
            project: n.into(),
            session_key: s.into(),
            total: usage.total,
            models: usage.models,
        })
        .collect();
    report
}

// 借用两种来源的维度。逐笔请求与 CLI 分组共用一套汇总，只有真实请求能进入分钟图和明细。
enum Contribution<'a> {
    Request(&'a Row),
    Group(&'a str, &'a tokscale::Group, i64),
}

impl Report {
    fn include<'a>(
        &mut self,
        filter: &Filter,
        links: &mut Relations<'a>,
        day: &str,
        t: &Totals,
        source: Contribution<'a>,
    ) {
        use Contribution::{Group, Request};
        let (provider, model, project, project_key, session) = match source {
            Request(r) => (
                r.provider.as_str(),
                &r.model,
                &r.project,
                &r.project_key,
                &r.session_key,
            ),
            Group(client, g, _) => (client, &g.model, &g.project, &g.project_key, &g.session),
        };
        if filter.group == "cost" {
            self.costs
                .entry((day.into(), provider.into(), model.into()))
                .or_default()
                .merge(t);
            return;
        }
        self.totals.merge(t);
        update_group(&mut self.by_model, model, |sum| sum.merge(t));
        update_group(&mut self.by_project, project, |sum| sum.merge(t));
        update_group(&mut self.daily, day, |sum| sum.merge(t));
        // 旧 ZCode 回退库的输入是否包含缓存无法确认，不纳入命中率。
        let cache_known = !matches!(source, Request(_) if provider == "zcode");
        if cache_known && t.read <= t.input {
            self.eligible_input += t.input;
            self.eligible_read += t.read;
        }
        if filter.group.is_empty() {
            return;
        }
        if matches!(filter.group.as_str(), "dashboard" | "daily_model") {
            update_cell(&mut self.day_sources, day, provider, |sum| *sum += t.total);
        }
        let label;
        let key: &str = match filter.group.as_str() {
            "project" => project,
            "day" => day,
            "session" | "dashboard" => {
                let (at, fallback_tag) = match source {
                    Request(row) => (row.at, Some(row.session_tag)),
                    Group(_, _, at) => (at, None),
                };
                links
                    .entry((provider, project_key, project, session))
                    .or_default()
                    .add(session, model, day, at, t.calls, t.total);
                if filter.group == "dashboard" {
                    self.parts.add(cache_known, t);
                    session
                } else if let Some(tag) = fallback_tag.filter(|_| session.is_empty()) {
                    // 只有旧统计页允许用文件标签分组，不能把它当成可打开的会话。
                    label = format!("{:012x}", tag & 0xffff_ffff_ffff);
                    &label
                } else {
                    session.get(..12).unwrap_or(session)
                }
            }
            _ => model,
        };
        let outer = if filter.group == "daily_model" {
            day
        } else {
            provider
        };
        update_cell(&mut self.grouped, outer, key, |sum| sum.merge(t));
    }
}

// 本机明细给同名目录加短键，原版仪表盘按目录名聚合。仅移除与该目录键匹配的后缀。
fn project_basename<'a>(label: &'a str, key: &str) -> &'a str {
    match label.rsplit_once(" · ") {
        Some((name, suffix)) if key.get(..8) == Some(suffix) => name,
        _ => label,
    }
}

impl Scanner {
    pub(super) fn set_prices(&mut self, prices: &pricing::Prices) {
        if self.collected.prices == *prices {
            return;
        }
        self.collected.prices.clone_from(prices);
        // 价格只影响估算与分页小计，不让价格编辑触发日志重扫。
        self.pages = None;
        // 让锁外仍在解析的旧会话也无法通过交付前的 Arc 身份检查。
        self.session = None;
        if let Some(detail) = &mut self.details {
            detail.set_prices(prices);
        }
    }

    fn label_projects(&mut self) {
        let mut names = BTreeMap::new();
        let mut count = BTreeMap::new();
        for (k, n) in self
            .collected
            .sources
            .values()
            .flat_map(|s| s.groups.iter().map(|g| (&g.project_key, &g.project)))
            .chain(self.rows.iter().map(|r| (&r.project_key, &r.project)))
        {
            if !k.is_empty() && !n.is_empty() && !names.contains_key(k) {
                let base = project_basename(n, k);
                names.insert(k.clone(), base.to_owned());
                *count.entry(base.to_lowercase()).or_insert(0) += 1;
            }
        }
        for (key, name) in &mut names {
            if count[&name.to_lowercase()] > 1 {
                *name = format!("{} · {}", name, &key[..8]);
            }
        }
        for g in self
            .collected
            .sources
            .values_mut()
            .flat_map(|s| &mut s.groups)
        {
            if let Some(label) = names.get(&g.project_key) {
                g.project.clone_from(label);
            }
        }
        self.apply_labels(&names);
        self.collected.labels = names;
    }

    fn apply_labels(&mut self, names: &BTreeMap<String, String>) {
        for r in &mut self.rows {
            if let Some(label) = names.get(&r.project_key).filter(|s| **s != r.project) {
                Arc::make_mut(r).project.clone_from(label);
            }
        }
    }

    fn detail_scanner(&mut self, provider: &str) -> &mut Scanner {
        if self.collected.sources.is_empty() {
            return self;
        }
        let mut roots = self.scanned_roots.clone();
        roots.retain(|k, _| provider.is_empty() || k == provider);
        let detail = self.details.get_or_insert_with(Default::default);
        detail.set_prices(&self.collected.prices);
        if self.details_stale || detail.scanned_roots != roots {
            detail.scan(&roots);
            detail.apply_labels(&self.collected.labels);
            self.details_stale = false;
        }
        detail
    }

    fn query(&mut self, filter: &Filter) -> Report {
        let mut r = summarize(self, filter);
        if self.collected.sources.is_empty() {
            return r;
        }
        if filter.record_page.is_some()
            || filter.activity
            || filter.minutes.unwrap_or_else(|| {
                !filter.start.is_empty() && filter.start == filter.end && filter.group.is_empty()
            })
        {
            let detail = summarize(self.detail_scanner(&filter.provider), filter);
            if filter.record_page.is_some() {
                r.detail_calls = Some(detail.totals.calls);
            }
            if r.totals.total != detail.totals.total || r.totals.calls != detail.totals.calls {
                r.collectors
                    .insert("detail".into(), "可查明细和汇总覆盖不同".into());
            }
            r.issues = r.issues.max(detail.issues);
            r.records = detail.records;
            r.activity = detail.activity;
            r.minutes = detail.minutes;
            r.totals.first = detail.totals.first;
            r.totals.first_count = detail.totals.first_count;
        }
        r
    }
}

fn scan_roots(
    scanner: &mut Scanner,
    mut roots: BTreeMap<String, PathBuf>,
    force: bool,
    requested: std::time::Instant,
    current: &(dyn Fn() -> bool + Sync),
) -> Result<(), String> {
    if !current() {
        return Err("设置已变更，请刷新".into());
    }
    // 入口已展开共享目录并按工具过滤，此处不得再从 Antigravity 补回已关闭的 Gemini。
    roots.retain(|_, v| v.is_absolute());
    let zone = iana_time_zone::get_timezone().unwrap_or_default();
    // 同一批并发请求在锁外记录到达时间。手工刷新仍能重试先前失败的来源。
    let same_scope = scanner.scanned_roots == roots && scanner.collected.zone == zone;
    if same_scope
        && (scanner.collected.finished.is_some_and(|t| t >= requested)
            || (!force
                && (0..30).contains(&(Utc::now().timestamp() - scanner.last_scan))
                && DateTime::from_timestamp(scanner.last_scan, 0).is_some_and(|t| {
                    t.with_timezone(&Local).date_naive() == Local::now().date_naive()
                })))
    {
        return Ok(());
    }
    if scanner.scanned_roots.get("dsh") != roots.get("dsh") {
        scanner.dsh = Default::default();
    }
    let mut snapshot = std::mem::take(&mut scanner.collected);
    let legacy = match snapshot.refresh(
        &roots,
        zone,
        current,
        tokscale::binary().unwrap_or_default(),
    ) {
        Ok(legacy) => legacy,
        Err(e) => {
            *scanner = Scanner::default();
            return Err(e.into());
        }
    };
    scanner.scan(&legacy);
    if !current() {
        *scanner = Scanner::default();
        return Err("设置已变更，请刷新".into());
    }
    scanner.scanned_roots = roots;
    // 同一来源刷新后按需复查文件签名，沿用已解析的请求和追加游标，不复用旧报表。
    if !same_scope || snapshot.sources.is_empty() {
        scanner.details = None;
    }
    scanner.details_stale = scanner.details.is_some();
    scanner.choices.take();
    scanner.collected = snapshot;
    scanner.label_projects();
    scanner.collected.finished = Some(std::time::Instant::now());
    Ok(())
}

fn same_sources(a: &crate::settings::Config, b: &crate::settings::Config) -> bool {
    use crate::providers::billing::overview_accounts;
    a.prefs.roots == b.prefs.roots
        && a.prefs.disabled_clients == b.prefs.disabled_clients
        && overview_accounts(a)
            .map(|x| (&x.id, &x.revision))
            .eq(overview_accounts(b).map(|x| (&x.id, &x.revision)))
}

// 切换目录或采集开关后，明细、导出与历史查询都不能继续使用旧快照。
fn roots_current(state: &Scanner, store: &crate::settings::Store) -> bool {
    store.config.lock().is_ok_and(|cfg| {
        let roots = cfg.prefs.usage_roots();
        (!state.full_scan || state.scanned_roots.len() == roots.len())
            && state
                .scanned_roots
                .iter()
                .all(|(name, dir)| roots.get(name) == Some(dir))
    })
}

#[derive(Serialize)]
pub struct UsageOverview {
    #[serde(skip_serializing_if = "BTreeMap::is_empty")]
    collectors: BTreeMap<String, String>,
    days: BTreeMap<String, BTreeMap<String, u64>>,
    issues: usize,
    at: i64,
    codex_billing: bool,
}

fn overview_range(today: chrono::NaiveDate) -> Filter {
    Filter {
        start: (today - chrono::Duration::days(364)).to_string(),
        end: today.to_string(),
        ..Default::default()
    }
}

pub(super) struct DailyUsage {
    filter: Filter,
    offset: chrono::FixedOffset,
    providers: BTreeMap<String, BTreeMap<String, (u64, u64)>>,
}

// 同一轮扫描只建立一份本机日合计。展示日期和平台在读出时裁剪，账单不写入这里。
fn daily_usage<'a>(scanner: &'a mut Scanner, filter: &Filter) -> &'a DailyUsage {
    let offset = *Local::now().offset();
    if scanner
        .daily
        .as_ref()
        .is_none_or(|d| d.filter != *filter || d.offset != offset)
    {
        let mut providers = BTreeMap::<String, BTreeMap<String, (u64, u64)>>::new();
        let mut add = |client: &str, day: &str, tokens: u64, calls: u64| {
            update_cell(&mut providers, client, day, |total| {
                total.0 += tokens;
                total.1 += calls;
            });
        };
        for (_, row, _, day) in filter.matching(scanner) {
            add(&row.provider, &day, row.total, 1);
        }
        for (client, g) in filter.groups(scanner) {
            add(client, &g.day, g.stats.total, g.stats.calls as u64);
        }
        scanner.daily = Some(DailyUsage {
            filter: filter.clone(),
            offset,
            providers,
        });
    }
    scanner.daily.as_ref().unwrap()
}

fn local_overview(scanner: &mut Scanner, range: &Filter) -> UsageOverview {
    // 账单和账户状态每次重新合并，不能写回本机日志的缓存。
    let scope = Filter {
        start: String::new(),
        end: String::new(),
        ..range.clone()
    };
    let days = daily_usage(scanner, &scope)
        .providers
        .iter()
        .filter_map(|(p, days)| {
            let totals: BTreeMap<_, _> = days
                .range(range.start.clone()..)
                .take_while(|(d, _)| range.end.is_empty() || **d <= range.end)
                .map(|(d, &(n, _))| (d.clone(), n))
                .collect();
            (!totals.is_empty()).then(|| (p.clone(), totals))
        })
        .collect();
    UsageOverview {
        collectors: scanner.collected.status(),
        days,
        issues: scanner.errors,
        at: scanner.last_scan,
        codex_billing: false,
    }
}

#[derive(Default)]
pub(super) struct Harness {
    cache: crate::tasks::dsh::UsageCache,
}

impl Harness {
    fn merge(&mut self, home: &Path, range: &Filter, summary: &mut UsageOverview) {
        // 固定版可能只漏掉同日的一部分 totalTokens-only 事件。用已有按文件缓存核对覆盖，
        // 只在这一路有缺口时替换当日值，不把两套总量相加。
        let (local, issues) = self.cache.usage(home, &range.start, &range.end);
        summary.issues += issues;
        if summary.days.get("dsh") == Some(&local) || local.is_empty() {
            return;
        }
        if summary
            .collectors
            .get("dsh")
            .is_some_and(|s| s == "tokscale")
        {
            summary
                .collectors
                .insert("dsh".into(), "日用量覆盖不同".into());
        }
        summary.days.insert("dsh".into(), local);
    }
}

#[tauri::command]
pub async fn usage_overview(
    app: AppHandle,
    scanner: State<'_, SharedScanner>,
    store: State<'_, crate::settings::Shared>,
    monitor: State<'_, crate::monitor::SharedMonitor>,
    force: Option<bool>,
) -> Result<UsageOverview, String> {
    use crate::providers::billing::add_cached_tokens;
    let scanner = scanner.inner().clone();
    let store = store.inner().clone();
    let monitor = monitor.inner().clone();
    let requested = std::time::Instant::now();
    let lifetime = Arc::new(());
    let active = Arc::downgrade(&lifetime);
    tauri::async_runtime::spawn_blocking(move || {
        let config = store.snapshot();
        let current = || {
            active.strong_count() > 0
                && store.config.lock().is_ok_and(|s| same_sources(&s, &config))
        };
        let (mut summary, range, dsh) = {
            let mut state = scanner.lock().map_err(|_| "扫描器不可用")?;
            let previous = state.collected.finished;
            state.set_prices(&config.model_prices);
            scan_roots(
                &mut state,
                config.prefs.usage_roots(),
                force.unwrap_or_default(),
                requested,
                &current,
            )?;
            state.full_scan = true;
            archive::capture(&mut state, &store, previous);
            let range = overview_range(Local::now().date_naive());
            (local_overview(&mut state, &range), range, state.dsh.clone())
        };
        let (issues, codex_billing) = add_cached_tokens(
            &store.dir,
            &config,
            &range.start,
            &range.end,
            &mut summary.days,
            |account| {
                let current = monitor.status(&account.id)?;
                if current.revision != account.revision {
                    return None;
                }
                let data = current.data?;
                let tokens = *data.metrics.get("today_tokens")?;
                let day = DateTime::from_timestamp(data.at, 0)?
                    .with_timezone(&Local)
                    .date_naive();
                (day.to_string() == range.end
                    && (0.0..(1u64 << 53) as f64).contains(&tokens)
                    && tokens.fract() == 0.)
                    .then_some((data.at, tokens as u64))
            },
        );
        summary.issues += issues;
        summary.codex_billing = codex_billing;
        // 桌面端和 CLI 共用 DSH 目录。保留来源标识，供总览补齐 DeepSeek 缺少日账单的日期。
        if let Some(home) = config.prefs.roots.get("dsh").filter(|p| {
            config.prefs.collects("dsh")
                && current()
                && p.is_absolute()
                && p.join("sessions").is_dir()
        }) {
            dsh.lock()
                .map_err(|_| "扫描器不可用")?
                .merge(home, &range, &mut summary);
        }
        // 扫描期间切换了目录、隐藏了账户或替换了凭据时，不把旧来源汇总送回面板。
        if !current() {
            return Err("设置已变更，请刷新".into());
        }
        let _ = app.emit_to(crate::dashboard::LABEL, "dashboard-usage", ());
        Ok(summary)
    })
    .await
    .map_err(|_| "汇总失败")?
}

// 平台面板只持久化按日合计，本机统计和导出仍以原始日志为准。
pub(crate) fn panel_usage(
    scanner: &mut Scanner,
    mut roots: BTreeMap<String, PathBuf>,
    provider: &str,
    force: bool,
) -> BTreeMap<String, (u64, u64)> {
    // 切换日志目录后必须先重扫，不能将上一目录的内存快照写入新目录的历史。
    if force || scanner.last_scan == 0 || scanner.scanned_roots.get(provider) != roots.get(provider)
    {
        // 平台面板自动刷新时只扫描当前来源，完整扫描由本机统计页触发。
        roots.retain(|key, path| key == provider && path.is_absolute());
        let _ = scan_roots(scanner, roots, true, std::time::Instant::now(), &|| true);
    }
    daily_usage(scanner, &Filter::default())
        .providers
        .get(provider)
        .cloned()
        .unwrap_or_default()
}

#[tauri::command]
pub async fn scan_usage(
    app: AppHandle,
    scanner: State<'_, SharedScanner>,
    store: State<'_, crate::settings::Shared>,
    roots: BTreeMap<String, PathBuf>,
) -> Result<(), String> {
    let scanner = scanner.inner().clone();
    let store = store.inner().clone();
    let requested = std::time::Instant::now();
    let lifetime = Arc::new(());
    let active = Arc::downgrade(&lifetime);
    tauri::async_runtime::spawn_blocking(move || {
        let mut state = scanner.lock().map_err(|_| "扫描器不可用")?;
        let configured = store.snapshot();
        if roots
            .iter()
            .any(|(k, v)| configured.prefs.roots.get(k) != Some(v))
        {
            return Err("设置已变更，请刷新".into());
        }
        let full = roots == configured.prefs.roots;
        let roots = configured.prefs.usage_subset(roots);
        state.set_prices(&configured.model_prices);
        let previous = state.collected.finished;
        scan_roots(&mut state, roots, true, requested, &|| {
            active.strong_count() > 0
                && store
                    .config
                    .lock()
                    .is_ok_and(|s| same_sources(&s, &configured))
        })?;
        state.full_scan = full;
        archive::capture(&mut state, &store, previous);
        if full {
            let _ = app.emit_to(crate::dashboard::LABEL, "dashboard-usage", ());
        }
        Ok::<(), String>(())
    })
    .await
    .map_err(|_| "扫描失败")?
}

#[tauri::command]
pub async fn local_report(
    scanner: State<'_, SharedScanner>,
    store: State<'_, crate::settings::Shared>,
    filter: Filter,
) -> Result<Report, String> {
    let scanner = scanner.inner().clone();
    let store = store.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let mut state = scanner.lock().map_err(|_| "扫描器不可用")?;
        if !roots_current(&state, &store) {
            return Ok(Report::default());
        }
        let report = state.query(&filter);
        if !roots_current(&state, &store) {
            return Err("设置已变更，请刷新".into());
        }
        Ok(report)
    })
    .await
    .map_err(|_| "汇总失败")?
}

#[derive(Serialize)]
struct DashboardDay {
    total: u64,
    calls: usize,
    sources: BTreeMap<String, u64>,
}

#[derive(Serialize)]
pub struct DashboardReport {
    #[serde(skip_serializing_if = "Option::is_none")]
    recent: Option<recent::Selection>,
    prices: pricing::Prices,
    last_scan: i64,
    issues: usize,
    collectors: BTreeMap<String, String>,
    first_day: Option<String>,
    last_day: Option<String>,
    daily: BTreeMap<String, DashboardDay>,
    totals: Totals,
    parts: Parts,
    eligible_input: u64,
    eligible_read: u64,
    tools: BTreeMap<String, Totals>,
    models: BTreeMap<String, Totals>,
    projects: BTreeMap<String, Totals>,
    sessions: BTreeMap<String, BTreeMap<String, Totals>>,
    relations: Vec<Relation>,
}

fn dashboard_data(scanner: &Scanner, start: String, end: String) -> DashboardReport {
    // 复用本机统计同一遍聚合。大窗不能请求原始行、文件路径或账户账单。
    let mut r = aggregate(
        scanner,
        &Filter {
            start,
            end,
            group: "dashboard".into(),
            minutes: Some(false),
            ..Default::default()
        },
        None,
    );
    let tools = r
        .grouped
        .iter()
        .map(|(provider, sessions)| {
            let mut sum = Totals::default();
            for totals in sessions.values() {
                sum.merge(totals);
            }
            (provider.clone(), sum)
        })
        .collect();
    DashboardReport {
        recent: None,
        prices: scanner.collected.prices.clone(),
        last_scan: r.last_scan,
        issues: r.issues,
        collectors: r.collectors,
        first_day: r.daily.keys().next().cloned(),
        last_day: r.daily.keys().next_back().cloned(),
        daily: r
            .daily
            .into_iter()
            .map(|(day, totals)| {
                let sources = r.day_sources.remove(&day).unwrap_or_default();
                (
                    day,
                    DashboardDay {
                        total: totals.total,
                        calls: totals.calls,
                        sources,
                    },
                )
            })
            .collect(),
        totals: r.totals,
        parts: r.parts,
        eligible_input: r.eligible_input,
        eligible_read: r.eligible_read,
        tools,
        models: r.by_model,
        projects: r.by_project,
        sessions: r.grouped,
        relations: r.relations,
    }
}

fn check_range(start: &str, end: &str) -> Result<(), String> {
    let valid = |s: &str| s.len() == 10 && s.parse::<chrono::NaiveDate>().is_ok();
    if !valid(end) || (!start.is_empty() && (!valid(start) || start > end)) {
        return Err("无效日期范围".into());
    }
    Ok(())
}

// 大窗与本机明细共享扫描、目录校验和归档。只有主动刷新或来源变化才强制重读。
async fn with_dashboard<T: Send + 'static>(
    scanner: SharedScanner,
    store: crate::settings::Shared,
    force: bool,
    take_recent: bool,
    build: impl FnOnce(&Scanner, Option<recent::Selection>) -> T + Send + 'static,
) -> Result<T, String> {
    let requested = std::time::Instant::now();
    tauri::async_runtime::spawn_blocking(move || {
        let mut state = scanner.lock().map_err(|_| "扫描器不可用")?;
        let config = store.snapshot();
        state.set_prices(&config.model_prices);
        // 大窗关闭期间监听已停止。复用 scan_roots 的 30 秒合并、跨日及目录检查。
        let previous = state.collected.finished;
        scan_roots(
            &mut state,
            config.prefs.usage_roots(),
            force,
            requested,
            &|| store.config.lock().is_ok_and(|s| same_sources(&s, &config)),
        )?;
        state.full_scan = true;
        archive::capture(&mut state, &store, previous);
        // 主面板与大窗共享同一份用量，但只有大窗可以消费细环交接的会话。
        let recent = if take_recent {
            state
                .pending_session
                .take()
                .filter(|s| recent::enabled(&config, &s.provider))
        } else {
            None
        };
        let result = build(&state, recent);
        if !store.config.lock().is_ok_and(|s| same_sources(&s, &config)) {
            return Err("设置已变更，请刷新".into());
        }
        Ok(result)
    })
    .await
    .map_err(|_| "汇总失败")?
}

#[tauri::command]
pub async fn dashboard_report(
    scanner: State<'_, SharedScanner>,
    store: State<'_, crate::settings::Shared>,
    start: String,
    end: String,
) -> Result<DashboardReport, String> {
    check_range(&start, &end)?;
    with_dashboard(
        scanner.inner().clone(),
        store.inner().clone(),
        false,
        true,
        move |state, recent| DashboardReport {
            recent,
            ..dashboard_data(state, start, end)
        },
    )
    .await
}

pub(super) fn workbook(scanner: &Scanner, filter: &Filter, path: &Path) -> Result<(), XlsxError> {
    write_workbook(scanner, filter, path, None).map(|_| ())
}

fn write_workbook(
    scanner: &Scanner,
    filter: &Filter,
    path: &Path,
    trend: Option<&Report>,
) -> Result<bool, XlsxError> {
    let mut book = Workbook::new();
    // 写明细时同时汇总模型，不为导出重复筛选或构造其他图表。
    book.add_worksheet().set_name("Summary")?;
    let mut by_model = BTreeMap::<&str, Totals>::new();
    let sheet = book.add_worksheet().set_name("Usage")?;
    sheet.write_row(
        0,
        0,
        [
            "Time",
            "Provider",
            "Project",
            "Model",
            "Input",
            "Output",
            "Cache read",
            "Cache write",
            "Total",
            "Duration (ms)",
            "First token (ms)",
        ],
    )?;
    let mut index = 0;
    for (_, row, at, day) in filter.matching(scanner) {
        let totals = Totals::priced(row, &scanner.collected.prices, &day);
        by_model.entry(&row.model).or_default().merge(&totals);
        index += 1;
        // 字符串按文本单元格写入，项目名不能变成 Excel 公式。
        sheet
            .write_string(index, 0, at.to_rfc3339())?
            .write_string(index, 1, &row.provider)?
            .write_string(index, 2, &row.project)?
            .write_string(index, 3, &row.model)?;
        sheet.write_row(
            index,
            4,
            [
                row.input as f64,
                row.output as f64,
                row.read as f64,
                row.write as f64,
                row.total as f64,
            ],
        )?;
        if let Some(v) = row.duration {
            sheet.write_number(index, 9, v as f64)?;
        }
        if let Some(v) = row.first {
            sheet.write_number(index, 10, v as f64)?;
        }
    }
    sheet.set_freeze_panes(1, 0)?.autofit();
    // 汇总覆盖可能大于可查明细。趋势表沿用图表快照，Usage 只保留真实请求。
    let mut partial = false;
    if let Some(report) = trend {
        partial = by_model.len() != report.by_model.len()
            || by_model.iter().any(|(name, t)| {
                report
                    .by_model
                    .get(*name)
                    .is_none_or(|v| (v.calls, v.total) != (t.calls, t.total))
            });
        by_model = report
            .by_model
            .iter()
            .map(|(name, value)| (name.as_str(), value.clone()))
            .collect();
        let daily = book.add_worksheet().set_name("Daily")?;
        daily.write_row(0, 0, ["Date", "Requests", "Total"])?;
        for (i, (day, v)) in report.daily.iter().enumerate() {
            let row = i as u32 + 1;
            daily
                .write_string(row, 0, day)?
                .write_number(row, 1, v.calls as f64)?
                .write_number(row, 2, v.total as f64)?;
        }
        if partial {
            daily.write_string(0, 4, "Usage detail coverage differs from the summary")?;
        }
        daily.set_freeze_panes(1, 0)?.autofit();
    }
    let sheet = book.worksheet_from_index(0)?;
    sheet.write_row(
        0,
        0,
        [
            "Model",
            "Requests",
            "Input",
            "Output",
            "Cache read",
            "Cache write",
            "Total",
        ],
    )?;
    if trend.is_none() {
        sheet.write_string(0, 7, "Estimated USD")?;
    }
    for (i, (&name, row)) in by_model.iter().enumerate() {
        let index = i as u32 + 1;
        sheet.write_string(index, 0, name)?;
        sheet.write_row(
            index,
            1,
            [
                row.calls as f64,
                row.input as f64,
                row.output as f64,
                row.read as f64,
                row.write as f64,
                row.total as f64,
            ],
        )?;
        if let Some(usd) = row.usd.filter(|_| trend.is_none()) {
            sheet.write_number(index, 7, usd)?;
        }
    }
    sheet
        .write_string(by_model.len() as u32 + 2, 0, "Incomplete records")?
        .write_number(by_model.len() as u32 + 2, 1, scanner.errors as f64)?;
    sheet.set_freeze_panes(1, 0)?.autofit();
    book.save(path)?;
    Ok(partial)
}

fn excel_target(app: &AppHandle) -> Result<Option<PathBuf>, String> {
    let Some(file) = app
        .dialog()
        .file()
        .add_filter("Excel", &["xlsx"])
        .set_file_name("TokenMeter.xlsx")
        .blocking_save_file()
    else {
        return Ok(None);
    };
    let target = file.into_path().map_err(|_| "请选择本机路径")?;
    if target
        .extension()
        .is_none_or(|e| !e.eq_ignore_ascii_case("xlsx"))
    {
        return Err("请保存为 .xlsx".into());
    }
    Ok(Some(target))
}

#[tauri::command]
pub async fn export_usage(
    app: AppHandle,
    scanner: State<'_, SharedScanner>,
    store: State<'_, crate::settings::Shared>,
    filter: Filter,
) -> Result<bool, String> {
    let scanner = scanner.inner().clone();
    let store = store.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let Some(target) = excel_target(&app)? else {
            return Ok(false);
        };
        let mut state = scanner.lock().map_err(|_| "扫描器不可用")?;
        if !roots_current(&state, &store) {
            return Err("设置已变更，请刷新".into());
        }
        workbook(state.detail_scanner(&filter.provider), &filter, &target)
            .map_err(|_| "导出失败，请检查文件是否被占用")?;
        Ok(true)
    })
    .await
    .map_err(|_| "导出失败")?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn token_parts_conserve_totals_even_when_the_input_is_inconsistent() {
        for known in [false, true] {
            for code in 0..6u64.pow(5) {
                let digit = |n| code / 6u64.pow(n) % 6;
                let t = Totals {
                    input: digit(0),
                    read: digit(1),
                    write: digit(2),
                    output: digit(3),
                    total: digit(4),
                    ..Default::default()
                };
                let mut parts = Parts::default();
                parts.add(known, &t);
                let Parts {
                    input,
                    read,
                    write,
                    output,
                    unknown,
                } = parts;
                assert_eq!(input + read + write + output + unknown, t.total);
                let valid = t.read + t.write <= t.input
                    && t.input + t.output <= t.total
                    && (known || t.read + t.write == 0);
                assert_eq!(read + write, if valid { t.read + t.write } else { 0 });
                assert_eq!(output, if t.output <= t.total { t.output } else { 0 });
                assert_eq!(input, if valid { t.input - t.read - t.write } else { 0 });
            }
        }
    }

    #[test]
    fn fallback_model_paths_never_reach_report_fields() {
        let mut scan = Scanner::default();
        let mut source = Source::default();
        for (n, model) in [
            "C:/private/model",
            "prefix C:/private/model",
            r"\\server\private\model",
            "/private/model",
            "vendor/model",
        ]
        .iter()
        .enumerate()
        {
            source.record("claude",&serde_json::json!({
                "type":"assistant", "timestamp":"2026-08-18T12:00:00Z", "sessionId":"fixture",
                "message":{"id":n.to_string(),"model":model,"usage":{"input_tokens":1}}
            })).unwrap();
        }
        scan.files.insert(("claude".into(), "test".into()), source);
        scan.index_files();
        for group in [
            "",
            "project",
            "session",
            "model",
            "daily_model",
            "dashboard",
        ] {
            let report = scan.query(&Filter {
                group: group.into(),
                record_page: Some(0),
                ..Default::default()
            });
            assert_eq!(report.totals.total, 5);
            let data = serde_json::to_string(&report).unwrap();
            assert!(data.contains("vendor/model"));
            assert!(!data.contains("private"), "{group}");
        }
        let tmp = tempfile::tempdir().unwrap();
        let target = tmp.path().join("models.xlsx");
        workbook(&scan, &Filter::default(), &target).unwrap();
        let mut book = zip::ZipArchive::new(File::open(target).unwrap()).unwrap();
        let mut strings = String::new();
        book.by_name("xl/sharedStrings.xml")
            .unwrap()
            .read_to_string(&mut strings)
            .unwrap();
        assert!(strings.contains("vendor/model"));
        assert!(!strings.contains("private"));
    }

    #[test]
    fn full_snapshots_expire_on_reenable_and_explicit_subsets_stay_scoped() {
        let dir = tempfile::tempdir().unwrap();
        let mut initial = crate::settings::Config::default();
        initial.prefs.roots = BTreeMap::from([
            ("antigravity".into(), dir.path().join("google")),
            ("codex".into(), dir.path().join("local")),
        ]);
        let store = crate::settings::Store {
            dir: dir.path().to_owned(),
            config: Mutex::new(initial.clone()),
        };
        let mut state = Scanner {
            scanned_roots: initial.prefs.usage_roots(),
            full_scan: true,
            ..Default::default()
        };
        assert!(roots_current(&state, &store));
        store
            .config
            .lock()
            .unwrap()
            .prefs
            .disabled_clients
            .push("gemini".into());
        let changed = store.snapshot();
        assert!(!same_sources(&initial, &changed));
        assert!(!roots_current(&state, &store));
        state.scanned_roots = changed.prefs.usage_roots();
        assert!(roots_current(&state, &store));
        store.config.lock().unwrap().prefs.disabled_clients.clear();
        assert!(!roots_current(&state, &store));
        state.full_scan = false;
        assert!(roots_current(&state, &store));
        store
            .config
            .lock()
            .unwrap()
            .prefs
            .roots
            .insert("codex".into(), dir.path().join("other"));
        assert!(!roots_current(&state, &store));
    }

    #[test]
    fn shared_google_root_filters_each_reader_before_scanning() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path();
        let gemini = root.join("tmp/demo/chats");
        let ag = root.join("antigravity/conversations");
        fs::create_dir_all(&gemini).unwrap();
        fs::create_dir_all(&ag).unwrap();
        // 未提交的尾行和旧版数据库走回退读取器，也不能绕过采集开关。
        fs::write(
            gemini.join("session-example.jsonl"),
            "{\"type\":\"gemini\",\"timestamp\":\"2026-11-02T12:31:02Z\",\"id\":\"sample\",\"tokens\":{\"input\":100,\"cached\":30,\"output\":15,\"thoughts\":5}}\n{",
        ).unwrap();
        rusqlite::Connection::open(ag.join("example.db")).unwrap().execute_batch(
            "CREATE TABLE steps(idx,metadata); INSERT INTO steps VALUES(1,x'0A020864');
            CREATE TABLE gen_metadata(idx,data); INSERT INTO gen_metadata VALUES(1,x'0A0A2208100A1804200528021001');"
        ).unwrap();
        let mut prefs = crate::settings::Prefs {
            roots: BTreeMap::from([("antigravity".into(), root.to_owned())]),
            ..Default::default()
        };
        let mut state = Scanner::default();
        for (off, total) in [
            (vec!["gemini"], 21),
            (vec!["antigravity"], 120),
            (vec!["gemini", "antigravity"], 0),
            (vec![], 141),
        ] {
            prefs.disabled_clients = off.iter().map(|s| s.to_string()).collect();
            scan_roots(
                &mut state,
                prefs.usage_roots(),
                false,
                std::time::Instant::now(),
                &|| true,
            )
            .unwrap();
            let report = state.query(&Filter::default());
            assert_eq!(report.totals.total, total);
            assert_eq!(state.scanned_roots.len(), 2 - off.len());
            for id in off {
                assert!(!state.scanned_roots.contains_key(id));
                assert!(!report.collectors.contains_key(id));
                assert!(state.files.keys().all(|(provider, _)| provider != id));
            }
        }
    }

    #[test]
    fn dashboard_days_keep_explicit_zero_and_skip_absent_dates() {
        let mut state = Scanner::default();
        for (date, provider, total) in [
            ("2024-02-27", "codex", 900),
            ("2024-02-28", "codex", 0),
            ("2024-02-29", "codex", 80),
            ("2024-02-29", "claude", 20),
            ("2024-03-02", "claude", 100),
        ] {
            let at = date
                .parse::<chrono::NaiveDate>()
                .unwrap()
                .and_hms_opt(12, 0, 0)
                .unwrap()
                .and_local_timezone(Local)
                .unwrap()
                .timestamp_millis();
            state.rows.push(Arc::new(Row {
                at,
                provider: provider.into(),
                total,
                ..Default::default()
            }));
        }
        let r = dashboard_data(&state, "2024-02-28".into(), "2024-03-02".into());
        assert_eq!(r.daily.len(), 3);
        assert_eq!(r.daily["2024-02-28"].sources["codex"], 0);
        assert_eq!(r.daily["2024-02-29"].sources.len(), 2);
        assert_eq!(r.daily["2024-02-29"].total, 100);
        assert!(!r.daily.contains_key("2024-03-01"));
        assert_eq!(r.totals.total, 200);
    }

    #[test]
    fn dashboard_respects_dates_unknown_input_and_snapshot() {
        let mut state = Scanner::default();
        for (day, provider, input, read, write, output, total) in [
            ("2026-12-01", "codex", 190, 0, 0, 10, 200),
            ("2026-12-02", "codex", 1000, 800, 0, 200, 1200),
            ("2026-12-03", "claude", 450, 300, 50, 50, 500),
            ("2026-12-04", "zcode", 90, 45, 5, 10, 100),
            ("2026-12-05", "gemini", 20, 0, 0, 5, 40),
        ] {
            let at = day
                .parse::<chrono::NaiveDate>()
                .unwrap()
                .and_hms_opt(12, 0, 0)
                .unwrap()
                .and_local_timezone(Local)
                .unwrap()
                .timestamp_millis();
            state.rows.push(Arc::new(Row {
                at,
                provider: provider.into(),
                input,
                read,
                write,
                output,
                total,
                ..Default::default()
            }));
        }
        let filter = Filter {
            start: "2026-12-02".into(),
            end: "2026-12-08".into(),
            ..Default::default()
        };
        let original = state.query(&filter);
        let r = dashboard_data(&state, filter.start, filter.end);
        let p = &r.parts;
        assert_eq!(r.totals.total, original.totals.total);
        assert_eq!(
            (p.input, p.read, p.write, p.output, p.unknown),
            (320, 1100, 50, 265, 105)
        );
        assert_eq!(
            p.input + p.read + p.write + p.output + p.unknown,
            r.totals.total
        );
        assert_eq!(
            r.tools.values().map(|v| v.total).sum::<u64>(),
            r.totals.total
        );
        assert_eq!((r.eligible_input, r.eligible_read), (1470, 1100));
        assert_eq!(r.relations.len(), 4);
        assert!(r
            .relations
            .iter()
            .all(|l| l.project_key.is_empty() && l.session_key.is_empty()));
        assert_eq!(
            r.relations.iter().map(|l| l.total).sum::<u64>(),
            r.totals.total
        );
        assert_eq!(r.last_day.as_deref(), Some("2026-12-05"));
        assert_eq!(r.daily.len(), 4);
        assert_eq!(r.daily["2026-12-02"].sources["codex"], 1200);
        assert_eq!(
            r.daily.values().map(|d| d.total).sum::<u64>(),
            r.totals.total
        );
        assert_eq!(
            r.daily.values().map(|d| d.calls).sum::<usize>(),
            r.totals.calls
        );
        assert!(r.totals.usd.is_none());
        assert!(state.details.is_none());
        let empty = dashboard_data(&state, "2026-12-20".into(), "2026-12-21".into());
        assert!(empty.first_day.is_none() && empty.totals.calls == 0);
        assert!(empty.relations.is_empty());
        assert!(empty.daily.is_empty());
    }

    #[test]
    fn overview_uses_365_local_dates_and_only_exposes_provider_totals() {
        let range = overview_range("2024-12-31".parse().unwrap());
        assert_eq!(range.start, "2024-01-02");
        let mut scan = Scanner {
            errors: 2,
            last_scan: 1234,
            ..Default::default()
        };
        for (day, provider, total) in [
            ("2024-01-01", "codex", 700),
            ("2024-01-02", "codex", 5),
            ("2024-02-29", "gemini", 13),
            ("2024-12-31", "codex", 7),
            ("2024-12-31", "codex", 19),
            ("2024-12-31", "claude", 1),
            ("2025-01-01", "codex", 900),
        ] {
            let at = day
                .parse::<chrono::NaiveDate>()
                .unwrap()
                .and_hms_opt(12, 0, 0)
                .unwrap()
                .and_local_timezone(Local)
                .earliest()
                .unwrap()
                .timestamp_millis();
            scan.rows.push(Arc::new(Row {
                at,
                provider: provider.into(),
                total,
                model: "private model".into(),
                project: "private project".into(),
                ..Default::default()
            }));
        }
        let mut overview = local_overview(&mut scan, &range);
        // 超出总览的日期仍属于平台完整历史。改日期或切平台不重建整份汇总。
        let cached_day = scan.daily.as_ref().unwrap().providers["codex"]
            .first_key_value()
            .unwrap()
            .0
            .as_ptr();
        for (provider, expected) in [
            ("codex", 1631),
            ("gemini", 13),
            ("claude", 1),
            ("missing", 0),
        ] {
            let panel = panel_usage(&mut scan, BTreeMap::new(), provider, false);
            assert_eq!(panel.values().map(|(n, _)| n).sum::<u64>(), expected);
            assert_eq!(
                scan.daily.as_ref().unwrap().providers["codex"]
                    .first_key_value()
                    .unwrap()
                    .0
                    .as_ptr(),
                cached_day
            );
        }
        assert_eq!(
            serde_json::to_value(&overview).unwrap(),
            serde_json::json!({
                "issues":2,"at":1234,"codex_billing":false,"days":{
                    "codex":{"2024-01-02":5,"2024-12-31":26},
                    "gemini":{"2024-02-29":13},
                    "claude":{"2024-12-31":1}
                }
            })
        );
        // 模拟账户账单覆盖本机统计，下一次请求仍应从原始本机合计出发。
        overview.days.remove("codex");
        assert_eq!(
            local_overview(&mut scan, &range).days["codex"]["2024-12-31"],
            26
        );
        let tomorrow = overview_range("2025-01-01".parse().unwrap());
        let next = local_overview(&mut scan, &tomorrow);
        assert!(!next.days["codex"].contains_key("2024-01-02"));
        assert_eq!(next.days["codex"]["2025-01-01"], 900);
    }

    #[test]
    #[ignore = "比较同一批 365 天合成记录的报表延迟，不计日志解析和 IPC"]
    fn report_performance() {
        use std::{hint::black_box, time::Instant};
        let mut scan = Scanner::default();
        let base = DateTime::parse_from_rfc3339("2025-01-01T00:00:00Z")
            .unwrap()
            .timestamp_millis();
        for i in 0..365 * 400 {
            scan.rows.push(Arc::new(Row {
                at: base + i * 216000,
                provider: "codex".into(),
                model: format!("model-{}", i % 4),
                project: format!("project-{}", i % 17),
                input: 80,
                read: 25,
                output: 20,
                total: 100,
                ..Default::default()
            }));
        }
        scan.last_scan = 1;
        let range = overview_range("2025-12-31".parse().unwrap());
        for (name, start, end) in [
            ("overview", "", ""),
            ("panel", "", ""),
            ("day", "2025-07-15", "2025-07-15"),
            ("week", "2025-07-09", "2025-07-15"),
            ("all", "", ""),
            ("pages", "", ""),
        ] {
            let mut f = Filter {
                provider: "codex".into(),
                start: start.into(),
                end: end.into(),
                interval: 5,
                activity: name == "day",
                ..Default::default()
            };
            let mut times = Vec::new();
            for i in 0..10 {
                if name == "pages" {
                    f.record_page = Some(i * 300);
                }
                let begin = Instant::now();
                if name == "overview" {
                    let r = black_box(local_overview(&mut scan, &range));
                    times.push(begin.elapsed().as_micros());
                    assert_eq!(r.days["codex"].len(), 365);
                    assert_eq!(r.days["codex"]["2025-07-15"], 40000);
                    continue;
                }
                if name == "panel" {
                    let r = black_box(panel_usage(&mut scan, BTreeMap::new(), "codex", false));
                    times.push(begin.elapsed().as_micros());
                    assert_eq!(r.values().map(|v| v.0).sum::<u64>(), 14_600_000);
                    assert_eq!(r.values().map(|v| v.1).sum::<u64>(), 146_000);
                    continue;
                }
                let r = black_box(summarize(&mut scan, black_box(&f)));
                times.push(begin.elapsed().as_micros());
                assert_eq!(r.totals.total, r.totals.calls as u64 * 100);
                assert_eq!((r.models.len(), r.projects.len()), (4, 17));
                assert!(r.totals.calls > 0);
                if name == "day" {
                    assert_eq!(r.activity.len(), r.totals.calls);
                }
                if let Some(page) = f.record_page {
                    assert_eq!(r.records.len(), 50);
                    assert_eq!(
                        r.records[0].at,
                        scan.rows[scan.rows.len() - 1 - page * 50].at
                    );
                }
            }
            let first = times.remove(0);
            times.sort();
            println!(
                "{name}: first {first} us, median {} us ({times:?})",
                times[4]
            );
        }
    }
    #[test]
    fn date_index_matches_full_scan() {
        // 模型/项目列表覆盖全时段；筛选、分页和导出必须使用同一条记录集合。
        let mut scan = Scanner::default();
        let base = 1709164800000_i64; // UTC 2024-02-29
        for i in -120..=120 {
            for offset in [-1, 0, 1] {
                scan.rows.push(Arc::new(Row {
                    at: base + i * 3600000 + offset,
                    provider: if i % 4 == 0 { "claude" } else { "codex" }.into(),
                    model: if i == -119 { "early" } else { "m" }.into(),
                    project: if offset == 1 { "Alpha" } else { "beta" }.into(),
                    total: i.unsigned_abs() + 1,
                    ..Default::default()
                }));
            }
        }
        for (lo, hi) in [
            ("", ""),
            ("", "2024-02-29"),
            ("2024-02-29", ""),
            ("2024-02-29", "2024-02-29"),
            ("2024-02-28", "2024-03-02"),
            ("2024-03-02", "2024-02-28"),
            ("2024-02-30", "2024-03-01"),
            ("2024-2-28", ""),
        ] {
            for (provider, model, project) in [
                ("", "", ""),
                ("codex", "", ""),
                ("claude", "m", " ALp "),
                ("codex", "m", "beta"),
                ("missing", "", ""),
            ] {
                let mut f = Filter {
                    provider: provider.into(),
                    model: model.into(),
                    project: project.into(),
                    start: lo.into(),
                    end: hi.into(),
                    ..Default::default()
                };
                let expected: Vec<_> = scan
                    .rows
                    .iter()
                    .filter(|r| {
                        let local = DateTime::from_timestamp_millis(r.at)
                            .unwrap()
                            .with_timezone(&Local)
                            .date_naive()
                            .to_string();
                        (provider.is_empty() || provider == r.provider)
                            && (model.is_empty() || model == r.model)
                            && r.project
                                .to_lowercase()
                                .contains(&project.trim().to_lowercase())
                            && local.as_str() >= lo
                            && (hi.is_empty() || local.as_str() <= hi)
                    })
                    .cloned()
                    .collect();
                let mut daily = BTreeMap::<String, BTreeMap<String, (u64, u64)>>::new();
                for row in &expected {
                    let day = DateTime::from_timestamp_millis(row.at)
                        .unwrap()
                        .with_timezone(&Local)
                        .date_naive()
                        .to_string();
                    let days = daily.entry(row.provider.clone()).or_default();
                    let point = days.entry(day).or_default();
                    point.0 += row.total;
                    point.1 += 1;
                }
                for _ in 0..2 {
                    assert_eq!(daily_usage(&mut scan, &f).providers, daily);
                }
                for page in [0, 1, 2, 14, usize::MAX, 0] {
                    f.record_page = Some(page);
                    let r = summarize(&mut scan, &f);
                    assert_eq!(
                        r.models.contains("early"),
                        provider.is_empty() || provider == "codex"
                    );
                    assert_eq!(r.totals.calls, expected.len());
                    assert_eq!(
                        r.totals.total,
                        expected.iter().map(|row| row.total).sum::<u64>()
                    );
                    assert!(r.records.iter().map(|row| row.at).eq(expected
                        .iter()
                        .rev()
                        .skip(page.saturating_mul(50))
                        .take(50)
                        .map(|row| row.at)));
                }
            }
        }
    }
    #[test]
    fn panel_totals_follow_the_selected_log_root() {
        let dir = tempfile::tempdir().unwrap();
        let roots = BTreeMap::from([
            ("codex".into(), dir.path().into()),
            ("antigravity".into(), dir.path().join("hidden")),
        ]);
        let folder = dir.path().join("sessions");
        fs::create_dir(&folder).unwrap();
        fs::write(
            folder.join("a.jsonl"),
            format!("{}\n", super::super::tests::codex(1, 100)),
        )
        .unwrap();
        let mut scanner = Scanner::default();
        let days = panel_usage(&mut scanner, roots.clone(), "codex", false);
        assert_eq!(days.values().next().unwrap().1, 1);
        assert_eq!(scanner.scanned_roots.len(), 1);
        assert!(scanner.scanned_roots.contains_key("codex"));
        let cached = scanner.daily.as_mut().unwrap();
        cached.offset = chrono::FixedOffset::east_opt(1).unwrap();
        cached.providers.clear();
        assert_eq!(
            panel_usage(&mut scanner, roots.clone(), "codex", false),
            days
        );
        fs::write(
            folder.join("b.jsonl"),
            format!("{}\n", super::super::tests::codex(2, 80)),
        )
        .unwrap();
        assert_eq!(
            panel_usage(&mut scanner, roots.clone(), "codex", false),
            days
        );
        let refreshed = panel_usage(&mut scanner, roots, "codex", true);
        assert_eq!(refreshed.values().next(), Some(&(180, 2)));
        let other = tempfile::tempdir().unwrap();
        let roots = BTreeMap::from([("codex".into(), other.path().into())]);
        assert!(panel_usage(&mut scanner, roots, "codex", false).is_empty());
    }

    #[test]
    fn scan_changes_invalidate_options_and_pages() {
        let dir = tempfile::tempdir().unwrap();
        let roots = BTreeMap::from([("codex".into(), dir.path().into())]);
        let folder = dir.path().join("sessions");
        fs::create_dir(&folder).unwrap();
        let mut scan = Scanner::default();
        let filter = Filter {
            record_page: Some(0),
            ..Default::default()
        };
        for i in 0..4 {
            let path = folder.join(format!("{i}.jsonl"));
            let model =
                serde_json::json!({"type":"turn_context","payload":{"model":i.to_string()}});
            let usage = super::super::tests::codex(i, 100);
            fs::write(&path, format!("{model}\n{usage}\n")).unwrap();
            scan.scan(&roots);
            let report = summarize(&mut scan, &filter);
            assert_eq!(report.models.len(), 1);
            assert_eq!(report.records[0].model, i.to_string());
            // 模拟翻页间本机偏移变化，避免修改系统时区或依赖特定时区。
            let cached = scan.pages.as_mut().unwrap();
            cached.offset = chrono::FixedOffset::east_opt(1).unwrap();
            cached.indices.clear();
            assert_eq!(summarize(&mut scan, &filter).records.len(), 1);
            fs::remove_file(path).unwrap();
            scan.scan(&roots);
            let empty = summarize(&mut scan, &filter);
            assert!(empty.models.is_empty() && empty.records.is_empty());
        }
    }
    #[test]
    fn export_includes_all_matching_pages_and_only_known_costs() {
        let dir = tempfile::tempdir().unwrap();
        let mut scan = Scanner::default();
        for i in 0..53 {
            scan.rows.push(Arc::new(Row {
                at: 1700000000000 + i,
                provider: "gemini".into(),
                project: if i == 0 { "skip" } else { "=project" }.into(),
                model: if i == 1 {
                    "gemini-2.5-flash"
                } else {
                    "unknown"
                }
                .into(),
                input: 1_000_000,
                total: 1_000_000,
                ..Default::default()
            }));
        }
        let filter = Filter {
            project: "PROJECT".into(),
            record_page: Some(1),
            ..Default::default()
        };
        let report = summarize(&mut scan, &filter);
        assert_eq!(report.records.len(), 2);
        assert_eq!(report.totals.calls, 52);
        assert!(report.totals.usd.is_none());
        let target = dir.path().join("report.xlsx");
        workbook(&scan, &filter, &target).unwrap();
        let mut book = zip::ZipArchive::new(File::open(target).unwrap()).unwrap();
        let mut sheet = |name| {
            let mut xml = String::new();
            book.by_name(name)
                .unwrap()
                .read_to_string(&mut xml)
                .unwrap();
            xml
        };
        let summary = sheet("xl/worksheets/sheet1.xml");
        let usage = sheet("xl/worksheets/sheet2.xml");
        assert!(summary.contains(r#"r="H2"><v>0.3</v>"#));
        assert!(summary.contains(r#"r="B3"><v>51</v>"#));
        assert!(!summary.contains(r#"r="H3""#));
        assert_eq!(usage.matches("<row ").count(), report.totals.calls + 1);
        assert!(!usage.contains("<f>"));
        assert!(!sheet("xl/sharedStrings.xml").contains("skip"));
    }
    #[test]
    fn grouping_by_session_or_calendar_day_keeps_totals() {
        let mut scan = Scanner::default();
        for (id, n) in [("one", 10), ("two", 20), ("one", 30)] {
            scan.rows.push(Arc::new(Row {
                provider: "codex".into(),
                session_tag: session_tag(id),
                model: "a".into(),
                total: n,
                at: 1700000000000,
                ..Default::default()
            }));
        }
        let mut f = Filter {
            group: "session".into(),
            ..Default::default()
        };
        let s = summarize(&mut scan, &f);
        assert_eq!(s.grouped["codex"].len(), 2);
        assert!(s.grouped["codex"].values().any(|v| v.total == 40));
        f.group = "day".into();
        assert_eq!(
            summarize(&mut scan, &f).grouped["codex"]
                .values()
                .next()
                .unwrap()
                .total,
            60
        );
        f.group = "daily_model".into();
        assert_eq!(
            summarize(&mut scan, &f).grouped.values().next().unwrap()["a"].total,
            60
        );
    }
    #[test]
    fn daily_activity_preserves_model_timing_and_clamps_cache_per_request() {
        let mut scan = Scanner::default();
        let stamp = Local::now();
        let day = stamp.date_naive().to_string();
        for read in [120, 20] {
            scan.rows.push(Arc::new(Row {
                provider: "codex".into(),
                model: "alpha".into(),
                at: stamp.timestamp_millis(),
                input: 80,
                read,
                output: 250,
                total: 330,
                duration: Some(2600),
                first: Some(600),
                ..Default::default()
            }));
        }
        let mut filter = Filter {
            provider: "codex".into(),
            start: day.clone(),
            end: day,
            ..Default::default()
        };
        assert!(summarize(&mut scan, &filter).activity.is_empty());
        filter.activity = true;
        let rows = summarize(&mut scan, &filter).activity;
        assert_eq!((rows[0].read, rows[0].miss, rows[1].miss), (80, 0, 60));
        assert_eq!(
            (rows[1].model.as_str(), rows[1].duration, rows[1].first),
            ("alpha", Some(2600), Some(600))
        );
    }
    #[test]
    fn group_and_records_match_the_project_filter() {
        let mut scanner = Scanner::default();
        for i in 0..55 {
            scanner.rows.push(Arc::new(Row {
                at: 1700000000000 + i * 1000,
                provider: if i == 0 { "zcode" } else { "codex" }.into(),
                model: "sample".into(),
                project: if i == 1 { "unrelated" } else { "TokenMeter" }.into(),
                input: 80,
                read: 20,
                output: 20,
                total: 100,
                ..Default::default()
            }));
        }
        let mut filter = Filter {
            project: "meter".into(),
            group: "model".into(),
            ..Default::default()
        };
        let report = summarize(&mut scanner, &filter);
        assert!(report.records.is_empty());
        assert_eq!(report.totals.calls, 54);
        assert_eq!(report.grouped["codex"]["sample"].calls, 53);
        assert_eq!(
            (report.eligible_input, report.eligible_read),
            (53 * 80, 53 * 20)
        );
        filter.record_page = Some(0);
        let first = summarize(&mut scanner, &filter);
        assert_eq!(first.records.len(), 50);
        assert_eq!(first.records[0].at, 1700000054000);
        filter.record_page = Some(1);
        assert_eq!(summarize(&mut scanner, &filter).records.len(), 4);
    }
}
