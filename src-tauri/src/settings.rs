use crate::vault;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::{
    collections::BTreeMap,
    fs,
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
};
use tauri::{AppHandle, Emitter, Manager, State};

type Values = BTreeMap<String, String>;
pub type Shared = Arc<Store>;

// 细环只保留内置标识或前端重新编码的小图，不接受本机路径、网络地址或 SVG。
fn valid_ring_icon(value: &str) -> bool {
    if matches!(
        value,
        "logo" | "codex" | "claude" | "cursor" | "antigravity" | "deepseek" | "workbuddy" | "qoder"
    ) {
        return true;
    }
    value.len() <= 32768
        && value
            .strip_prefix("data:image/png;base64,")
            .is_some_and(|png| {
                png.starts_with("iVBORw0KGgoAAAANSUhEUg")
                    && png.len() >= 80
                    && png.len().is_multiple_of(4)
                    && png
                        .bytes()
                        .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'+' | b'/' | b'='))
            })
}

// 每个常驻服务只注册一次。连续保存设置时只需唤醒一次，消费者直接读最新配置。
#[derive(Default)]
pub(crate) struct WorkerSignals(Mutex<Vec<std::sync::mpsc::SyncSender<()>>>);

impl WorkerSignals {
    pub(crate) fn subscribe(
        &self,
    ) -> (
        std::sync::mpsc::SyncSender<()>,
        std::sync::mpsc::Receiver<()>,
    ) {
        let (tx, rx) = std::sync::mpsc::sync_channel(1);
        self.0.lock().unwrap().push(tx.clone());
        (tx, rx)
    }

    pub(crate) fn notify(&self) {
        for sender in self.0.lock().unwrap().iter() {
            let _ = sender.try_send(());
        }
    }
}

pub const PROVIDERS: [&str; 10] = [
    "codex",
    "claude",
    "cursor",
    "antigravity",
    "deepseek",
    "mimo",
    "openai",
    "workbuddy",
    "trae",
    "qoder",
];
const USAGE_CLIENTS: [&str; 8] = [
    "codex",
    "claude",
    "gemini",
    "antigravity",
    "opencode",
    "zcode",
    "dsh",
    "workbuddy",
];

pub(crate) use crate::dashboard::valid_windows_backdrop;

fn secret_fields(provider: &str) -> &'static [&'static str] {
    match provider {
        "openai" => &["AUTH", "ORGANIZATION"],
        "deepseek" => &["AUTH", "COOKIE", "API_KEY"],
        "claude" | "antigravity" => &["ACCESS_TOKEN"],
        "mimo" => &["COOKIE", "API_PLATFORM_PH"],
        "workbuddy" => &["COOKIE"],
        "trae" => &["SESSION"],
        "qoder" => &["PAT"],
        _ => &[],
    }
}
fn public_fields(provider: &str) -> &'static [&'static str] {
    match provider {
        "openai" => &["OPENAI_PROFILE"],
        "codex" => &["HOME", "CC_SWITCH_ACCOUNT_ID"],
        "cursor" => &["GLOBAL_STORAGE"],
        "claude" => &["CREDENTIALS_FILE", "STATUSLINE_FILE"],
        "antigravity" => &[
            "CREDENTIALS_FILE",
            "ANTIGRAVITY_SOURCE",
            "STATUSLINE_FILE",
            "PROJECT_ID",
            "MAGPIE_USER",
            "WEB_MAGPIE_USER",
        ],
        "workbuddy" => &["USER_AGENT"],
        _ => &[],
    }
}
fn key(provider: &str, field: &str) -> String {
    let prefix = match (provider, field) {
        ("antigravity", "ACCESS_TOKEN" | "CREDENTIALS_FILE" | "PROJECT_ID") => "GEMINI".into(),
        ("antigravity", "WEB_MAGPIE_USER") => "GEMINI".into(),
        _ => provider.to_ascii_uppercase(),
    };
    format!("{prefix}_{field}")
}
fn id() -> String {
    uuid::Uuid::new_v4().simple().to_string()
}

#[derive(Serialize, Deserialize, Clone, Default)]
pub struct Account {
    pub id: String,
    pub name: String,
    pub provider: String,
    pub revision: String,
    pub fields: Values,
    pub pinned: bool,
    // 旧版 2.0 读取配置时要求此字段。仅在保存时兼容旧格式，不再读取独立的采集开关。
    #[serde(skip_deserializing)]
    pub background: bool,
    pub legacy: bool,
    pub profile: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub checkin: Option<crate::providers::credits::CheckinRecord>,
}
impl Account {
    fn credential_key(&self, field: &str) -> String {
        if !self.legacy {
            return format!("V2_{}_{}_{field}", self.id, self.revision);
        }
        if self.profile {
            return format!("PROFILE_{}_{}_{field}", self.id, self.revision);
        }
        key(&self.provider, field)
    }
    pub fn values(&self) -> Values {
        let mut fields = self.fields.clone();
        for &field in secret_fields(&self.provider) {
            if let Some(secret) = vault::read(&self.credential_key(field)) {
                fields.insert(field.into(), secret);
            }
        }
        fields
    }
    fn cleanup(&self, app: &AppHandle) {
        if let Some(profile) = self.fields.get("OPENAI_PROFILE") {
            crate::login::openai::discard_unused(app, profile);
        }
        // 迁移只读旧凭据，删除 2.0 连接不会清空其他客户端或 1.x 的登录。
        if !self.legacy {
            for &field in secret_fields(&self.provider) {
                vault::delete(&self.credential_key(field))
            }
        }
    }
}
#[derive(Clone, Serialize, Deserialize)]
pub struct RingLevel {
    pub hour: u8,
    pub currency: String,
    pub maximum: Option<f64>,
}

