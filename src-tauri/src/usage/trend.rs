//! 仪表盘只使用当前本机快照。日明细和导出使用同一个筛选，选中日期仅影响明细。
use super::*;

#[derive(Deserialize)]
pub struct Selection {
    start: String,
    end: String,
    provider: String,
    model: String,
    project: String,
}

impl Selection {
    fn filter(self, page: Option<usize>) -> Result<Filter, String> {
        check_range(&self.start, &self.end)?;
        if page.is_some() && self.start != self.end {
            return Err("无效日期范围".into());
        }
        Ok(Filter {
            start: self.start,
            end: self.end,
            provider: self.provider,
            model: self.model,
            project: self.project,
            minutes: Some(false),
            record_page: page,
            group: "daily_model".into(),
            ..Default::default()
        })
    }
}

#[derive(Serialize)]
pub struct Trend {
    grouped: BTreeMap<String, BTreeMap<String, Count>>,
    sources: BTreeMap<String, BTreeMap<String, u64>>,
    detail_calls: usize,
    partial: bool,
    records: Vec<Request>,
}

#[derive(Serialize)]
struct Count {
    total: u64,
}

#[derive(Serialize)]
struct Request {
    rate: Option<pricing::Rate>,
    uncached: u64,
    read: u64,
    write: u64,
    #[serde(flatten)]
    charge: pricing::Charge,
    at: i64,
    provider: String,
    model: String,
    total: u64,
    output: u64,
    duration: Option<i64>,
}

fn query(state: &mut Scanner, filter: &Filter) -> Trend {
    let report = state.query(filter);
    let grouped = report
        .grouped
        .into_iter()
        .map(|(day, models)| {
            let values = models
                .into_iter()
                .map(|(model, t)| (model, Count { total: t.total }))
                .collect();
            (day, values)
        })
        .collect();
    Trend {
        grouped,
        sources: report.day_sources,
        detail_calls: report.detail_calls.unwrap_or(report.totals.calls),
        partial: report.collectors.contains_key("detail"),
        records: report
            .records
            .into_iter()
            .map(|r| Request {
                rate: pricing::rate_for(
                    &state.collected.prices,
                    &r.provider,
                    &r.model,
                    &filter.start,
                    &Totals::from(&r),
                ),
                uncached: r.input.saturating_sub(r.read).saturating_sub(r.write),
                read: r.read,
                write: r.write,
                charge: pricing::request(&state.collected.prices, &r, &filter.start),
                at: r.at,
                provider: r.provider,
                model: r.model,
                total: r.total,
                output: r.output,
                duration: r.duration,
            })
            .collect(),
    }
}

pub(super) fn check_snapshot(
    state: &Scanner,
    store: &crate::settings::Store,
    last_scan: i64,
) -> Result<(), String> {
    if last_scan == 0 || state.last_scan != last_scan || !roots_current(state, store) {
        return Err("请在仪表盘刷新本机记录".into());
    }
    Ok(())
}

#[tauri::command]
pub async fn dashboard_trend(
    scanner: State<'_, SharedScanner>,
    store: State<'_, crate::settings::Shared>,
    filter: Selection,
    last_scan: i64,
    page: Option<usize>,
) -> Result<Trend, String> {
    let scanner = scanner.inner().clone();
    let store = store.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let filter = filter.filter(page)?;
        let mut state = scanner.lock().map_err(|_| "扫描器不可用")?;
        check_snapshot(&state, &store, last_scan)?;
        let result = query(&mut state, &filter);
        check_snapshot(&state, &store, last_scan)?;
        Ok(result)
    })
    .await
    .map_err(|_| "汇总失败")?
}

#[tauri::command]
pub async fn dashboard_export_trend(
    app: AppHandle,
    scanner: State<'_, SharedScanner>,
    store: State<'_, crate::settings::Shared>,
    filter: Selection,
    last_scan: i64,
) -> Result<Option<bool>, String> {
    let scanner = scanner.inner().clone();
    let store = store.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let filter = filter.filter(None)?;
        let Some(target) = excel_target(&app)? else {
            return Ok(None);
        };
        // 另存为期间可能发生重扫，不能将新数据写入旧图表的导出。
        let mut state = scanner.lock().map_err(|_| "扫描器不可用")?;
        check_snapshot(&state, &store, last_scan)?;
        let report = aggregate(&state, &filter, None);
        let detail = state.detail_scanner(&filter.provider);
        if !roots_current(detail, &store) {
            return Err("设置已变更，请刷新".into());
        }
        write_workbook(detail, &filter, &target, Some(&report))
            .map(Some)
            .map_err(|_| "导出失败，请检查文件是否被占用".into())
    })
    .await
    .map_err(|_| "导出失败")?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn leap_day_filter_pages_do_not_limit_export() {
        let mut state = Scanner::default();
        let start = "2024-02-28".parse::<chrono::NaiveDate>().unwrap();
        for i in 0..55 {
            let day = start + chrono::Duration::days(if i == 0 { 0 } else { 1 });
            let row = Row {
                at: day
                    .and_hms_opt(12, 0, i)
                    .unwrap()
                    .and_local_timezone(Local)
                    .unwrap()
                    .timestamp_millis(),
                provider: if i == 54 { "claude" } else { "codex" }.into(),
                project: "example".into(),
                model: if i == 53 { "other" } else { "alpha" }.into(),
                total: 100,
                input: 80,
                output: 20,
                ..Default::default()
            };
            state.rows.push(Arc::new(row));
        }
        let mut filter = Filter {
            start: start.to_string(),
            end: "2024-03-01".into(),
            project: "AMPLE".into(),
            group: "daily_model".into(),
            model: "alpha".into(),
            provider: "codex".into(),
            ..Default::default()
        };
        let data = query(&mut state, &filter);
        assert_eq!(data.grouped["2024-02-29"]["alpha"].total, 5200);
        assert_eq!(data.sources["2024-02-29"]["codex"], 5200);
        assert_eq!(data.sources.len(), 2);
        let mut day = Filter {
            start: "2024-02-29".into(),
            end: "2024-02-29".into(),
            record_page: Some(0),
            ..filter.clone()
        };
        let first = query(&mut state, &day);
        assert_eq!(first.records.len(), 50);
        assert!(!serde_json::to_string(&first).unwrap().contains("example"));
        day.record_page = Some(1);
        assert_eq!(query(&mut state, &day).records.len(), 2);
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("trend.xlsx");
        let report = aggregate(&state, &filter, None);
        assert_eq!(report.totals.total, 5300);
        assert!(!write_workbook(&state, &filter, &file, Some(&report)).unwrap());
        let mut book = zip::ZipArchive::new(File::open(file).unwrap()).unwrap();
        for (sheet, rows, value) in [(1, 3, "5300"), (2, 54, "100"), (3, 3, "5200")] {
            let mut xml = String::new();
            book.by_name(&format!("xl/worksheets/sheet{sheet}.xml"))
                .unwrap()
                .read_to_string(&mut xml)
                .unwrap();
            assert_eq!(xml.matches("<row ").count(), rows);
            assert!(xml.contains(&format!("<v>{value}</v>")));
        }
        filter.provider.clear();
        filter.model.clear();
        assert_eq!(
            query(&mut state, &filter).sources["2024-02-29"]["claude"],
            100
        );
    }
}
