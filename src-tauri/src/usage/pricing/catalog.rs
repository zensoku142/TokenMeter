//! Token Monitor v0.111.0 pricingCatalog.js 的三个公开费率目录。
//! 隔离 CLI 在离线模式读取同一份快照，不依赖用户机器安装其他应用。
//! 2026-12-26 的公开数字价表经 tokscale 6e969ad0 转为统一的 USD/token 字段。
//! 来源为 github.com/BerriAI/litellm 的 model_prices_and_context_window.json、
//! openrouter.ai/api/v1/models 和 models.dev/api.json。资源只保留模型名和非空单价，
//! 统一使用快照日 UTC 零点，按模型名排序后用 zstd 压缩。相关许可见 third_party。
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

pub(in crate::usage) fn configure(home: &Path) -> std::io::Result<()> {
    let cache = home.join("config/cache");
    fs::create_dir_all(&cache)?;
    for (name, data) in CATALOGS {
        let target = cache.join(name);
        // 同一采集来源的隔离目录在本次运行中复用。半写的价表不能留给下一次读取。
        if !target.is_file() {
            let mut tmp = tempfile::NamedTempFile::new_in(&cache)?;
            zstd::stream::copy_decode(data, &mut tmp)?;
            tmp.persist(target)?;
        }
    }
    Ok(())
}

#[derive(Deserialize)]
struct Catalog {
    data: HashMap<String, HashMap<String, f64>>,
}

// 本机明细和回退读取器没有 CLI 的逐笔金额。只匹配价表中的完整模型名，
// 不将其他服务商的同名部署或模糊搜索结果当作原厂报价。
pub(super) fn rate(model: &str, prompt: u64, calls: usize) -> Option<Rate> {
    static RATES: OnceLock<Option<Catalog>> = OnceLock::new();
    let catalog = RATES
        .get_or_init(|| {
            let bytes = zstd::decode_all(CATALOGS[0].1).ok()?;
            serde_json::from_slice(&bytes).ok()
        })
        .as_ref()?;
    let fields = catalog.data.get(model)?;
    let tier = [
        (272_000, "_above_272k_tokens"),
        (256_000, "_above_256k_tokens"),
        (200_000, "_above_200k_tokens"),
        (128_000, "_above_128k_tokens"),
        (100_000, "_above_100k_tokens"),
    ]
    .into_iter()
    .find(|(limit, suffix)| prompt > *limit && fields.keys().any(|key| key.ends_with(suffix)));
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
