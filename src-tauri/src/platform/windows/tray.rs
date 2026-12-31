//! 托盘菜单、读数与唤醒入口。
use super::*;

pub(super) struct TrayItems {
    entries: [MenuItem<tauri::Wry>; 7],
    pub(super) resume_panel: std::sync::atomic::AtomicBool,
}

#[tauri::command]
pub(super) fn localize_tray(app: AppHandle, titles: Vec<String>) {
    if let Some(items) = app.try_state::<TrayItems>() {
        for (entry, title) in items.entries.iter().zip(titles) {
            let _ = entry.set_text(title);
        }
    }
}

#[tauri::command]
pub(super) fn tray_reading(
    app: AppHandle,
    tooltip: String,
    pixels: Option<Vec<u8>>,
) -> Result<(), String> {
    let Some(tray) = app.tray_by_id("tokenmeter") else {
        return Ok(());
    };
    let icon = match pixels {
        Some(rgba) if rgba.len() == 32 * 32 * 4 => {
            Some(tauri::image::Image::new_owned(rgba, 32, 32))
        }
        Some(_) => return Err("无效图标".into()),
        None => app.default_window_icon().cloned(),
    };
    tray.set_icon(icon)
        .and_then(|_| tray.set_tooltip(Some(tooltip)))
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub(super) fn compact_menu(
    window: tauri::WebviewWindow,
    items: tauri::State<TrayItems>,
    rail: bool,
) -> Result<(), String> {
    let [open, _, refresh, settings, exit, order, dashboard] = &items.entries;
    let menu = if rail {
        Menu::with_items(&window, &[order, dashboard, refresh, settings, exit])
    } else {
        Menu::with_items(&window, &[open, dashboard, refresh, settings, exit])
    }
    .map_err(|e| e.to_string())?;
    window.popup_menu(&menu).map_err(|e| e.to_string())
}

fn toggle_window(app: &AppHandle) {
    if panel_visible(app.clone()) {
        // 从托盘隐藏展开态时不弹回悬浮窗，下一次点击恢复刚刚隐藏的页面。
        if let Some(main) = app.get_webview_window("main") {
            if hide_panel(&main) {
                app.state::<TrayItems>()
                    .resume_panel
                    .store(true, std::sync::atomic::Ordering::Relaxed);
            }
        }
    } else if app.get_webview_window("floating").is_none() {
        // 仅托盘启动时没有悬浮窗接收 toggle_float。托盘隐藏恢复原页，普通收起仍进设置。
        let resume = app
            .state::<TrayItems>()
            .resume_panel
            .load(std::sync::atomic::Ordering::Relaxed);
        show_panel(app.clone(), (!resume).then(|| "settings".into()));
    } else {
        let _ = app.emit_to("floating", "toggle_float", ());
    }
}
fn dashboard_from_tray(app: &AppHandle) {
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        if dashboard::open_dashboard(app.clone()).await.is_err() {
            show_panel(app, Some("summary".into()));
        }
    });
}

pub(super) fn tray(app: &AppHandle) -> tauri::Result<()> {
    let open = MenuItem::with_id(app, "open", "打开 TokenMeter", true, None::<&str>)?;
    let toggle = MenuItem::with_id(app, "toggle", "显示/隐藏", true, None::<&str>)?;
    let sync = MenuItem::with_id(app, "refresh", "立即刷新", true, None::<&str>)?;
    let settings = MenuItem::with_id(app, "settings", "设置", true, None::<&str>)?;
    let exit = MenuItem::with_id(app, "exit", "退出", true, None::<&str>)?;
    let order = MenuItem::with_id(app, "ring-order", "额度条排序", true, None::<&str>)?;
    let board = MenuItem::with_id(app, "dashboard", "仪表盘", true, None::<&str>)?;
    let menu = Menu::with_items(app, &[&open, &board, &toggle, &sync, &settings, &exit])?;
    app.manage(TrayItems {
        entries: [open, toggle, sync, settings, exit, order, board],
        resume_panel: Default::default(),
    });
    TrayIconBuilder::with_id("tokenmeter")
        .icon(app.default_window_icon().unwrap().clone())
        .tooltip("TokenMeter")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id().as_ref() {
            "open" => show_panel(app.clone(), None),
            "dashboard" => dashboard_from_tray(app),
            "toggle" => toggle_window(app),
            "settings" => show_panel(app.clone(), Some("settings".into())),
            "ring-order" => show_panel(app.clone(), Some("ring-order".into())),
            "refresh" => {
                if panel_visible(app.clone()) {
                    let _ = app.emit_to("main", "refresh", ());
                } else if app.get_webview_window("floating").is_none() {
                    monitor::refresh(app.state(), app.state(), None);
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
