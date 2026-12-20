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
mod proxy;
mod settings;
mod storage;
mod surface;
mod tasks;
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

fn aligned(
    origin: i32,
    from: i32,
    to: i32,
    far: bool,
    begin: i32,
    length: i32,
    margin: i32,
) -> i32 {
    let position = if far { origin + from - to } else { origin };
    position.clamp(
        begin + margin,
        (begin + length - margin - to).max(begin + margin),
    )
}

// 只有展开时由悬浮窗定位主面板。收起时保留悬浮窗的原生坐标，避免把拖动和高度变化写回停靠点。
fn place_panel(main: &tauri::WebviewWindow, compact: &tauri::WebviewWindow) {
    if !compact.is_visible().unwrap_or(false) {
        return;
    }
    let (Ok(origin), Ok(size), Ok(target), Ok(Some(monitor))) = (
        compact.outer_position(),
        compact.outer_size(),
        main.outer_size(),
        compact.current_monitor(),
    ) else {
        return;
    };
    let area = monitor.work_area();
    let margin = (8. * monitor.scale_factor()).round() as i32;
    let right = origin.x + size.width as i32 / 2 > area.position.x + area.size.width as i32 / 2;
    let bottom =
        origin.y + target.height as i32 + margin > area.position.y + area.size.height as i32;
    let x = aligned(
        origin.x,
        size.width as i32,
        target.width as i32,
        right,
        area.position.x,
        area.size.width as i32,
        margin,
    );
    let y = aligned(
        origin.y,
        size.height as i32,
        target.height as i32,
        bottom,
        area.position.y,
        area.size.height as i32,
        margin,
    );
    let _ = main.set_position(tauri::PhysicalPosition::new(x, y));
}

#[cfg(test)]
mod panel_tests {
    use super::*;
    #[test]
    #[ignore = "需要 Windows 桌面和 WebView2，使用临时空白窗口验证真实坐标"]
    fn dragging_main_preserves_floating_position() {
        use tauri::{PhysicalPosition, PhysicalSize};
        let profile = tempfile::tempdir().unwrap();
        let mut context = tauri::generate_context!();
        for w in &mut context.config_mut().app.windows {
            // 使用空白页和独立目录，避免读取用户配置或触发采集。
            w.url = tauri::WebviewUrl::External("about:blank".parse().unwrap());
            w.focus = false;
            w.focusable = false;
            w.always_on_top = false;
            w.data_directory = Some(profile.path().to_owned());
        }
        let mut app = tauri::Builder::default()
            .any_thread()
            .build(context)
            .unwrap();
        // 只处理一次初始化事件，窗口操作和断言在测试线程上完成，不启动常驻事件循环。
        #[allow(deprecated)]
        app.run_iteration(|_, _| {});
        let main = app.get_webview_window("main").unwrap();
        let compact = app.get_webview_window("floating").unwrap();
        for (width, height) in [(44, 308), (88, 88)] {
            compact.set_size(PhysicalSize::new(width, height)).unwrap();
            compact
                .set_position(PhysicalPosition::new(40, 140))
                .unwrap();
            let saved = compact.outer_position().unwrap();
            for dx in [200, 400, -300] {
                compact.show().unwrap();
                show_panel(app.handle().clone(), None);
                main.set_position(PhysicalPosition::new(saved.x + dx, saved.y + 75))
                    .unwrap();
                assert_ne!(main.outer_position().unwrap(), saved);
                collapse_panel(app.handle().clone());
                assert_eq!(
                    compact.outer_position().unwrap(),
                    saved,
                    "{width}x{height} dx={dx}"
                );
            }
        }
        compact.destroy().unwrap();
        main.destroy().unwrap();
        app.cleanup_before_exit();
    }
    #[test]
    fn panel_fits_work_area_for_either_edge() {
        for left in [-1920, 0, 1920] {
            for width in [44, 58, 88, 124] {
                for x in (left - 100..=left + 2020).step_by(7) {
                    for right in [false, true] {
                        let panel = aligned(x, width, 460, right, left, 1920, 8);
                        assert!((left + 8..=left + 1920 - 460 - 8).contains(&panel));
                        let expected = if right { x + width - 460 } else { x };
                        if (left + 8..=left + 1920 - 460 - 8).contains(&expected) {
                            assert_eq!(panel, expected);
                        }
                    }
                }
            }
        }
    }

