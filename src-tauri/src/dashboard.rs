use crate::{monitor, settings};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{cell::Cell, sync::Mutex};
use tauri::{AppHandle, Emitter, Manager, WebviewUrl, WebviewWindow, WebviewWindowBuilder};
use windows_sys::Win32::{
    Foundation::{HWND, RECT},
    System::SystemInformation::{GetSystemFirmwareTable, RSMB},
    UI::Shell::{DefSubclassProc, RemoveWindowSubclass, SetWindowSubclass},
    UI::WindowsAndMessaging::{
        GetClientRect, GetWindowRect, IsIconic, IsWindowVisible, IsZoomed, KillTimer, SetTimer,
        ShowWindow, SC_MOVE, SW_SHOWNA, WM_DPICHANGED, WM_NCDESTROY, WM_SIZE, WM_SYSCOMMAND,
        WM_TIMER, WM_WINDOWPOSCHANGED,
    },
};

pub const LABEL: &str = "dashboard";

const PERIODS: [&str; 7] = [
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
    periods: Vec<String>,
    follow_periods: bool,
    show_velocity: bool,
    show_quotas: bool,
    hidden_cards: Vec<String>,
    highlight_low: bool,
    ribbon: String,
    flow_animation: bool,
    flow_mode: String,
    flow_tooltips: bool,
    window: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    bounds: Option<Bounds>,
    backdrop: String,
    stage: String,
    heatmap_metric: String,
    rate_mode: String,
    quota_order: String,
    theme: String,
    // 仅为原样保留旧配置中的本地订阅和充值记录，窗口不读写这两个字段。
    #[serde(skip_serializing_if = "Vec::is_empty")]
    subscriptions: Vec<serde_json::Value>,
    #[serde(skip_serializing_if = "String::is_empty")]
    subscriptions_updated_at: String,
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
    pub(crate) fn has_saved_window(&self) -> bool {
        self.bounds.is_some()
    }

    pub(crate) fn clear_legacy_subscriptions(&mut self) {
        self.subscriptions.clear();
        self.subscriptions_updated_at.clear();
    }

    fn apply_display(&mut self, options: Self) {
        // 窗口只提交展示设置，保留原生窗口位置与旧配置中的记录。
        *self = Self {
            bounds: self.bounds,
            subscriptions: std::mem::take(&mut self.subscriptions),
            subscriptions_updated_at: std::mem::take(&mut self.subscriptions_updated_at),
            ..options
        };
    }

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

    fn valid(&self) -> bool {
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
                || settings::valid_windows_backdrop(&self.backdrop))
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

#[derive(Serialize)]
pub struct DashboardState {
    visible: bool,
    device_name: String,
    device_kind: &'static str,
    windows_build: String,
    options: Options,
    minute_interval: u32,
    minute_chart: String,
    glass: bool,
    transparent: bool,
    windows_backdrop: String,
    glass_strength: u8,
    glass_depth: u8,
    background_opacity: u8,
    text_size: String,
    reduce_motion: String,
    light_opacity: u8,
    dark_opacity: u8,
    light_transparency: u8,
    dark_transparency: u8,
    theme: String,
    palettes: std::collections::BTreeMap<String, std::collections::BTreeMap<String, String>>,
    language: String,
    light: String,
    dark: String,
    threshold: u8,
    accounts: Vec<Account>,
}

#[derive(Serialize)]
struct Account {
    #[serde(skip_serializing_if = "Option::is_none")]
    id: Option<String>,
    key: String,
    provider: String,
    alias: String,
    interval: u64,
    loading: bool,
    error: String,
    data: Option<crate::providers::Reading>,
}

// 沿用 Token Monitor deviceHardware.js 的 SMBIOS 机箱类型。直接读取系统表，
// 不启动 PowerShell。只保留设备类别，不把固件字段或标识交给页面。
fn device_kind() -> &'static str {
    static KIND: std::sync::OnceLock<&str> = std::sync::OnceLock::new();
    KIND.get_or_init(|| unsafe {
        let size = GetSystemFirmwareTable(RSMB, 0, std::ptr::null_mut(), 0);
        if !(8..=1024 * 1024).contains(&size) {
            return "computer";
        }
        let mut data = vec![0; size as usize];
        if GetSystemFirmwareTable(RSMB, 0, data.as_mut_ptr(), size) != size {
            return "computer";
        }
        chassis(&data[8..])
    })
}

fn chassis(mut data: &[u8]) -> &'static str {
    // 每条记录由固定长度字段和双零结尾的可变字符串组成。类型 3 第 5 字节的高位是机箱锁。
    while let [kind, size, ..] = data {
        let size = *size as usize;
        if size < 4 || size > data.len() || *kind == 127 {
            break;
        }
        if *kind == 3 && size >= 6 {
            return match data[5] & 0x7f {
                8 | 9 | 10 | 14 | 30..=32 => "laptop",
                23 | 28 | 29 => "server",
                3..=7 | 13 | 15 | 16 | 24 => "desktop",
                _ => "computer",
            };
        }
        let Some(end) = data[size..].windows(2).position(|s| s == [0, 0]) else {
            break;
        };
        data = &data[size + end + 2..];
    }
    "computer"
}

