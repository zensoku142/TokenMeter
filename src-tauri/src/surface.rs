//! 主面板和悬浮窗使用与 1.x 相同的“系统模糊 + 前景着色”。
use std::ffi::c_void;
use std::mem::size_of;
use std::ptr::null_mut;
use tauri::WebviewWindow;
use windows_sys::{
    core::{s, w},
    Win32::{
        Foundation::{HWND, POINT, RECT},
        Graphics::{
            Dwm::{
                DwmSetWindowAttribute, DWMWA_BORDER_COLOR, DWMWA_COLOR_NONE,
                DWMWA_WINDOW_CORNER_PREFERENCE, DWMWCP_DONOTROUND, DWMWCP_ROUND,
            },
            Gdi::{CreatePolygonRgn, CreateRoundRectRgn, DeleteObject, SetWindowRgn, WINDING},
        },
        System::LibraryLoader::{GetModuleHandleW, GetProcAddress},
        UI::Shell::{DefSubclassProc, RemoveWindowSubclass, SetWindowSubclass},
        UI::WindowsAndMessaging::{
            CreateWindowExW, DestroyWindow, GetGUIThreadInfo, GetSystemMetrics, GetWindowRect,
            GetWindowThreadProcessId, IsWindowVisible, SetWindowPos, ShowWindow, GUITHREADINFO,
            GUI_INMOVESIZE, SM_REMOTESESSION, SWP_NOACTIVATE, SWP_NOOWNERZORDER, SWP_NOZORDER,
            SWP_SHOWWINDOW, SW_HIDE, WM_NCDESTROY, WM_WINDOWPOSCHANGED, WS_EX_NOACTIVATE,
            WS_EX_NOREDIRECTIONBITMAP, WS_EX_TOOLWINDOW, WS_EX_TOPMOST, WS_EX_TRANSPARENT,
            WS_POPUP,
        },
    },
};

#[repr(C)]
struct AccentPolicy {
    state: u32,
    flags: u32,
    gradient: u32,
    animation: u32,
}
#[repr(C)]
struct Composition {
    attribute: u32,
    data: *mut c_void,
    size: usize,
}

fn acrylic(hwnd: HWND, enable: bool) -> bool {
    // 较新的 Tauri Acrylic 会使用带系统底色的 transient backdrop。
    // 沿用 Qt 版的零色值策略，只让系统模糊后景，深浅色和透明度由界面绘制。
    type SetComposition = unsafe extern "system" fn(HWND, *const Composition) -> i32;
    let mut policy = AccentPolicy {
        state: if enable { 4 } else { 0 },
        flags: 0,
        gradient: 0,
        animation: 0,
    };
    let data = Composition {
        attribute: 19,
        data: std::ptr::from_mut(&mut policy).cast(),
        size: size_of::<AccentPolicy>(),
    };
    unsafe {
        let module = GetModuleHandleW(w!("user32.dll"));
        let Some(ptr) = GetProcAddress(module, s!("SetWindowCompositionAttribute")) else {
            return false;
        };
        let apply =
            std::mem::transmute::<unsafe extern "system" fn() -> isize, SetComposition>(ptr);
        apply(hwnd, &data) != 0
    }
}

fn dwm(hwnd: HWND, key: i32, value: u32) -> bool {
    unsafe {
        DwmSetWindowAttribute(
            hwnd,
            key as u32,
            std::ptr::from_ref(&value).cast(),
            size_of::<u32>() as u32,
        ) >= 0
    }
}

// 横排轮廓的首尾两点都在同一条水平屏幕边上。
fn horizontal_rail(outline: &[[f64; 2]]) -> bool {
    matches!(outline, [[_, 0.], .., [_, 0.]] | [[_, 1.], .., [_, 1.]])
}

