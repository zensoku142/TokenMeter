//! Windows 启动、单实例、命令授权与窗口生命周期。
use crate::monitor::SharedMonitor;
use crate::pet::SharedHosts;
use crate::usage::report::SharedScanner;
use crate::{
    background, cc_switch, dashboard, device_sync, history, login, monitor, notices, pet,
    providers, ring_motion, service_status, settings, storage, surface, tasks, updates, usage,
};

use tauri::{
    menu::{Menu, MenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    AppHandle, Emitter, Manager, WindowEvent,
};
use windows_sys::Win32::{
    Foundation::{CloseHandle, GetLastError, ERROR_ALREADY_EXISTS, HWND},
    System::Threading::CreateMutexW,
    UI::WindowsAndMessaging::{
        IsWindowVisible, SetForegroundWindow, ShowWindow, SW_HIDE, SW_SHOWNA,
    },
};

mod details;
mod links;
mod panel;
#[cfg(test)]
mod panel_tests;
mod tray;
use details::*;
use panel::*;
pub(crate) use panel::{ensure_floating, show_panel};
use tray::*;

struct Smoke(std::sync::atomic::AtomicU8);
#[tauri::command]
fn rendered(app: AppHandle, window: tauri::WebviewWindow, ok: bool, echoed: bool) -> bool {
    // 等页面挂载后再停绘，避免初始化依赖的首帧被阻塞。托盘可能已提前打开主窗。
    if !echoed
        && matches!(window.label(), "main" | "floating")
        && matches!(window.is_visible(), Ok(false))
    {
        webview_visible(&window, false);
    }
    let Some(smoke) = app.try_state::<Smoke>() else {
        return false;
    };
    if !ok {
        app.exit(2);
        return true;
    }
    // 自检也要经过实际定向事件路径，避免页面挂载成功但后续收不到后台读数。
    if !echoed {
        if app.emit_to(window.label(), "render-check", ()).is_err() {
            app.exit(2)
        }
        return true;
    }
    let flag = match window.label() {
        "main" => 1,
        "floating" => 2,
        "task-dock" => 4,
        _ => 0,
    };
    let required = if tasks::AVAILABLE { 7 } else { 3 };
    if smoke.0.fetch_or(flag, std::sync::atomic::Ordering::SeqCst) | flag == required {
        println!("All enabled WebViews rendered");
        // 当前 IPC 仍持有 WebView，等回调返回后再逐窗释放，避免提前退出事件循环。
        let handle = app.clone();
        std::thread::spawn(move || {
            std::thread::sleep(std::time::Duration::from_millis(150));
            for view in handle.webview_windows().values() {
                let _ = view.destroy();
            }
        });
    }
    true
}

pub(crate) fn run() {
    if std::env::args_os().nth(1).as_deref() == Some(std::ffi::OsStr::new("--agent-task-hook")) {
        if let Some(provider) = std::env::args_os()
            .nth(2)
            .and_then(|s| s.into_string().ok())
        {
            tasks::sources::hook(&provider);
        }
        return;
    }
    // Codex 以独立子进程调用扩展。单实例检查前处理，不启动 WebView 或读取账户。
    if std::env::args_os().nth(1).as_deref() == Some(std::ffi::OsStr::new("--codex-task-hook")) {
        tasks::hook();
        return;
    }
    let smoke = std::env::args().any(|a| a == "--smoke-test");
    // 与 1.x 共用互斥量，阻止不同版本并发写同一数据目录。
    let name: Vec<_> = if smoke {
        format!("Local\\TokenMeter.Smoke.{}\0", std::process::id())
    } else {
        "Local\\TokenSpider.SingleInstance\0".into()
    }
    .encode_utf16()
    .collect();
    let lock = unsafe { CreateMutexW(std::ptr::null(), 0, name.as_ptr()) };
    if lock.is_null() {
        std::process::exit(1);
    }
    if unsafe { GetLastError() } == ERROR_ALREADY_EXISTS {
        unsafe {
            CloseHandle(lock);
        }
        return;
    }
    // 自检使用纯内存设置，不访问现有用户数据、登录态、启动项或外部网络。
    let store = if smoke {
        std::sync::Arc::new(settings::Store {
            dir: std::env::temp_dir().join(uuid::Uuid::new_v4().to_string()),
            config: Default::default(),
        })
    } else {
        settings::Store::open().expect("无法打开 TokenMeter 设置")
    };
    let context = startup_context(store.config.lock().unwrap().prefs.floating == "hidden");
    let result = tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_notification::init())
        .manage(device_sync::Service::default())
        .manage(SharedScanner::default())
        .manage(std::sync::Arc::<usage::report::snapshot::Cache>::default())
        .manage(usage::rate::Service::default())
        .manage(SharedMonitor::default())
        .manage(settings::WorkerSignals::default())
        .manage(SharedHosts::default())
        .manage(tasks::Shared::default())
        .manage(std::sync::Mutex::new(notices::Notices::default()))
        .manage(store)
        .invoke_handler({
            let dispatch: fn(tauri::ipc::Invoke<tauri::Wry>) -> bool = tauri::generate_handler![
                tray::localize_tray,
                tray::tray_reading,
                dashboard::open_dashboard,
                dashboard::dashboard_ready,
                dashboard::dashboard_state,
                dashboard::widget_watch,
                usage::widget_sources,
                device_sync::sync_status,
                device_sync::sync_configure,
                device_sync::sync_now,
                device_sync::sync_disconnect,
                service_status::service_status,
                service_status::open_service_status,
                dashboard::save_dashboard_settings,
                dashboard::save_motion_preference,
                dashboard::dashboard_background,
                dashboard::dashboard_open_settings,
                background::read_background,
                background::save_background,
                background::clear_background,
                usage::report::dashboard_report,
                usage::report::snapshot::dashboard_snapshot,
                usage::report::snapshot::dashboard_intraday,
                usage::report::session::dashboard_session,
                usage::report::recent::ring_recent_sessions,
                usage::report::recent::open_ring_session,
                usage::report::trend::dashboard_trend,
                usage::report::trend::dashboard_export_trend,
                usage::pricing::save_model_price,
                usage::report::costs::dashboard_costs,
                usage::report::costs::dashboard_export_costs,
                tray::compact_menu,
                details::prepare_details,
                details::place_details,
                details::ring_corridor,
                details::set_ring_details,
                monitor::reset_ring_balance,
                usage::rate::watch_ring_activity,
                links::project_home,
                links::provider_home,
                login::start_login,
                login::cancel_login,
                login::finish_login,
                login::test_connection,
                providers::credits::checkin_status,
                providers::credits::daily_checkin,
                panel::show_panel,
                panel::panel_visible,
                panel::set_floating_visible,
                surface::apply_surface,
                surface::window_dragging,
                panel::collapse_panel,
                rendered,
                usage::report::scan_usage,
                usage::report::local_report,
                usage::report::usage_overview,
                usage::archive::codex_archive,
                history::quota::codex_quota_history,
                providers::billing::billing_history,
                providers::billing::dashboard_workbuddy,
                providers::billing::clearable_history_days,
                providers::billing::clear_history,
                usage::report::export::export_usage,
                settings::configuration,
                tasks::tasks_available,
                tasks::task_extension,
                tasks::task_hook_positions,
                tasks::change_task_extension,
                tasks::task_snapshot,
                tasks::task_rail,
                tasks::open_task_thread,
                tasks::task_interactive,
                tasks::set_task_interactive,
                tasks::sources::task_platforms,
                tasks::sources::agent_installed,
                tasks::sources::change_agent,
                tasks::sources::open_dsh,
                tasks::approval::task_approvals,
                tasks::approval::decide_task,
                notices::notices,
                notices::reset_post,
                notices::merge_holidays,
                links::holiday_notice,
                cc_switch::connect_cc,
                storage::data_location,
                storage::move_data,
                settings::save_preferences,
                settings::save_connection,
                settings::remove_connection,
                settings::account_options,
                monitor::refresh,
                monitor::snapshots,
                updates::check_update,
                updates::install_update,
                updates::cancel_download,
                pet::pet_state,
                pet::change_pet,
            ];
            move |call: tauri::ipc::Invoke<tauri::Wry>| {
                let command = call.message.command();
                if !tasks::AVAILABLE
                    && (command.starts_with("task_")
                        || matches!(
                            command,
                            "change_task_extension"
                                | "open_task_thread"
                                | "set_task_interactive"
                                | "agent_installed"
                                | "change_agent"
                                | "open_dsh"
                                | "decide_task"
                        ))
                {
                    return false;
                }
                // 第三方登录页面不属于本地面板，拒绝它们调用自定义桌面命令。
                let allowed = match call.message.webview().label() {
                    label
                        if matches!(
                            command,
                            "tray_reading"
                                | "localize_tray"
                                | "widget_watch"
                                | "widget_sources"
                                | "sync_status"
                                | "sync_configure"
                                | "sync_now"
                                | "sync_disconnect"
                                | "service_status"
                                | "open_service_status"
                        ) =>
                    {
                        label == "main"
                    }
                    label
                        if matches!(
                            command,
                            "set_ring_details"
                                | "reset_ring_balance"
                                | "ring_corridor"
                                | "ring_recent_sessions"
                                | "open_ring_session"
                        ) =>
                    {
                        label == "ring-details"
                    }
                    label if matches!(command, "set_floating_visible" | "watch_ring_activity") => {
                        label == "floating"
                    }
                    label if command == "codex_quota_history" => label == "main",
                    label if dashboard::shared_with_main(command) => {
                        matches!(label, "main" | dashboard::LABEL)
                    }
                    // 清除入口暂停期间，旧页面也不能查询清除范围或提交清除。
                    _ if matches!(command, "clearable_history_days" | "clear_history") => false,
                    label
                        if matches!(
                            command,
                            "save_background" | "clear_background" | "codex_archive"
                        ) =>
                    {
                        label == "main"
                    }
                    dashboard::LABEL => dashboard::allows(command),
                    _ if dashboard::allows(command) => false,
                    "main" => !matches!(
                        call.message.command(),
                        "task_rail" | "task_approvals" | "decide_task"
                    ),
                    "floating" => !matches!(
                        call.message.command(),
                        "daily_checkin"
                            | "open_dashboard"
                            | "checkin_status"
                            | "task_extension"
                            | "task_hook_positions"
                            | "change_task_extension"
                            | "task_snapshot"
                            | "usage_overview"
                            | "open_task_thread"
                            | "task_interactive"
                            | "set_task_interactive"
                            | "task_platforms"
                            | "agent_installed"
                            | "change_agent"
                            | "open_dsh"
                            | "task_approvals"
                            | "decide_task"
                    ),
                    "task-dock" => matches!(
                        call.message.command(),
                        "configuration"
                            | "rendered"
                            | "notices"
                            | "snapshots"
                            | "apply_surface"
                            | "place_details"
                            | "task_snapshot"
                            | "open_task_thread"
                            | "open_dsh"
                            | "show_panel"
                            | "task_approvals"
                            | "decide_task"
                    ),
                    "ring-details" => matches!(
                        call.message.command(),
                        "configuration"
                            | "notices"
                            | "reset_post"
                            | "snapshots"
                            | "apply_surface"
                            | "place_details"
                    ),
                    _ => false,
                };
                allowed && dispatch(call)
            }
        })
        .setup(move |app| {
            if smoke {
                app.manage(Smoke(Default::default()));
                let probe = app.handle().clone();
                tauri::async_runtime::spawn(async move {
                    if tasks::AVAILABLE && prepare_details(probe.clone(), Some(true)).await.is_err()
                    {
                        probe.exit(2);
                    }
                });
                let handle = app.handle().clone();
                std::thread::spawn(move || {
                    std::thread::sleep(std::time::Duration::from_secs(25));
                    handle.exit(3);
                });
                return Ok(());
            }
            tray(app.handle())?;
            if tasks::AVAILABLE {
                tasks::start(app.handle());
            }
            monitor::start(app.handle().clone());
            pet::start(app.handle().clone());
            notices::start(app.handle().clone());
            cc_switch::start(app.handle().clone());
            usage::report::snapshot::warm(app.handle());
            device_sync::start(app.handle());
            Ok(())
        })
        .on_page_load(|webview, payload| {
            // WebView 重载时 pagehide IPC 可能未能送达，确保旧的速率监听已释放。
            if matches!(payload.event(), tauri::webview::PageLoadEvent::Started) {
                match webview.label() {
                    "main" => usage::rate::stop(webview.app_handle(), "main"),
                    "floating" => usage::rate::stop(webview.app_handle(), "floating"),
                    "ring-details" => usage::rate::stop(webview.app_handle(), "ring-details"),
                    _ => {}
                }
            }
        })
        .on_window_event(|window, event| {
            if matches!(window.label(), "ring-details" | "floating")
                && matches!(event, WindowEvent::Destroyed)
            {
                surface::bubble::clear(window.label());
                if window.label() == "ring-details" {
                    usage::rate::stop(window.app_handle(), "ring-details");
                    let _ = window.emit_to("floating", "ring-closed", ());
                } else {
                    usage::rate::stop(window.app_handle(), "floating");
                }
            }
            // 仪表盘走原生关闭，销毁 WebView 和订阅。小面板与悬浮窗仍保留。
            if window.label() == dashboard::LABEL && matches!(event, WindowEvent::Destroyed) {
                let cache = window
                    .state::<std::sync::Arc<usage::report::snapshot::Cache>>()
                    .inner()
                    .clone();
                tauri::async_runtime::spawn_blocking(move || cache.compact());
            }
            if window.label().starts_with("login-") || window.label() == dashboard::LABEL {
                return;
            }
            if window.label() == "main"
                && (matches!(event, WindowEvent::Destroyed)
                    || (matches!(event, WindowEvent::Resized(_))
                        && window.is_minimized().unwrap_or(false)))
            {
                usage::rate::stop(window.app_handle(), "main");
            }
            if let WindowEvent::CloseRequested { api, .. } = event {
                // 关闭面板仍需保持托盘采集，只有托盘的退出操作结束进程。
                api.prevent_close();
                if window.label() == "main" {
                    collapse_panel(window.app_handle().clone());
                } else if window.label() == "floating" {
                    if let Some(compact) = window.get_webview_window("floating") {
                        let _ = set_floating_visible(compact, false);
                    }
                } else if window.label() == "ring-details" {
                    if let Some(card) = window.get_webview_window("ring-details") {
                        close_ring_details(card);
                    }
                } else {
                    let _ = window.hide();
                }
            }
        })
        .build(context)
        .expect("TokenMeter startup failed");
    result.run(move |app, event| {
        if matches!(event, tauri::RunEvent::Exit) {
            pet::stop(app);
            unsafe {
                CloseHandle(lock);
            }
        }
    });
}