// 主面板的配置含目录和认证来源。仪表盘只取得当前可见账户的展示字段。
fn snapshot(
    mut config: settings::Config,
    label: &str,
    window_visible: bool,
    read: impl Fn(&str) -> Option<monitor::Status>,
) -> DashboardState {
    config.dashboard.clear_legacy_subscriptions();
    let p = &config.prefs;
    let mut visible: Vec<_> = config
        .accounts
        .iter()
        .filter(|a| config.enabled(a))
        .collect();
    visible.sort_by_key(|a| {
        let key = if a.profile {
            format!("profile:{}", a.id)
        } else {
            a.provider.clone()
        };
        p.provider_order
            .iter()
            .position(|k| *k == key)
            .unwrap_or(usize::MAX)
    });
    let accounts = visible
        .iter()
        .enumerate()
        .map(|(index, a)| {
            let status = read(&a.id)
                .filter(|s| s.revision == a.revision)
                .unwrap_or_default();
            let alias = if visible
                .iter()
                .any(|b| b.provider == a.provider && b.id != a.id)
            {
                let n = visible[..index]
                    .iter()
                    .filter(|b| b.provider == a.provider)
                    .count()
                    + 1;
                match a.name.trim().chars().next() {
                    Some(c) => format!("{c}*** · {n}"),
                    None => format!("#{n}"),
                }
            } else {
                String::new()
            };
            let data = status.data.map(|mut d| {
                d.windows.retain(|w| {
                    a.provider != "codex" || !w.title.to_ascii_lowercase().contains("codex-spark")
                });
                for w in &mut d.windows {
                    w.remaining_history.clear()
                }
                d.metrics
                    .retain(|k, _| k == "Credits" || a.provider == "antigravity");
                d.quota_source.clear();
                d
            });
            Account {
                // 主窗已有原始账户 ID，直接复用这里的匿名键，避免依赖 WebView 的 Web Crypto。
                // 独立仪表盘仍然只接收匿名键。
                id: (label == "main").then(|| a.id.clone()),
                key: format!("{:x}", Sha256::digest(a.id.as_bytes())),
                provider: a.provider.clone(),
                alias,
                interval: if a.id == p.active { p.interval } else { 60 },
                loading: status.loading,
                error: status.error,
                data,
            }
        })
        .collect();
    // 2.1 磨砂仅有深浅两套染色参数。大窗独立材质优先，不影响主窗的设置。
    let frosted = if label == LABEL && config.dashboard.backdrop != "inherit" {
        config.dashboard.backdrop == "frosted"
    } else {
        p.glass && p.windows_backdrop == "frosted"
    };
    let classic_surface = p.theme == "classic" && !frosted;
    DashboardState {
        visible: window_visible,
        device_name: winreg::RegKey::predef(winreg::enums::HKEY_LOCAL_MACHINE)
            .open_subkey(r"SYSTEM\CurrentControlSet\Services\Tcpip\Parameters")
            .and_then(|key| key.get_value("Hostname"))
            .unwrap_or_else(|_| std::env::var("COMPUTERNAME").unwrap_or_default()),
        device_kind: device_kind(),
        windows_build: winreg::RegKey::predef(winreg::enums::HKEY_LOCAL_MACHINE)
            .open_subkey(r"SOFTWARE\Microsoft\Windows NT\CurrentVersion")
            .and_then(|key| key.get_value("CurrentBuildNumber"))
            .unwrap_or_default(),
        options: config.dashboard,
        minute_interval: p.minute_interval,
        minute_chart: p.minute_chart.clone(),
        glass: p.glass,
        transparent: p.transparent,
        windows_backdrop: p.windows_backdrop.clone(),
        glass_strength: p.glass_strength,
        glass_depth: p.glass_depth,
        background_opacity: p.background_opacity,
        text_size: p.text_size.clone(),
        reduce_motion: p.reduce_motion.clone(),
        light_opacity: p.light_opacity.unwrap_or(p.opacity),
        dark_opacity: if classic_surface {
            p.classic_opacity
        } else {
            p.dark_opacity.unwrap_or(p.opacity)
        },
        light_transparency: p.light_transparency,
        dark_transparency: if classic_surface {
            p.classic_transparency
        } else {
            p.dark_transparency
        },
        theme: p.theme.clone(),
        palettes: p.palettes.clone(),
        language: p.language.clone(),
        light: if p.sync_accent {
            p.accent.clone()
        } else {
            p.light_accent.clone()
        },
        dark: if p.theme == "classic" {
            p.classic_accent.clone()
        } else if p.sync_accent {
            p.accent.clone()
        } else {
            p.dark_accent.clone()
        },
        threshold: p.threshold,
        accounts,
    }
}