    #[test]
    fn horizontal_details_fit_between_rail_and_opposite_work_area_edge() {
        for y in [-980, -302] {
            for requested in [170, 920] {
                let (top, h) = horizontal_details(-980, -185, y, 117, 18, requested);
                assert_eq!(h, requested.min(642));
                assert!(top >= -980 + 18 && top + h <= -185 - 18);
                if y == -980 {
                    assert_eq!(top, y + 117 + 18);
                } else {
                    assert_eq!(top + h, y - 18);
                }
            }
        }
    }
}

#[tauri::command]
fn panel_visible(app: AppHandle) -> bool {
    app.get_webview_window("main")
        .is_some_and(|w| w.is_visible().unwrap_or(false))
}

#[tauri::command]
fn collapse_panel(app: AppHandle) {
    if let Some(main) = app.get_webview_window("main") {
        let _ = main.hide();
        let _ = app.emit_to("floating", "panel-visibility", false);
    }
}

#[tauri::command]
fn show_panel(app: AppHandle, page: Option<String>) {
    if let Some(window) = app.get_webview_window("main") {
        if !panel_visible(app.clone()) {
            if let Some(compact) = app.get_webview_window("floating") {
                // 从任务切到用量时沿用浮层的位置，所有平台共用主面板原来的导航。
                let origin = app
                    .get_webview_window("task-dock")
                    .filter(|dock| {
                        page.as_deref() == Some("summary") && dock.is_visible().unwrap_or(false)
                    })
                    .and_then(|dock| dock.outer_position().ok());
                if let Some(origin) = origin {
                    let _ = window.set_position(origin);
                } else {
                    place_panel(&window, &compact);
                }
                let _ = compact.hide();
            }
        }
        for label in ["ring-details", "task-dock"] {
            if let Some(details) = app.get_webview_window(label) {
                let _ = details.hide();
            }
        }
        let _ = app.emit_to("floating", "panel-visibility", true);
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.emit_to("main", "panel-shown", ());
        let _ = window.set_focus();
        if let Some(page) = page {
            let _ = window.emit("navigate", page);
        }
    }
}

struct TrayItems([MenuItem<tauri::Wry>; 6]);

#[tauri::command]
fn localize_tray(app: AppHandle, titles: Vec<String>) {
    if let Some(items) = app.try_state::<TrayItems>() {
        for (entry, title) in items.0.iter().zip(titles) {
            let _ = entry.set_text(title);
        }
    }
}
#[tauri::command]
fn holiday_notice(language: String) -> Result<(), String> {
    let url=match language.as_str(){
        "zh-cn"=>"https://www.gov.cn/yaowen/liebiao/202511/content_7047099.htm",
        "zh-tw"=>"https://big5.www.gov.cn/gate/big5/www.gov.cn/yaowen/liebiao/202511/content_7047099.htm",
        _=>"https://english.www.gov.cn/policies/featured/202511/04/content_WS6909c915c6d00ca5f9a074f7.html",
    };
    std::process::Command::new("explorer.exe")
        .arg(url)
        .spawn()
        .map(|_| ())
        .map_err(|_| "无法打开通知".into())
}
#[tauri::command]
fn provider_home(provider: String) -> Result<(), String> {
    let url = match provider.as_str() {
        "claude" => "https://claude.ai/settings/usage",
        "antigravity" => "https://antigravity.google/docs/cli/commands/usage/",
        "openai" => "https://platform.openai.com/home",
        "workbuddy" => "https://www.workbuddy.cn/profile/plans-usage",
        "trae" => "https://www.trae.cn/dashboard#usage",
        "qoder" => "https://qoder.cn/account/integrations",
        _ => return Err("未知平台".into()),
    };
    std::process::Command::new("explorer.exe")
        .arg(url)
        .spawn()
        .map(|_| ())
        .map_err(|_| "无法打开平台页面".into())
}
#[tauri::command]
fn project_home() -> Result<(), String> {
    std::process::Command::new("explorer.exe")
        .arg("https://github.com/zensoku142/TokenMeter")
        .spawn()
        .map(|_| ())
        .map_err(|_| "无法打开项目主页".into())
}
// 只有细环第一次悬停才创建详情窗口。独立窗口不改变细环的吸附位置或鼠标命中范围。
#[tauri::command]
async fn prepare_details(app: AppHandle, tasks: Option<bool>) -> Result<(), String> {
    let board = tasks.unwrap_or(false);
    if board && !tasks::AVAILABLE {
        return Err("任务监控暂未开放".into());
    }
    let label = if board { "task-dock" } else { "ring-details" };
    if app.get_webview_window(label).is_none() {
        tauri::WebviewWindowBuilder::new(
            &app,
            label,
            tauri::WebviewUrl::App(format!("index.html#{label}").into()),
        )
        .title(if board {
            "TokenMeter · Tasks"
        } else {
            "TokenMeter"
        })
        .inner_size(if board { 460. } else { 360. }, 170.)
        .decorations(false)
        .transparent(true)
        .no_redirection_bitmap(true)
        .shadow(false)
        .visible(false)
        .focusable(board)
        .focused(false)
        .skip_taskbar(true)
        .always_on_top(true)
        .resizable(false)
        .build()
        .map_err(|e| e.to_string())?;
    } else if board {
        // 悬浮窗重载后，已有详情页不会再次触发 mounted。
        let _ = app.emit_to("floating", "dock-ready", ());
    }
    Ok(())
}

