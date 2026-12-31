//! 应用内置的三份离线价格数据。2026-12-26 的公开单价按 USD/token 归一化、按模型名排序并压缩。
//! 原始来源为 LiteLLM、OpenRouter 和 models.dev。数据整理工具与许可见 third_party/tokscale。
use super::*;
use std::sync::OnceLock;

const CATALOGS: [(&str, &[u8]); 3] = [
    (
        "pricing-litellm.json",
        include_bytes!("../../../../third_party/tokscale/pricing-litellm.json.zst"),
    ),
    (
        "pricing-openrouter.json",
        include_bytes!("../../../../third_party/tokscale/pricing-openrouter.json.zst"),
    ),
    (
        "pricing-models-dev.json",
        include_bytes!("../../../../third_party/tokscale/pricing-models-dev.json.zst"),
    ),
];

#[derive(Deserialize)]
struct Catalog {
    data: HashMap<String, HashMap<String, f64>>,
}

// 本机明细和回退读取器按请求估价。只匹配价表中的完整模型名，
// 不将其他服务商的同名部署或模糊搜索结果当作原厂报价。
pub(super) fn rate(model: &str, prompt: u64, calls: usize) -> Option<Rate> {
    let fields = catalog(0)?.data.get(model)?;
    let tier = threshold(fields, prompt);
    if calls > 1 && tier.is_some() {
        return None;
    }
    let million = |key: &str| {
        tier.and_then(|(_, suffix)| fields.get(&format!("{key}{suffix}")))
            .or_else(|| fields.get(key))
            .map(|price| price * 1e6)
    };
    Some(Rate {
        input: million("input_cost_per_token"),
        output: million("output_cost_per_token"),
        read: million("cache_read_input_token_cost"),
        write: million("cache_creation_input_token_cost"),
        ..Default::default()
    })
}

fn threshold(fields: &Fields, prompt: u64) -> Option<(u64, &'static str)> {
    [
        (272_000, "_above_272k_tokens"),
        (256_000, "_above_256k_tokens"),
        (200_000, "_above_200k_tokens"),
        (128_000, "_above_128k_tokens"),
        (100_000, "_above_100k_tokens"),
    ]
    .into_iter()
    .find(|(limit, suffix)| prompt > *limit && fields.keys().any(|key| key.ends_with(suffix)))
}

type Fields = HashMap<String, f64>;

fn catalog(index: usize) -> Option<&'static Catalog> {
    static SOURCES: [OnceLock<Option<Catalog>>; 3] = [const { OnceLock::new() }; 3];
    SOURCES[index]
        .get_or_init(|| {
            let json = zstd::decode_all(CATALOGS[index].1).ok()?;
            serde_json::from_slice(&json).ok()
        })
        .as_ref()
}

// 汇总使用随应用交付的标准价。明细的历史生效日、未知模型和用户覆盖仍按原有规则处理。
fn standard(origin: &str, model: &str) -> Option<&'static Fields> {
    let direct = &catalog(0)?.data;
    match model {
        "codex-auto-review" => return catalog(1)?.data.get("openai/gpt-5-mini"),
        "gemini-3.5-flash-high" | "gemini-3.5-flash-extra-low" | "gemini-3.5-flash-medium" => {
            return direct.get("gemini-3.5-flash")
        }
        "gemini-3.1-pro" => return direct.get("deepinfra/google/gemini-3.1-pro"),
        "claude-3-5-sonnet" => return direct.get("anthropic.claude-3-5-sonnet-20241022-v2:0"),
        "claude-3-7-sonnet" => return direct.get("anthropic.claude-3-7-sonnet-20250219-v1:0"),
        _ => {}
    }

    if origin == "openai" && matches!(model, "gpt-5-mini" | "gpt-5.1-codex-mini" | "gpt-6.3-astra")
    {
        return catalog(1)?.data.get(&format!("openai/{model}"));
    }
    if origin == "openrouter" && model.starts_with("deepseek-") {
        if let Some(rate) = direct.get(&format!("openrouter/deepseek/{model}")) {
            return Some(rate);
        }
    }
    if origin == "azure" && model.starts_with("deepseek-") {
        if let Some(rate) = direct.get(&format!("azure_ai/{model}")) {
            return Some(rate);
        }
    }
    if origin == "azure" {
        if let Some(fields) = direct
            .get(&format!("azure/eu/{model}"))
            .or_else(|| direct.get(&format!("azure/{model}")))
        {
            return Some(fields);
        }
    }
    if let Some(fields) = direct.get(model) {
        return Some(fields);
    }
    if let Some((vendor, short)) = model.split_once('/') {
        if matches!(vendor, "openai" | "anthropic" | "google" | "deepseek") {
            if let Some(fields) = direct.get(short) {
                return Some(fields);
            }
        }
        return catalog(1)?
            .data
            .get(model)
            .or_else(|| catalog(2)?.data.get(model));
    }
    let publisher = if model.starts_with("qwen") {
        "qwen"
    } else if model.starts_with("glm-") {
        "z-ai"
    } else if model.starts_with("deepseek-") {
        "deepseek"
    } else if model.starts_with("gemini-") {
        "google"
    } else if model.starts_with("claude-") {
        "anthropic"
    } else if model.starts_with("gpt-") {
        "openai"
    } else {
        origin
    };
    if !publisher.is_empty() {
        let name = format!("{publisher}/{model}");
        if let Some(fields) = catalog(1)?
            .data
            .get(&name)
            .or_else(|| catalog(2)?.data.get(&name))
        {
            return Some(fields);
        }
    }
    // 没有厂家直报价的模型只采用已经对账的条目，不选取同名部署的任意一条。
    let key = match model {
        "mimo-v2.5" => "adzuki/mimo-v2.5",
        "mimo-v2.5-pro" => "adzuki/mimo-v2.5-pro",
        "gemini-4-helium" if origin == "google" => "nano-gpt/google/gemini-4-helium",
        "gemini-4-helium" => "ofox/google/gemini-4-helium",
        _ => return None,
    };
    catalog(2)?.data.get(key)
}

