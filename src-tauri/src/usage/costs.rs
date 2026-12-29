//! 费用视图仅接收去除账户、项目与会话标识后的日小计。金额与 Token 分开，不做汇率换算。
use super::*;
use crate::providers::billing;
use std::fmt::Write;
use tauri_plugin_dialog::DialogExt;

#[derive(Serialize, Deserialize, Clone, Copy, PartialEq)]
#[serde(rename_all = "lowercase")]
enum Origin {
    Standard,
    Custom,
    Missing,
    Bill,
}

#[derive(Serialize, Deserialize)]
pub struct Cost {
    day: String,
    provider: String,
    model: String,
    unit: String,
    origin: Origin,
    amount: Option<f64>,
    tokens: u64,
    missing: u64,
    free: u64,
    incomplete: bool,
}

#[derive(Serialize)]
pub struct Costs {
    rows: Vec<Cost>,
    issues: usize,
}

fn estimates(scanner: &mut Scanner, filter: &Filter) -> Costs {
    let mut report = aggregate(scanner, filter, None);
    // 多笔分组跨越阶梯时只按需读取一次对应来源。逐笔分量与汇总对不上时保留缺价。
    let tiers: BTreeSet<_> = report
        .costs
        .iter()
        .filter(|((day, provider, model), v)| {
            v.calls > 1
                && v.charge.unpriced_tokens > 0
                && scanner.collected.sources.contains_key(provider)
                && pricing::builtin(provider, model, day, v.input, 1).is_some()
                && pricing::builtin(provider, model, day, v.input, v.calls).is_none()
        })
        .map(|((_, provider, _), _)| provider.clone())
        .collect();
    for provider in tiers {
        let subset = Filter {
            provider: provider.clone(),
            ..filter.clone()
        };
        let detail = aggregate(scanner.detail_scanner(&provider), &subset, None);
        for (key, p) in detail.costs {
            if let Some(v) = report.costs.get_mut(&key) {
                if v.charge.unpriced_tokens > p.charge.unpriced_tokens
                    && (v.calls, v.input, v.read, v.write, v.output, v.total)
                        == (p.calls, p.input, p.read, p.write, p.output, p.total)
                {
                    *v = p;
                }
            }
        }
    }
    let rows = report
        .costs
        .into_iter()
        .map(|((day, provider, model), v)| {
            let q = v.charge;
            let known = q.unpriced_tokens < v.total;
            let custom = scanner
                .collected
                .prices
                .get(&model)
                .is_some_and(|r| r.input.is_some() || r.output.is_some());
            Cost {
                day,
                provider,
                model: safe_model(model),
                unit: "USD".into(),
                origin: if custom {
                    Origin::Custom
                } else if !known {
                    Origin::Missing
                } else {
                    Origin::Standard
                },
                amount: known.then_some(q.priced_usd),
                tokens: v.total,
                missing: q.unpriced_tokens,
                free: q.free_tokens,
                incomplete: q.unpriced_tokens > 0,
            }
        })
        .collect();
    Costs {
        rows,
        issues: report.issues,
    }
}

#[tauri::command]
pub async fn dashboard_costs(
    app: AppHandle,
    start: String,
    end: String,
    project: String,
    last_scan: i64,
    snapshot_id: Option<u64>,
    bills: bool,
) -> Result<Costs, String> {
    use tauri::Manager;
    let scanner = app.state::<SharedScanner>().inner().clone();
    let store = app.state::<crate::settings::Shared>().inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        check_range(&start, &end)?;
        if bills {
            // 账单与日志没有可信的项目关联，不用项目或本地价格改写平台金额。
            let config = store.snapshot();
            let (cached, issues) = billing::cached_costs(&store.dir, &config, &start, &end)?;
            if !same_sources(&config, &store.snapshot()) {
                return Err("设置已变更，请刷新".into());
            }
            let rows = cached
                .into_iter()
                .map(|((day, provider, model, unit), v)| Cost {
                    day,
                    provider,
                    model: safe_model(model),
                    unit,
                    origin: Origin::Bill,
                    amount: v.amount,
                    tokens: v.tokens,
                    missing: 0,
                    free: 0,
                    incomplete: v.incomplete,
                })
                .collect();
            return Ok(Costs { rows, issues });
        }
        let mut state = scanner.for_details()?;
        trend::check_snapshot(&state, &store, last_scan, snapshot_id)?;
        let filter = Filter {
            start,
            end,
            project,
            group: "cost".into(),
            minutes: Some(false),
            ..Default::default()
        };
        let result = estimates(&mut state, &filter);
        trend::check_snapshot(&state, &store, last_scan, snapshot_id)?;
        Ok(result)
    })
    .await
    .map_err(|_| "汇总失败")?
}