// 横排时从细环向工作区内展开。长卡片限制在剩余空间内，避免高缩放下遮盖图标。
fn horizontal_details(
    top: i32,
    bottom: i32,
    rail_y: i32,
    rail_height: i32,
    gap: i32,
    requested: i32,
) -> (i32, i32) {
    let above = rail_y - top;
    let below = bottom - rail_y - rail_height;
    let height = requested.min(above.max(below) - 2 * gap).max(1);
    let y = if above > below {
        rail_y - gap - height
    } else {
        rail_y + rail_height + gap
    };
    (y, height)
}

#[tauri::command]
fn place_details(
    app: AppHandle,
    window: tauri::WebviewWindow,
    top: f64,
    center_x: Option<f64>,
    height: f64,
) -> bool {
    let Some(rail) = app.get_webview_window("floating") else {
        return false;
    };
    let board = window.label() == "task-dock";
    let card = window;
    if !board && card.label() != "ring-details" {
        return false;
    }
    // 上一项的异步测量可能在打开面板后才完成，不能让提示卡再次盖住面板。
    if !rail.is_visible().unwrap_or(false) {
        return false;
    }
    let (Ok(pos), Ok(size), Ok(Some(monitor))) = (
        rail.outer_position(),
        rail.outer_size(),
        rail.current_monitor(),
    ) else {
        return false;
    };
    let area = monitor.work_area();
    let px = |value: f64| (value * monitor.scale_factor()).round() as i32;
    let gap = px(if board { 4. } else { 12. });
    let w = px(if board { 460. } else { 360. })
        .min(area.size.width as i32 - 2 * gap)
        .max(1);
    let requested = px(height.ceil());
    let left = area.position.x;
    let (x, y, h) = if let Some(center) = center_x {
        let (y, h) = horizontal_details(
            area.position.y,
            area.position.y + area.size.height as i32,
            pos.y,
            size.height as i32,
            gap,
            requested,
        );
        (pos.x + px(center) - w / 2, y, h)
    } else {
        let x = pos.x - w - gap;
        let x = if x < left {
            pos.x + size.width as i32 + gap
        } else {
            x
        };
        let h = requested.min(area.size.height as i32 - 2 * gap).max(1);
        (x, pos.y + px(top), h)
    };
    let x = x.clamp(left, left + area.size.width as i32 - w);
    let y = y.clamp(
        area.position.y,
        area.position.y + area.size.height as i32 - h,
    );
    card.set_position(tauri::PhysicalPosition::new(x, y))
        .is_ok()
        && card
            .set_size(tauri::PhysicalSize::new(w as u32, h as u32))
            .is_ok()
}

