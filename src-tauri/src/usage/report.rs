use super::*;
use rust_xlsxwriter::{Workbook, XlsxError};
use std::{
    collections::BTreeSet,
    sync::{Arc, Mutex},
};
use tauri::{AppHandle, State};
use tauri_plugin_dialog::DialogExt;

pub type SharedScanner = Arc<Mutex<Scanner>>;

#[derive(Clone, Default, Deserialize, PartialEq, Eq)]
#[serde(default)]
pub struct Filter {
    provider: String,
    model: String,
    project: String,
    start: String,
    end: String,
    interval: u32,
    activity: bool,
    record_page: Option<usize>,
    group: String,
}

#[derive(Clone, Default, Serialize)]
struct Totals {
    calls: usize,
    input: u64,
    output: u64,
    read: u64,
    write: u64,
    total: u64,
    timed_output: u64,
    duration: i64,
    first: i64,
    first_count: usize,
    usd: Option<f64>,
}

fn estimated_usd(row: &Row, day: &str) -> Option<f64> {
    if !matches!(row.provider.as_str(), "antigravity" | "gemini")
        || row.input + row.output != row.total
        || row.write != 0
    {
        return None;
    }
    // 沿用旧版按请求日期计价的估算口径；价格未知时整个小计留空。
    let (input, output, cache) = match row.model.to_lowercase().replace(' ', "-").as_str() {
        "gemini-4-carbon" | "gemini-4-argon" => {
            if day < "2026-12-01" {
                (2., 10., 0.10)
            } else {
                (4., 20., 0.20)
            }
        }
        "gemini-4-neon" => (3., 15., 0.15),
        "gemini-4-hydrogen" => (1.5, 7.5, 0.075),
        "gemini-3.8-flash" => {
            if day < "2027-01-01" {
                (0.75, 3.75, 0.075)
            } else {
                (1.5, 7.5, 0.15)
            }
        }
        "gemini-3.1-pro-preview" => {
            if row.input <= 200000 {
                (2., 12., 0.20)
            } else {
                (4., 18., 0.40)
            }
        }
        "gemini-2.5-pro" => {
            if row.input <= 200000 {
                (1.25, 10., 0.125)
            } else {
                (2.5, 15., 0.25)
            }
        }
        "gemini-2.5-flash" => (0.30, 2.50, 0.03),
        "claude-opus-5-5" | "claude-opus-5.5" => (4., 20., 0.20),
        "claude-sonnet-5-5" | "claude-sonnet-5.5" => (2., 10., 0.10),
        _ => return None,
    };
    Some(
        ((row.input - row.read) as f64 * input
            + row.output as f64 * output
            + row.read as f64 * cache)
            / 1e6,
    )
}

impl Totals {
    // 同一分组通常有很多请求，只在首次出现时复制模型名或项目名。
    fn add_group(map: &mut BTreeMap<String, Self>, key: &str, row: &Row, cost: Option<f64>) {
        if let Some(total) = map.get_mut(key) {
            total.add(row, cost);
        } else {
            map.entry(key.to_owned()).or_default().add(row, cost);
        }
    }

    fn add(&mut self, r: &Row, cost: Option<f64>) {
        self.usd = if self.calls == 0 {
            cost
        } else {
            self.usd.zip(cost).map(|(a, b)| a + b)
        };
        self.calls += 1;
        self.input += r.input;
        self.output += r.output;
        self.read += r.read;
        self.write += r.write;
        self.total += r.total;
        if let Some(ms) = r.duration.filter(|_| r.output > 0) {
            self.duration += ms;
            self.timed_output += r.output;
            if let Some(ttft) = r.first {
                self.first += ttft;
                self.first_count += 1;
            }
        }
    }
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
#[derive(Clone, Default, Serialize)]
pub struct Report {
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

#[derive(Default)]
pub(super) struct Choices {
    models: BTreeSet<String>,
    projects: BTreeSet<String>,
}

pub(super) struct RecordPages {
    filter: Filter,
    offset: chrono::FixedOffset,
    summary: Report,
    indices: Vec<usize>,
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

