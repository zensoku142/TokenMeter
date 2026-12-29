//! Excel 输出使用固定快照。文件选择和写入不占用扫描器。
use super::*;
use rust_xlsxwriter::{Workbook, XlsxError};
use tauri_plugin_dialog::DialogExt;

#[cfg(test)]
pub(in crate::usage) fn workbook(
    scanner: &Scanner,
    filter: &Filter,
    path: &Path,
) -> Result<(), XlsxError> {
    write_workbook(scanner, filter, path, None).map(|_| ())
}

pub(super) fn write_workbook(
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

// 只保留日期候选区间内的不可变行引用，避免为后台导出复制整个文件索引和会话。
pub(super) fn export_rows(detail: &Scanner, filter: &Filter) -> Scanner {
    let mut view = Scanner {
        rows: detail.rows[filter.candidates(&detail.rows)].to_vec(),
        errors: detail.errors,
        ..Default::default()
    };
    view.collected.prices.clone_from(&detail.collected.prices);
    view
}

pub(super) fn export_to_path(
    scanner: &SharedScanner,
    store: &crate::settings::Store,
    filter: &Filter,
    target: &Path,
    trend: Option<(i64, Option<u64>)>,
) -> Result<bool, String> {
    const FILE_ERROR: &str = "导出失败，请检查文件是否被占用";
    let (detail, summary, version) = {
        let mut state = scanner.for_details()?;
        let summary = if let Some((last, id)) = trend {
            // 另存为期间可能发生重扫，不能将新数据写入旧图表的导出。
            trend::check_snapshot(&state, store, last, id)?;
            Some(aggregate(&state, filter, None))
        } else {
            if !roots_current(&state, store) {
                return Err("设置已变更，请刷新".into());
            }
            None
        };
        let version = state.snapshot_id;
        let source = state.detail_scanner(&filter.provider);
        if !roots_current(source, store) {
            return Err("设置已变更，请刷新".into());
        }
        (export_rows(source, filter), summary, version)
    };

    // 格式化、自动列宽、压缩和落盘都不占扫描锁。过期或失败时保留原来的目标文件。
    let temp = tempfile::NamedTempFile::new_in(target.parent().ok_or(FILE_ERROR)?)
        .map_err(|_| FILE_ERROR)?
        .into_temp_path();
    let partial =
        write_workbook(&detail, filter, &temp, summary.as_ref()).map_err(|_| FILE_ERROR)?;
    let state = scanner.lock().map_err(|_| "扫描器不可用")?;
    if state.snapshot_id != version || !roots_current(&state, store) {
        return Err("请在仪表盘刷新本机记录".into());
    }
    temp.persist(target).map_err(|_| FILE_ERROR)?;
    Ok(partial)
}

pub(super) fn excel_target(app: &AppHandle) -> Result<Option<PathBuf>, String> {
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
        export_to_path(&scanner, &store, &filter, &target, None)?;
        Ok(true)
    })
    .await
    .map_err(|_| "导出失败")?
}