fn rail_points(width: i32, height: i32, outline: &[[f64; 2]]) -> Vec<POINT> {
    let horizontal = horizontal_rail(outline);
    let docked = horizontal || outline[0][1] == 0.;
    let anchor = if outline[0][0] == 1. { width } else { 0 };
    let anchor_y = if outline[0][1] == 1. { height } else { 0 };
    let mut points = Vec::with_capacity(outline.len() + 2);
    if docked {
        points.push(POINT {
            x: anchor,
            y: anchor_y,
        });
    }
    // GDI 只能整像素裁剪，向外取整再留一像素，避免截断 WebView 的抗锯齿边缘。
    let expand = |ratio: f64, size: i32, toward_start: bool| {
        let p = ratio.clamp(0., 1.) * size as f64;
        if toward_start {
            (p.floor() as i32 - 1).max(0)
        } else {
            (p.ceil() as i32 + 1).min(size)
        }
    };
    // 贴边时固定首尾点，内凹曲线和外侧圆角统一向远离屏幕边缘的方向扩展。
    for &[x, y] in outline {
        let toward_left = if docked && !horizontal {
            anchor == width
        } else {
            x < 0.5
        };
        let toward_top = if horizontal {
            anchor_y == height
        } else {
            y < 0.5
        };
        points.push(POINT {
            x: expand(x, width, toward_left),
            y: expand(y, height, toward_top),
        });
    }
    if docked {
        points.push(POINT {
            x: if horizontal { width } else { anchor },
            y: if horizontal { anchor_y } else { height },
        });
    }
    points
}

// WebView 的 CSS 裁剪不影响系统命中测试，原生窗口也按同一路径设置可点击范围。
fn clip(hwnd: HWND, scale: f64, main: bool, outline: &[[f64; 2]]) -> bool {
    let mut rect = RECT::default();
    if unsafe { GetWindowRect(hwnd, &mut rect) } == 0 {
        return false;
    }
    let (width, height) = (rect.right - rect.left, rect.bottom - rect.top);
    if width <= 0 || height <= 0 {
        return false;
    }
    let region = if !main && !outline.is_empty() {
        if !(3..=96).contains(&outline.len()) {
            return false;
        }
        let points = rail_points(width, height, outline);
        unsafe { CreatePolygonRgn(points.as_ptr(), points.len() as i32, WINDING) }
    } else {
        // 原生区域是二值裁剪，球的抗锯齿边缘由内缩后的 SVG 绘制。
        let diameter = if main {
            (16. * scale).round() as i32
        } else {
            width.min(height)
        };
        unsafe { CreateRoundRectRgn(0, 0, width + 1, height + 1, diameter, diameter) }
    };
    if region.is_null() {
        return false;
    }
    // SetWindowRgn 成功时所有权转移给系统，失败才释放。
    if unsafe { SetWindowRgn(hwnd, region, 1) } == 0 {
        unsafe {
            DeleteObject(region);
        }
        return false;
    }
    true
}

// Windows 的亚克力会越过 SetWindowRgn 的轮廓。沿用 1.x 的做法，只在读数区域
// 后面放一个不接收输入的原生窗口，避免圆角、凹弧和悬浮球外出现方形雾块。
#[derive(Clone, Copy)]
struct Backdrop {
    hwnd: HWND,
    // 临时转场窗口没有固定磨砂范围，定位消息不能用旧边距重新显示底窗。
    insets: Option<[i32; 4]>,
}

// 应用只有一个常驻悬浮窗。窗口消息及同步 Tauri 命令都在所属 UI 线程处理。
thread_local! {
    static BACKDROP: std::cell::Cell<Option<Backdrop>> = const { std::cell::Cell::new(None) };
}

fn place_backdrop(owner: HWND) {
    let Some(bg) = BACKDROP.get() else { return };
    let Some([left, top, right, bottom]) = bg.insets else {
        return;
    };
    let mut rect = RECT::default();
    unsafe {
        if IsWindowVisible(owner) == 0 || GetWindowRect(owner, &mut rect) == 0 {
            ShowWindow(bg.hwnd, SW_HIDE);
            return;
        }
        // 紧跟在前景窗口后方，避免移动时覆盖图标或抢焦点。
        SetWindowPos(
            bg.hwnd,
            owner,
            rect.left + left,
            rect.top + top,
            (rect.right - rect.left - left - right).max(1),
            (rect.bottom - rect.top - top - bottom).max(1),
            SWP_NOACTIVATE | SWP_SHOWWINDOW | SWP_NOOWNERZORDER,
        );
    }
}