// 按量分段的价格只给超出门槛的部分提价，按整笔升档的价格则使用同一个请求档位。
fn measured_cost(fields: &Fields, key: &str, amount: u64, whole: Option<u64>, base: f64) -> f64 {
    if amount == 0 {
        return 0.;
    }
    let mut rate = fields.get(key).copied().unwrap_or(base);
    let mut cost = 0.;
    let mut start = 0;
    // 整笔升档后原计价器仍按各分量的区段相加。边界两侧即使用同一费率，也保留分段的舍入顺序。
    if whole.is_some_and(|len| len > 272_000) {
        let thresholds: &[u64] = match key {
            "input_cost_per_token" | "output_cost_per_token" => {
                &[128_000, 200_000, 256_000, 272_000]
            }
            "cache_read_input_token_cost" => &[200_000, 272_000],
            _ => &[],
        };
        if let Some(&price) = fields.get(&format!("{key}_above_272k_tokens")) {
            for &end in thresholds.iter().take_while(|&&n| n < amount) {
                cost += (end - start) as f64 * price;
                start = end;
            }
            return cost + (amount - start) as f64 * price;
        }
    }
    for threshold in [100, 128, 200, 256, 272] {
        let limit = threshold * 1000;
        if whole.unwrap_or(amount) <= limit {
            break;
        }
        if let Some(&price) = fields.get(&format!("{key}_above_{threshold}k_tokens")) {
            if whole.is_none() {
                cost += (limit - start) as f64 * rate;
                start = limit;
            }
            rate = price;
        }
    }
    cost + (amount - start) as f64 * rate
}

pub(in crate::usage) fn standard_cost(
    origin: &str,
    model: &str,
    t: &Totals,
    hourly: u64,
) -> Option<f64> {
    let fields = standard(origin, model)?;
    let short = model.rsplit('/').next().unwrap_or(model);
    let whole = if short == "claude-haiku-5-5"
        || (matches!(origin, "google" | "gemini")
            && matches!(
                short,
                "gemini-3.1-pro-preview" | "gemini-3.1-pro-preview-customtools"
            )) {
        Some(t.input - t.write)
    } else if (origin == "openai" || origin.is_empty()) && short.starts_with("gpt-") {
        Some(t.input)
    } else {
        None
    };
    let hourly = if fields.contains_key("cache_creation_input_token_cost_above_1hr") {
        hourly.min(t.write)
    } else {
        0
    };
    let write = if !matches!(origin, "azure" | "zhipu") && short.starts_with("gpt-5.") {
        fields
            .get("input_cost_per_token")
            .copied()
            .unwrap_or_default()
    } else {
        0.
    };
    // 与原有报表保持相同的相加顺序，避免在舍入临界值两侧来回跳动。
    let component = |name, n, base| measured_cost(fields, name, n, whole, base);
    Some(
        component("input_cost_per_token", t.input - t.read - t.write, 0.)
            + component("output_cost_per_token", t.output, 0.)
            + component("cache_read_input_token_cost", t.read, 0.)
            + component("cache_creation_input_token_cost", t.write - hourly, write)
            + component("cache_creation_input_token_cost_above_1hr", hourly, write),
    )
}
