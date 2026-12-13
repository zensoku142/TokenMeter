use super::*;
use rust_xlsxwriter::{Workbook, XlsxError};
use std::{
    collections::BTreeSet,
    sync::{Arc, Mutex},
};
use tauri::{AppHandle, State};
use tauri_plugin_dialog::DialogExt;

pub type SharedScanner = Arc<Mutex<Scanner>>;

#[derive(Default, Deserialize)]
#[serde(default)]
pub struct Filter {
    provider: String,
    model: String,
    project: String,
    start: String,
    end: String,
    interval: u32,
}

#[derive(Default, Serialize)]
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

#[derive(Default, Serialize)]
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
}

impl Filter {
    fn accepts(&self, row: &Row, day: &str) -> bool {
        (self.provider.is_empty() || row.provider == self.provider)
            && (self.model.is_empty() || row.model == self.model)
            && (self.project.is_empty() || row.project == self.project)
            && day >= self.start.as_str()
            && (self.end.is_empty() || day <= self.end.as_str())
    }
}

fn summarize(scanner: &Scanner, filter: &Filter) -> Report {
    use chrono::Timelike;
    let mut report = Report {
        last_scan: scanner.last_scan,
        files: scanner.files.len(),
        issues: scanner.errors,
        ..Default::default()
    };
    for row in &scanner.rows {
        if !filter.provider.is_empty() && row.provider != filter.provider {
            continue;
        }
        if !row.model.is_empty() {
            report.models.insert(row.model.clone());
        }
        if !row.project.is_empty() {
            report.projects.insert(row.project.clone());
        }
        let Some(stamp) = DateTime::from_timestamp_millis(row.at).map(|s| s.with_timezone(&Local))
        else {
            continue;
        };
        let day = stamp.date_naive().to_string();
        if !filter.accepts(row, &day) {
            continue;
        }
        let cost = estimated_usd(row, &day);
        report.totals.add(row, cost);
        report
            .by_model
            .entry(row.model.clone())
            .or_default()
            .add(row, cost);
        report
            .by_project
            .entry(row.project.clone())
            .or_default()
            .add(row, cost);
        report.daily.entry(day).or_default().add(row, cost);
        if !filter.start.is_empty() && filter.start == filter.end {
            let interval = filter.interval.clamp(1, 60);
            let minute = (stamp.hour() * 60 + stamp.minute()) / interval * interval;
            report.minutes.entry(minute).or_default().add(row, cost);
        }
    }
    report
}

#[tauri::command]
pub async fn scan_usage(
    scanner: State<'_, SharedScanner>,
    mut roots: BTreeMap<String, PathBuf>,
) -> Result<(), String> {
    if let Some(root) = roots.get("antigravity").cloned() {
        roots.insert("gemini".into(), root);
    }
    roots.retain(|_, v| v.is_absolute());
    let scanner = scanner.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        scanner.lock().map_err(|_| "扫描器不可用")?.scan(&roots);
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
        let state = scanner.lock().map_err(|_| "扫描器不可用")?;
        Ok(summarize(&state, &filter))
    })
    .await
    .map_err(|_| "汇总失败")?
}

pub(super) fn workbook(scanner: &Scanner, filter: &Filter, path: &Path) -> Result<(), XlsxError> {
    let report = summarize(scanner, filter);
    let mut book = Workbook::new();
    let sheet = book.add_worksheet().set_name("Summary")?;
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
    for (i, (name, row)) in report.by_model.iter().enumerate() {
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
        .write_string(report.by_model.len() as u32 + 2, 0, "Incomplete records")?
        .write_number(report.by_model.len() as u32 + 2, 1, report.issues as f64)?;
    sheet.set_freeze_panes(1, 0)?.autofit();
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
    for row in &scanner.rows {
        let Some(at) = DateTime::from_timestamp_millis(row.at).map(|s| s.with_timezone(&Local))
        else {
            continue;
        };
        if !filter.accepts(row, &at.date_naive().to_string()) {
            continue;
        }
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