#[tauri::command]
pub fn dashboard_state(
    window: WebviewWindow,
    store: tauri::State<settings::Shared>,
    monitor: tauri::State<monitor::SharedMonitor>,
) -> DashboardState {
    let visible = window.hwnd().is_ok_and(|h| is_shown(h.0));
    let config = store.snapshot();
    // 主面板也读取同一份设置，其显隐不应影响仪表盘的日志监听。
    if window.label() == LABEL {
        crate::usage::rate::sync(&window, &store, visible, config.dashboard.show_velocity);
    }
    snapshot(config, window.label(), visible, |id| monitor.status(id))
}

fn is_shown(hwnd: HWND) -> bool {
    unsafe { IsWindowVisible(hwnd) != 0 && IsIconic(hwnd) == 0 }
}

#[tauri::command]
pub fn widget_watch(
    window: WebviewWindow,
    store: tauri::State<settings::Shared>,
    visible: bool,
    velocity: bool,
) -> Result<(), String> {
    if window.label() != "main" {
        return Err("窗口不可用".into());
    }
    // 隐藏后的 WebView2 仍可发送迟到的请求，只有宿主与页面都可见才登记。
    if !visible || !window.hwnd().is_ok_and(|h| is_shown(h.0)) {
        crate::usage::rate::stop(window.app_handle(), "main");
        return Ok(());
    }
    crate::usage::rate::sync(&window, &store, true, velocity);
    Ok(())
}

// Tauri 的多屏原点是物理像素。尺寸同时保留保存时的缩放，换屏后仍按逻辑尺寸恢复。
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
struct Bounds {
    x: i32,
    y: i32,
    width: u32,
    height: u32,
    scale: f64,
}

impl Bounds {
    fn work_area(monitor: tauri::Monitor) -> Self {
        let area = monitor.work_area();
        Self {
            x: area.position.x,
            y: area.position.y,
            width: area.size.width,
            height: area.size.height,
            scale: monitor.scale_factor(),
        }
    }

    fn overlap(self, other: Self) -> u64 {
        let span = |a: i32, size: u32, b: i32, len: u32| {
            let end = (a as i64 + size as i64).min(b as i64 + len as i64);
            (end - a.max(b) as i64).max(0) as u64
        };
        span(self.x, self.width, other.x, other.width)
            * span(self.y, self.height, other.y, other.height)
    }

    // 对照 Token Monitor restoredDashboardBounds。断开的副屏回到当前屏幕居中，
    // 已接入的屏幕按相交面积选择，并避开任务栏。
    fn restore(self, saved: Option<Self>) -> Self {
        let saved = saved.filter(|b| b.scale > 0. && b.width > 0 && b.height > 0);
        let scale = self.scale;
        let width = saved.map_or(1180_f64.min(self.width as f64 / scale * 0.94), |b| {
            b.width as f64 / b.scale
        });
        let height = saved.map_or(760_f64.min(self.height as f64 / scale * 0.9), |b| {
            b.height as f64 / b.scale
        });
        let width = ((width.max(700.) * scale).round() as u32).min(self.width);
        let height = ((height.max(460.) * scale).round() as u32).min(self.height);
        let position = saved.filter(|b| self.overlap(*b) > 0);
        let place = |offset: i32, space: u32, prior: Option<i32>| {
            let limit = offset.saturating_add_unsigned(space);
            prior.map_or_else(
                || offset.saturating_add_unsigned(space / 2),
                |v| v.clamp(offset, limit),
            )
        };
        Self {
            x: place(self.x, self.width - width, position.map(|b| b.x)),
            y: place(self.y, self.height - height, position.map(|b| b.y)),
            width,
            height,
            scale,
        }
    }
}

// 窗口消息和页面设置分别只改自己的字段。串行合并后走已有原子保存，不广播全局配置。
fn update_options<T>(
    store: &settings::Store,
    update: impl FnOnce(&mut Options) -> Result<T, String>,
) -> Result<T, String> {
    static WRITE: Mutex<()> = Mutex::new(());
    let _guard = WRITE.lock().map_err(|_| "设置不可用")?;
    let config = store.config.lock().map_err(|_| "设置不可用")?;
    let mut next = config.dashboard.clone();
    let result = update(&mut next)?;
    if next != config.dashboard {
        drop(config);
        store.save_dashboard(next)?;
    }
    Ok(result)
}

const SAVE_BOUNDS: usize = 0x544d_0001;
const REVEAL: usize = 0x544d_0002;

// WebView2 在宿主隐藏和最小化时可能仍报告 document.hidden=false。
// 仅显隐切换时通知大窗重读快照，普通移动和缩放不触发刷新。
struct Visibility {
    app: AppHandle,
    shown: Cell<bool>,
    scale: Cell<f64>,
    pending: Cell<Option<Bounds>>,
}

