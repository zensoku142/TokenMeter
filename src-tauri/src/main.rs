#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]
mod pet;
use pet::{change_pet, pet_state, SharedHosts};
mod updates;
use updates::{cancel_download, check_update, install_update};
mod monitor;
use monitor::{refresh, snapshots, SharedMonitor};
mod background;
mod cc_switch;
mod dashboard;
mod google_local;
mod history;
mod login;
mod notices;
mod providers;
mod proxy;
mod ring_motion;
mod service_status;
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
    Foundation::{CloseHandle, GetLastError, ERROR_ALREADY_EXISTS, HWND},
    System::Threading::CreateMutexW,
    UI::WindowsAndMessaging::{
        IsWindowVisible, SetForegroundWindow, ShowWindow, SW_HIDE, SW_SHOWNA,
    },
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

    fn assert_webview_visible(window: &tauri::WebviewWindow, expected: bool) {
        let (send, recv) = std::sync::mpsc::channel();
        window
            .with_webview(move |view| unsafe {
                let mut visible = windows_core::BOOL::default();
                view.controller().IsVisible(&mut visible).unwrap();
                send.send(visible.as_bool()).unwrap();
            })
            .unwrap();
        assert_eq!(recv.try_recv().unwrap(), expected);
    }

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
            // 收起主面板会停止速率监听，空白窗也要注册同一服务。
            .manage(usage::rate::Service::default())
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
                set_floating_visible(compact.clone(), true).unwrap();
                assert!(compact.is_visible().unwrap());
                show_panel(app.handle().clone(), None);
                // 较慢的悬浮窗定位在展开后完成，也不能把它显示到面板上。
                set_floating_visible(compact.clone(), true).unwrap();
                assert!(!compact.is_visible().unwrap());
                assert_webview_visible(&compact, false);
                assert_webview_visible(&main, true);
                main.set_position(PhysicalPosition::new(saved.x + dx, saved.y + 75))
                    .unwrap();
                assert_ne!(main.outer_position().unwrap(), saved);
                collapse_panel(app.handle().clone());
                set_floating_visible(compact.clone(), true).unwrap();
                assert!(compact.is_visible().unwrap());
                assert_webview_visible(&main, false);
                assert_webview_visible(&compact, true);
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
    #[ignore = "需要 Windows 桌面，独立空白窗口验证悬停、固定与重新预览时的前台窗口"]
    fn ring_preview_keeps_foreground_until_pinned() {
        check_ring_activation(|| unsafe {
            windows_sys::Win32::UI::WindowsAndMessaging::GetForegroundWindow()
        });
    }

    #[test]
    #[ignore = "需要 WebView2，检查本线程的激活窗口和键盘焦点，不依赖桌面是否锁屏"]
    fn ring_preview_keeps_thread_focus_until_pinned() {
        use windows_sys::Win32::{
            System::Threading::GetCurrentThreadId,
            UI::WindowsAndMessaging::{GetAncestor, GetGUIThreadInfo, GA_ROOT, GUITHREADINFO},
        };
        check_ring_activation(|| unsafe {
            let mut info = GUITHREADINFO {
                cbSize: std::mem::size_of::<GUITHREADINFO>() as u32,
                ..Default::default()
            };
            assert_ne!(GetGUIThreadInfo(GetCurrentThreadId(), &mut info), 0);
            assert_eq!(GetAncestor(info.hwndFocus, GA_ROOT), info.hwndActive);
            info.hwndActive
        });
    }

    fn check_ring_activation(active: impl Fn() -> HWND) {
        use windows_sys::Win32::UI::WindowsAndMessaging::GetForegroundWindow;
        let profile = tempfile::tempdir().unwrap();
        let mut context = tauri::generate_context!();
        for w in &mut context.config_mut().app.windows {
            w.url = tauri::WebviewUrl::External("about:blank".parse().unwrap());
            w.visible = false;
            w.focus = false;
            w.focusable = w.label == "main";
            w.always_on_top = false;
            w.data_directory = Some(profile.path().to_owned());
        }
        let mut app = tauri::Builder::default()
            .any_thread()
            .build(context)
            .unwrap();
        #[allow(deprecated)]
        app.run_iteration(|_, _| {});
        let main = app.get_webview_window("main").unwrap();
        let preview = app.get_webview_window("floating").unwrap();
        let foreground = || unsafe { GetForegroundWindow() };
        for _ in 0..2 {
            // 上一次隐藏预览后，重新显窗再处理一轮 WebView 消息，确保主窗确实取得初始焦点。
            main.hide().unwrap();
            main.show().unwrap();
            main.set_focus().unwrap();
            #[allow(deprecated)]
            app.run_iteration(|_, _| {});
            assert_eq!(active(), main.hwnd().unwrap().0);
            let before = foreground();
            for _ in 0..2 {
                set_ring_details(preview.clone(), RingMode::Preview, None).unwrap();
                assert!(preview.is_visible().unwrap());
                assert_eq!(foreground(), before);
                assert_eq!(active(), main.hwnd().unwrap().0);
            }
            set_ring_details(preview.clone(), RingMode::Pinned, None).unwrap();
            assert_eq!(active(), preview.hwnd().unwrap().0);
            set_ring_details(preview.clone(), RingMode::Hidden, None).unwrap();
            assert!(!preview.is_visible().unwrap());
        }
        preview.destroy().unwrap();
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

// 仅隐藏宿主 HWND 时，WebView2 仍可能持续绘制。保留脚本处理托盘、读数和唤醒事件。
fn webview_visible(window: &tauri::WebviewWindow, visible: bool) {
    let _ = window.with_webview(move |view| unsafe {
        let _ = view.controller().SetIsVisible(visible);
    });
}

// 常驻悬浮窗和悬停预览都不能抢走用户刚点击的窗口焦点。
// Tao 的 focused(false) 只管首次创建，后续 show() 使用 SW_SHOW，故显隐成对走 Win32。
fn set_inactive_visible(window: &tauri::WebviewWindow, hwnd: HWND, visible: bool) {
    unsafe {
        if visible != (IsWindowVisible(hwnd) != 0) {
            webview_visible(window, visible);
            ShowWindow(hwnd, if visible { SW_SHOWNA } else { SW_HIDE });
        }
    }
}

#[tauri::command]
fn set_floating_visible(window: tauri::WebviewWindow, visible: bool) -> Result<(), String> {
    // 位置和轮廓由浮窗异步计算，计算结束时主面板可能已经再次展开。
    if visible && panel_visible(window.app_handle().clone()) {
        return Ok(());
    }
    let hwnd = window.hwnd().map_err(|e| e.to_string())?.0;
    set_inactive_visible(&window, hwnd, visible);
    Ok(())
}

#[tauri::command]
fn collapse_panel(app: AppHandle) {
    if let Some(main) = app.get_webview_window("main") {
        if hide_panel(&main) {
            let _ = app.emit_to("floating", "panel-visibility", false);
        }
    }
}

fn hide_panel(main: &tauri::WebviewWindow) -> bool {
    if main.hide().is_err() {
        return false;
    }
    webview_visible(main, false);
    usage::rate::stop(main.app_handle(), "main");
    let _ = main.emit_to("main", "panel-hidden", ());
    true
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

struct TrayItems([MenuItem<tauri::Wry>; 7]);

#[tauri::command]
fn localize_tray(app: AppHandle, titles: Vec<String>) {
    if let Some(items) = app.try_state::<TrayItems>() {
        for (entry, title) in items.0.iter().zip(titles) {
            let _ = entry.set_text(title);
        }
    }
}

#[tauri::command]
fn tray_reading(app: AppHandle, tooltip: String, pixels: Option<Vec<u8>>) -> Result<(), String> {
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

fn open_link(url: &'static str, failure: &'static str) -> Result<(), String> {
    std::process::Command::new("explorer.exe")
        .arg(url)
        .spawn()
        .map(|_| ())
        .map_err(|_| failure.into())
}

fn holiday_url(language: &str) -> &'static str {
    match language {
        "zh-cn" => "https://www.gov.cn/yaowen/liebiao/202511/content_7047099.htm",
        "zh-tw" => "https://big5.www.gov.cn/gate/big5/www.gov.cn/yaowen/liebiao/202511/content_7047099.htm",
        _ => "https://english.www.gov.cn/policies/featured/202511/04/content_WS6909c915c6d00ca5f9a074f7.html",
    }
}

#[test]
fn holiday_notice_follows_the_document_language() {
    for lang in ["zh-cn", "zh-tw", "en", "ja", "ko", "system", ""] {
        let url = tauri::Url::parse(holiday_url(lang)).unwrap();
        let host = match lang {
            "zh-cn" => "www.gov.cn",
            "zh-tw" => "big5.www.gov.cn",
            _ => "english.www.gov.cn",
        };
        assert_eq!(url.scheme(), "https");
        assert_eq!(url.host_str(), Some(host));
    }
}

#[tauri::command]
fn holiday_notice(language: String) -> Result<(), String> {
    open_link(holiday_url(&language), "无法打开通知")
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
    open_link(url, "无法打开平台页面")
}
#[tauri::command]
fn project_home() -> Result<(), String> {
    open_link(
        "https://github.com/zensoku142/TokenMeter",
        "无法打开项目主页",
    )
}

// Token Monitor 的气泡正文为 280px。竖排时尖角占宽度，横排时占高度。
const BUBBLE_TAIL: f64 = 12.;
fn details_width(board: bool, horizontal: bool) -> f64 {
    if board {
        460.
    } else {
        280. + if horizontal { 0. } else { BUBBLE_TAIL }
    }
}

// 只有细环第一次悬停才创建详情窗口。独立窗口不改变细环的吸附位置或鼠标命中范围。
#[tauri::command]
async fn prepare_details(app: AppHandle, tasks: Option<bool>) -> Result<(), String> {
    let board = tasks.unwrap_or(false);
    if board && !tasks::AVAILABLE {
        return Err("任务监控暂未开放".into());
    }
    let label = if board { "task-dock" } else { "ring-details" };
    if let Some(existing) = app.get_webview_window(label) {
        // 部分 WebView2 在隐藏时会延迟事件。先恢复页面处理能力，待正文测量完再显窗。
        if !board && !existing.is_visible().unwrap_or(false) {
            webview_visible(&existing, true);
        }
        let _ = app.emit_to(
            "floating",
            if board { "dock-ready" } else { "ring-ready" },
            (),
        );
    } else {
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
        .inner_size(details_width(board, false), 170.)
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

// 任务浮层仍返回成功标记。详情卡还要用最终工作区坐标把尖角对准图标。
#[derive(serde::Serialize)]
#[serde(untagged)]
enum DetailsPlacement {
    Ready(bool),
    Bubble {
        side: &'static str,
        anchor: f64,
        width: f64,
        height: f64,
    },
}

#[tauri::command]
async fn place_details(
    app: AppHandle,
    window: tauri::WebviewWindow,
    top: f64,
    center_x: Option<f64>,
    height: f64,
    animate: Option<bool>,
) -> DetailsPlacement {
    // 位置读取和计时器安装在同一次窗口线程调用内完成。异步等待，不阻塞 WebView2；
    // 退出时若任务随事件队列丢弃，发送端释放后直接返回 false。
    let (send, mut result) = tauri::async_runtime::channel(1);
    let scheduled = app.run_on_main_thread(move || {
        if !send.is_closed() {
            let _ = send.try_send(position_details(
                window,
                top,
                center_x,
                height,
                animate.unwrap_or(false),
            ));
        }
    });
    if scheduled.is_err() {
        return DetailsPlacement::Ready(false);
    }
    result
        .recv()
        .await
        .flatten()
        .unwrap_or(DetailsPlacement::Ready(false))
}

fn position_details(
    window: tauri::WebviewWindow,
    top: f64,
    center_x: Option<f64>,
    height: f64,
    animate: bool,
) -> Option<DetailsPlacement> {
    let app = window.app_handle();
    let rail = app.get_webview_window("floating")?;
    let board = window.label() == "task-dock";
    let card = window;
    if !board && card.label() != "ring-details" {
        return None;
    }
    // 上一项的异步测量可能在打开面板后才完成，不能让提示卡再次盖住面板。
    if !rail.is_visible().unwrap_or(false) {
        return None;
    }
    let pos = rail.outer_position().ok()?;
    let size = rail.outer_size().ok()?;
    let monitor = rail
        .current_monitor()
        .ok()
        .flatten()
        .or_else(|| rail.primary_monitor().ok().flatten())?;
    let area = monitor.work_area();
    let px = |value: f64| (value * monitor.scale_factor()).round() as i32;
    let gap = px(4.);
    let w = px(details_width(board, center_x.is_some()))
        .min(area.size.width as i32 - 2 * gap)
        .max(1);
    let requested = px(height.ceil())
        + if !board && center_x.is_some() {
            px(BUBBLE_TAIL)
        } else {
            0
        };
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
        (x, pos.y + px(top) - if board { 0 } else { h / 2 }, h)
    };
    let x = x.clamp(left, left + area.size.width as i32 - w);
    let y = y.clamp(
        area.position.y,
        area.position.y + area.size.height as i32 - h,
    );
    if !board {
        let bounds = [
            left,
            area.position.y,
            left + area.size.width as i32 - w,
            area.position.y + area.size.height as i32 - h,
        ];
        let (side, anchor) = if let Some(center) = center_x {
            (
                if y < pos.y { "bottom" } else { "top" },
                pos.x + px(center) - x,
            )
        } else {
            (
                if x < pos.x { "right" } else { "left" },
                pos.y + px(top) - y,
            )
        };
        let scale = monitor.scale_factor();
        return ring_motion::place(
            card.hwnd().ok()?.0,
            rail.hwnd().ok()?.0,
            [x, y, w, h],
            bounds,
            animate,
        )
        .then_some(DetailsPlacement::Bubble {
            side,
            anchor: anchor as f64 / scale,
            width: w as f64 / scale,
            height: h as f64 / scale,
        });
    }
    card.set_position(tauri::PhysicalPosition::new(x, y)).ok()?;
    card.set_size(tauri::PhysicalSize::new(w as u32, h as u32))
        .ok()?;
    Some(DetailsPlacement::Ready(true))
}

// 移植 Edge Dock 的 edgeDockCorridorBounds。输入均为屏幕物理坐标，
// 上下停靠时交换两个轴，保护实际间隙，不把整片桌面当成卡片。
fn in_corridor(rail: [i32; 4], card: [i32; 4], point: [i32; 2], slack: i32) -> bool {
    let [x, y, w, h] = card;
    let [a, b, r, s] = rail;
    let [px, py] = point;
    let between = |p: i32, lo: i32, hi: i32| p >= lo - slack && p <= hi + slack;
    if px >= x && px < x + w && py >= y && py < y + h {
        return true;
    }
    if x + w <= a || a + r <= x {
        between(py, y, y + h) && between(px, (x + w).min(a + r), x.max(a))
    } else {
        between(px, x, x + w) && between(py, (y + h).min(b + s), y.max(b))
    }
}

#[test]
fn ring_gap_covers_all_four_edges_without_extending_across_desktop() {
    let card = [-400, 300, 360, 182];
    for (rail, point) in [
        ([-470, 250, 58, 320], [-406, 380]),
        ([-28, 250, 58, 320], [-34, 420]),
        ([-450, 210, 430, 78], [-220, 294]),
        ([-450, 494, 430, 78], [-220, 488]),
    ] {
        assert!(in_corridor(rail, card, point, 6));
        assert!(!in_corridor(rail, card, [-500, 100], 6));
        assert!(!in_corridor(rail, card, [-406, 550], 6));
    }
}

#[tauri::command]
fn ring_corridor(app: AppHandle, window: tauri::WebviewWindow) -> bool {
    let Some(rail) = app.get_webview_window("floating") else {
        return false;
    };
    let bounds = |w: &tauri::WebviewWindow| {
        if !w.is_visible().ok()? {
            return None;
        }
        let p = w.outer_position().ok()?;
        let s = w.outer_size().ok()?;
        Some([p.x, p.y, s.width as i32, s.height as i32])
    };
    let (Some(a), Some(b), Ok(p)) = (bounds(&rail), bounds(&window), window.cursor_position())
    else {
        return false;
    };
    in_corridor(
        a,
        b,
        [p.x as i32, p.y as i32],
        (6. * window.scale_factor().unwrap_or(1.)).round() as i32,
    )
}

#[derive(serde::Deserialize)]
#[serde(rename_all = "lowercase")]
enum RingMode {
    Preview,
    Pinned,
    Hidden,
}

fn close_ring_details(card: tauri::WebviewWindow) {
    // 主窗接管或 Alt+F4 时先解除页面的固定状态，不能等已隐藏的细环再转发关闭事件。
    let _ = card.emit_to("ring-details", "ring-target", ());
    let _ = set_ring_details(card, RingMode::Hidden, None);
}

#[tauri::command]
fn set_ring_details(
    window: tauri::WebviewWindow,
    mode: RingMode,
    velocity: Option<bool>,
) -> Result<(), String> {
    let hwnd = window.hwnd().map_err(|e| e.to_string())?.0;
    if window.label() == "ring-details" {
        let pinned = matches!(mode, RingMode::Pinned);
        let hidden = matches!(mode, RingMode::Hidden);
        // 定位和实际显窗之间还要等一次材质调用，期间主窗可能已经展开。
        if !hidden
            && !pinned
            && !window
                .get_webview_window("floating")
                .is_some_and(|rail| rail.is_visible().unwrap_or(false))
        {
            return Err("细环已收起".into());
        }
        // 只在显示可测速的账户时复用速率采样。主窗强制收起详情时也必须退订。
        if !hidden && velocity == Some(true) {
            let store = window.state::<settings::Shared>();
            usage::rate::sync(&window, &store, true, true);
        } else {
            usage::rate::stop(window.app_handle(), "ring-details");
        }
        let target = window.clone();
        window
            .run_on_main_thread(move || {
                if let Ok(handle) = target.hwnd() {
                    ring_motion::mode(handle.0, pinned, hidden);
                }
            })
            .map_err(|e| e.to_string())?;
    }
    match mode {
        RingMode::Hidden => {
            set_inactive_visible(&window, hwnd, false);
            let _ = window.emit_to("floating", "ring-closed", ());
        }
        RingMode::Preview => set_inactive_visible(&window, hwnd, true),
        RingMode::Pinned => unsafe {
            // 只在用户明确固定时激活宿主及 WebView2 子窗口，使 Esc 能送达。
            if IsWindowVisible(hwnd) != 0 {
                SetForegroundWindow(hwnd);
                window.as_ref().set_focus().map_err(|e| e.to_string())?;
            }
        },
    }
    Ok(())
}

#[tauri::command]
fn compact_menu(
    window: tauri::WebviewWindow,
    items: tauri::State<TrayItems>,
    rail: bool,
) -> Result<(), String> {
    let [open, _, refresh, settings, exit, order, dashboard] = &items.0;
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
            hide_panel(&main);
        }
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

fn tray(app: &AppHandle) -> tauri::Result<()> {
    let open = MenuItem::with_id(app, "open", "打开 TokenMeter", true, None::<&str>)?;
    let toggle = MenuItem::with_id(app, "toggle", "显示/隐藏", true, None::<&str>)?;
    let sync = MenuItem::with_id(app, "refresh", "立即刷新", true, None::<&str>)?;
    let settings = MenuItem::with_id(app, "settings", "设置", true, None::<&str>)?;
    let exit = MenuItem::with_id(app, "exit", "退出", true, None::<&str>)?;
    let order = MenuItem::with_id(app, "ring-order", "细环排序", true, None::<&str>)?;
    let board = MenuItem::with_id(app, "dashboard", "仪表盘", true, None::<&str>)?;
    let menu = Menu::with_items(app, &[&open, &board, &toggle, &sync, &settings, &exit])?;
    app.manage(TrayItems([
        open, toggle, sync, settings, exit, order, board,
    ]));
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
        .manage(std::sync::Arc::<usage::report::snapshot::Cache>::default())
        .manage(usage::rate::Service::default())
        .manage(SharedMonitor::default())
        .manage(SharedHosts::default())
        .manage(tasks::Shared::default())
        .manage(std::sync::Mutex::new(notices::Notices::default()))
        .manage(store)
        .invoke_handler({
            let dispatch: fn(tauri::ipc::Invoke<tauri::Wry>) -> bool = tauri::generate_handler![
                localize_tray,
                tray_reading,
                dashboard::open_dashboard,
                dashboard::dashboard_ready,
                dashboard::dashboard_state,
                dashboard::widget_watch,
                usage::widget_sources,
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
                compact_menu,
                prepare_details,
                place_details,
                ring_corridor,
                set_ring_details,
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
                set_floating_visible,
                surface::apply_surface,
                surface::window_dragging,
                collapse_panel,
                rendered,
                scan_usage,
                local_report,
                usage::report::usage_overview,
                usage::archive::codex_archive,
                history::quota::codex_quota_history,
                providers::billing::billing_history,
                providers::billing::dashboard_workbuddy,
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
                    label
                        if matches!(
                            command,
                            "tray_reading"
                                | "localize_tray"
                                | "widget_watch"
                                | "widget_sources"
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
                                | "ring_corridor"
                                | "ring_recent_sessions"
                                | "open_ring_session"
                        ) =>
                    {
                        label == "ring-details"
                    }
                    label if command == "set_floating_visible" => label == "floating",
                    label if command == "codex_quota_history" => label == "main",
                    label if dashboard::shared_with_main(command) => {
                        matches!(label, "main" | dashboard::LABEL)
                    }
                    label
                        if matches!(
                            command,
                            "save_background"
                                | "clear_background"
                                | "codex_archive"
                                | "clear_history"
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
            Ok(())
        })
        .on_page_load(|webview, payload| {
            // WebView 重载时 pagehide IPC 可能未能送达，确保旧的速率监听已释放。
            if matches!(payload.event(), tauri::webview::PageLoadEvent::Started) {
                match webview.label() {
                    "main" => usage::rate::stop(webview.app_handle(), "main"),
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
                }
            }
            // 仪表盘走原生关闭，销毁 WebView 和订阅。小面板与悬浮窗仍保留。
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