impl RingLevel {
    fn valid(&self) -> bool {
        matches!(self.hour, 0 | 7 | 8) && self.maximum.is_none_or(|n| n.is_finite() && n > 0.)
    }
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct Prefs {
    pub active: String,
    pub widget_view: String,
    pub widget_window: String,
    pub theme: String,
    pub palettes: BTreeMap<String, BTreeMap<String, String>>,
    pub language: String,
    pub accent: String,
    pub opacity: u8,
    pub light_opacity: Option<u8>,
    pub dark_opacity: Option<u8>,
    pub light_transparency: u8,
    pub dark_transparency: u8,
    pub classic_opacity: u8,
    pub classic_transparency: u8,
    pub classic_accent: String,
    pub glass: bool,
    pub transparent: bool,
    pub windows_backdrop: String,
    pub glass_strength: u8,
    pub glass_depth: u8,
    pub background_opacity: u8,
    pub text_size: String,
    pub reduce_motion: String,
    pub sync_accent: bool,
    pub light_accent: String,
    pub dark_accent: String,
    pub minute_interval: u32,
    pub minute_chart: String,
    pub provider_order: Vec<String>,
    pub ring_order: Vec<String>,
    pub extra_pins: Option<Vec<String>>,
    pub ring_follow_theme: bool,
    pub ring_color: String,
    pub ring_colors: Values,
    pub ring_icons: Values,
    pub ring_segmented: bool,
    pub ring_recent: bool,
    pub ring_auto_fold: bool,
    pub ring_fold_quota: bool,
    pub ring_levels: BTreeMap<String, RingLevel>,
    pub ring_width: u32,
    pub floating: String,
    pub ball_reading: String,
    pub tray_reading: String,
    pub size: u32,
    pub edge_hide: bool,
    pub counterclockwise: bool,
    pub auto_collapse: bool,
    pub autostart: bool,
    pub interval: u64,
    pub auto_checkin: bool,
    pub checkin_time: String,
    pub checkin_weekdays: Vec<u32>,
    pub multi: bool,
    pub cc_switch: bool,
    pub alerts: bool,
    pub threshold: u8,
    pub recovery: bool,
    pub quiet: bool,
    pub quiet_start: String,
    pub quiet_end: String,
    pub forecast: bool,
    pub codex_archive: bool,
    pub updates: bool,
    pub reset_news: bool,
    pub task_monitor: crate::tasks::Preferences,
    pub pricing: crate::notices::Pricing,
    pub preview: bool,
    pub skipped: String,
    pub pet_preview: bool,
    pub pet_show_ball: bool,
    pub pets: Vec<String>,
    pub roots: BTreeMap<String, PathBuf>,
    pub disabled_clients: Vec<String>,
}
impl Default for Prefs {
    fn default() -> Self {
        Self {
            active: String::new(),
            widget_view: "limits".into(),
            widget_window: "normal".into(),
            theme: "system".into(),
            palettes: BTreeMap::new(),
            language: "system".into(),
            accent: "#3478F6".into(),
            opacity: 70,
            light_opacity: None,
            dark_opacity: None,
            light_transparency: 12,
            dark_transparency: 16,
            classic_opacity: 90,
            classic_transparency: 12,
            classic_accent: "#B7EAD4".into(),
            glass: true,
            transparent: false,
            windows_backdrop: "accent".into(),
            glass_strength: 35,
            glass_depth: 0,
            background_opacity: 28,
            text_size: "standard".into(),
            // 这里保存的是“减少动态效果”，关闭它才是默认播放动画。
            reduce_motion: "off".into(),
            sync_accent: false,
            light_accent: "#1F1E1C".into(),
            dark_accent: "#ECEBE8".into(),
            minute_interval: 5,
            minute_chart: "bar".into(),
            provider_order: Vec::new(),
            ring_order: Vec::new(),
            extra_pins: None,
            ring_follow_theme: true,
            ring_color: "#2F72E8".into(),
            ring_colors: Values::new(),
            ring_icons: Values::new(),
            ring_segmented: true,
            ring_recent: false,
            ring_auto_fold: false,
            ring_fold_quota: false,
            ring_levels: BTreeMap::new(),
            ring_width: 64,
            floating: "ball".into(),
            ball_reading: "primary".into(),
            tray_reading: "icon".into(),
            size: 88,
            edge_hide: true,
            counterclockwise: false,
            auto_collapse: true,
            autostart: false,
            interval: 60,
            auto_checkin: false,
            checkin_time: "10:05".into(),
            checkin_weekdays: (0..7).collect(),
            multi: false,
            cc_switch: true,
            alerts: false,
            threshold: 10,
            recovery: false,
            quiet: false,
            quiet_start: "22:00".into(),
            quiet_end: "08:00".into(),
            forecast: false,
            codex_archive: true,
            updates: true,
            reset_news: false,
            task_monitor: Default::default(),
            pricing: Default::default(),
            preview: false,
            skipped: String::new(),
            pet_preview: false,
            pet_show_ball: false,
            pets: Vec::new(),
            disabled_clients: vec![],
            roots: crate::usage::sources::default_roots(),
        }
    }
}

impl Prefs {
    fn valid_widget_view(&self) -> bool {
        matches!(self.widget_view.as_str(), "limits" | "home")
    }
}

#[derive(Default, Clone, Serialize, Deserialize)]
pub struct Config {
    #[serde(default)]
    pub model_prices: crate::usage::pricing::Prices,
    pub prefs: Prefs,
    pub accounts: Vec<Account>,
    #[serde(default)]
    pub dashboard: crate::dashboard::Options,
}
impl Config {
    fn restore_codex_home(&mut self, default: &Path, home: &Path) {
        // 仅旧的默认目录已经失效时跟随 CODEX_HOME，不覆盖用户单独配置的采集目录。
        let Some(root) = self.prefs.roots.get_mut("codex") else {
            return;
        };
        let has_logs =
            |p: &Path| p.join("sessions").is_dir() || p.join("archived_sessions").is_dir();
        if root == default
            && home.is_absolute()
            && home != default
            && !has_logs(root)
            && has_logs(home)
        {
            *root = home.to_owned();
        }
    }

    // 只补齐原默认采集范围，保留显式隔离的目录和停采选择。
    fn add_default_sources(&mut self, keys: &[&str]) {
        let defaults = Prefs::default();
        let p = &mut self.prefs;
        if ["codex", "claude", "antigravity", "zcode"]
            .iter()
            .all(|key| p.roots.get(*key) == defaults.roots.get(*key))
        {
            for &key in keys {
                p.roots
                    .entry(key.into())
                    .or_insert_with(|| defaults.roots[key].clone());
            }
        }
    }

    fn upgrade_widget(&mut self) {
        self.add_default_sources(&["dsh", "opencode", "workbuddy"]);
        let defaults = Prefs::default();
        let p = &mut self.prefs;
        // 旧版的蓝色为产品默认值。自定义主题、色板和经典主题均保留。
        if p.palettes.is_empty()
            && p.theme != "classic"
            && p.sync_accent
            && matches!(
                p.accent.to_ascii_lowercase().as_str(),
                "#2f72e8" | "#3478f6"
            )
        {
            p.theme = defaults.theme;
            p.sync_accent = false;
            p.light_accent = defaults.light_accent;
            p.dark_accent = defaults.dark_accent;
        }
        self.dashboard.use_monitor_defaults();
    }

    // 磁盘配置保留旧数据，所有窗口的首次读取与变更通知都只发送展示副本。
    pub(crate) fn window_snapshot(&self) -> Self {
        let mut snapshot = self.clone();
        snapshot.dashboard.clear_legacy_subscriptions();
        snapshot
    }