impl Visibility {
    fn persist(&self) {
        if let Some(bounds) = self.pending.take() {
            let store = self.app.state::<settings::Shared>();
            let _ = update_options(&store, |options| {
                options.bounds = Some(bounds);
                Ok(())
            });
        }
    }
}

unsafe extern "system" fn observe_visibility(
    hwnd: HWND,
    msg: u32,
    wp: usize,
    lp: isize,
    id: usize,
    data: usize,
) -> isize {
    let ptr = data as *mut Visibility;
    if msg == WM_NCDESTROY {
        KillTimer(hwnd, REVEAL);
        KillTimer(hwnd, SAVE_BOUNDS);
        (*ptr).persist();
        crate::usage::rate::stop(&(*ptr).app, LABEL);
        RemoveWindowSubclass(hwnd, Some(observe_visibility), id);
        drop(Box::from_raw(ptr));
    } else if msg == WM_TIMER && wp == REVEAL {
        KillTimer(hwnd, REVEAL);
        if IsWindowVisible(hwnd) == 0 {
            // WebView2 若在隐藏状态挂起初始化，允许用户看到加载状态，不抢走焦点。
            ShowWindow(hwnd, SW_SHOWNA);
        }
        return 0;
    } else if msg == WM_TIMER && wp == SAVE_BOUNDS {
        KillTimer(hwnd, SAVE_BOUNDS);
        (*ptr).persist();
        return 0;
    } else if msg == WM_DPICHANGED {
        (*ptr).scale.set((wp & 0xffff) as f64 / 96.);
    } else if matches!(msg, WM_SIZE | WM_WINDOWPOSCHANGED) {
        let state = &*ptr;
        let shown = is_shown(hwnd);
        if state.shown.replace(shown) != shown {
            if shown {
                KillTimer(hwnd, REVEAL);
            } else {
                crate::usage::rate::stop(&state.app, LABEL);
            }
            let _ = state.app.emit_to(LABEL, "dashboard-state", ());
        }
        // 拖动时只更新窗口线程内的副本，停下 400ms 或关闭时再写入。
        if msg == WM_WINDOWPOSCHANGED && shown && IsZoomed(hwnd) == 0 {
            let mut rect = RECT::default();
            // Tauri set_size 恢复的是客户区。计入 Windows 隐形缩放边框会导致每次重开都变大。
            let mut client = RECT::default();
            if GetWindowRect(hwnd, &mut rect) != 0
                && GetClientRect(hwnd, &mut client) != 0
                && client.right > 0
                && client.bottom > 0
            {
                state.pending.set(Some(Bounds {
                    x: rect.left,
                    y: rect.top,
                    width: client.right as u32,
                    height: client.bottom as u32,
                    scale: state.scale.get(),
                }));
                SetTimer(hwnd, SAVE_BOUNDS, 400, None);
            }
        }
    }
    DefSubclassProc(hwnd, msg, wp, lp)
}

// 小窗仍需要首页统计、额度状态和背景，会话详情只允许仪表盘调用。
pub fn shared_with_main(command: &str) -> bool {
    matches!(
        command,
        "read_background" | "dashboard_state" | "dashboard_snapshot"
    )
}

pub fn allows(command: &str) -> bool {
    matches!(
        command,
        "dashboard_ready"
            | "dashboard_report"
            | "dashboard_snapshot"
            | "dashboard_intraday"
            | "dashboard_session"
            | "dashboard_trend"
            | "dashboard_export_trend"
            | "save_model_price"
            | "dashboard_costs"
            | "dashboard_workbuddy"
            | "dashboard_export_costs"
            | "dashboard_state"
            | "save_dashboard_settings"
            | "save_motion_preference"
            | "dashboard_background"
            | "dashboard_open_settings"
    )
}

#[tauri::command]
pub fn dashboard_open_settings(app: AppHandle) {
    crate::show_panel(app, Some("settings".into()));
}

// 两窗共用动效偏好。大窗只允许修改这一项，不授予其余主窗设置的写入权限。
#[tauri::command]
pub fn save_motion_preference(
    app: AppHandle,
    store: tauri::State<settings::Shared>,
    reduction: String,
) -> Result<(), String> {
    settings::save_preferences(
        app,
        store,
        serde_json::json!({ "reduce_motion": reduction }),
    )
}

#[tauri::command]
pub fn dashboard_background(
    window: WebviewWindow,
    inherit: bool,
    glass: bool,
    backdrop: Option<crate::surface::BackdropOptions>,
) -> &'static str {
    let material = crate::surface::dashboard_material(
        &window,
        inherit && glass,
        if inherit { backdrop } else { None },
    );
    if inherit {
        material
    } else {
        "solid"
    }
}

// Token Monitor v0.111.0 windowPresentation.mts 的 desktop 模式仍可交互，
// 只锁定移动和缩放。自绘标题栏禁用拖动后，也拦截系统的移动命令。
unsafe extern "system" fn fixed_position(
    hwnd: HWND,
    msg: u32,
    wp: usize,
    lp: isize,
    _: usize,
    _: usize,
) -> isize {
    if msg == WM_SYSCOMMAND && (wp & 0xfff0) == SC_MOVE as usize {
        return 0;
    }
    DefSubclassProc(hwnd, msg, wp, lp)
}