fn remove_backdrop(owner: HWND) {
    if let Some(bg) = BACKDROP.take() {
        unsafe {
            RemoveWindowSubclass(owner, Some(follow_compact), 1);
            DestroyWindow(bg.hwnd);
        }
    }
}

unsafe extern "system" fn follow_compact(
    hwnd: HWND,
    msg: u32,
    wp: usize,
    lp: isize,
    _: usize,
    _: usize,
) -> isize {
    // 系统拖动、托盘显隐和切换主面板都可能绕开前端的定位回调。
    match msg {
        WM_WINDOWPOSCHANGED => place_backdrop(hwnd),
        WM_NCDESTROY => remove_backdrop(hwnd),
        _ => {}
    }
    DefSubclassProc(hwnd, msg, wp, lp)
}

fn compact_glass(owner: HWND, scale: f64, outline: &[[f64; 2]]) -> bool {
    let mut rect = RECT::default();
    if unsafe { GetWindowRect(owner, &mut rect) } == 0 {
        return false;
    }
    let width = rect.right - rect.left;
    let height = rect.bottom - rect.top;
    let px = |n: f64| (n * scale).round() as i32;
    let insets = match outline.first() {
        // 矩形磨砂层要避开两端圆弧，吸附时还要让出 14px 的凹弧（见 railGeometry.ts）。
        Some([_, 1.]) if horizontal_rail(outline) => [px(30.), px(3.), px(30.), px(1.)],
        Some(_) if horizontal_rail(outline) => [px(30.), px(1.), px(30.), px(3.)],
        Some([x, y]) if *y == 0. && *x == 1. => [px(3.), px(30.), px(1.), px(30.)],
        Some([_, y]) if *y == 0. => [px(1.), px(30.), px(3.), px(30.)],
        Some(_) => [px(4.), px(16.), px(4.), px(16.)],
        None => [(width as f64 * 0.18).ceil() as i32; 4],
    };
    let hwnd = if let Some(bg) = BACKDROP.get() {
        bg.hwnd
    } else {
        unsafe {
            // 无重定向位图，不绘制 STATIC 默认底色，只呈现 DWM 提供的背景。
            let bg = CreateWindowExW(
                WS_EX_NOACTIVATE
                    | WS_EX_TOOLWINDOW
                    | WS_EX_TOPMOST
                    | WS_EX_TRANSPARENT
                    | WS_EX_NOREDIRECTIONBITMAP,
                w!("STATIC"),
                null_mut(),
                WS_POPUP,
                0,
                0,
                width,
                height,
                null_mut(),
                null_mut(),
                null_mut(),
                null_mut(),
            );
            if bg.is_null() {
                return false;
            }
            if SetWindowSubclass(owner, Some(follow_compact), 1, 0) == 0 {
                DestroyWindow(bg);
                return false;
            }
            dwm(bg, DWMWA_BORDER_COLOR, DWMWA_COLOR_NONE);
            bg
        }
    };
    // 系统圆角会给磨砂底窗附加矩形投影。切换细环和悬浮球时会复用同一个底窗。
    let corners = if outline.is_empty() {
        DWMWCP_ROUND
    } else {
        DWMWCP_DONOTROUND
    };
    dwm(hwnd, DWMWA_WINDOW_CORNER_PREFERENCE, corners as u32);
    BACKDROP.set(Some(Backdrop {
        hwnd,
        insets: Some(insets),
    }));
    place_backdrop(owner);
    acrylic(hwnd, true)
}

