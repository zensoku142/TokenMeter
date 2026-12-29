//! 按请求的本地日期、互斥 Token 分量估算标准 API 等值。与账户账单分开。
use super::{report::Totals, *};
mod catalog;
pub(super) use catalog::configure;

#[derive(Clone, Copy, Default, Debug, Serialize, Deserialize)]
pub(super) struct Charge {
    pub priced_usd: f64,
    pub unpriced_tokens: u64,
    pub free_tokens: u64,
}

impl Charge {
    pub fn complete(self) -> Option<f64> {
        (self.unpriced_tokens == 0).then_some(self.priced_usd)
    }

    pub fn merge(&mut self, other: Self) {
        self.priced_usd += other.priced_usd;
        self.unpriced_tokens += other.unpriced_tokens;
        self.free_tokens += other.free_tokens;
    }
}

#[derive(Clone, Default, Debug, PartialEq, Serialize, Deserialize)]
#[serde(default, deny_unknown_fields)]
pub struct Rate {
    pub input: Option<f64>,
    pub read: Option<f64>,
    pub write: Option<f64>,
    pub output: Option<f64>,
    pub alias: String,
}

pub type Prices = BTreeMap<String, Rate>;

// 复用 normalizeCustomPricingSetting 的规则。空值没有报价，零是有效报价。
fn validate(model: &str, rate: &Rate) -> bool {
    let valid = |text: &str| {
        text.chars().count() <= 160
            && !text.chars().any(char::is_control)
            && !Path::new(text).is_absolute()
    };
    let prices = [rate.input, rate.output, rate.read, rate.write];
    !model.trim().is_empty()
        && valid(model)
        && valid(&rate.alias)
        && prices
            .iter()
            .flatten()
            .all(|p| *p >= 0. && (*p * u64::MAX as f64).is_finite())
        && (rate.input.is_some()
            || rate.output.is_some()
            || (!rate.alias.trim().is_empty() && prices.iter().all(Option::is_none)))
}

#[tauri::command]
pub async fn save_model_price(
    app: tauri::AppHandle,
    scanner: tauri::State<'_, report::SharedScanner>,
    store: tauri::State<'_, crate::settings::Shared>,
    model: String,
    rate: Option<Rate>,
) -> Result<(), String> {
    let scanner = scanner.inner().clone();
    let store = store.inner().clone();
    // 改价需要等待正在使用明细的查询和配置写盘，不能占用原生窗口线程。
    tauri::async_runtime::spawn_blocking(move || -> Result<(), String> {
        let mut state = scanner.lock().map_err(|_| "扫描器不可用")?;
        let mut prices = store.snapshot().model_prices;
        if let Some(mut rate) = rate {
            if !validate(&model, &rate) {
                return Err("单价无效".into());
            }
            rate.alias = rate.alias.trim().into();
            prices.insert(model, rate);
        } else {
            prices.remove(&model);
        }
        store.save_prices(prices.clone())?;
        state.set_prices(&prices);
        Ok(())
    })
    .await
    .map_err(|_| "无法保存设置")??;
    // 小窗可能仍在展示同一份日志。改价只需按新价表重新汇总。
    let _ = tauri::Emitter::emit_to(&app, "main", "prices-changed", ());
    Ok(())
}

