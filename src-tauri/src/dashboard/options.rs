use serde::{Deserialize, Serialize};

pub(crate) fn valid_windows_backdrop(style: &str) -> bool {
    matches!(
        style,
        "acrylic" | "accent" | "mica" | "mica-alt" | "frosted"
    )
}

pub const LABEL: &str = "dashboard";

pub(super) const PERIODS: [&str; 7] = [
    "today",
    "yesterday",
    "week",
    "last7",
    "last30",
    "month",
    "all",
];

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
// M06 保存的仪表盘还没有流向选项，读入时沿用其余独立设置。
#[serde(default, deny_unknown_fields)]
pub struct Options {
    pub(super) periods: Vec<String>,
    pub(super) follow_periods: bool,
    pub(super) show_velocity: bool,
    pub(super) show_quotas: bool,
    pub(super) hidden_cards: Vec<String>,
    pub(super) highlight_low: bool,
    pub(super) ribbon: String,
    pub(super) flow_animation: bool,
    pub(super) flow_mode: String,
    pub(super) flow_tooltips: bool,
    pub(super) window: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) bounds: Option<Bounds>,
    pub(super) backdrop: String,
    pub(super) stage: String,
    pub(super) heatmap_metric: String,
    pub(super) rate_mode: String,
    pub(super) quota_order: String,
    pub(super) theme: String,
    // 仅为原样保留旧配置中的本地订阅和充值记录，窗口不读写这两个字段。
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub(super) subscriptions: Vec<serde_json::Value>,
    #[serde(skip_serializing_if = "String::is_empty")]
    pub(super) subscriptions_updated_at: String,
}

impl Default for Options {
    fn default() -> Self {
        Self {
            periods: PERIODS.map(String::from).into(),
            follow_periods: false,
            show_velocity: true,
            show_quotas: true,
            hidden_cards: Vec::new(),
            highlight_low: true,
            ribbon: "tools".into(),
            flow_animation: true,
            flow_mode: "sync".into(),
            flow_tooltips: true,
            window: "normal".into(),
            bounds: None,
            backdrop: "inherit".into(),
            stage: "flow".into(),
            heatmap_metric: "tokens".into(),
            rate_mode: "burn".into(),
            quota_order: String::new(),
            theme: "inherit".into(),
            subscriptions: Vec::new(),
            subscriptions_updated_at: String::new(),
        }
    }
}

impl Options {
    #[cfg(windows)]
    pub(crate) fn has_saved_window(&self) -> bool {
        self.bounds.is_some()
    }

    pub(crate) fn clear_legacy_subscriptions(&mut self) {
        self.subscriptions.clear();
        self.subscriptions_updated_at.clear();
    }

    pub(super) fn apply_display(&mut self, options: Self) {
        // 窗口只提交展示设置，保留原生窗口位置与旧配置中的记录。
        *self = Self {
            bounds: self.bounds,
            subscriptions: std::mem::take(&mut self.subscriptions),
            subscriptions_updated_at: std::mem::take(&mut self.subscriptions_updated_at),
            ..options
        };
    }

    #[cfg(windows)]
    pub(crate) fn use_monitor_defaults(&mut self) {
        // 只迁移老版与原版不同的展示默认值。
        if self.ribbon == "tokens" {
            self.ribbon = "tools".into();
        }
        if self.theme == "light" {
            self.theme = "inherit".into();
        }
        self.heatmap_metric = "tokens".into();
    }

    pub(crate) fn valid(&self) -> bool {
        !self.periods.is_empty()
            && self.periods.len() <= PERIODS.len()
            && self
                .periods
                .iter()
                .enumerate()
                .all(|(i, p)| PERIODS.contains(&p.as_str()) && !self.periods[..i].contains(p))
            && self.hidden_cards.len() <= 1024
            && self
                .hidden_cards
                .iter()
                .all(|k| k.len() == 64 && k.bytes().all(|b| b.is_ascii_hexdigit()))
            && matches!(self.ribbon.as_str(), "tokens" | "tools")
            && matches!(self.flow_mode.as_str(), "sync" | "stagger")
            && matches!(self.window.as_str(), "normal" | "floating" | "desktop")
            && (matches!(self.backdrop.as_str(), "inherit" | "solid")
                || valid_windows_backdrop(&self.backdrop))
            && matches!(self.stage.as_str(), "flow" | "2d" | "3d")
            && matches!(self.heatmap_metric.as_str(), "tokens" | "cost")
            && matches!(self.rate_mode.as_str(), "speed" | "burn")
            && matches!(self.theme.as_str(), "inherit" | "light" | "dark")
            && self.quota_order.len() < 2048
            && self
                .quota_order
                .bytes()
                .all(|c| c.is_ascii_alphanumeric() || b",-_".contains(&c))
            && self.subscriptions.is_empty()
            && self.subscriptions_updated_at.is_empty()
    }
}

// Tauri 的多屏原点是物理像素。尺寸同时保留保存时的缩放，换屏后仍按逻辑尺寸恢复。
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
pub(super) struct Bounds {
    pub(super) x: i32,
    pub(super) y: i32,
    pub(super) width: u32,
    pub(super) height: u32,
    pub(super) scale: f64,
}