    pub fn enabled(&self, account: &Account) -> bool {
        account.pinned
            && (!account.profile || self.prefs.multi)
            && (!account.fields.contains_key("CC_SWITCH_ACCOUNT_ID") || self.prefs.cc_switch)
    }
    pub fn enabled_revision(&self, id: &str, revision: &str) -> bool {
        self.accounts
            .iter()
            .any(|a| a.id == id && a.revision == revision && self.enabled(a))
    }
    fn normalize(&mut self) {
        // 旧版 HOME 可以指向 auth.json，目录选择器也允许选中会话子目录。
        // 只修正本机采集根目录，不改账户的登录路径或独立配置。
        if let Some(root) = self.prefs.roots.get_mut("codex") {
            let name = root.file_name().unwrap_or_default();
            let session_dir = name.eq_ignore_ascii_case("sessions")
                || name.eq_ignore_ascii_case("archived_sessions");
            if root.is_absolute()
                && ((name.eq_ignore_ascii_case("auth.json") && root.is_file())
                    || (session_dir
                        && root.is_dir()
                        && !root.join("sessions").is_dir()
                        && !root.join("archived_sessions").is_dir()))
            {
                root.pop();
            }
        }
        // 旧版可能停在已移除的页面。只重置小窗入口，保留其余设置。
        if !self.prefs.valid_widget_view() {
            self.prefs.widget_view = "limits".into();
        }
        self.prefs.disabled_clients.sort_unstable();
        self.prefs.disabled_clients.dedup();
        self.prefs
            .ring_colors
            .retain(|id, _| self.accounts.iter().any(|a| &a.id == id));
        self.prefs.ring_icons.retain(|id, value| {
            self.accounts.iter().any(|a| &a.id == id) && valid_ring_icon(value)
        });
        self.prefs
            .ring_levels
            .retain(|id, level| level.valid() && self.accounts.iter().any(|a| &a.id == id));
        for account in &mut self.accounts {
            account.background = account.pinned;
        }
        if !self
            .accounts
            .iter()
            .any(|a| a.id == self.prefs.active && self.enabled(a))
        {
            self.prefs.active = self
                .accounts
                .iter()
                .find(|a| self.enabled(a))
                .map(|a| a.id.clone())
                .unwrap_or_default();
        }
    }
}
fn read_json(path: &Path) -> Option<Value> {
    if fs::metadata(path).ok()?.len() > 1024 * 1024 {
        return None;
    }
    serde_json::from_slice(&fs::read(path).ok()?).ok()
}
fn legacy(dir: &Path) -> Config {
    let old = read_json(&dir.join("config.json")).unwrap_or_default();
    let layout = read_json(&dir.join("panel-layout.json")).unwrap_or_default();
    let mut p = Prefs::default();
    let copy = |name: &str, field: &mut String| {
        if let Some(v) = old[name].as_str() {
            *field = v.into()
        }
    };
    copy("ACTIVE_PROVIDER", &mut p.active);
    copy("UI_THEME", &mut p.theme);
    copy("UI_LANGUAGE", &mut p.language);
    copy("UI_LIGHT_ACCENT_COLOR", &mut p.light_accent);
    copy("UI_DARK_ACCENT_COLOR", &mut p.dark_accent);
    p.sync_accent = old["UI_SYNC_ACCENT_COLOR"]
        .as_bool()
        .unwrap_or(p.sync_accent);
    p.glass = old["UI_GLASS_EFFECT"].as_bool().unwrap_or(true);
    // 1.x 两种主题各自保存不透明度。已安装的早期 2.0 若只有 opacity，前端继续沿用它。
    p.light_opacity = old["UI_LIGHT_PANEL_OPACITY"]
        .as_u64()
        .map(|n| n.clamp(70, 100) as u8);
    p.dark_opacity = old["UI_DARK_PANEL_OPACITY"]
        .as_u64()
        .map(|n| n.clamp(70, 100) as u8);
    p.light_transparency = old["UI_LIGHT_BASIC_TRANSPARENCY"]
        .as_u64()
        .unwrap_or(12)
        .min(25) as u8;
    p.dark_transparency = old["UI_DARK_BASIC_TRANSPARENCY"]
        .as_u64()
        .unwrap_or(16)
        .min(25) as u8;
    p.minute_interval = old["MINUTE_USAGE_INTERVAL_MINUTES"]
        .as_u64()
        .unwrap_or(5)
        .clamp(1, 60) as u32;
    if old["MINUTE_USAGE_CHART_TYPE"] == "line" {
        p.minute_chart = "line".into()
    }
    // 顶部平台和长按排序的细环在 1.x 分开保存。按平台标识继承顺序，包括尚未连接的快捷入口。
    let order = |key: &str| {
        layout[key]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(Value::as_str)
            .map(|id| {
                match id {
                    "gemini" | "gemini_web" => "antigravity",
                    _ => id,
                }
                .to_owned()
            })
            .collect::<Vec<_>>()
    };
    p.provider_order = order("pinned_providers");
    p.ring_order = order("light_ring_order");
    if !layout["pinned_providers"].is_array() {
        p.provider_order = vec!["codex".into(), "claude".into(), "cursor".into()];
    }
    p.ring_width = layout["light_ring_width"]
        .as_u64()
        .unwrap_or(p.ring_width as u64)
        .clamp(40, 120) as u32;
    if matches!(p.active.as_str(), "gemini" | "gemini_web") {
        p.active = "antigravity".into();
    }
    let opacity = if p.theme == "light" {
        "UI_LIGHT_PANEL_OPACITY"
    } else {
        "UI_DARK_PANEL_OPACITY"
    };
    p.opacity = old[opacity]
        .as_u64()
        .unwrap_or(p.opacity as u64)
        .clamp(70, 100) as u8;
    copy("FLOATING_STYLE", &mut p.floating);
    copy("FLOATING_RING_COLOR", &mut p.ring_color);
    p.ring_follow_theme = old["FLOATING_RING_FOLLOW_THEME"].as_bool().unwrap_or(true);
    copy("QUOTA_QUIET_START", &mut p.quiet_start);
    copy("QUOTA_QUIET_END", &mut p.quiet_end);
    copy(
        if p.theme == "light" {
            "UI_LIGHT_ACCENT_COLOR"
        } else {
            "UI_DARK_ACCENT_COLOR"
        },
        &mut p.accent,
    );
    p.interval = (old["REFRESH_INTERVAL"].as_u64().unwrap_or(60000) / 1000).clamp(5, 86400);
    p.size = old["WIDGET_COMPACT_SIZE"]
        .as_u64()
        .unwrap_or(88)
        .clamp(72, 124) as u32;
    p.threshold = old["QUOTA_ALERT_THRESHOLD"]
        .as_u64()
        .unwrap_or(10)
        .clamp(1, 50) as u8;
    for (name, field) in [
        ("ACCOUNT_PROFILES_ENABLED", &mut p.multi),
        ("CC_SWITCH_ENABLED", &mut p.cc_switch),
        ("EDGE_HIDE_ENABLED", &mut p.edge_hide),
        ("PANEL_AUTO_COLLAPSE_ON_DEACTIVATE", &mut p.auto_collapse),
        ("AUTO_START_ENABLED", &mut p.autostart),
        (
            "QUOTA_WEEKLY_RING_COUNTERCLOCKWISE",
            &mut p.counterclockwise,
        ),
        ("QUOTA_ALERT_ENABLED", &mut p.alerts),
        ("QUOTA_RECOVERY_ALERT_ENABLED", &mut p.recovery),
        ("QUOTA_QUIET_ENABLED", &mut p.quiet),
        ("QUOTA_FORECAST_ENABLED", &mut p.forecast),
        ("UPDATE_AUTO_CHECK_ENABLED", &mut p.updates),
    ] {
        if let Some(b) = old[name].as_bool() {
            *field = b
        }
    }
    if let Some(path) = old["CODEX_HOME"].as_str().filter(|v| !v.is_empty()) {
        p.roots.insert("codex".into(), path.into());
    }
    p.pricing.migrate(&old);
    p.reset_news = old["CODEX_RESET_ALERT_ENABLED"] == true;
    p.preview = old["UPDATE_CHANNEL"] == "prerelease";
    p.pet_preview = old["PET_UPDATE_CHANNEL"] == "prerelease";
    p.pet_show_ball = old["VPET_SHOW_BALL"] == true;
    if old["VPET_ENABLED"] == true {
        let layout = read_json(&dir.join("vpet/layout.json")).unwrap_or_default();
        p.pets
            .push(layout["character"].as_str().unwrap_or("vpet").to_owned());
        for (key, role) in [
            ("VPET_EXTRA_VPET_COUNT", "vpet"),
            ("VPET_EXTRA_WHALE_COUNT", "whale"),
            ("VPET_EXTRA_BAILONG_COUNT", "bailong"),
        ] {
            for _ in 0..old[key].as_u64().unwrap_or(0).min(12) {
                p.pets.push(role.into());
            }
        }
    }
    let contains = |items: &Value, item: &str| {
        items
            .as_array()
            .is_some_and(|a| a.iter().any(|i| i == item))
    };
    let mut accounts = Vec::new();
    for provider in PROVIDERS {
        if contains(&old["DISABLED_PROVIDER_IDS"], provider) {
            continue;
        }
        let fields: Values = public_fields(provider)
            .iter()
            .filter_map(|&field| {
                old[key(provider, field)]
                    .as_str()
                    .filter(|v| !v.is_empty())
                    .map(|v| (field.into(), v.into()))
            })
            .collect();
        let local = match provider {
            "codex" => p.roots["codex"].join("auth.json").is_file(),
            "cursor" => dirs::data_dir()
                .is_some_and(|d| d.join("Cursor/User/globalStorage/state.vscdb").is_file()),
            "claude" => {
                p.roots["claude"].join(".credentials.json").is_file()
                    || p.roots["claude"].join("tokenmeter-usage.json").is_file()
            }
            "antigravity" => {
                crate::google_local::hub(&p.roots["antigravity"]).is_some()
                    || crate::google_local::cli().is_some()
                    || dirs::home_dir()
                        .is_some_and(|d| d.join(".config/magpie/quotas.json").is_file())
                    || p.roots["antigravity"].join("oauth_creds.json").is_file()
                    || p.roots["antigravity"]
                        .join("antigravity-cli/tokenmeter-usage.json")
                        .is_file()
            }
            _ => false,
        };
        if fields.is_empty()
            && !local
            && !secret_fields(provider)
                .iter()
                .any(|f| vault::read(&key(provider, f)).is_some())
        {
            continue;
        }
        accounts.push(Account {
            id: provider.into(),
            provider: provider.into(),
            fields,
            legacy: true,
            revision: id(),
            pinned: p.provider_order.iter().any(|id| id == provider),
            ..Default::default()
        });
    }
    if let Some(pins) = layout["pinned_providers"].as_array() {
        // 继承用户的排序，避免导入后被注册表顺序覆盖。
        accounts.sort_by_key(|account| {
            pins.iter()
                .position(|id| id == &account.provider)
                .unwrap_or(usize::MAX)
        });
    }
    if let Some(list) =
        read_json(&dir.join("account-profiles.json")).and_then(|v| v.as_array().cloned())
    {
        for entry in list {
            let get = |field: &str| entry[field].as_str().unwrap_or_default().to_owned();
            let mut provider = get("provider");
            if matches!(provider.as_str(), "gemini" | "gemini_web") {
                provider = "antigravity".into();
            }
            let identifier = get("id");
            if accounts.iter().any(|a| a.id == identifier) {
                continue;
            }
            let revision = get("revision");
            if !PROVIDERS.contains(&provider.as_str())
                || [&identifier, &revision]
                    .iter()
                    .any(|v| v.len() != 32 || !v.bytes().all(|c| c.is_ascii_hexdigit()))
            {
                continue;
            }
            let fields = public_fields(&provider)
                .iter()
                .filter_map(|&field| {
                    let source = if entry["provider"] == "gemini_web" && field == "WEB_MAGPIE_USER"
                    {
                        "MAGPIE_USER"
                    } else {
                        field
                    };
                    if entry["provider"] == "gemini_web" && field == "MAGPIE_USER" {
                        return None;
                    }
                    entry["fields"][source]
                        .as_str()
                        .filter(|v| !v.is_empty())
                        .map(|v| (field.into(), v.into()))
                })
                .collect();
            // 1.x 的额外账户没有独立的显示开关，沿用原先的细环选择。
            let pinned = contains(&old["BACKGROUND_PROFILE_IDS"], &identifier);
            accounts.push(Account {
                id: identifier,
                name: get("name"),
                provider,
                fields,
                legacy: true,
                revision,
                pinned,
                profile: true,
                ..Default::default()
            });
        }
    }
    p.extra_pins = Some(
        p.provider_order
            .iter()
            .filter(|key| {
                PROVIDERS.contains(&key.as_str())
                    && !contains(&old["DISABLED_PROVIDER_IDS"], key)
                    && !accounts.iter().any(|a| !a.profile && &a.provider == *key)
            })
            .cloned()
            .collect(),
    );
    Config {
        prefs: p,
        accounts,
        model_prices: Default::default(),
        dashboard: Default::default(),
    }
}

pub struct Store {
    pub dir: PathBuf,
    pub config: Mutex<Config>,
}
impl Store {
    pub fn open() -> Result<Shared, String> {
        let roaming = dirs::data_dir()
            .ok_or("无法定位用户目录")?
            .join("TokenSpider");
        let location = read_json(&roaming.join("location.json")).unwrap_or_default();
        let installed = std::env::current_exe()
            .ok()
            .and_then(|p| p.parent().map(|p| p.join("data")))
            .filter(|_| !cfg!(debug_assertions));
        let dir = location["data_dir"]
            .as_str()
            .map(PathBuf::from)
            .filter(|p| p.is_absolute())
            .or_else(|| {
                installed.clone().filter(|p| {
                    p.join("tokenmeter-v2.json").is_file() || p.join("config.json").is_file()
                })
            })
            .unwrap_or_else(|| {
                if roaming.join("tokenmeter-v2.json").exists()
                    || roaming.join("config.json").exists()
                {
                    roaming.clone()
                } else {
                    installed.unwrap_or(roaming)
                }
            });
        let dir = crate::storage::resolve(dir)?;
        fs::create_dir_all(&dir).map_err(|_| "数据目录不可写")?;
        let path = dir.join("tokenmeter-v2.json");
        let mut config: Config = if path.exists() {
            let raw = read_json(&path).ok_or("无法读取 2.0 设置")?;
            let upgrade = raw["prefs"].get("widget_view").is_none();
            let mut config: Config =
                serde_json::from_value(raw).map_err(|_| "设置格式不兼容，请保留原文件")?;
            if upgrade {
                config.upgrade_widget();
            } else if !config.prefs.roots.contains_key("workbuddy") {
                config.add_default_sources(&["workbuddy"]);
            }
            config
        } else {
            legacy(&dir)
        };
        if let (Some(user), Some(home)) = (dirs::home_dir(), std::env::var_os("CODEX_HOME")) {
            config.restore_codex_home(&user.join(".codex"), Path::new(&home));
        }
        config
            .accounts
            .retain(|account| PROVIDERS.contains(&account.provider.as_str()));
        // 已存的当前账户可能处于隐藏状态，启动时也要选取可见账户。
        config.normalize();
        for account in &mut config.accounts {
            if let Some(record) = &mut account.checkin {
                record.recover_interrupted();
            }
        }
        // 旧的胶囊样式已移除，加载后映射到悬浮球，避免下次保存其他设置时校验失败。
        if config.prefs.floating == "pill" {
            config.prefs.floating = "ball".into();
        }
        // 角色也可以在主桌宠右键菜单切换；重启时沿用宿主最后保存的选择。
        if let Some(first) = config.prefs.pets.first_mut() {
            if let Some(layout) = read_json(&dir.join("vpet/layout.json")) {
                if let Some(role) = layout["character"]
                    .as_str()
                    .filter(|r| matches!(*r, "vpet" | "whale" | "bailong"))
                {
                    let folder = if role == "vpet" { "vup" } else { role };
                    if dir
                        .join("extensions/vpet/resources/pet")
                        .join(folder)
                        .is_dir()
                    {
                        *first = role.into();
                    }
                }
            }
        }
        let store = Arc::new(Self {
            dir,
            config: Mutex::new(config),
        });
        if !path.exists() {
            store.save(&store.snapshot())?
        }
        Ok(store)
    }
    fn save(&self, value: &Config) -> Result<(), String> {
        let path = self.dir.join("tokenmeter-v2.json");
        let tmp = path.with_extension("json.tmp");
        let data = serde_json::to_vec_pretty(value).map_err(|_| "设置序列化失败")?;
        if data.len() > 1024 * 1024 {
            return Err("设置过大".into());
        }
        fs::write(&tmp, data)
            .and_then(|_| fs::rename(tmp, path))
            .map_err(|_| "无法原子保存设置".into())
    }
    pub fn snapshot(&self) -> Config {
        self.config.lock().unwrap().clone()
    }