fn position_rail(
    hwnd: HWND,
    [x, y, width, height]: [i32; 4],
    temporary: bool,
) -> Result<(), &'static str> {
    if width <= 0
        || height <= 0
        || x.checked_add(width).is_none()
        || y.checked_add(height).is_none()
    {
        return Err("细环窗口尺寸无效");
    }
    // SetWindowPos 和 SetWindowRgn 都会同步触发 WM_WINDOWPOSCHANGED。
    // 暂停旧底窗跟随，落位时 compact_glass 再按新方向设置边距。
    let previous = BACKDROP.get();
    if let Some(bg) = previous {
        BACKDROP.set(Some(Backdrop { insets: None, ..bg }));
        if temporary {
            unsafe { ShowWindow(bg.hwnd, SW_HIDE) };
        }
    }
    let positioned = unsafe {
        SetWindowPos(
            hwnd,
            null_mut(),
            x,
            y,
            width,
            height,
            SWP_NOACTIVATE | SWP_NOZORDER | SWP_NOOWNERZORDER,
        ) != 0
            && (!temporary || SetWindowRgn(hwnd, null_mut(), 1) != 0)
    };
    if !positioned {
        BACKDROP.set(previous);
        place_backdrop(hwnd);
        return Err("细环窗口定位失败");
    }
    Ok(())
}

#[tauri::command]
pub fn apply_surface(
    window: WebviewWindow,
    glass: bool,
    outline: Vec<[f64; 2]>,
    bounds: Option<[i32; 4]>,
) -> Result<&'static str, &'static str> {
    let main = window.label() != "floating";
    if main && bounds.is_some() {
        return Err("仅允许定位悬浮窗");
    }
    let Ok(handle) = window.hwnd() else {
        return if bounds.is_some() {
            Err("细环窗口不可用")
        } else {
            Ok("basic")
        };
    };
    let hwnd = handle.0;
    if let Some(bounds) = bounds {
        position_rail(hwnd, bounds, outline.is_empty())?;
        // 仅显式定位时的空轮廓代表临时窗口，悬浮球的空轮廓仍按圆形裁切。
        if outline.is_empty() {
            return Ok(if BACKDROP.get().is_some() {
                "glass"
            } else if glass {
                "basic"
            } else {
                "solid"
            });
        }
    }
    let scale = window.scale_factor().unwrap_or(1.);
    let shaped = clip(hwnd, scale, main, &outline);
    let supported = dwm(
        hwnd,
        DWMWA_WINDOW_CORNER_PREFERENCE,
        if main {
            DWMWCP_ROUND
        } else {
            DWMWCP_DONOTROUND
        } as u32,
    ) && unsafe { GetSystemMetrics(SM_REMOTESESSION) } == 0;
    dwm(hwnd, DWMWA_BORDER_COLOR, DWMWA_COLOR_NONE);
    if supported && shaped && glass {
        let active = if main {
            acrylic(hwnd, true)
        } else {
            compact_glass(hwnd, scale, &outline)
        };
        if active {
            return Ok("glass");
        }
    }
    if main {
        acrylic(hwnd, false);
    } else {
        remove_backdrop(hwnd);
    }
    if !shaped {
        unsafe {
            SetWindowRgn(hwnd, null_mut(), 1);
        }
    }
    Ok(if supported && !glass {
        "solid"
    } else {
        "basic"
    })
}