    fn matching<'a>(
        &'a self,
        scanner: &'a Scanner,
    ) -> impl Iterator<Item = (usize, &'a Row, DateTime<Local>, String)> + 'a {
        let project = self.project.trim().to_lowercase();
        let mut previous = None;
        let mut day = String::new();
        self.candidates(&scanner.rows).filter_map(move |index| {
            let row = &scanner.rows[index];
            if (!self.provider.is_empty() && row.provider != self.provider)
                || (!self.model.is_empty() && row.model != self.model)
                || (!project.is_empty() && !row.project.to_lowercase().contains(&project))
            {
                return None;
            }
            let stamp = DateTime::from_timestamp_millis(row.at)?.with_timezone(&Local);
            // 相邻请求通常在同一天。仍逐条转换时区，避免在夏令时切换时假设一天固定 24 小时。
            let date = stamp.date_naive();
            if previous != Some(date) {
                previous = Some(date);
                day = date.to_string();
            }
            (day >= self.start && (self.end.is_empty() || day <= self.end))
                .then(|| (index, row.as_ref(), stamp, day.clone()))
        })
    }
}

fn summarize(scanner: &mut Scanner, filter: &Filter) -> Report {
    let Some(page) = filter.record_page else {
        return aggregate(scanner, filter, None);
    };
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
        let summary = aggregate(scanner, &key, Some(&mut indices));
        scanner.pages = Some(RecordPages {
            filter: key,
            offset,
            summary,
            indices,
        });
    }
    let pages = scanner.pages.as_ref().unwrap();
    let mut report = pages.summary.clone();
    report.records = pages
        .indices
        .iter()
        .rev()
        .skip(page.saturating_mul(50))
        .take(50)
        .map(|&i| scanner.rows[i].as_ref().clone())
        .collect();
    report
}

fn aggregate(scanner: &Scanner, filter: &Filter, mut indices: Option<&mut Vec<usize>>) -> Report {
    use chrono::Timelike;
    let mut report = Report {
        last_scan: scanner.last_scan,
        files: scanner.files.len(),
        issues: scanner.errors,
        ..Default::default()
    };
    // 下拉列表按平台列出完整历史的选项，不能随日期、选中模型或项目关键字缩小。
    let choices = scanner.choices.get_or_init(|| {
        let mut by_provider = BTreeMap::<&str, Choices>::new();
        for row in &scanner.rows {
            let options = by_provider.entry(&row.provider).or_default();
            if !row.model.is_empty() && !options.models.contains(&row.model) {
                options.models.insert(row.model.clone());
            }
            if !row.project.is_empty() && !options.projects.contains(&row.project) {
                options.projects.insert(row.project.clone());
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
    for (index, row, stamp, day) in filter.matching(scanner) {
        if let Some(ref mut matches) = indices {
            matches.push(index);
        }
        let cost = estimated_usd(row, &day);
        report.totals.add(row, cost);
        // ZCode 的输入是否已含缓存没有统一口径，沿用旧统计页的命中率计算范围。
        if row.provider != "zcode" && row.read <= row.input {
            report.eligible_input += row.input;
            report.eligible_read += row.read;
        }
        if !filter.group.is_empty() {
            let session;
            let key = match filter.group.as_str() {
                "project" => &row.project,
                "day" => &day,
                "session" => {
                    session = format!("{:012x}", row.session_tag & 0xffff_ffff_ffff);
                    &session
                }
                _ => &row.model,
            };
            // 按日模型图按日分桶，其他分组保留平台边界，避免同名模型串行。
            let groups = report
                .grouped
                .entry(if filter.group == "daily_model" {
                    day.clone()
                } else {
                    row.provider.clone()
                })
                .or_default();
            Totals::add_group(groups, key, row, cost);
        }
        Totals::add_group(&mut report.by_model, &row.model, row, cost);
        Totals::add_group(&mut report.by_project, &row.project, row, cost);
        report.daily.entry(day).or_default().add(row, cost);
        if !filter.start.is_empty() && filter.start == filter.end {
            let interval = filter.interval.clamp(1, 60);
            let minute = stamp.hour() * 60 + stamp.minute();
            if filter.activity && filter.provider == "codex" {
                // Codex 输入已包含读缓存，先逐笔限幅，避免某条异常记录吃掉其他请求的未命中量。
                let read = row.read.min(row.input);
                report.activity.push(ActivityRow {
                    at: row.at,
                    minute,
                    model: row.model.clone(),
                    read,
                    miss: row.input - read,
                    output: row.output,
                    duration: row.duration,
                    first: row.first,
                    cost: None,
                });
            }
            let minute = minute / interval * interval;
            report.minutes.entry(minute).or_default().add(row, cost);
        }
    }
    report
}

fn scan_roots(scanner: &mut Scanner, mut roots: BTreeMap<String, PathBuf>, force: bool) {
    if let Some(root) = roots.get("antigravity").cloned() {
        roots.insert("gemini".into(), root);
    }
    roots.retain(|_, v| v.is_absolute());
    // 连续悬停总览时复用刚完成的同一批全平台扫描，手动刷新和切换来源则立即重扫。
    if !force
        && scanner.scanned_roots == roots
        && (0..30).contains(&(Utc::now().timestamp() - scanner.last_scan))
        && DateTime::from_timestamp(scanner.last_scan, 0)
            .is_some_and(|t| t.with_timezone(&Local).date_naive() == Local::now().date_naive())
    {
        return;
    }
    scanner.scan(&roots);
}

#[derive(Serialize)]
pub struct UsageOverview {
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

// 只保留最近一次本机汇总。总览限定近一年，平台面板需要该平台的完整历史。
fn daily_usage<'a>(scanner: &'a mut Scanner, filter: &Filter) -> &'a DailyUsage {
    let offset = *Local::now().offset();
    if scanner
        .daily
        .as_ref()
        .is_none_or(|d| d.filter != *filter || d.offset != offset)
    {
        let mut providers = BTreeMap::<&str, BTreeMap<String, (u64, u64)>>::new();
        for (_, row, _, day) in filter.matching(scanner) {
            let days = providers.entry(&row.provider).or_default();
            let (tokens, calls) = days.entry(day).or_default();
            *tokens += row.total;
            *calls += 1;
        }
        scanner.daily = Some(DailyUsage {
            filter: filter.clone(),
            offset,
            providers: providers
                .into_iter()
                .map(|(p, days)| (p.into(), days))
                .collect(),
        });
    }
    scanner.daily.as_ref().unwrap()
}

fn local_overview(scanner: &mut Scanner, range: &Filter) -> UsageOverview {
    // 账单和账户状态每次重新合并，不能写回本机日志的缓存。
    let days = daily_usage(scanner, range)
        .providers
        .iter()
        .map(|(p, days)| {
            let totals = days.iter().map(|(d, &(n, _))| (d.clone(), n)).collect();
            (p.clone(), totals)
        })
        .collect();
    UsageOverview {
        days,
        issues: scanner.errors,
        at: scanner.last_scan,
        codex_billing: false,
    }
}

#[tauri::command]
pub async fn usage_overview(
    scanner: State<'_, SharedScanner>,
    store: State<'_, crate::settings::Shared>,
    monitor: State<'_, crate::monitor::SharedMonitor>,
    force: Option<bool>,
) -> Result<UsageOverview, String> {
    use crate::providers::billing::{add_cached_tokens, overview_accounts};
    let scanner = scanner.inner().clone();
    let store = store.inner().clone();
    let monitor = monitor.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let config = store.snapshot();
        let (mut summary, range, dsh) = {
            let mut state = scanner.lock().map_err(|_| "扫描器不可用")?;
            scan_roots(
                &mut state,
                config.prefs.roots.clone(),
                force.unwrap_or_default(),
            );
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
        if let Some(home) =
            crate::tasks::sources::dsh_home().filter(|p| p.join("sessions").is_dir())
        {
            let (days, errors) =
                dsh.lock()
                    .map_err(|_| "扫描器不可用")?
                    .usage(&home, &range.start, &range.end);
            summary.issues += errors;
            if !days.is_empty() {
                summary.days.insert("dsh".into(), days);
            }
        }
        // 扫描期间切换了目录、隐藏了账户或替换了凭据时，不把旧来源汇总送回面板。
        let latest = store.snapshot();
        if latest.prefs.roots != config.prefs.roots
            || overview_accounts(&config).any(|a| !latest.enabled_revision(&a.id, &a.revision))
        {
            return Err("设置已变更，请刷新".into());
        }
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
        scanner.scan(&roots);
    }
    let filter = Filter {
        provider: provider.into(),
        ..Default::default()
    };
    daily_usage(scanner, &filter)
        .providers
        .get(provider)
        .cloned()
        .unwrap_or_default()
}

#[tauri::command]
pub async fn scan_usage(
    scanner: State<'_, SharedScanner>,
    roots: BTreeMap<String, PathBuf>,
) -> Result<(), String> {
    let scanner = scanner.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let mut state = scanner.lock().map_err(|_| "扫描器不可用")?;
        scan_roots(&mut state, roots, true);
        Ok(())
    })
    .await
    .map_err(|_| "扫描失败")?
}

#[tauri::command]
pub async fn local_report(
    scanner: State<'_, SharedScanner>,
    filter: Filter,
) -> Result<Report, String> {
    let scanner = scanner.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let mut state = scanner.lock().map_err(|_| "扫描器不可用")?;
        Ok(summarize(&mut state, &filter))
    })
    .await
    .map_err(|_| "汇总失败")?
}