pub(super) fn builtin(
    provider: &str,
    model: &str,
    day: &str,
    prompt: u64,
    calls: usize,
) -> Option<Rate> {
    if !matches!(provider, "codex" | "gemini" | "antigravity") {
        return catalog::rate(model, prompt, calls);
    }
    // OpenAI 发布日标准 API 单价，USD / 百万 Token。长输入只按能确认的单笔计价。
    // https://openai.com/index/introducing-gpt-5-4/ 及 https://developers.openai.com/api/docs/models/gpt-5.4
    // 常见模型名已经是小写，逐笔估价时避免为相同名称反复分配两个字符串。
    let normalized;
    let name = if model
        .bytes()
        .all(|b| b.is_ascii() && !b.is_ascii_uppercase() && b != b' ')
    {
        model
    } else {
        normalized = model.to_lowercase().replace(' ', "-");
        &normalized
    };
    let (input, output, cache) = match name {
        "gpt-5.2" | "gpt-5.2-2025-12-11" if provider == "codex" && day >= "2025-12-11" => {
            (1.75, 14., 0.175)
        }
        "gpt-5.4" | "gpt-5.4-2026-03-05" if provider == "codex" && day >= "2026-03-05" => {
            if prompt <= 272000 {
                (2.5, 15., 0.25)
            } else if calls == 1 {
                (5., 22.5, 0.50)
            } else {
                return None;
            }
        }
        // 固定版 CLI 实际 --window 计价与按模型名模糊查询不同。以相同客户端的
        // 单笔合成请求核对，自动审查独立计价，6.3 Astra 在长输入下仍采用基础档。
        "codex-auto-review" if provider == "codex" => (0.25, 2., 0.03),
        "gpt-6.3-astra" if provider == "codex" => return catalog::rate(model, 0, calls),
        // 已有报价保留生效日，不能从当前目录反推发布前的历史价格。
        "gpt-5.2" | "gpt-5.2-2025-12-11" | "gpt-5.4" | "gpt-5.4-2026-03-05"
            if provider == "codex" =>
        {
            return None
        }
        _ if provider == "codex" => return catalog::rate(model, prompt, calls),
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
        // 多笔合计超过阶梯时无法还原每笔单价，明细和 Excel 仍按请求估算。
        "gemini-3.1-pro-preview" | "gemini-2.5-pro" if calls > 1 && prompt > 200000 => return None,
        "gemini-3.1-pro-preview" => {
            if prompt <= 200000 {
                (2., 12., 0.20)
            } else {
                (4., 18., 0.40)
            }
        }
        "gemini-2.5-pro" => {
            if prompt <= 200000 {
                (1.25, 10., 0.125)
            } else {
                (2.5, 15., 0.25)
            }
        }
        "gemini-2.5-flash" => (0.30, 2.50, 0.03),
        "claude-opus-5-5" | "claude-opus-5.5" => (4., 20., 0.20),
        "claude-sonnet-5-5" | "claude-sonnet-5.5" => (2., 10., 0.10),
        _ => return catalog::rate(model, prompt, calls),
    };
    Some(Rate {
        input: Some(input),
        output: Some(output),
        read: Some(cache),
        ..Default::default()
    })
}

pub(super) fn rate_for(
    prices: &Prices,
    provider: &str,
    model: &str,
    day: &str,
    t: &Totals,
) -> Option<Rate> {
    if t.input.checked_add(t.output) != Some(t.total)
        || t.read > t.input
        || t.write > t.input - t.read
    {
        return None;
    }
    if let Some(rate) = prices
        .get(model)
        .filter(|r| r.input.is_some() || r.output.is_some())
    {
        return Some(Rate {
            input: rate.input,
            read: rate.read,
            write: rate.write,
            output: rate.output,
            ..Default::default()
        });
    }
    builtin(provider, model, day, t.input, t.calls)
}

pub(super) fn charge(
    prices: &Prices,
    provider: &str,
    model: &str,
    day: &str,
    t: &Totals,
    cli: Option<f64>,
) -> Charge {
    let unknown = Charge {
        unpriced_tokens: t.total,
        ..Default::default()
    };
    // 上游先逐笔套用阶梯费率再合计。日分组跨越阈值，不能按整组加价或作废。
    // CLI 保留标准费用，自定义价格只在这里替换，删除后可立即还原同一份快照。
    if !prices
        .get(model)
        .is_some_and(|r| r.input.is_some() || r.output.is_some())
    {
        if let Some(cost) = cli.filter(|c| c.is_finite() && *c > 0.) {
            return Charge {
                priced_usd: cost,
                ..Default::default()
            };
        }
    }
    // 未命中定价的 CLI 也会返回 0。只有查到明确零单价，才计入免费用量。
    let Some(rate) = rate_for(prices, provider, model, day, t) else {
        return unknown;
    };
    let mut result = Charge::default();
    // 缓存已合入输入，推理已合入输出。覆盖不全时只累计明确计价的部分，不回落到其他价格。
    for (n, price) in [
        (t.input - t.read - t.write, rate.input),
        (t.read, rate.read),
        (t.write, rate.write),
        (t.output, rate.output),
    ] {
        match price {
            None => result.unpriced_tokens += n,
            Some(0.) => result.free_tokens += n,
            Some(p) => result.priced_usd += n as f64 * p,
        }
    }
    result.priced_usd /= 1e6;
    result
}