// 导出与图表共用已筛选的快照。只输出固定来源、内置公开模型或文件内编号，
// 不透传别名、任意模型文本或账户信息，避免表格软件执行公式。
fn csv(rows: &[Cost]) -> Result<String, String> {
    let first = rows.first().ok_or("暂无记录")?;
    let mut names = BTreeMap::new();
    let mut out = String::from(
        "\u{feff}日期,平台,模型,金额来源,币种,金额,Token,缺价 Token,零价 Token,覆盖情况\r\n",
    );
    for r in rows {
        check_range(&r.day, &r.day)?;
        if !matches!(r.unit.as_str(), "CNY" | "USD")
            || r.unit != first.unit
            || (r.origin == Origin::Bill) != (first.origin == Origin::Bill)
            || r.amount.is_some_and(|n| !n.is_finite() || n < 0.)
        {
            return Err("无效费用".into());
        }
        let provider = match r.provider.as_str() {
            "codex" | "claude" | "gemini" | "antigravity" | "zcode" | "deepseek" | "mimo"
            | "nayuto" | "opencode" | "dsh" => &r.provider,
            _ => "其他",
        };
        let source = match r.origin {
            Origin::Standard => "本机估价",
            Origin::Custom => "自定义估价",
            Origin::Missing => "缺价",
            Origin::Bill => "平台账单",
        };
        let model = if pricing::builtin(provider, &r.model, &r.day, 0, 1).is_some()
            && r.model
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'.'))
        {
            r.model.clone()
        } else {
            let n = names.len() + 1;
            format!("模型 {}", names.entry(&r.model).or_insert(n))
        };
        let amount = r.amount.map(|v| v.to_string()).unwrap_or_default();
        let coverage = if r.amount.is_none() {
            "未知"
        } else if r.incomplete {
            "部分"
        } else {
            "已记录"
        };
        let parts = if r.origin == Origin::Bill {
            ",".to_string()
        } else {
            format!("{},{}", r.missing, r.free)
        };
        write!(
            out,
            "{},{provider},{model},{source},{},{amount},{},{parts},{coverage}\r\n",
            r.day, r.unit, r.tokens
        )
        .unwrap();
    }
    Ok(out)
}

#[tauri::command]
pub async fn dashboard_export_costs(app: AppHandle, rows: Vec<Cost>) -> Result<bool, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let data = csv(&rows)?;
        let Some(file) = app
            .dialog()
            .file()
            .add_filter("CSV", &["csv"])
            .set_file_name("TokenMeter-costs.csv")
            .blocking_save_file()
        else {
            return Ok(false);
        };
        let path = file.into_path().map_err(|_| "请选择本机路径")?;
        if path
            .extension()
            .is_none_or(|ext| !ext.eq_ignore_ascii_case("csv"))
        {
            return Err("请保存为 .csv".into());
        }
        fs::write(path, data).map_err(|_| "导出失败，请检查文件是否被占用")?;
        Ok(true)
    })
    .await
    .map_err(|_| "导出失败")?
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    #[ignore = "需校验的定制版 CLI，使用合成日志"]
    fn pinned_cli_multi_call_price_uses_individual_tiers() {
        let home = tempfile::tempdir().unwrap();
        let id = "20000000-0000-0000-0000-000000000008";
        let dir = home.path().join("sessions");
        fs::create_dir_all(&dir).unwrap();
        let mut file =
            File::create(dir.join(format!("rollout-2026-12-10T12-00-00-{id}.jsonl"))).unwrap();
        let mut emit = |kind: &str, sec: u32, payload: Value| {
            use std::io::Write;
            writeln!(file,"{}",serde_json::json!({"type":kind,"timestamp":format!("2026-12-10T04:00:{sec:02}Z"),"payload":payload})).unwrap();
        };
        emit(
            "session_meta",
            0,
            serde_json::json!({"id":id,"cwd":"C:/synthetic/example","model_provider":"openai","source":"cli"}),
        );
        emit("turn_context", 1, serde_json::json!({"model":"gpt-5.4"}));
        let counts = |i| serde_json::json!({"input_tokens":150000*i,"output_tokens":100*i,"cached_input_tokens":0,"total_tokens":150100*i});
        for i in 1..=2 {
            emit(
                "event_msg",
                i + 2,
                serde_json::json!({"type":"token_count","info":{"total_token_usage":counts(i),"last_token_usage":counts(1)}}),
            );
        }
        drop(file);
        let mut state = Scanner::default();
        let roots = BTreeMap::from([("codex".into(), home.path().to_owned())]);
        scan_roots(&mut state, roots, true, std::time::Instant::now(), &|| true).unwrap();
        assert!(state.collected.sources.contains_key("codex"));
        let filter = Filter {
            group: "cost".into(),
            ..Default::default()
        };
        let costs = estimates(&mut state, &filter);
        // CLI 已逐笔计价，不应再为合计跨阶梯重读整个平台的日志。
        assert!(state.details.is_none());
        assert_eq!(costs.rows.len(), 1);
        assert_eq!(costs.rows[0].tokens, 300200);
        assert_eq!(costs.rows[0].missing, 0);
        assert!((costs.rows[0].amount.unwrap() - 0.753).abs() < 1e-12);
    }

    #[test]
    fn csv_keeps_partial_coverage_and_anonymizes_untrusted_text() {
        let mut sc = Scanner::default();
        for model in [
            "gpt-5.4",
            "=私有公式,\n\"坏\"",
            "user@example.invalid",
            "+123",
            "@alias",
            "-text",
        ] {
            sc.rows.push(Arc::new(Row {
                provider: "codex".into(),
                project: "私人项目".into(),
                model: model.into(),
                at: 1800000000000,
                input: 1000,
                output: 200,
                read: 800,
                total: 1200,
                ..Default::default()
            }));
        }
        let filter = Filter {
            group: "cost".into(),
            ..Default::default()
        };
        let r = estimates(&mut sc, &filter);
        assert_eq!(r.rows.iter().map(|r| r.missing).sum::<u64>(), 6000);
        assert_eq!(r.rows.iter().filter_map(|r| r.amount).sum::<f64>(), 0.0037);
        let output = csv(&r.rows).unwrap();
        assert!(output.starts_with("\u{feff}日期,平台"));
        assert!(output.contains("gpt-5.4,本机估价,USD,0.0037,1200,0,0"));
        assert_eq!(output.lines().count(), 7);
        assert!(output.lines().all(|line| line.split(',').count() == 10));
        assert!(!["私", "=", "+123", "@", "-text"]
            .iter()
            .any(|s| output.contains(s)));
    }
}