pub(super) fn workbook(scanner: &Scanner, filter: &Filter, path: &Path) -> Result<(), XlsxError> {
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
        by_model
            .entry(&row.model)
            .or_default()
            .add(row, estimated_usd(row, &day));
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
            "Estimated USD",
        ],
    )?;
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
        if let Some(usd) = row.usd {
            sheet.write_number(index, 7, usd)?;
        }
    }
    sheet
        .write_string(by_model.len() as u32 + 2, 0, "Incomplete records")?
        .write_number(by_model.len() as u32 + 2, 1, scanner.errors as f64)?;
    sheet.set_freeze_panes(1, 0)?.autofit();
    book.save(path)
}

#[tauri::command]
pub async fn export_usage(
    app: AppHandle,
    scanner: State<'_, SharedScanner>,
    filter: Filter,
) -> Result<bool, String> {
    let scanner = scanner.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let Some(file) = app
            .dialog()
            .file()
            .add_filter("Excel", &["xlsx"])
            .set_file_name("TokenMeter.xlsx")
            .blocking_save_file()
        else {
            return Ok(false);
        };
        let target = file.into_path().map_err(|_| "请选择本机路径")?;
        if target
            .extension()
            .is_none_or(|e| !e.eq_ignore_ascii_case("xlsx"))
        {
            return Err("请保存为 .xlsx".into());
        }
        let state = scanner.lock().map_err(|_| "扫描器不可用")?;
        workbook(&state, &filter, &target).map_err(|_| "导出失败，请检查文件是否被占用")?;
        Ok(true)
    })
    .await
    .map_err(|_| "导出失败")?
}

#[cfg(test)]
mod tests {
    use super::*;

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
