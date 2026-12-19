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
            GUI_INMOVESIZE, SM_REMOTESESSION, SWP_NOACTIVATE, SWP_NOOWNERZORDER, SWP_SHOWWINDOW,
            SW_HIDE, WM_NCDESTROY, WM_WINDOWPOSCHANGED, WS_EX_NOACTIVATE,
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

// railGeometry.ts 的顶部轮廓从左上角到右上角，只有这时首尾两点都在顶边。
fn top_docked(outline: &[[f64; 2]]) -> bool {
    matches!(outline, [[_, 0.], .., [_, 0.]])
}

fn rail_points(width: i32, height: i32, outline: &[[f64; 2]]) -> Vec<POINT> {
    let top = top_docked(outline);
    let docked = outline[0][1] == 0.;
    let anchor = if outline[0][0] == 1. { width } else { 0 };
    let mut points = Vec::with_capacity(outline.len() + 2);
    if docked {
        points.push(POINT { x: anchor, y: 0 });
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
        let toward_left = if docked && !top {
            anchor == width
        } else {
            x < 0.5
        };
        points.push(POINT {
            x: expand(x, width, toward_left),
            y: expand(y, height, !top && y < 0.5),
        });
    }
    if docked {
        points.push(POINT {
            x: if top { width - anchor } else { anchor },
            y: if top { 0 } else { height },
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
    insets: [i32; 4],
}

// 应用只有一个常驻悬浮窗。窗口消息及同步 Tauri 命令都在所属 UI 线程处理。
thread_local! {
    static BACKDROP: std::cell::Cell<Option<Backdrop>> = const { std::cell::Cell::new(None) };
}

fn place_backdrop(owner: HWND) {
    let Some(bg) = BACKDROP.get() else { return };
    let mut rect = RECT::default();
    let [left, top, right, bottom] = bg.insets;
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
        Some(_) if top_docked(outline) => [px(30.), px(1.), px(30.), px(3.)],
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
    BACKDROP.set(Some(Backdrop { hwnd, insets }));
    place_backdrop(owner);
    acrylic(hwnd, true)
}

#[tauri::command]
pub fn apply_surface(window: WebviewWindow, glass: bool, outline: Vec<[f64; 2]>) -> &'static str {
    let Ok(handle) = window.hwnd() else {
        return "basic";
    };
    let hwnd = handle.0;
    let main = window.label() != "floating";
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
            return "glass";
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
    if supported && !glass {
        "solid"
    } else {
        "basic"
    }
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
    fn top_rail_transposes_left_clip_including_concave_ends() {
        let left = [
            [0., 0.],
            [0.15, 0.04],
            [0.96, 0.2],
            [0.96, 0.8],
            [0.15, 0.96],
            [0., 1.],
        ];
        let top = left.map(|[x, y]| [y, x]);
        let points = rail_points(275, 73, &top);
        let coords: Vec<_> = points.iter().map(|p| (p.x, p.y)).collect();
        let expected: Vec<_> = rail_points(73, 275, &left)
            .iter()
            .map(|p| (p.y, p.x))
            .collect();
        assert_eq!(coords, expected);
        assert_eq!(coords.first(), Some(&(0, 0)));
        assert_eq!(coords.last(), Some(&(275, 0)));
    }
}
