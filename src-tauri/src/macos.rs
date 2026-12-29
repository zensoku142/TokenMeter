//! Mac 直接打开仪表盘。采集、定价和同步与 Windows 共用，不启动 Windows 托盘及账户服务。
use crate::{dashboard, device_sync, settings, usage};
use serde_json::{json, Value};
use std::sync::Arc;
use tauri::{AppHandle, Emitter, Manager, State};

#[tauri::command]
fn dashboard_state(store: State<settings::Shared>) -> Value {
    let mut config = store.snapshot();
    // 与 Windows 共用展示副本规则，旧档案和原生窗口坐标留在磁盘配置。
    config.dashboard.clear_legacy_subscriptions();
    config.dashboard.bounds = None;
    json!({
        "platform": "darwin", "visible":true, "device_name":"Mac", "device_kind":"computer",
        "windows_build":"", "options":config.dashboard, "minute_interval":5, "minute_chart":"bar",
        "theme":"system", "language":"system", "glass":false, "transparent":false,
        "light_opacity":100, "dark_opacity":100, "light_transparency":0, "dark_transparency":0,
        "light":"#1F1E1C", "dark":"#ECEBE8", "threshold":10, "accounts":[],
        "reduce_motion": if config.reduce_motion.is_empty() { "off" } else { &config.reduce_motion }
    })
}

#[tauri::command]
fn save_dashboard_settings(
    window: tauri::WebviewWindow,
    store: State<settings::Shared>,
    options: dashboard::Options,
) -> Result<(), String> {
    if !options.valid() || options.window == "desktop" || options.bounds.is_some() {
        return Err("仪表盘设置无效".into());
    }
    window
        .set_always_on_top(options.window == "floating")
        .map_err(|_| "无法设置窗口")?;
    store.update(|c| c.dashboard.apply_display(options))
}

#[tauri::command]
fn save_motion_preference(store: State<settings::Shared>, reduction: String) -> Result<(), String> {
    if !matches!(reduction.as_str(), "on" | "off" | "system") {
        return Err("动画设置无效".into());
    }
    store.update(|c| c.reduce_motion = reduction)
}

#[tauri::command]
fn mac_sources(store: State<settings::Shared>) -> settings::Prefs {
    store.snapshot().prefs
}

#[tauri::command]
async fn mac_source(
    app: AppHandle,
    store: State<'_, settings::Shared>,
    client: String,
    enabled: Option<bool>,
) -> Result<settings::Prefs, String> {
    use tauri_plugin_dialog::DialogExt;
    let prefs = store.snapshot().prefs;
    if client != "gemini" && !prefs.roots.contains_key(&client) {
        return Err("采集来源无效".into());
    }
    if let Some(on) = enabled {
        store.update(|c| {
            c.prefs.disabled_clients.retain(|v| v != &client);
            if !on {
                c.prefs.disabled_clients.push(client);
            }
        })?;
    } else {
        // 目录由系统对话框返回，WebView 不直接指定任意本机路径。
        let handle = app.clone();
        let path = tauri::async_runtime::spawn_blocking(move || {
            handle.dialog().file().blocking_pick_folder()
        })
        .await
        .map_err(|_| "无法选择目录")?;
        let Some(path) = path else { return Ok(prefs) };
        let path = path.into_path().map_err(|_| "采集目录不可用")?;
        if !path.is_absolute() || !crate::tasks::activity::plain_dir(&path) {
            return Err("采集目录不可用".into());
        }
        store.update(|c| {
            c.prefs.roots.insert(client, path);
        })?;
    }
    let _ = app.emit_to(dashboard::LABEL, "dashboard-usage", ());
    Ok(store.snapshot().prefs)
}

pub fn run() {
    let store = settings::Store::open().expect("无法打开 TokenMeter 设置");
    // 直接运行 .app 内的二进制也不能重复写入同一份配置和同步队列。
    let Some(_instance) = settings::instance_lock(&store.dir).expect("无法锁定本机数据目录")
    else {
        return;
    };
    let floating = store.snapshot().dashboard.window == "floating";
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .manage(store)
        .manage(usage::report::SharedScanner::default())
        .manage(Arc::<usage::report::snapshot::Cache>::default())
        .manage(device_sync::Service::default())
        .invoke_handler(tauri::generate_handler![
            dashboard_state,
            save_dashboard_settings,
            save_motion_preference,
            mac_sources,
            mac_source,
            usage::report::snapshot::dashboard_snapshot,
            usage::report::snapshot::dashboard_intraday,
            usage::report::session::dashboard_session,
            device_sync::sync_status,
            device_sync::sync_configure,
            device_sync::sync_now,
            device_sync::sync_disconnect,
        ])
        .setup(move |app| {
            if floating {
                if let Some(window) = app.get_webview_window(dashboard::LABEL) {
                    window.set_always_on_top(true)?;
                }
            }
            device_sync::start(app.handle());
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("TokenMeter startup failed");
}
