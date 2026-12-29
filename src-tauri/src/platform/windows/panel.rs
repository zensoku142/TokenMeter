//! 主面板与悬浮窗的创建、坐标、显隐和内存目标。
use super::*;

pub(super) fn aligned(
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

#[tauri::command]
pub(super) fn panel_visible(app: AppHandle) -> bool {
    app.get_webview_window("main")
        .is_some_and(|w| w.is_visible().unwrap_or(false))
}

// 仅隐藏宿主 HWND 时，WebView2 仍可能持续绘制。保留脚本处理托盘、读数和唤醒事件。
pub(super) fn webview_visible(window: &tauri::WebviewWindow, visible: bool) {
    let _ = window.with_webview(move |view| unsafe {
        // 老版 WebView2 可能没有内存目标接口。保持脚本和托盘事件可用，显窗时恢复正常目标。
        use webview2_com::Microsoft::Web::WebView2::Win32::{
            ICoreWebView2_19, COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_LOW,
            COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_NORMAL,
        };
        use windows_core::Interface;
        let controller = view.controller();
        let _ = controller.SetIsVisible(visible);
        if let Ok(webview) = controller
            .CoreWebView2()
            .and_then(|v| v.cast::<ICoreWebView2_19>())
        {
            let target = if visible {
                COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_NORMAL
            } else {
                COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_LOW
            };
            let _ = webview.SetMemoryUsageTargetLevel(target);
        }
    });
}

// 常驻悬浮窗和悬停预览都不能抢走用户刚点击的窗口焦点。
// Tao 的 focused(false) 只管首次创建，后续 show() 使用 SW_SHOW，故显隐成对走 Win32。
pub(super) fn set_inactive_visible(window: &tauri::WebviewWindow, hwnd: HWND, visible: bool) {
    unsafe {
        if visible != (IsWindowVisible(hwnd) != 0) {
            webview_visible(window, visible);
            ShowWindow(hwnd, if visible { SW_SHOWNA } else { SW_HIDE });
        }
    }
}

#[tauri::command]
pub(super) fn set_floating_visible(
    window: tauri::WebviewWindow,
    visible: bool,
) -> Result<(), String> {
    // 位置和轮廓由浮窗异步计算，计算结束时主面板可能已经再次展开。
    if visible && panel_visible(window.app_handle().clone()) {
        return Ok(());
    }
    let hwnd = window.hwnd().map_err(|e| e.to_string())?.0;
    set_inactive_visible(&window, hwnd, visible);
    Ok(())
}

#[tauri::command]
pub(super) fn collapse_panel(app: AppHandle) {
    if let Some(main) = app.get_webview_window("main") {
        if hide_panel(&main) {
            let _ = app.emit_to("floating", "panel-visibility", false);
        }
    }
}

pub(super) fn hide_panel(main: &tauri::WebviewWindow) -> bool {
    if main.hide().is_err() {
        return false;
    }
    webview_visible(main, false);
    usage::rate::stop(main.app_handle(), "main");
    let _ = main.emit_to("main", "panel-hidden", ());
    true
}

#[tauri::command]
pub(crate) fn show_panel(app: AppHandle, page: Option<String>) {
    if let Some(tray) = app.try_state::<TrayItems>() {
        tray.resume_panel
            .store(false, std::sync::atomic::Ordering::Relaxed);
    }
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
                let _ = set_floating_visible(compact, false);
            }
        }
        if let Some(card) = app.get_webview_window("ring-details") {
            close_ring_details(card);
        }
        if let Some(dock) = app.get_webview_window("task-dock") {
            let _ = dock.hide();
        }
        let _ = app.emit_to("floating", "panel-visibility", true);
        let _ = window.unminimize();
        webview_visible(&window, true);
        let _ = window.show();
        let _ = window.emit_to("main", "panel-shown", ());
        let _ = window.set_focus();
        if let Some(page) = page {
            let _ = window.emit("navigate", page);
        }
    }
}

pub(super) fn startup_context(tray_only: bool) -> tauri::Context<tauri::Wry> {
    let mut context = tauri::generate_context!();
    // 仅托盘模式保留主面板的托盘、通知和更新逻辑。首次启用细环或球时才创建第二个 WebView。
    if tray_only {
        if let Some(floating) = context
            .config_mut()
            .app
            .windows
            .iter_mut()
            .find(|w| w.label == "floating")
        {
            floating.create = false;
        }
    }
    context
}

pub(crate) fn ensure_floating(app: &AppHandle) -> Result<(), String> {
    if app.get_webview_window("floating").is_some() {
        return Ok(());
    }
    let config = app
        .config()
        .app
        .windows
        .iter()
        .find(|w| w.label == "floating")
        .ok_or("缺少悬浮窗配置")?;
    tauri::WebviewWindowBuilder::from_config(app, config)
        .and_then(|builder| builder.build())
        .map(|_| ())
        .map_err(|e| e.to_string())
}