#[tauri::command]
pub fn window_dragging(window: WebviewWindow) -> bool {
    let Ok(hwnd) = window.hwnd() else {
        return false;
    };
    // startDragging 在 Windows 仅投递系统拖动消息，其 Promise 结束时鼠标不一定已松开。
    let mut info = GUITHREADINFO {
        cbSize: size_of::<GUITHREADINFO>() as u32,
        ..Default::default()
    };
    unsafe {
        let thread = GetWindowThreadProcessId(hwnd.0, null_mut());
        GetGUIThreadInfo(thread, &mut info) != 0 && info.flags & GUI_INMOVESIZE != 0
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rail_bounds_reject_empty_and_overflowing_rectangles() {
        for bounds in [
            [0, 0, 0, 1],
            [0, 0, 1, -1],
            [i32::MAX, 0, 1, 1],
            [0, i32::MAX, 1, 1],
        ] {
            assert_eq!(
                position_rail(null_mut(), bounds, true),
                Err("细环窗口尺寸无效")
            );
        }
    }

    #[test]
    #[ignore = "需要 Windows 桌面和 WebView2，使用独立空白窗口检查转场和落位"]
    fn rail_transition_updates_bounds_clip_and_backdrop() {
        use tauri::Manager;
        use windows_sys::Win32::Graphics::Gdi::{CreateRectRgn, GetWindowRgn};

        let profile = tempfile::tempdir().unwrap();
        let mut context = tauri::generate_context!();
        for w in &mut context.config_mut().app.windows {
            w.url = tauri::WebviewUrl::External("about:blank".parse().unwrap());
            w.data_directory = Some(profile.path().to_owned());
            w.focus = false;
            w.focusable = false;
            w.always_on_top = false;
        }
        let mut app = tauri::Builder::default()
            .any_thread()
            .build(context)
            .unwrap();
        #[allow(deprecated)]
        app.run_iteration(|_, _| {});
        let rail = app.get_webview_window("floating").unwrap();
        let main = app.get_webview_window("main").unwrap();
        let hwnd = rail.hwnd().unwrap().0;
        let clipped = || unsafe {
            let rgn = CreateRectRgn(0, 0, 0, 0);
            assert!(!rgn.is_null());
            let kind = GetWindowRgn(hwnd, rgn);
            DeleteObject(rgn);
            kind != 0
        };
        let bounds = Some([60, 90, 310, 240]);
        assert!(apply_surface(main.clone(), false, vec![], bounds).is_err());
        let glass = apply_surface(rail.clone(), true, vec![], None).unwrap() == "glass";
        assert!(clipped());
        rail.show().unwrap();
        apply_surface(rail.clone(), true, vec![], bounds).unwrap();
        assert!(!clipped());
        assert_eq!(
            rail.outer_position().unwrap(),
            tauri::PhysicalPosition::new(60, 90)
        );
        assert_eq!(
            rail.outer_size().unwrap(),
            tauri::PhysicalSize::new(310, 240)
        );
        if glass {
            let bg = BACKDROP.get().unwrap();
            assert!(bg.insets.is_none());
            assert_eq!(unsafe { IsWindowVisible(bg.hwnd) }, 0);
        }
        let top = vec![[0., 0.], [0.1, 0.95], [0.9, 0.95], [1., 0.]];
        apply_surface(rail.clone(), true, top, Some([60, 90, 310, 78])).unwrap();
        assert!(clipped());
        assert_eq!(
            rail.outer_size().unwrap(),
            tauri::PhysicalSize::new(310, 78)
        );
        if glass {
            let bg = BACKDROP.get().unwrap();
            assert!(bg.insets.is_some());
            assert_ne!(unsafe { IsWindowVisible(bg.hwnd) }, 0);
        }
        rail.destroy().unwrap();
        main.destroy().unwrap();
        app.cleanup_before_exit();
    }

    #[test]
    fn horizontal_rail_transposes_side_clip_including_concave_ends() {
        let left = [
            [0., 0.],
            [0.15, 0.04],
            [0.96, 0.2],
            [0.96, 0.8],
            [0.15, 0.96],
            [0., 1.],
        ];
        let right = left.map(|[x, y]| [1. - x, y]);
        for (side, anchor) in [(left, 0), (right, 73)] {
            let horizontal = side.map(|[x, y]| [y, x]);
            let points = rail_points(275, 73, &horizontal);
            let coords: Vec<_> = points.iter().map(|p| (p.x, p.y)).collect();
            let expected: Vec<_> = rail_points(73, 275, &side)
                .iter()
                .map(|p| (p.y, p.x))
                .collect();
            assert_eq!(coords, expected);
            assert_eq!(coords.first(), Some(&(0, anchor)));
            assert_eq!(coords.last(), Some(&(275, anchor)));
        }
    }
}