fn apply_profile(window: &WebviewWindow, mode: &str) -> tauri::Result<()> {
    let fixed = mode == "desktop";
    if fixed && window.is_maximized()? {
        window.unmaximize()?;
    }
    window.set_always_on_top(mode == "floating")?;
    window.set_resizable(!fixed)?;
    window.set_maximizable(!fixed)?;
    let target = window.clone();
    window.run_on_main_thread(move || {
        if let Ok(hwnd) = target.hwnd() {
            // Win32 要求在窗口所属线程安装和移除子类过程。
            unsafe {
                if fixed {
                    SetWindowSubclass(hwnd.0, Some(fixed_position), 1, 0);
                } else {
                    RemoveWindowSubclass(hwnd.0, Some(fixed_position), 1);
                }
            }
        }
    })
}

#[tauri::command]
pub fn save_dashboard_settings(
    window: WebviewWindow,
    store: tauri::State<settings::Shared>,
    options: Options,
) -> Result<(), String> {
    if !options.valid() {
        return Err("仪表盘设置无效".into());
    }
    let config = store.config.lock().map_err(|_| "设置不可用")?;
    let previous = config.dashboard.window.clone();
    let rate_changed = config.dashboard.show_velocity != options.show_velocity;
    drop(config);
    let save = |options: Options| {
        let show = options.show_velocity;
        update_options(&store, |prior| {
            prior.apply_display(options);
            Ok(())
        })?;
        if rate_changed {
            let visible = window.hwnd().is_ok_and(|h| is_shown(h.0));
            crate::usage::rate::sync(&window, &store, visible, show);
        }
        Ok(())
    };
    if options.window == previous {
        return save(options);
    }
    let result = apply_profile(&window, &options.window)
        .map_err(|_| "无法更改显示方式".to_string())
        .and_then(|_| save(options));
    if result.is_err() {
        let _ = apply_profile(&window, &previous);
    }
    result
}

fn reveal(window: &WebviewWindow) -> Result<(), String> {
    window
        .show()
        .and_then(|_| window.set_focus())
        .map_err(|_| "无法打开仪表盘".into())
}

#[tauri::command]
pub fn dashboard_ready(window: WebviewWindow) -> Result<(), String> {
    // 本机明细和仪表盘切换也会重载页面，已显示的窗口保持原来状态。
    if !window.is_visible().map_err(|_| "无法打开仪表盘")?
        && !window.is_minimized().map_err(|_| "无法打开仪表盘")?
    {
        reveal(&window)?;
    }
    Ok(())
}

// WebView2 的窗口创建不能在同步 IPC 回调里等待。将查找和创建串行化，防止双击竞态。
#[tauri::command]
pub async fn open_dashboard(app: AppHandle) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        static OPEN: Mutex<()> = Mutex::new(());
        let _guard = OPEN.lock().map_err(|_| "无法打开仪表盘")?;
        let Some(window) = app.get_webview_window(LABEL) else {
            create(&app).map_err(|_| "无法打开仪表盘")?;
            return Ok(());
        };
        if window.is_minimized().unwrap_or(false) {
            window.unminimize().map_err(|_| "无法打开仪表盘")?;
        } else if !window.is_visible().map_err(|_| "无法打开仪表盘")? {
            // 首次打开仍在加载，重复点击留给 renderer 的 ready 信号展示。
            return Ok(());
        }
        reveal(&window)
    })
    .await
    .map_err(|_| "无法打开仪表盘")?
}

