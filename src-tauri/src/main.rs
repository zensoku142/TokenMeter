#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]
mod pet;
use pet::{change_pet, pet_state, SharedHosts};
mod updates;
use updates::{cancel_download, check_update, install_update};
mod monitor;
use monitor::{refresh, snapshots, SharedMonitor};
mod cc_switch;
mod google_local;
mod login;
mod notices;
mod providers;
mod settings;
mod storage;
mod usage;
mod vault;
use settings::{
    account_options, configuration, remove_connection, save_connection, save_preferences,
};
use usage::report::{export_usage, local_report, scan_usage, SharedScanner};

use tauri::{
    menu::{Menu, MenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    AppHandle, Emitter, Manager, WindowEvent,
};
use windows_sys::Win32::{
    Foundation::{CloseHandle, GetLastError, ERROR_ALREADY_EXISTS},
    System::Threading::CreateMutexW,
};

#[tauri::command]
fn show_panel(app: AppHandle, page: Option<String>) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
        if let Some(page) = page {
            let _ = window.emit("navigate", page);
        }
    }
}

struct TrayItems([MenuItem<tauri::Wry>; 5]);

#[tauri::command]
fn localize_tray(app: AppHandle, titles: [String; 5]) {
    if let Some(items) = app.try_state::<TrayItems>() {
        for (entry, title) in items.0.iter().zip(titles) {
            let _ = entry.set_text(title);
        }
    }
}
fn tray(app: &AppHandle) -> tauri::Result<()> {
    let open = MenuItem::with_id(app, "open", "打开 TokenMeter", true, None::<&str>)?;
    let toggle = MenuItem::with_id(app, "toggle", "显示/隐藏", true, None::<&str>)?;
    let sync = MenuItem::with_id(app, "refresh", "立即刷新", true, None::<&str>)?;
    let settings = MenuItem::with_id(app, "settings", "设置", true, None::<&str>)?;
    let exit = MenuItem::with_id(app, "exit", "退出", true, None::<&str>)?;
    let menu = Menu::with_items(app, &[&open, &toggle, &sync, &settings, &exit])?;
    app.manage(TrayItems([open, toggle, sync, settings, exit]));
    TrayIconBuilder::with_id("tokenmeter")
        .icon(app.default_window_icon().unwrap().clone())
        .tooltip("TokenMeter")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id().as_ref() {
            "open" => show_panel(app.clone(), None),
            "toggle" => {
                let _ = app.emit_to("floating", "toggle_float", ());
            }
            "settings" => show_panel(app.clone(), Some("settings".into())),
            "refresh" => {
                let _ = app.emit_to("main", "refresh", ());
            }
            "exit" => app.exit(0),
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if matches!(
                event,
                TrayIconEvent::Click {
                    button: MouseButton::Left,
                    button_state: MouseButtonState::Up,
                    ..
                }
            ) {
                show_panel(tray.app_handle().clone(), None);
            }
        })
        .build(app)?;
    Ok(())
}

struct Smoke(std::sync::atomic::AtomicU8);
#[tauri::command]
fn rendered(app: AppHandle, window: tauri::WebviewWindow, ok: bool, echoed: bool) -> bool {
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
        _ => 0,
    };
    if smoke.0.fetch_or(flag, std::sync::atomic::Ordering::SeqCst) | flag == 3 {
        println!("Both WebViews rendered");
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

fn main() {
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
    let result = tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_notification::init())
        .manage(SharedScanner::default())
        .manage(SharedMonitor::default())
        .manage(SharedHosts::default())
        .manage(std::sync::Mutex::new(notices::Notices::default()))
        .manage(store)
        .invoke_handler({
            let dispatch: fn(tauri::ipc::Invoke<tauri::Wry>) -> bool = tauri::generate_handler![
                localize_tray,
                login::start_login,
                login::cancel_login,
                login::finish_login,
                login::test_connection,
                show_panel,
                rendered,
                scan_usage,
                local_report,
                providers::billing::billing_history,
                export_usage,
                configuration,
                notices::notices,
                cc_switch::connect_cc,
                storage::data_location,
                storage::move_data,
                save_preferences,
                save_connection,
                remove_connection,
                account_options,
                refresh,
                snapshots,
                check_update,
                install_update,
                cancel_download,
                pet_state,
                change_pet
            ];
            move |call: tauri::ipc::Invoke<tauri::Wry>| {
                // 第三方登录页面不属于本地面板，拒绝它们调用自定义桌面命令。
                matches!(call.message.webview().label(), "main" | "floating") && dispatch(call)
            }
        })
        .setup(move |app| {
            if smoke {
                app.manage(Smoke(Default::default()));
                let handle = app.handle().clone();
                std::thread::spawn(move || {
                    std::thread::sleep(std::time::Duration::from_secs(25));
                    handle.exit(3);
                });
                return Ok(());
            }
            tray(app.handle())?;
            monitor::start(app.handle().clone());
            pet::start(app.handle().clone());
            notices::start(app.handle().clone());
            cc_switch::start(app.handle().clone());
            Ok(())
        })
        .on_window_event(|window, event| {
            if window.label().starts_with("login-") {
                return;
            }
            if let WindowEvent::CloseRequested { api, .. } = event {
                // 关闭面板仍需保持托盘采集，只有托盘的退出操作结束进程。
                api.prevent_close();
                let _ = window.hide();
            }
        })
        .build(tauri::generate_context!())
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