#[tauri::command]
fn compact_menu(
    window: tauri::WebviewWindow,
    items: tauri::State<TrayItems>,
    rail: bool,
) -> Result<(), String> {
    let [open, _, refresh, settings, exit, order] = &items.0;
    let menu = if rail {
        Menu::with_items(&window, &[order, refresh, settings, exit])
    } else {
        Menu::with_items(&window, &[open, refresh, settings, exit])
    }
    .map_err(|e| e.to_string())?;
    window.popup_menu(&menu).map_err(|e| e.to_string())
}

fn toggle_window(app: &AppHandle) {
    if panel_visible(app.clone()) {
        // 从托盘隐藏展开态时不弹回悬浮窗，下一次点击恢复刚刚隐藏的页面。
        if let Some(main) = app.get_webview_window("main") {
            let _ = main.hide();
        }
    } else {
        let _ = app.emit_to("floating", "toggle_float", ());
    }
}
fn tray(app: &AppHandle) -> tauri::Result<()> {
    let open = MenuItem::with_id(app, "open", "打开 TokenMeter", true, None::<&str>)?;
    let toggle = MenuItem::with_id(app, "toggle", "显示/隐藏", true, None::<&str>)?;
    let sync = MenuItem::with_id(app, "refresh", "立即刷新", true, None::<&str>)?;
    let settings = MenuItem::with_id(app, "settings", "设置", true, None::<&str>)?;
    let exit = MenuItem::with_id(app, "exit", "退出", true, None::<&str>)?;
    let order = MenuItem::with_id(app, "ring-order", "细环排序", true, None::<&str>)?;
    let menu = Menu::with_items(app, &[&open, &toggle, &sync, &settings, &exit])?;
    app.manage(TrayItems([open, toggle, sync, settings, exit, order]));
    TrayIconBuilder::with_id("tokenmeter")
        .icon(app.default_window_icon().unwrap().clone())
        .tooltip("TokenMeter")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id().as_ref() {
            "open" => show_panel(app.clone(), None),
            "toggle" => toggle_window(app),
            "settings" => show_panel(app.clone(), Some("settings".into())),
            "ring-order" => show_panel(app.clone(), Some("ring-order".into())),
            "refresh" => {
                if panel_visible(app.clone()) {
                    let _ = app.emit_to("main", "refresh", ());
                } else {
                    let _ = app.emit_to("floating", "refresh-float", ());
                }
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
                toggle_window(tray.app_handle());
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

fn main() {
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
    let result = tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_notification::init())
        .manage(SharedScanner::default())
        .manage(SharedMonitor::default())
        .manage(SharedHosts::default())
        .manage(tasks::Shared::default())
        .manage(std::sync::Mutex::new(notices::Notices::default()))
        .manage(store)
        .invoke_handler({
            let dispatch: fn(tauri::ipc::Invoke<tauri::Wry>) -> bool = tauri::generate_handler![
                localize_tray,
                compact_menu,
                prepare_details,
                place_details,
                project_home,
                provider_home,
                login::start_login,
                login::cancel_login,
                login::finish_login,
                login::test_connection,
                providers::credits::checkin_status,
                providers::credits::daily_checkin,
                show_panel,
                panel_visible,
                surface::apply_surface,
                surface::window_dragging,
                collapse_panel,
                rendered,
                scan_usage,
                local_report,
                usage::report::usage_overview,
                providers::billing::billing_history,
                providers::billing::clear_history,
                export_usage,
                configuration,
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
                holiday_notice,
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
                    "main" => !matches!(
                        call.message.command(),
                        "task_rail" | "task_approvals" | "decide_task"
                    ),
                    "floating" => !matches!(
                        call.message.command(),
                        "daily_checkin"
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
            Ok(())
        })
        .on_window_event(|window, event| {
            if window.label().starts_with("login-") {
                return;
            }
            if let WindowEvent::CloseRequested { api, .. } = event {
                // 关闭面板仍需保持托盘采集，只有托盘的退出操作结束进程。
                api.prevent_close();
                if window.label() == "main" {
                    collapse_panel(window.app_handle().clone());
                } else {
                    let _ = window.hide();
                }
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