fn create(app: &AppHandle) -> tauri::Result<WebviewWindow> {
    let options = app.state::<settings::Shared>().snapshot().dashboard;
    let saved = options.bounds;
    let area = saved
        .and_then(|b| {
            app.available_monitors()
                .ok()?
                .into_iter()
                .map(Bounds::work_area)
                .filter(|area| b.overlap(*area) > 0)
                .max_by_key(|area| b.overlap(*area))
        })
        .or_else(|| {
            app.get_webview_window("main")
                .and_then(|w| w.current_monitor().ok().flatten())
                .or_else(|| app.primary_monitor().ok().flatten())
                .map(Bounds::work_area)
        });
    let bounds = area.map(|a| a.restore(saved));
    let (width, height) = bounds.map_or((1180., 760.), |b| {
        (b.width as f64 / b.scale, b.height as f64 / b.scale)
    });
    let window =
        WebviewWindowBuilder::new(app, LABEL, WebviewUrl::App("index.html#dashboard".into()))
            .title("TokenMeter · 仪表盘")
            .visible(false)
            .decorations(false)
            .transparent(true)
            .no_redirection_bitmap(true)
            .inner_size(width, height)
            .min_inner_size(width.min(700.), height.min(460.))
            .resizable(true)
            .maximizable(true)
            .center()
            .build()?;
    // 屏幕原点不能直接交给使用逻辑单位的 builder.position，跨 DPI 后再校正实际尺寸。
    if let Some(b) = bounds {
        let _ = window.set_position(tauri::PhysicalPosition::new(b.x, b.y));
        let _ = window.set_size(tauri::PhysicalSize::new(b.width, b.height));
    }
    let target = window.clone();
    window.run_on_main_thread(move || {
        if let Ok(hwnd) = target.hwnd() {
            let shown = is_shown(hwnd.0);
            let state = Box::new(Visibility {
                app: target.app_handle().clone(),
                shown: Cell::new(shown),
                scale: Cell::new(target.scale_factor().unwrap_or(1.)),
                pending: Cell::new(None),
            });
            // 在窗口线程安装。成功后由 WM_NCDESTROY 释放，安装失败则立即收回。
            let ptr = Box::into_raw(state);
            unsafe {
                if SetWindowSubclass(hwnd.0, Some(observe_visibility), 2, ptr as usize) == 0 {
                    drop(Box::from_raw(ptr));
                    let _ = reveal(&target);
                } else if !shown && SetTimer(hwnd.0, REVEAL, 30_000, None) == 0 {
                    let _ = reveal(&target);
                }
            }
        } else {
            let _ = reveal(&target);
        }
    })?;
    if options.window != "normal" {
        apply_profile(&window, &options.window)?;
    }
    Ok(window)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn chassis_uses_the_enclosure_only_and_tolerates_missing_data() {
        assert_eq!(
            chassis(&[1, 4, 0, 0, 65, 0, 0, 3, 6, 0, 0, 1, 0x8a]),
            "laptop"
        );
        assert_eq!(chassis(&[3, 6, 0, 0, 0, 23]), "server");
        assert_eq!(chassis(&[3, 6, 0, 0, 0, 7]), "desktop");
        assert_eq!(chassis(&[3, 9, 0, 0, 0, 7]), "computer");
        assert_eq!(chassis(&[1, 4, 0, 0, 65]), "computer");
    }

    #[test]
    fn bounds_restore_on_high_dpi_secondary_and_clamp_to_work_area() {
        let left = Bounds {
            x: -1920,
            y: 40,
            width: 1920,
            height: 1040,
            scale: 1.5,
        };
        let primary = Bounds {
            x: 0,
            y: 0,
            scale: 1.,
            ..left
        };
        let prior = Bounds {
            x: -570,
            y: 10,
            width: 800,
            height: 600,
            scale: 1.,
        };
        assert!(prior.overlap(left) > prior.overlap(primary));
        let restored = left.restore(Some(prior));
        assert_eq!((restored.x, restored.y), (-1200, 40));
        assert_eq!((restored.width, restored.height), (1200, 900));
        assert_eq!(left.restore(Some(restored)), restored);
        // 拔掉左屏时按主屏的缩放居中，位置与尺寸均须可达。
        let restored = primary.restore(Some(restored));
        assert_eq!((restored.x, restored.y), (560, 220));
        assert_eq!((restored.width, restored.height), (800, 600));
    }

    #[test]
    fn bounds_do_not_outgrow_small_screens_or_forget_minimum_size() {
        let normal = Bounds {
            x: 0,
            y: 0,
            width: 1920,
            height: 1080,
            scale: 1.,
        };
        let initial = normal.restore(None);
        assert_eq!((initial.width, initial.height), (1180, 760));
        let tiny = Bounds {
            width: 640,
            height: 400,
            ..normal
        };
        assert_eq!(tiny.restore(Some(initial)), tiny);
        assert_eq!(tiny.restore(None), tiny);
        let expanded = normal.restore(Some(tiny));
        assert_eq!((expanded.width, expanded.height), (700, 460));
        assert_eq!(normal.restore(Some(Bounds { scale: 0., ..tiny })), initial);
    }

    #[test]
    fn dashboard_hides_old_and_disabled_accounts() {
        let mut config = settings::Config::default();
        config.prefs.multi = true;
        for (id, pinned) in [("current", true), ("old", true), ("hidden", false)] {
            config.accounts.push(settings::Account {
                id: id.into(),
                pinned,
                revision: "new".into(),
                name: "test@example.invalid".into(),
                provider: "codex".into(),
                fields: std::collections::BTreeMap::from([("HOME".into(), "private-path".into())]),
                ..Default::default()
            });
        }
        let main = snapshot(config.clone(), "main", true, |_| None);
        let result = snapshot(config, LABEL, true, |id| {
            Some(monitor::Status {
                revision: if id == "current" { "new" } else { "prior" }.into(),
                data: Some(crate::providers::Reading {
                    balance: Some(0.),
                    ..Default::default()
                }),
                ..Default::default()
            })
        });
        assert_eq!(result.accounts.len(), 2);
        assert_eq!(main.accounts[0].id.as_deref(), Some("current"));
        assert_eq!(main.accounts[0].key, result.accounts[0].key);
        assert!(serde_json::to_value(&result.accounts[0])
            .unwrap()
            .get("id")
            .is_none());
        assert_ne!(result.accounts[0].alias, result.accounts[1].alias);
        assert_eq!(result.accounts[0].data.as_ref().unwrap().balance, Some(0.));
        assert!(result.accounts[1].data.is_none());
        let json = serde_json::to_string(&result).unwrap();
        assert!(!json.contains("example.invalid") && !json.contains("private-path"));
    }

    #[test]
    fn main_panel_shares_readings_without_session_details() {
        for command in ["read_background", "dashboard_state", "dashboard_snapshot"] {
            assert!(super::shared_with_main(command));
        }
        for command in ["dashboard_session", "dashboard_trend", "dashboard_intraday"] {
            assert!(super::allows(command));
            assert!(!super::shared_with_main(command));
        }
        assert!(!super::shared_with_main("save_subscriptions"));
    }

    #[test]
    fn dashboard_only_accepts_its_own_commands() {
        for command in [
            "dashboard_ready",
            "dashboard_report",
            "dashboard_snapshot",
            "dashboard_intraday",
            "dashboard_session",
            "dashboard_trend",
            "dashboard_export_trend",
            "save_model_price",
            "dashboard_costs",
            "dashboard_workbuddy",
            "dashboard_export_costs",
            "dashboard_state",
            "save_dashboard_settings",
            "save_motion_preference",
            "dashboard_background",
            "dashboard_open_settings",
        ] {
            assert!(super::allows(command));
        }
        for command in [
            "save_subscriptions",
            "save_preferences",
            "show_panel",
            "apply_surface",
            "refresh",
            "daily_checkin",
            "scan_usage",
            "decide_task",
            "export_usage",
            "local_report",
            "configuration",
            "open_dashboard",
            "widget_watch",
            "clear_history",
            "unknown",
        ] {
            assert!(!super::allows(command));
        }
    }

    #[test]
    fn frosted_uses_dark_levels_on_classic_only_for_the_selected_window() {
        let mut config = settings::Config::default();
        config.prefs.theme = "classic".into();
        config.prefs.dark_opacity = Some(75);
        config.prefs.dark_transparency = 17;
        config.prefs.classic_opacity = 95;
        config.prefs.classic_transparency = 7;
        config.prefs.light_opacity = Some(82);
        let levels = |config: &settings::Config, label: &str| {
            let state = snapshot(config.clone(), label, true, |_| None);
            assert_eq!(state.light_opacity, 82);
            assert_eq!(state.dark, config.prefs.classic_accent);
            (state.dark_opacity, state.dark_transparency)
        };
        assert_eq!(levels(&config, LABEL), (95, 7));
        config.prefs.windows_backdrop = "frosted".into();
        assert_eq!(levels(&config, LABEL), (75, 17));
        config.dashboard.backdrop = "mica-alt".into();
        assert_eq!(levels(&config, LABEL), (95, 7));
        assert_eq!(levels(&config, "main"), (75, 17));
        config.prefs.glass = false;
        config.dashboard.backdrop = "frosted".into();
        assert!(config.dashboard.valid());
        assert_eq!(levels(&config, LABEL), (75, 17));
        assert_eq!(levels(&config, "main"), (95, 7));
        config.dashboard.backdrop = "inherit".into();
        assert_eq!(levels(&config, LABEL), (95, 7));
    }

    #[test]
    fn dashboard_rejects_empty_periods_and_unrelated_writes() {
        let defaults = Options::default();
        assert!(defaults.valid());
        let mut json = serde_json::to_value(&defaults).unwrap();
        json["auto_checkin"] = true.into();
        assert!(serde_json::from_value::<Options>(json).is_err());
        for (key, value) in [
            ("periods", serde_json::json!([])),
            ("periods", serde_json::json!(["week", "week"])),
            ("periods", serde_json::json!(["invalid"])),
            ("hidden_cards", serde_json::json!(["raw-account"])),
            ("window", "other".into()),
            ("backdrop", "other".into()),
            ("stage", "other".into()),
            ("heatmap_metric", "other".into()),
            ("rate_mode", "other".into()),
            ("theme", "other".into()),
            ("quota_order", "codex,<script>".into()),
            (
                "subscriptions",
                serde_json::json!([{"id":"old","provider":"codex","kind":"subscription"}]),
            ),
            ("subscriptions_updated_at", "2026-12-25T12:00:00Z".into()),
            ("ribbon", "other".into()),
            ("flow_mode", "other".into()),
        ] {
            let mut json = serde_json::to_value(&defaults).unwrap();
            json[key] = value;
            assert!(!serde_json::from_value::<Options>(json).unwrap().valid());
        }
    }

    #[test]
    fn older_dashboard_keeps_its_choices_when_flow_is_added() {
        let mut json = serde_json::to_value(Options::default()).unwrap();
        json["show_quotas"] = false.into();
        json["periods"] = serde_json::json!(["week"]);
        json.as_object_mut()
            .unwrap()
            .retain(|k, _| !k.starts_with("flow_") && k != "show_velocity");
        let restored: Options = serde_json::from_value(json).unwrap();
        assert!(
            restored.valid()
                && restored.flow_animation
                && restored.flow_tooltips
                && restored.show_velocity
        );
        assert!(!restored.show_quotas);
        assert_eq!(restored.periods, ["week"]);
    }

    #[test]
    fn legacy_subscriptions_stay_on_disk_and_out_of_window_snapshots() {
        let tmp = tempfile::tempdir().unwrap();
        let bounds = Bounds {
            x: -900,
            y: 20,
            width: 840,
            height: 600,
            scale: 1.,
        };
        let list = serde_json::json!([
            {"id":"sub_1","provider":"codex","kind":"subscription","amountMinor":2000},
            {"id":"topup_1","provider":"example","kind":"topup","amountMinor":3000}
        ]);
        let stamp = "2026-12-25T12:00:00.000Z";
        let mut config: settings::Config = serde_json::from_value(serde_json::json!({
            "prefs": {}, "accounts": [],
            "dashboard": {"subscriptions": list, "subscriptions_updated_at": stamp}
        }))
        .unwrap();
        config.dashboard.bounds = Some(bounds);
        let store = settings::Store {
            dir: tmp.path().into(),
            config: Mutex::new(config),
        };
        let check = |options: Options| {
            let payload = serde_json::to_value(options).unwrap();
            assert!(payload.get("subscriptions").is_none());
            assert!(payload.get("subscriptions_updated_at").is_none());
        };
        check(store.snapshot().window_snapshot().dashboard);
        for label in ["main", LABEL] {
            check(snapshot(store.snapshot(), label, true, |_| None).options);
        }
        update_options(&store, |old| {
            old.apply_display(Options {
                theme: "dark".into(),
                ..Default::default()
            });
            Ok(())
        })
        .unwrap();
        let saved: settings::Config =
            serde_json::from_slice(&std::fs::read(tmp.path().join("tokenmeter-v2.json")).unwrap())
                .unwrap();
        assert_eq!(serde_json::json!(saved.dashboard.subscriptions), list);
        assert_eq!(saved.dashboard.subscriptions_updated_at, stamp);
        assert_eq!(saved.dashboard.bounds, Some(bounds));
        assert_eq!(saved.dashboard.theme, "dark");
    }

    #[test]
    fn settings_survive_restart_and_failed_write_preserves_previous_state() {
        let tmp = tempfile::tempdir().unwrap();
        let accounts = ["first", "second"].map(|id| settings::Account {
            id: id.into(),
            provider: "codex".into(),
            pinned: true,
            ..Default::default()
        });
        let old = serde_json::json!({"prefs":{"theme":"classic", "auto_checkin":true, "threshold":17},
            "accounts":accounts});
        let config: settings::Config = serde_json::from_value(old).unwrap();
        assert_eq!(config.dashboard, Options::default());
        let before = serde_json::to_value(&config).unwrap();
        let keys = snapshot(config.clone(), LABEL, true, |_| None).accounts;
        assert_ne!(keys[0].key, keys[1].key);
        let store = settings::Store {
            dir: tmp.path().into(),
            config: Mutex::new(config),
        };
        let chosen = Options {
            periods: vec!["week".into()],
            show_velocity: false,
            hidden_cards: vec![keys[0].key.clone()],
            window: "floating".into(),
            flow_animation: false,
            flow_mode: "stagger".into(),
            flow_tooltips: false,
            ribbon: "tools".into(),
            backdrop: "mica-alt".into(),
            stage: "3d".into(),
            heatmap_metric: "tokens".into(),
            rate_mode: "speed".into(),
            quota_order: "codex,claude".into(),
            theme: "dark".into(),
            ..Options::default()
        };
        assert!(chosen.valid());
        store.save_dashboard(chosen.clone()).unwrap();
        let path = tmp.path().join("tokenmeter-v2.json");
        let mut saved: settings::Config =
            serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
        assert_eq!(saved.dashboard, chosen);
        saved.accounts.reverse();
        let after = snapshot(saved, LABEL, true, |_| None);
        assert_eq!(after.accounts[1].key, keys[0].key);
        assert!(after.options.hidden_cards.contains(&after.accounts[1].key));
        // 临时文件名被目录占用，原配置和内存都必须保留。
        let block = path.with_extension("json.tmp");
        std::fs::create_dir(&block).unwrap();
        assert!(store.save_dashboard(Options::default()).is_err());
        assert_eq!(store.snapshot().dashboard, chosen);
        std::fs::remove_dir(block).unwrap();
        store.save_dashboard(Options::default()).unwrap();
        let reset: serde_json::Value =
            serde_json::from_slice(&std::fs::read(path).unwrap()).unwrap();
        assert_eq!(reset, before);
    }
}
