//! 主面板和悬浮窗使用与 1.x 相同的“系统模糊 + 前景着色”。
pub(crate) mod bubble;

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
                DwmEnableBlurBehindWindow, DwmExtendFrameIntoClientArea, DwmSetWindowAttribute,
                DWMSBT_MAINWINDOW, DWMSBT_NONE, DWMSBT_TABBEDWINDOW, DWMSBT_TRANSIENTWINDOW,
                DWMWA_BORDER_COLOR, DWMWA_COLOR_NONE, DWMWA_SYSTEMBACKDROP_TYPE,
                DWMWA_USE_IMMERSIVE_DARK_MODE, DWMWA_WINDOW_CORNER_PREFERENCE, DWMWCP_DONOTROUND,
                DWMWCP_ROUND, DWM_BB_BLURREGION, DWM_BB_ENABLE, DWM_BB_TRANSITIONONMAXIMIZED,
                DWM_BLURBEHIND,
            },
            Gdi::{
                CreatePolygonRgn, CreateRectRgn, CreateRoundRectRgn, DeleteObject, SetWindowRgn,
                WINDING,
            },
        },
        System::LibraryLoader::{GetModuleHandleW, GetProcAddress},
        UI::Controls::MARGINS,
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
    accent_policy(hwnd, enable, 0)
}

fn accent_policy(hwnd: HWND, enable: bool, gradient: u32) -> bool {
    // 供 2.1 磨砂、细环底窗、实验性 Accent 和不支持系统 Acrylic 的设备使用。
    type SetComposition = unsafe extern "system" fn(HWND, *const Composition) -> i32;
    let mut policy = AccentPolicy {
        state: if enable { 4 } else { 0 },
        flags: 0,
        gradient,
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

#[derive(Default, serde::Deserialize)]
#[serde(default)]
pub struct BackdropOptions {
    style: String,
    dark: bool,
    transparent: bool,
}

fn frame(hwnd: HWND, margin: i32) -> bool {
    let margins = MARGINS {
        cxLeftWidth: margin,
        cxRightWidth: margin,
        cyTopHeight: margin,
        cyBottomHeight: margin,
    };
    unsafe { DwmExtendFrameIntoClientArea(hwnd, &margins) >= 0 }
}

// 与 Token Monitor windowsBackdrop.js 一样，在完成 Blur、Frame 和 Accent 三步后再释放区域。
fn accent_blur(hwnd: HWND, enable: bool) -> bool {
    unsafe {
        let region = if enable {
            CreateRectRgn(0, 0, -1, -1)
        } else {
            null_mut()
        };
        if enable && region.is_null() {
            return false;
        }
        let blur = DWM_BLURBEHIND {
            dwFlags: if enable {
                DWM_BB_ENABLE | DWM_BB_BLURREGION | DWM_BB_TRANSITIONONMAXIMIZED
            } else {
                DWM_BB_ENABLE
            },
            fEnable: enable.into(),
            hRgnBlur: region,
            fTransitionOnMaximized: enable.into(),
        };
        let ok = DwmEnableBlurBehindWindow(hwnd, &blur) >= 0
            && (!enable || (frame(hwnd, -1) && accent_policy(hwnd, true, 0x3a232323)));
        if enable {
            DeleteObject(region);
        }
        ok
    }
}

fn clear_material(hwnd: HWND) {
    acrylic(hwnd, false);
    accent_blur(hwnd, false);
    frame(hwnd, 0);
    dwm(hwnd, DWMWA_SYSTEMBACKDROP_TYPE, DWMSBT_NONE as u32);
}

fn material(
    window: &WebviewWindow,
    hwnd: HWND,
    supported: bool,
    glass: bool,
    options: BackdropOptions,
) -> &'static str {
    clear_material(hwnd);
    let panel = matches!(window.label(), "main" | "dashboard");
    if panel && (!glass || matches!(options.style.as_str(), "accent" | "frosted")) {
        // 只复原 WebView2 的透明画布。Tao 的 HWND 背景画刷忽略 alpha，会把玻璃挡住。
        let _ = window
            .as_ref()
            .set_background_color(Some(tauri::webview::Color(0, 0, 0, 0)));
    }
    if !glass {
        return if options.transparent {
            "transparent"
        } else {
            "solid"
        };
    }
    if !supported {
        return "basic";
    }
    if panel && options.style == "frosted" {
        // 2.1 仅让系统模糊后景，前景由页面染色。清除上个系统材质的深色标记。
        dwm(hwnd, DWMWA_USE_IMMERSIVE_DARK_MODE, 0);
        return if acrylic(hwnd, true) {
            "glass"
        } else {
            "basic"
        };
    }
    dwm(hwnd, DWMWA_USE_IMMERSIVE_DARK_MODE, options.dark.into());
    match options.style.as_str() {
        "accent" => {
            if accent_blur(hwnd, true) {
                return "accent";
            }
            clear_material(hwnd);
        }
        "mica" | "mica-alt" => {
            let alt = options.style == "mica-alt";
            let kind = if alt {
                DWMSBT_TABBEDWINDOW
            } else {
                DWMSBT_MAINWINDOW
            };
            // Windows 11 22H2 前没有此 DWM 属性。失败不改写用户选项，退回原磨砂。
            if frame(hwnd, -1) && dwm(hwnd, DWMWA_SYSTEMBACKDROP_TYPE, kind as u32) {
                return if alt { "mica-alt" } else { "mica" };
            }
            clear_material(hwnd);
        }
        _ => {}
    }
    // 与 Token Monitor 的 setBackgroundMaterial('acrylic') 一致。
    // 系统 Acrylic 使用 DWM 的临时窗口材质，不能与 Accent 共用同一条合成策略。
    if frame(hwnd, -1)
        && dwm(
            hwnd,
            DWMWA_SYSTEMBACKDROP_TYPE,
            DWMSBT_TRANSIENTWINDOW as u32,
        )
    {
        return "glass";
    }
    clear_material(hwnd);
    if acrylic(hwnd, true) {
        "glass"
    } else {
        "basic"
    }
}

// 仪表盘由 DWM 绘制圆角和缩放边框，不使用小窗的裁剪区域。
pub(crate) fn dashboard_material(
    window: &WebviewWindow,
    glass: bool,
    backdrop: Option<BackdropOptions>,
) -> &'static str {
    let options = backdrop.unwrap_or_default();
    let Ok(handle) = window.hwnd() else {
        return if glass && options.style == "frosted" {
            "basic"
        } else {
            "solid"
        };
    };
    let hwnd = handle.0;
    let supported = configure_frame(hwnd, true);
    material(window, hwnd, supported, glass, options)
}