pub(super) fn request(prices: &Prices, row: &Row, day: &str) -> Charge {
    Totals::priced(row, prices, day).charge
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cli_cost_keeps_per_request_tiers_and_respects_partial_overrides() {
        let model = "gpt-5.6-sol";
        let mut prices = Prices::new();
        let usage = Totals {
            input: 400_000,
            read: 320_000,
            output: 2000,
            total: 402_000,
            calls: 2,
            ..Default::default()
        };
        // 两笔请求分别输入 10 万和 30 万，后一笔才触发长输入单价。
        let cost = |p: &Prices| charge(p, "codex", model, "2026-12-10", &usage, Some(1.055));
        assert_eq!(cost(&prices).complete(), Some(1.055));
        let mut rate = Rate {
            alias: "仅别名".into(),
            ..Default::default()
        };
        prices.insert(model.into(), rate.clone());
        assert_eq!(cost(&prices).complete(), Some(1.055));
        rate.output = Some(0.);
        prices.insert(model.into(), rate);
        let partial = cost(&prices);
        assert_eq!(partial.unpriced_tokens, 400_000);
        assert_eq!(partial.free_tokens, 2000);
        assert_eq!(partial.priced_usd, 0.);
        for unknown in [Some(0.), Some(f64::NAN), Some(-1.), None] {
            let c = charge(
                &prices,
                "codex",
                "no-such-model",
                "2026-12-10",
                &usage,
                unknown,
            );
            assert_eq!(c.unpriced_tokens, usage.total);
            assert_eq!(c.free_tokens, 0);
        }
    }

    #[test]
    fn local_requests_use_offline_prices_and_disjoint_cache_components() {
        let prices = Prices::new();
        let mut row = Row {
            provider: "codex".into(),
            model: "gpt-5.6-sol".into(),
            input: 300_000,
            read: 240_000,
            output: 1000,
            total: 301_000,
            ..Default::default()
        };
        assert_eq!(request(&prices, &row, "2026-12-10").complete(), Some(0.885));
        row.model = "gpt-6.3-astra".into();
        assert_eq!(request(&prices, &row, "2026-12-10").complete(), Some(0.616));
        row.model = "codex-auto-review".into();
        assert_eq!(
            request(&prices, &row, "2026-12-10").complete(),
            Some(0.0242)
        );
        row.provider = "claude".into();
        row.model = "claude-sonnet-4-5".into();
        row.write = 10_000;
        assert_eq!(
            request(&prices, &row, "2026-12-10").complete(),
            Some(0.2745)
        );
    }

    #[test]
    fn each_component_is_exactly_one_of_missing_free_or_priced() {
        for mask in 0..3u64.pow(4) {
            let rates =
                [0, 1, 2, 3].map(|k| [None, Some(0.), Some(2.)][(mask / 3u64.pow(k) % 3) as usize]);
            let [input, read, write, output] = rates;
            let rate = Rate {
                input,
                read,
                write,
                output,
                ..Default::default()
            };
            if !validate("fixture", &rate) {
                continue;
            }
            let prices = Prices::from([("fixture".into(), rate)]);
            for counts in 0..3u64.pow(4) {
                let values = [0, 1, 2, 3].map(|k| counts / 3u64.pow(k) % 3);
                let [uncached, read, write, output] = values;
                let input = uncached + read + write;
                let row = Row {
                    model: "fixture".into(),
                    input,
                    read,
                    write,
                    output,
                    total: input + output,
                    ..Default::default()
                };
                let cost = request(&prices, &row, "2026-01-01");
                let tokens = |price| {
                    values
                        .iter()
                        .zip(rates)
                        .filter(|(_, r)| *r == price)
                        .map(|(n, _)| *n)
                        .sum::<u64>()
                };
                assert_eq!(cost.unpriced_tokens, tokens(None));
                assert_eq!(cost.free_tokens, tokens(Some(0.)));
                assert_eq!(cost.priced_usd, tokens(Some(2.)) as f64 * 2. / 1e6);
                assert_eq!(cost.complete().is_some(), tokens(None) == 0);
            }
        }
    }

    #[test]
    fn custom_zero_missing_and_alias_only() {
        let mut prices = Prices::new();
        let row = Row {
            provider: "claude".into(),
            model: "private".into(),
            input: 450,
            read: 300,
            write: 50,
            output: 50,
            total: 500,
            ..Default::default()
        };
        let calc = |p: &Prices| request(p, &row, "2026-01-01");
        let mut rate = Rate {
            alias: "显示".into(),
            ..Default::default()
        };
        assert!(validate("private", &rate));
        prices.insert(row.model.clone(), rate.clone());
        assert_eq!(calc(&prices).unpriced_tokens, 500);
        rate.read = Some(0.);
        assert!(!validate("private", &rate));
        rate.input = Some(2.);
        rate.output = Some(4.);
        prices.insert(row.model.clone(), rate.clone());
        let charge = calc(&prices);
        assert_eq!(charge.free_tokens, 300);
        assert_eq!(charge.unpriced_tokens, 50);
        assert_eq!(charge.priced_usd, 0.0004);
        assert!(charge.complete().is_none());
        rate.write = Some(5.);
        prices.insert(row.model.clone(), rate.clone());
        assert_eq!(calc(&prices).complete(), Some(0.00065));
        for n in [f64::NAN, -1., f64::INFINITY] {
            rate.input = Some(n);
            assert!(!validate("private", &rate))
        }
        rate = Rate {
            input: Some(0.),
            output: Some(0.),
            read: Some(0.),
            write: Some(0.),
            ..Default::default()
        };
        assert!(validate("private", &rate));
        prices.insert(row.model.clone(), rate);
        assert_eq!(calc(&prices).complete(), Some(0.));
        assert_eq!(calc(&prices).free_tokens, 500);
    }
    #[test]
    fn components_dates_and_full_request_tiers() {
        let prices = Prices::new();
        let mut row = Row {
            provider: "codex".into(),
            model: "gpt-5.4".into(),
            input: 1000,
            read: 800,
            output: 200,
            total: 1200,
            ..Default::default()
        };
        assert_eq!(request(&prices, &row, "2026-03-04").unpriced_tokens, 1200);
        assert_eq!(
            request(&prices, &row, "2026-03-05").complete(),
            Some(0.0037)
        );
        row.input = 272000;
        row.total = 272200;
        assert_eq!(
            request(&prices, &row, "2026-03-05").complete(),
            Some(0.6812)
        );
        row.input += 1;
        row.total += 1;
        assert_eq!(
            request(&prices, &row, "2026-03-05").complete(),
            Some(1.360905)
        );
        row.provider = "gemini".into();
        row.model = "gemini-2.5-pro".into();
        row.read = 0;
        row.output = 0;
        row.input = 200000;
        row.total = row.input;
        assert_eq!(request(&prices, &row, "2026-12-01").complete(), Some(0.25));
        row.input += 1;
        row.total += 1;
        assert_eq!(
            request(&prices, &row, "2026-12-01").complete(),
            Some(0.5000025)
        );
        row.model = "gemini-4-carbon".into();
        assert_eq!(
            request(&prices, &row, "2026-11-30").complete(),
            Some(0.400002)
        );
        assert_eq!(
            request(&prices, &row, "2026-12-01").complete(),
            Some(0.800004)
        );
    }
}