    pub(crate) fn save_prices(&self, prices: crate::usage::pricing::Prices) -> Result<(), String> {
        let mut state = self.config.lock().map_err(|_| "设置不可用")?;
        let previous = std::mem::replace(&mut state.model_prices, prices);
        if let Err(e) = self.save(&state) {
            state.model_prices = previous;
            return Err(e);
        }
        Ok(())
    }
    // 仅更新仪表盘显示项，不广播全局配置，也不触发账户或任务配置的副作用。
    pub(crate) fn save_dashboard(&self, options: crate::dashboard::Options) -> Result<(), String> {
        let mut state = self.config.lock().map_err(|_| "设置不可用")?;
        let previous = std::mem::replace(&mut state.dashboard, options);
        if let Err(error) = self.save(&state) {
            state.dashboard = previous;
            return Err(error);
        }
        Ok(())
    }
    pub(crate) fn update(
        &self,
        app: &AppHandle,
        edit: impl FnOnce(&mut Config) -> Result<(), String>,
    ) -> Result<(), String> {
        let mut state = self.config.lock().map_err(|_| "设置不可用")?;
        let mut next = state.clone();
        edit(&mut next)?;
        next.normalize();
        let tasks_changed = crate::tasks::AVAILABLE
            && next.prefs.task_monitor.codex.enabled != state.prefs.task_monitor.codex.enabled;
        let sources_changed = crate::tasks::AVAILABLE
            && next.prefs.task_monitor.sources != state.prefs.task_monitor.sources;
        let sources_inbox = if sources_changed {
            crate::tasks::sources::prepare(
                app,
                &next.prefs.task_monitor,
                Some(&state.prefs.task_monitor),
            )?
        } else {
            None
        };
        // 先确认扩展可用，保存失败时自动释放尚未启用的接收端。
        let inbox = if tasks_changed && next.prefs.task_monitor.codex.enabled {
            Some(crate::tasks::open(app)?)
        } else {
            None
        };
        if next.prefs.autostart != state.prefs.autostart {
            autostart(next.prefs.autostart)?;
        }
        if let Err(error) = self.save(&next) {
            if next.prefs.autostart != state.prefs.autostart {
                let _ = autostart(state.prefs.autostart);
            }
            return Err(error);
        }
        let roots_changed = next.prefs.roots != state.prefs.roots
            || next.prefs.disabled_clients != state.prefs.disabled_clients;
        *state = next;
        if tasks_changed {
            crate::tasks::configure(app, inbox);
        }
        if sources_changed {
            crate::tasks::sources::configure(app, &state.prefs.task_monitor, sources_inbox);
        }
        if let Some(workers) = app.try_state::<WorkerSignals>() {
            workers.notify();
        }
        let view = state.window_snapshot();
        for label in ["main", "floating", "ring-details", "task-dock"] {
            let _ = app.emit_to(label, "configuration", &view);
        }
        let _ = app.emit_to(crate::dashboard::LABEL, "dashboard-state", ());
        if roots_changed {
            crate::usage::rate::sources_changed(app, state.prefs.usage_roots());
            for label in ["main", crate::dashboard::LABEL] {
                let _ = app.emit_to(label, "dashboard-usage", ());
            }
        }
        Ok(())
    }
}
fn autostart(enabled: bool) -> Result<(), String> {
    use winreg::{enums::HKEY_CURRENT_USER, RegKey};
    let (run, _) = RegKey::predef(HKEY_CURRENT_USER)
        .create_subkey(r"Software\Microsoft\Windows\CurrentVersion\Run")
        .map_err(|_| "无法访问启动项")?;
    let path = std::env::current_exe().map_err(|_| "无法定位程序")?;
    if enabled {
        run.set_value("TokenMeter", &format!("\"{}\"", path.display()))
            .map_err(|_| "无法保存启动项")?;
    } else if let Err(e) = run.delete_value("TokenMeter") {
        if e.kind() != std::io::ErrorKind::NotFound {
            return Err("无法取消启动项".into());
        }
    }
    Ok(())
}
#[tauri::command]
pub fn configuration(store: State<Shared>) -> Config {
    store.config.lock().unwrap().window_snapshot()
}

// WebView2 的窗口创建不能从同步 IPC 回调等待 UI 线程。失败时不写入无法显示的样式。
#[tauri::command(async)]
pub fn save_preferences(app: AppHandle, store: State<Shared>, patch: Value) -> Result<(), String> {
    if matches!(
        patch.get("floating").and_then(Value::as_str),
        Some("ball" | "light_ring")
    ) {
        crate::ensure_floating(&app)?;
    }
    store.update(&app, |config| {
        let mut v = serde_json::to_value(&config.prefs).map_err(|_| "设置异常")?;
        for (key, value) in patch.as_object().ok_or("设置格式无效")? {
            if !crate::tasks::AVAILABLE && key == "task_monitor" {
                continue;
            }
            if v.get(key).is_none() {
                return Err("未知设置".into());
            }
            v[key] = value.clone();
        }
        let mut p: Prefs = serde_json::from_value(v).map_err(|_| "设置格式无效")?;
        if patch.get("disabled_clients").is_some()
            && p.disabled_clients
                .iter()
                .any(|id| !USAGE_CLIENTS.contains(&id.as_str()))
        {
            return Err("未知采集来源".into());
        }
        // 只有安装扩展能安排首次自动开启，普通设置写入不可重新安排。
        let previous = &config.prefs.task_monitor.codex;
        p.task_monitor.codex.auto_enable =
            previous.auto_enable && previous.enabled == p.task_monitor.codex.enabled;
        if !p.pricing.valid()
            || !p.valid_widget_view()
            || !matches!(p.widget_window.as_str(), "normal" | "desktop" | "floating")
            || p.pets.len() > 36
            || p.pets
                .iter()
                .any(|r| !matches!(r.as_str(), "vpet" | "whale" | "bailong"))
            || !(5..=86400).contains(&p.interval)
            || !(72..=124).contains(&p.size)
            || !(1..=50).contains(&p.threshold)
            || !(70..=100).contains(&p.opacity)
            || [p.light_opacity, p.dark_opacity]
                .into_iter()
                .flatten()
                .any(|v| !(70..=100).contains(&v))
            || p.light_transparency > 25
            || p.dark_transparency > 25
            || p.classic_transparency > 25
            || !(70..=100).contains(&p.classic_opacity)
            || !valid_windows_backdrop(&p.windows_backdrop)
            || p.glass_strength > 100
            || p.glass_depth > 100
            || p.background_opacity > 100
            || !matches!(p.text_size.as_str(), "standard" | "larger" | "largest")
            || !matches!(p.reduce_motion.as_str(), "system" | "on" | "off")
            || !(1..=60).contains(&p.minute_interval)
            || !matches!(p.minute_chart.as_str(), "bar" | "line")
            || !(40..=120).contains(&p.ring_width)
            || p.ring_icons.values().any(|value| !valid_ring_icon(value))
            || p.ring_levels.values().any(|level| !level.valid())
            || p.palettes.iter().any(|(preset, colors)| {
                !matches!(preset.as_str(), "light" | "dark" | "classic")
                    || colors.len() != 4
                    || colors
                        .keys()
                        .any(|k| !matches!(k.as_str(), "bg" | "text" | "muted" | "chart"))
            })
            || [
                &p.light_accent,
                &p.dark_accent,
                &p.classic_accent,
                &p.ring_color,
                &p.accent,
            ]
            .into_iter()
            .chain(p.palettes.values().flat_map(|palette| palette.values()))
            .chain(p.ring_colors.values().filter(|c| c.as_str() != "auto"))
            .any(|color| {
                color.len() != 7
                    || !color.starts_with('#')
                    || !color[1..].bytes().all(|b| b.is_ascii_hexdigit())
            })
            || !matches!(p.floating.as_str(), "ball" | "light_ring" | "hidden")
            || !matches!(
                p.ball_reading.as_str(),
                "primary" | "weekly" | "lowest" | "balance"
            )
            || !matches!(
                p.tray_reading.as_str(),
                "icon" | "primary" | "weekly" | "lowest" | "balance"
            )
            || !matches!(p.theme.as_str(), "dark" | "light" | "system" | "classic")
            || p.checkin_time.len() != 5
            || p.checkin_weekdays.is_empty()
            || p.checkin_weekdays.iter().any(|day| *day > 6)
            || [&p.quiet_start, &p.quiet_end, &p.checkin_time]
                .iter()
                .any(|s| chrono::NaiveTime::parse_from_str(s, "%H:%M").is_err())
        {
            return Err("请检查设置值的范围".into());
        }
        config.prefs = p;
        Ok(())
    })
}

#[tauri::command]
pub fn account_options(
    app: AppHandle,
    store: State<Shared>,
    id: String,
    pinned: Option<bool>,
    position: Option<usize>,
) -> Result<(), String> {
    store.update(&app, |config| {
        let index = config
            .accounts
            .iter()
            .position(|a| a.id == id)
            .ok_or("连接不存在")?;
        let mut item = config.accounts.remove(index);
        if let Some(p) = pinned {
            item.pinned = p
        }
        config
            .accounts
            .insert(position.unwrap_or(index).min(config.accounts.len()), item);
        Ok(())
    })
}
#[tauri::command]
pub fn save_connection(
    app: AppHandle,
    store: State<Shared>,
    account_id: Option<String>,
    provider: String,
    name: String,
    fields: Values,
    pinned: Option<bool>,
) -> Result<(), String> {
    if !PROVIDERS.contains(&provider.as_str()) {
        return Err("未知平台".into());
    }
    let mut created = None;
    let mut previous = None;
    let result = store.update(&app, |config| {
        let index = account_id.as_ref().and_then(|key| {
            config
                .accounts
                .iter()
                .position(|a| &a.id == key && a.provider == provider)
        });
        if account_id.is_some() && index.is_none() {
            return Err("原连接不存在".into());
        }
        previous = index.map(|i| config.accounts[i].clone());
        let mut account = previous.clone().unwrap_or_else(|| Account {
            id: id(),
            provider: provider.clone(),
            pinned: pinned.unwrap_or(true),
            profile: config
                .accounts
                .iter()
                .any(|a| a.provider == provider && !a.profile),
            ..Default::default()
        });
        if index.is_none() && account.profile && !config.prefs.multi {
            return Err("请先启用多账户".into());
        }
        account.name = name.trim().chars().take(80).collect();
        account.fields = fields
            .iter()
            .filter(|(k, v)| public_fields(&provider).contains(&k.as_str()) && !v.trim().is_empty())
            .map(|(k, v)| (k.clone(), v.trim().into()))
            .collect();
        account.revision = id();
        account.checkin = None;
        account.legacy = false;
        let old = previous.as_ref().map(Account::values).unwrap_or_default();
        created = Some(account.clone());
        // 新版本密钥全部写入成功后才切换公开元数据，保存失败保留上次连接。
        for &field in secret_fields(&provider) {
            if provider == "openai" && account.fields.contains_key("OPENAI_PROFILE") {
                break;
            }
            if let Some(value) = fields
                .get(field)
                .or_else(|| old.get(field))
                .map(|s| s.trim())
                .filter(|v| !v.is_empty())
            {
                vault::write(&account.credential_key(field), value)?;
            }
        }
        if let Some(i) = index {
            // 编辑已有连接不应切换正在查看的平台。
            config.accounts[i] = account
        } else {
            if let Some(pins) = config.prefs.extra_pins.as_mut() {
                pins.retain(|id| id != &provider);
            }
            if account.pinned {
                config.prefs.active = account.id.clone();
            }
            config.accounts.push(account)
        }
        Ok(())
    });
    if let Some(obsolete) = if result.is_ok() { previous } else { created } {
        obsolete.cleanup(&app)
    }
    result
}
#[tauri::command]
pub fn remove_connection(app: AppHandle, store: State<Shared>, id: String) -> Result<(), String> {
    let mut deleted = None;
    store.update(&app, |config| {
        let i = config
            .accounts
            .iter()
            .position(|a| a.id == id)
            .ok_or("连接不存在")?;
        deleted = Some(config.accounts.remove(i));
        Ok(())
    })?;
    if let Some(account) = deleted {
        account.cleanup(&app)
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn background_workers_coalesce_changes_without_losing_a_wakeup() {
        let signals = WorkerSignals::default();
        let (manual, first) = signals.subscribe();
        let (_, second) = signals.subscribe();
        signals.notify();
        signals.notify();
        assert!(first.try_recv().is_ok() && first.try_recv().is_err());
        assert!(second.try_recv().is_ok() && second.try_recv().is_err());
        manual.try_send(()).unwrap();
        assert!(first.try_recv().is_ok());
        assert!(second.try_recv().is_err());
        drop(second);
        signals.notify();
        assert!(first.try_recv().is_ok());
    }

    #[test]
    fn removed_widget_views_are_invalid_for_writes_and_restore_only_the_landing_page() {
        for view in [
            "accounts",
            "tool",
            "model",
            "project",
            "session",
            "device",
            "trends",
            "subscriptions",
        ] {
            let mut config: Config = serde_json::from_value(json!({
                "prefs": {
                    "widget_view": view, "disabled_clients": ["claude"], "roots": {"codex":"D:/example"},
                    "task_monitor": {"codex":{"enabled":true}}
                },
                "accounts": [],
                "dashboard": {
                    "subscriptions":[{"id":"sample","provider":"codex","kind":"subscription","amountMinor":2000}],
                    "subscriptions_updated_at":"2026-12-25T12:00:00.000Z"
                }
            })).unwrap();
            assert!(!config.prefs.valid_widget_view());
            let mut expected = serde_json::to_value(&config).unwrap();
            expected["prefs"]["widget_view"] = json!("limits");
            config.normalize();
            assert_eq!(serde_json::to_value(config).unwrap(), expected);
        }
        for view in ["limits", "home"] {
            let mut config = Config::default();
            config.prefs.widget_view = view.into();
            assert!(config.prefs.valid_widget_view());
            config.normalize();
            assert_eq!(config.prefs.widget_view, view);
        }
    }

    #[test]
    fn codex_home_follows_a_move_without_replacing_a_custom_directory() {
        let dir = tempfile::tempdir().unwrap();
        let default = dir.path().join("old/.codex");
        let moved = dir.path().join("新位置/Codex");
        let custom = dir.path().join("custom");
        let mut cfg = Config::default();
        let set = |cfg: &mut Config, path: &Path| {
            cfg.prefs.roots.insert("codex".into(), path.to_owned());
            cfg.restore_codex_home(&default, &moved);
            cfg.normalize();
        };
        set(&mut cfg, &default);
        assert_eq!(cfg.prefs.roots["codex"], default);
        for name in ["sessions", "archived_sessions"] {
            fs::create_dir_all(moved.join(name)).unwrap();
            set(&mut cfg, &moved.join(name));
            assert_eq!(cfg.prefs.usage_roots()["codex"], moved);
        }
        for name in ["auth.json", "AUTH.JSON", "different.json"] {
            let file = moved.join(name);
            fs::write(&file, "{}").unwrap();
            set(&mut cfg, &file);
            cfg.normalize();
            let expected = if name == "different.json" {
                &file
            } else {
                &moved
            };
            assert_eq!(&cfg.prefs.roots["codex"], expected);
        }
        let named_dir = custom.join("auth.json");
        fs::create_dir_all(&named_dir).unwrap();
        set(&mut cfg, &named_dir);
        assert_eq!(cfg.prefs.roots["codex"], named_dir);
        set(&mut cfg, &default);
        assert_eq!(cfg.prefs.roots["codex"], moved);
        set(&mut cfg, &custom);
        assert_eq!(cfg.prefs.roots["codex"], custom);
        fs::create_dir_all(default.join("sessions")).unwrap();
        set(&mut cfg, &default);
        assert_eq!(cfg.prefs.roots["codex"], default);
        fs::create_dir_all(custom.join("sessions/sessions")).unwrap();
        set(&mut cfg, &custom.join("sessions"));
        assert_eq!(cfg.prefs.roots["codex"], custom.join("sessions"));
    }

    #[test]
    fn collection_choices_keep_shared_directories_and_unconfigured_clients_separate() {
        let mut prefs: Prefs = serde_json::from_value(json!({
            "roots":{"antigravity":"D:/local/shared","claude":"C:/local/custom"}
        }))
        .unwrap();
        let saved = prefs.roots.clone();
        assert!(prefs.disabled_clients.is_empty());
        assert_eq!(prefs.usage_roots().len(), 3);
        assert_eq!(prefs.usage_roots()["gemini"], saved["antigravity"]);
        prefs.disabled_clients = vec!["antigravity".into(), "codex".into()];
        let active = prefs.usage_roots();
        assert_eq!(active.len(), 2);
        assert_eq!(active["gemini"], saved["antigravity"]);
        assert_eq!(active["claude"], saved["claude"]);
        let partial = BTreeMap::from([("antigravity".into(), saved["antigravity"].clone())]);
        assert_eq!(
            prefs.usage_subset(partial.clone()).keys().next().unwrap(),
            "gemini"
        );
        prefs.disabled_clients = vec!["gemini".into()];
        assert_eq!(prefs.usage_subset(partial.clone()), partial);
        assert!(!prefs.usage_roots().contains_key("gemini"));
        prefs.disabled_clients = USAGE_CLIENTS.iter().map(|s| s.to_string()).collect();
        assert!(prefs.usage_roots().is_empty());
        assert_eq!(prefs.roots, saved);
        prefs.disabled_clients.clear();
        prefs.roots.insert("gemini".into(), "C:/separate".into());
        assert_eq!(prefs.usage_roots()["gemini"], Path::new("C:/separate"));
        assert!(!prefs.usage_subset(partial).contains_key("gemini"));
        assert!(prefs.usage_subset(BTreeMap::new()).is_empty());
    }

    #[test]
    fn collection_choices_round_trip_without_disabling_accounts_tasks_or_archiving() {
        let temp = tempfile::tempdir().unwrap();
        let mut config = Config::default();
        config.prefs.roots = BTreeMap::from([("codex".into(), temp.path().join("custom"))]);
        config.prefs.disabled_clients = vec!["codex".into(), "dsh".into(), "codex".into()];
        config.prefs.task_monitor.codex.enabled = true;
        config.accounts.push(Account {
            id: "example".into(),
            revision: "r".into(),
            provider: "codex".into(),
            pinned: true,
            ..Default::default()
        });
        config.normalize();
        let store = Store {
            dir: temp.path().to_path_buf(),
            config: Mutex::new(config.clone()),
        };
        store.save(&config).unwrap();
        let saved: Config =
            serde_json::from_value(read_json(&store.dir.join("tokenmeter-v2.json")).unwrap())
                .unwrap();
        assert_eq!(saved.prefs.disabled_clients, ["codex", "dsh"]);
        assert_eq!(saved.prefs.roots, config.prefs.roots);
        assert!(saved.prefs.usage_roots().is_empty());
        assert!(saved.enabled_revision("example", "r"));
        assert!(saved.prefs.task_monitor.codex.enabled && saved.prefs.codex_archive);
    }

    #[test]
    fn widget_upgrade_completes_the_old_default_sources_and_shared_theme() {
        let mut config: Config = serde_json::from_value(json!({
            "prefs": { "sync_accent": true, "accent": "#3478F6", "theme": "dark" },
            "accounts": [],
            "dashboard": { "ribbon": "tokens", "theme": "light", "heatmap_metric": "cost" }
        }))
        .unwrap();
        config.prefs.roots.remove("opencode");
        config.prefs.roots.remove("dsh");
        config.prefs.roots.remove("workbuddy");
        config.upgrade_widget();
        let defaults = Prefs::default();
        assert_eq!(config.prefs.roots, defaults.roots);
        assert_eq!(config.prefs.widget_view, "limits");
        assert_eq!(config.prefs.theme, "system");
        assert!(!config.prefs.sync_accent);
        assert_eq!(config.prefs.light_accent, defaults.light_accent);
        assert_eq!(config.prefs.dark_accent, defaults.dark_accent);
        let display = serde_json::to_value(config.dashboard).unwrap();
        assert_eq!(display["ribbon"], "tools");
        assert_eq!(display["theme"], "inherit");
        assert_eq!(display["heatmap_metric"], "tokens");
    }

    #[test]
    fn widget_upgrade_preserves_intentional_source_and_color_choices() {
        let mut config: Config = serde_json::from_value(json!({
            "prefs": { "roots": { "codex": "D:/local" }, "sync_accent": true,
                "accent": "#ab7721", "theme": "dark", "windows_backdrop": "mica" },
            "accounts": [],
            "dashboard": { "theme": "dark", "backdrop": "acrylic", "stage": "2d" }
        }))
        .unwrap();
        let roots = config.prefs.roots.clone();
        config.upgrade_widget();
        assert_eq!(config.prefs.roots, roots);
        assert_eq!(config.prefs.theme, "dark");
        assert!(config.prefs.sync_accent);
        assert_eq!(config.prefs.accent, "#ab7721");
        assert_eq!(config.prefs.windows_backdrop, "mica");
        let display = serde_json::to_value(config.dashboard).unwrap();
        assert_eq!(display["theme"], "dark");
        assert_eq!(display["backdrop"], "acrylic");
        assert_eq!(display["stage"], "2d");
    }

    #[test]
    fn frosted_is_optional_and_preserves_existing_backdrop_choices() {
        let mut prefs: Prefs = serde_json::from_value(json!({})).unwrap();
        assert_eq!(prefs.windows_backdrop, "accent");
        for style in ["acrylic", "accent", "mica", "mica-alt", "frosted"] {
            prefs.windows_backdrop = style.into();
            let value: Prefs =
                serde_json::from_value(serde_json::to_value(&prefs).unwrap()).unwrap();
            assert_eq!(value.windows_backdrop, style);
            assert!(valid_windows_backdrop(&value.windows_backdrop));
        }
        for invalid in ["inherit", "solid", "other"] {
            assert!(!valid_windows_backdrop(invalid));
        }
    }

    #[test]
    fn classic_theme_round_trip_preserves_legacy_colors() {
        let dir = tempfile::tempdir().unwrap();
        let mut config: Config = serde_json::from_value(json!({
            "prefs":{"theme":"system","sync_accent":false,"light_accent":"#123456",
                "dark_accent":"#abcdef","dark_opacity":76,"light_opacity":82},
            "accounts":[]
        }))
        .unwrap();
        assert_eq!(config.prefs.theme, "system");
        assert_eq!(config.prefs.classic_accent, "#B7EAD4");
        assert_eq!(config.prefs.classic_opacity, 90);
        assert_eq!(config.prefs.text_size, "standard");
        assert_eq!(config.prefs.reduce_motion, "off");
        assert!(config.prefs.palettes.is_empty());
        assert_eq!(config.prefs.windows_backdrop, "accent");
        assert_eq!(config.prefs.background_opacity, 28);
        config.prefs.text_size = "largest".into();
        config.prefs.reduce_motion = "on".into();
        config.prefs.windows_backdrop = "mica-alt".into();
        config.prefs.theme = "classic".into();
        config.prefs.classic_accent = "#99FFEE".into();
        config.prefs.classic_opacity = 94;
        let store = Store {
            dir: dir.path().into(),
            config: Default::default(),
        };
        store.save(&config).unwrap();
        let saved: Config =
            serde_json::from_value(read_json(&dir.path().join("tokenmeter-v2.json")).unwrap())
                .unwrap();
        assert_eq!(saved.prefs.theme, "classic");
        assert_eq!(saved.prefs.classic_accent, "#99FFEE");
        assert_eq!(saved.prefs.classic_opacity, 94);
        assert_eq!(saved.prefs.text_size, "largest");
        assert_eq!(saved.prefs.reduce_motion, "on");
        assert_eq!(saved.prefs.windows_backdrop, "mica-alt");
        assert!(!saved.prefs.sync_accent);
        assert_eq!(saved.prefs.dark_accent, "#abcdef");
        assert_eq!(saved.prefs.light_accent, "#123456");
        assert_eq!(saved.prefs.dark_opacity, Some(76));
        assert_eq!(saved.prefs.light_opacity, Some(82));
    }

    #[test]
    fn custom_palette_round_trips_for_all_theme_and_sync_combinations() {
        let dir = tempfile::tempdir().unwrap();
        let store = Store {
            dir: dir.path().to_owned(),
            config: Default::default(),
        };
        for theme in ["system", "light", "dark", "classic"] {
            for sync in [true, false] {
                for preset in ["light", "dark", "classic"] {
                    let mut config = Config::default();
                    let p = &mut config.prefs;
                    p.theme = theme.into();
                    p.sync_accent = sync;
                    p.accent = "#3478F6".into();
                    p.light_accent = "#123456".into();
                    p.dark_accent = if sync { "#123456" } else { "#abcdef" }.into();
                    p.palettes.insert(
                        preset.into(),
                        BTreeMap::from([
                            ("bg".into(), "#010203".into()),
                            ("text".into(), "#ffffff".into()),
                            ("muted".into(), "#556677".into()),
                            ("chart".into(), "#ff8844".into()),
                        ]),
                    );
                    store.save(&config).unwrap();
                    let mut saved: Config = serde_json::from_value(
                        read_json(&dir.path().join("tokenmeter-v2.json")).unwrap(),
                    )
                    .unwrap();
                    // 即使主色碰巧等于旧版默认蓝色，只要有自定义色板就不能被启动迁移重置。
                    saved.upgrade_widget();
                    assert_eq!(saved.prefs.theme, theme);
                    assert_eq!(saved.prefs.sync_accent, sync);
                    assert_eq!(saved.prefs.light_accent, config.prefs.light_accent);
                    assert_eq!(saved.prefs.dark_accent, config.prefs.dark_accent);
                    assert_eq!(saved.prefs.palettes, config.prefs.palettes);
                }
            }
        }
    }

    #[test]
    fn ring_waterline_settings_follow_account_and_reject_invalid_maxima() {
        let limit = |hour, maximum| RingLevel {
            hour,
            currency: "CNY".into(),
            maximum,
        };
        assert!(limit(0, None).valid() && limit(7, None).valid() && limit(8, None).valid());
        assert!(!limit(9, None).valid());
        for value in [0., -1., f64::NAN, f64::INFINITY] {
            assert!(!limit(8, Some(value)).valid());
        }
        let mut cfg = Config::default();
        cfg.accounts.push(Account {
            id: "a".into(),
            provider: "deepseek".into(),
            ..Default::default()
        });
        cfg.prefs
            .ring_levels
            .insert("a".into(), limit(7, Some(29.99)));
        cfg.prefs.ring_levels.insert("other".into(), limit(8, None));
        cfg.normalize();
        let saved: Prefs =
            serde_json::from_value(serde_json::to_value(cfg.prefs).unwrap()).unwrap();
        assert_eq!(saved.ring_levels.len(), 1);
        assert_eq!(saved.ring_levels["a"].maximum, Some(29.99));
        assert_eq!(saved.ring_levels["a"].hour, 7);
    }

    #[test]
    fn ring_icons_are_local_and_follow_account_ids() {
        let mut config = Config::default();
        assert!(config.prefs.ring_icons.is_empty());
        for id in ["one", "two"] {
            config.accounts.push(Account {
                id: id.into(),
                provider: "workbuddy".into(),
                ..Default::default()
            });
        }
        let png = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
        config.prefs.ring_icons = Values::from([
            ("one".into(), png.into()),
            ("two".into(), "deepseek".into()),
            ("gone".into(), "logo".into()),
        ]);
        config.normalize();
        let saved: Prefs =
            serde_json::from_value(serde_json::to_value(config.prefs).unwrap()).unwrap();
        assert_eq!(saved.ring_icons.len(), 2);
        assert_eq!(saved.ring_icons["one"], png);
        assert_eq!(saved.ring_icons["two"], "deepseek");
        assert!(valid_ring_icon("logo"));
        for invalid in [
            "file:///x.png",
            "https://example.org/x",
            "data:image/svg+xml;base64,AA==",
            "data:image/png;base64,broken",
            "unknown",
        ] {
            assert!(!valid_ring_icon(invalid));
        }
        assert!(!valid_ring_icon(&format!("{png}{}", "a".repeat(32768))));
    }

    #[test]
    fn rail_preferences_support_old_settings_and_follow_account_ids() {
        let mut config: Config = serde_json::from_value(json!({
            "prefs":{"ring_color":"#778899"},
            "accounts":[{"id":"profile-1","provider":"codex","name":"","revision":"r",
                "fields":{},"pinned":false,"background":false,"profile":true,"legacy":false}]
        }))
        .unwrap();
        assert!(config.prefs.ring_segmented);
        assert!(config.prefs.ring_colors.is_empty());
        assert!(!config.prefs.ring_auto_fold);
        assert!(!config.prefs.ring_fold_quota);
        assert_eq!(config.prefs.ring_width, 64);
        config.prefs.ring_auto_fold = true;
        config.prefs.ring_fold_quota = true;
        config.prefs.ring_width = 42;
        config.prefs.ring_segmented = false;
        config
            .prefs
            .ring_colors
            .insert("profile-1".into(), "auto".into());
        config
            .prefs
            .ring_colors
            .insert("deleted".into(), "#FF99AA".into());
        config.normalize();
        let saved: Prefs =
            serde_json::from_value(serde_json::to_value(config.prefs).unwrap()).unwrap();
        assert!(!saved.ring_segmented);
        assert!(saved.ring_auto_fold);
        assert!(saved.ring_fold_quota);
        assert_eq!(saved.ring_width, 42);
        assert_eq!(saved.ring_color, "#778899");
        assert_eq!(saved.ring_colors.len(), 1);
        assert_eq!(saved.ring_colors["profile-1"], "auto");
    }

    #[test]
    fn display_controls_collection_even_with_conflicting_old_settings() {
        let account = |provider: &str, pinned: bool| {
            json!({"id":provider,"provider":provider,"name":"","revision":"r","fields":{},
                "pinned":pinned,"background":!pinned,"profile":false,"legacy":false})
        };
        let mut config: Config = serde_json::from_value(json!({
            "prefs":{"active":"antigravity"},
            "accounts":[account("antigravity",false),account("codex",true),
                        account("workbuddy",false),account("openai",true)]
        }))
        .unwrap();
        config.normalize();
        assert_eq!(config.prefs.active, "codex");
        for style in ["ball", "light_ring", "hidden"] {
            config.prefs.floating = style.into();
            let enabled: Vec<_> = config.accounts.iter().map(|a| config.enabled(a)).collect();
            assert_eq!(enabled, [false, true, false, true]);
        }
        config.accounts[3].pinned = false;
        config.normalize();
        assert!(!config.enabled(&config.accounts[3]));
        config.accounts[1].pinned = false;
        config.normalize();
        assert!(config.prefs.active.is_empty());
        assert!(!config.accounts.iter().any(|a| config.enabled(a)));
        config.accounts[0].pinned = true;
        config.normalize();
        assert_eq!(config.prefs.active, "antigravity");
        // 旧版读取同一份配置时也不会恢复已隐藏账户的后台采集。
        for a in config.accounts {
            assert_eq!(a.background, a.pinned);
        }
    }

    #[test]
    fn profiles_require_their_own_display_switch_and_an_enabled_source() {
        let mut config = Config::default();
        let mut profile = Account {
            profile: true,
            pinned: true,
            ..Default::default()
        };
        assert!(!config.enabled(&profile));
        config.prefs.multi = true;
        assert!(config.enabled(&profile));
        profile
            .fields
            .insert("CC_SWITCH_ACCOUNT_ID".into(), "a".into());
        config.prefs.cc_switch = false;
        assert!(!config.enabled(&profile));
        config.prefs.cc_switch = true;
        profile.pinned = false;
        assert!(!config.enabled(&profile));
    }

    #[test]
    fn imports_only_public_fields_preserving_legacy_order() {
        let temp = tempfile::tempdir().unwrap();
        let dir = temp.path();
        // 仅模拟有明确本机路径的条目，其余平台禁用。测试不访问 Windows 凭据。
        let disabled: Vec<_> = PROVIDERS
            .iter()
            .copied()
            .filter(|p| !matches!(*p, "codex" | "claude"))
            .collect();
        let old = json!({"DISABLED_PROVIDER_IDS":disabled,"CODEX_HOME":"C:/sample","CLAUDE_STATUSLINE_FILE":"C:/sample/snapshot.json",
            "ACTIVE_PROVIDER":"claude","UI_THEME":"light","UI_LIGHT_PANEL_OPACITY":84,
            "FLOATING_RING_COLOR":"#778899","FLOATING_RING_FOLLOW_THEME":false,"UI_DARK_PANEL_OPACITY":73,"UI_LIGHT_BASIC_TRANSPARENCY":8,"UI_DARK_BASIC_TRANSPARENCY":20,
            "REFRESH_INTERVAL":90000,"BACKGROUND_PROVIDER_IDS":["codex"]});
        fs::write(dir.join("config.json"), old.to_string()).unwrap();
        fs::write(
            dir.join("panel-layout.json"),
            json!({"pinned_providers":["claude","codex"],"light_ring_order":["codex","claude"]})
                .to_string(),
        )
        .unwrap();
        let profile = json!({"id":"a".repeat(32),"revision":"b".repeat(32),"provider":"gemini_web","name":"test","fields":{"MAGPIE_USER":"example","unexpected":"private-marker"}});
        fs::write(
            dir.join("account-profiles.json"),
            json!([profile, profile]).to_string(),
        )
        .unwrap();
        let mut config = legacy(dir);
        config.normalize();
        assert_eq!(config.prefs.active, "claude");
        assert_eq!(config.prefs.provider_order, ["claude", "codex"]);
        assert_eq!(config.prefs.ring_order, ["codex", "claude"]);
        assert_eq!(config.prefs.interval, 90);
        assert_eq!(config.prefs.opacity, 84);
        assert_eq!(config.prefs.light_opacity, Some(84));
        assert_eq!(config.prefs.dark_opacity, Some(73));
        assert!(!config.prefs.ring_follow_theme);
        assert_eq!(config.prefs.ring_color, "#778899");
        assert_eq!(config.prefs.light_transparency, 8);
        assert_eq!(config.prefs.dark_transparency, 20);
        assert_eq!(config.accounts.len(), 3);
        assert_eq!(config.accounts[0].id, "claude");
        assert!(config.enabled(&config.accounts[1]));
        assert_eq!(config.accounts[2].fields["WEB_MAGPIE_USER"], "example");
        assert!(!serde_json::to_string(&config)
            .unwrap()
            .contains("private-marker"));
        assert_eq!(read_json(&dir.join("config.json")).unwrap(), old)
    }
}