fn configure_frame(hwnd: HWND, round: bool) -> bool {
    // 圆角属性从 Win11 开始可用。Win10 上 Accent 可能报告成功却只留下透明底，
    // 因此所有窗口共用这个能力判断，旧系统和远程桌面直接使用基础背景。
    let corners = if round {
        DWMWCP_ROUND
    } else {
        DWMWCP_DONOTROUND
    };
    let supported = dwm(hwnd, DWMWA_WINDOW_CORNER_PREFERENCE, corners as u32);
    dwm(hwnd, DWMWA_BORDER_COLOR, DWMWA_COLOR_NONE);
    supported && unsafe { GetSystemMetrics(SM_REMOTESESSION) } == 0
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

fn docked_rail(outline: &[[f64; 2]]) -> bool {
    horizontal_rail(outline) || matches!(outline, [[0., _], .., [0., _]] | [[1., _], .., [1., _]])
}

fn outline_points(width: i32, height: i32, outline: &[[f64; 2]], bubble: bool) -> Vec<POINT> {
    let horizontal = horizontal_rail(outline);
    let docked = !bubble && docked_rail(outline);
    // 收起后的图标条只占窗口中间一段。闭合到实际端点，避免挡住两端的桌面。
    let endpoint = |[x, y]: [f64; 2]| POINT {
        x: (x * width as f64).round() as i32,
        y: (y * height as f64).round() as i32,
    };
    let mut points = Vec::with_capacity(outline.len() + 2);
    if docked {
        points.push(endpoint(outline[0]));
    }
    // GDI 只能整像素裁剪。非整数缩放时，贴边凹弧和气泡描边的抗锯齿会占到第二个物理像素。
    // 只放宽系统区域，磨砂和 WebView 仍按原始曲线绘制。
    let pad = if bubble || docked { 2 } else { 1 };
    let expand = |ratio: f64, size: i32, toward_start: bool| {
        let p = ratio.clamp(0., 1.) * size as f64;
        if toward_start {
            (p.floor() as i32 - pad).max(0)
        } else {
            (p.ceil() as i32 + pad).min(size)
        }
    };
    // bubbleOutline 在尖角两侧各采样一半。靠近屏幕边缘时尖角偏离中线，
    // 仍要让两侧分别向外扩，否则其中一侧的描边会被裁掉。
    for (i, &[x, y]) in outline.iter().enumerate() {
        let before_tip = i < outline.len() / 2;
        let toward_left = if bubble && horizontal {
            before_tip
        } else if docked && !horizontal {
            outline[0][0] == 1.
        } else {
            x < 0.5
        };
        let toward_top = if bubble && !horizontal {
            before_tip
        } else if docked && horizontal {
            outline[0][1] == 1.
        } else {
            y < 0.5
        };
        points.push(POINT {
            x: expand(x, width, toward_left),
            y: expand(y, height, toward_top),
        });
    }
    if docked {
        points.push(endpoint(outline[outline.len() - 1]));
    }
    points
}

// WebView 的 CSS 裁剪不影响系统命中测试，原生窗口也按同一路径设置可点击范围。
fn clip(hwnd: HWND, scale: f64, label: &str, outline: &[[f64; 2]]) -> Option<[i32; 2]> {
    let mut rect = RECT::default();
    if unsafe { GetWindowRect(hwnd, &mut rect) } == 0 {
        return None;
    }
    let (width, height) = (rect.right - rect.left, rect.bottom - rect.top);
    if width <= 0 || height <= 0 {
        return None;
    }
    let region = if matches!(label, "floating" | "ring-details") && !outline.is_empty() {
        if !(3..=96).contains(&outline.len()) {
            return None;
        }
        let points = outline_points(width, height, outline, label == "ring-details");
        unsafe { CreatePolygonRgn(points.as_ptr(), points.len() as i32, WINDING) }
    } else {
        // 原生区域是二值裁剪，球的抗锯齿边缘由内缩后的 SVG 绘制。
        let diameter = if label == "floating" {
            width.min(height)
        } else {
            (16. * scale).round() as i32
        };
        unsafe { CreateRoundRectRgn(0, 0, width + 1, height + 1, diameter, diameter) }
    };
    if region.is_null() {
        return None;
    }
    // SetWindowRgn 成功时所有权转移给系统，失败才释放。
    if unsafe { SetWindowRgn(hwnd, region, 1) } == 0 {
        unsafe {
            DeleteObject(region);
        }
        return None;
    }
    Some([width, height])
}

// Windows 的亚克力会越过 SetWindowRgn 的轮廓。沿用 1.x 的做法，只在读数区域
// 后面放一个不接收输入的原生窗口，避免圆角、凹弧和悬浮球外出现方形雾块。
#[derive(Clone, Copy)]
struct Backdrop {
    hwnd: HWND,
    // 临时转场窗口没有固定磨砂范围，定位消息不能用旧边距重新显示底窗。
    insets: Option<[i32; 4]>,
}

// 只有细环和悬浮球共用的 floating 窗口需要矩形磨砂底窗。
thread_local! {
    static BACKDROP: std::cell::Cell<Option<Backdrop>> = const { std::cell::Cell::new(None) };
}

fn place_backdrop(owner: HWND) {
    let Some(bg) = BACKDROP.get() else {
        return;
    };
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
        // 仅自由悬浮的细环和悬浮球使用矩形磨砂底窗。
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
    // 暂停旧底窗跟随，落位后再按新轮廓选择磨砂层。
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
    backdrop: Option<BackdropOptions>,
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
            // 转向过程中由 WebView 动画绘制，不能留下上一条边的固定轮廓。
            bubble::clear(window.label());
            return Ok(if BACKDROP.get().is_some() {
                "glass"
            } else if glass {
                "basic"
            } else {
                "solid"
            });
        }
    }
    let bubble = window.label() == "ring-details";
    let scale = window.scale_factor().unwrap_or(1.);
    let size = clip(hwnd, scale, window.label(), &outline);
    let shaped = size.is_some();
    let supported = configure_frame(hwnd, main && !bubble);
    if !shaped {
        unsafe {
            SetWindowRgn(hwnd, null_mut(), 1);
        }
    }
    let options = backdrop.unwrap_or_default();
    if bubble || (!main && docked_rail(&outline)) {
        // 贴边凹弧和详情尖角都按前端的路径裁剪磨砂，避免内缩矩形与弧线之间出现色带。
        if !main {
            remove_backdrop(hwnd);
        }
        if let Some(size) = size.filter(|_| supported && glass && !outline.is_empty()) {
            if bubble::apply(window.label(), hwnd, size, &outline) {
                return Ok("glass");
            }
        }
        bubble::clear(window.label());
    } else if main {
        return Ok(material(&window, hwnd, supported && shaped, glass, options));
    } else {
        bubble::clear(window.label());
        if supported && shaped && glass && compact_glass(hwnd, scale, &outline) {
            return Ok("glass");
        }
        remove_backdrop(hwnd);
    }
    Ok(if !glass && options.transparent {
        "transparent"
    } else if supported && !glass {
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
    #[ignore = "隔离的 Windows WebView2 开发窗口，验证材质状态、回退、位置和圆角"]
    fn appearance_materials_preserve_window() {
        use tauri::Manager;
        use windows_sys::Win32::Graphics::{Dwm::DwmGetWindowAttribute, Gdi::GetWindowRgn};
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
        let main = app.get_webview_window("main").unwrap();
        let hwnd = main.hwnd().unwrap().0;
        main.show().unwrap();
        let origin = main.outer_position().unwrap();
        let size = main.outer_size().unwrap();
        for style in [
            "acrylic",
            "frosted",
            "accent",
            "mica",
            "mica-alt",
            "frosted",
            "transparent",
            "solid",
            "acrylic",
        ] {
            let options = BackdropOptions {
                style: style.into(),
                transparent: style == "transparent",
                dark: true,
            };
            let actual = apply_surface(
                main.clone(),
                !matches!(style, "transparent" | "solid"),
                vec![],
                None,
                Some(options),
            )
            .unwrap();
            if style == "frosted" {
                assert!(matches!(actual, "glass" | "basic"));
            }
            let mut kind = 0i32;
            unsafe {
                let hr = DwmGetWindowAttribute(
                    hwnd,
                    DWMWA_SYSTEMBACKDROP_TYPE as u32,
                    std::ptr::from_mut(&mut kind).cast(),
                    4,
                );
                println!("requested={style} applied={actual} DWM={kind} result={hr}");
                if matches!(actual, "mica" | "mica-alt") {
                    assert!(hr >= 0);
                    assert_eq!(
                        kind,
                        if actual == "mica" {
                            DWMSBT_MAINWINDOW
                        } else {
                            DWMSBT_TABBEDWINDOW
                        }
                    );
                } else if style == "acrylic" && actual == "glass" && hr >= 0 {
                    assert_eq!(kind, DWMSBT_TRANSIENTWINDOW);
                } else if hr >= 0 {
                    assert_eq!(kind, DWMSBT_NONE);
                }
                let rgn = CreateRectRgn(0, 0, 0, 0);
                assert_ne!(GetWindowRgn(hwnd, rgn), 0);
                DeleteObject(rgn);
            }
            assert_eq!(main.hwnd().unwrap().0, hwnd);
            assert_eq!(main.outer_size().unwrap(), size);
            assert_eq!(main.outer_position().unwrap(), origin);
        }
        // 在 Win11 上也覆盖 Win10 不支持原生材质时的路径。
        for style in ["accent", "acrylic", "mica", "mica-alt", "frosted"] {
            assert_eq!(
                material(
                    &main,
                    hwnd,
                    false,
                    true,
                    BackdropOptions {
                        style: style.into(),
                        ..Default::default()
                    }
                ),
                "basic"
            );
        }
        for (transparent, expected) in [(true, "transparent"), (false, "solid")] {
            assert_eq!(
                material(
                    &main,
                    hwnd,
                    false,
                    false,
                    BackdropOptions {
                        transparent,
                        ..Default::default()
                    }
                ),
                expected
            );
        }
        main.destroy().unwrap();
        app.cleanup_before_exit();
    }

    #[test]
    #[ignore = "需要 Windows 桌面和 WebView2，使用独立空白窗口检查转场和落位"]
    fn rail_transition_updates_bounds_clip_and_backdrop() {
        use tauri::Manager;
        use windows_sys::Win32::Graphics::Gdi::{CreateRectRgn, GetWindowRgn, PtInRegion};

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
        assert!(apply_surface(main.clone(), false, vec![], bounds, None).is_err());
        let glass = apply_surface(rail.clone(), true, vec![], None, None).unwrap() == "glass";
        assert!(clipped());
        rail.show().unwrap();
        apply_surface(rail.clone(), true, vec![], bounds, None).unwrap();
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
        let material =
            apply_surface(rail.clone(), true, top, Some([60, 90, 310, 78]), None).unwrap();
        assert!(clipped());
        assert_eq!(
            rail.outer_size().unwrap(),
            tauri::PhysicalSize::new(310, 78)
        );
        // 贴边后矩形底窗必须销毁，转回悬浮球时才能再次出现。
        assert!(BACKDROP.get().is_none());
        if glass {
            assert_eq!(material, "glass");
        }
        apply_surface(rail.clone(), true, vec![], bounds, None).unwrap();
        let side = vec![[1., 0.], [0., 0.2], [0., 0.8], [1., 1.]];
        assert_eq!(
            apply_surface(rail.clone(), true, side, Some([60, 90, 64, 206]), None).unwrap(),
            material
        );
        assert!(clipped() && BACKDROP.get().is_none());
        // 同一个原生窗口收起时，图标外的空白应能直接点击桌面。
        let folded = vec![[1., 0.3], [0.4, 0.34], [0.4, 0.66], [1., 0.7]];
        assert_eq!(
            apply_surface(rail.clone(), true, folded, None, None).unwrap(),
            material
        );
        unsafe {
            let rgn = CreateRectRgn(0, 0, 0, 0);
            assert_ne!(GetWindowRgn(hwnd, rgn), 0);
            assert_ne!(PtInRegion(rgn, 50, 103), 0);
            assert_eq!(PtInRegion(rgn, 10, 103), 0);
            assert_eq!(PtInRegion(rgn, 63, 20), 0);
            DeleteObject(rgn);
        }
        apply_surface(rail.clone(), true, vec![], None, None).unwrap();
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
    fn off_center_bubble_keeps_both_sides_of_the_tip() {
        // 贴近左上角，尖角前后的两个同坐标点必须向不同的方向取整。
        let side = [
            [0., 0.1],
            [0.95, 0.1],
            [1., 0.2],
            [1., 0.2],
            [0.95, 0.3],
            [0., 0.9],
        ];
        let vertical = outline_points(292, 200, &side, true);
        let horizontal = outline_points(200, 292, &side.map(|[x, y]| [y, x]), true);
        assert_eq!(vertical.len(), side.len());
        assert_eq!(horizontal.len(), side.len());
        assert_eq!((vertical[2].y, vertical[3].y), (38, 42));
        assert_eq!((horizontal[2].x, horizontal[3].x), (38, 42));
    }

    #[test]
    fn folded_rail_only_intercepts_the_center_strip() {
        let right = [[1., 0.3], [0.6, 0.34], [0.6, 0.66], [1., 0.7]];
        let bottom = right.map(|[x, y]| [y, x]);
        assert!(docked_rail(&right) && docked_rail(&bottom));
        let side = outline_points(60, 400, &right, false);
        let across = outline_points(400, 60, &bottom, false);
        assert!(side.iter().all(|p| p.x >= 34 && (118..=282).contains(&p.y)));
        assert!(across
            .iter()
            .all(|p| p.y >= 34 && (118..=282).contains(&p.x)));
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
            let points = outline_points(275, 73, &horizontal, false);
            let coords: Vec<_> = points.iter().map(|p| (p.x, p.y)).collect();
            let expected: Vec<_> = outline_points(73, 275, &side, false)
                .iter()
                .map(|p| (p.y, p.x))
                .collect();
            assert_eq!(coords, expected);
            assert_eq!(coords.first(), Some(&(0, anchor)));
            assert_eq!(coords.last(), Some(&(275, anchor)));
        }
    }
}
