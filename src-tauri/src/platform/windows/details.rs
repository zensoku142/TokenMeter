//! 细环气泡和任务浮层的延迟创建、定位与焦点。
use super::*;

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
pub(super) async fn prepare_details(app: AppHandle, tasks: Option<bool>) -> Result<(), String> {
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
pub(super) fn horizontal_details(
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
pub(super) enum DetailsPlacement {
    Ready(bool),
    Bubble {
        side: &'static str,
        anchor: f64,
        width: f64,
        height: f64,
    },
}

#[tauri::command]
pub(super) async fn place_details(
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

// 坐标均为屏幕物理像素。卡片内直接命中，外部只允许在两窗相向的边之间穿行。
fn in_corridor(rail: [i32; 4], card: [i32; 4], point: [i32; 2], slack: i32) -> bool {
    let [x, y, w, h] = card.map(i64::from);
    let [rx, ry, rw, rh] = rail.map(i64::from);
    let [px, py] = point.map(i64::from);
    if (x..x + w).contains(&px) && (y..y + h).contains(&py) {
        return true;
    }

    let gap = i64::from(slack);
    let horizontal = x + w <= rx || rx + rw <= x;
    let (along, across, near, far, start, end) = if horizontal {
        (px, py, (x + w).min(rx + rw), x.max(rx), y, y + h)
    } else {
        (py, px, (y + h).min(ry + rh), y.max(ry), x, x + w)
    };
    (near - gap..=far + gap).contains(&along) && (start - gap..=end + gap).contains(&across)
}

#[test]
fn corridor_includes_the_gap_but_not_the_rails_whole_axis() {
    let card = [-820, -300, 252, 160];
    let rail = [-556, -540, 90, 840];
    // 150% 缩放下的 6 个逻辑像素。两侧边界含端点，不能扩大到整个细环。
    for point in [[-577, -309], [-547, -131], [-820, -300], [-569, -141]] {
        assert!(in_corridor(rail, card, point, 9), "{point:?}");
    }
    for point in [[-546, -200], [-562, -310], [-562, -130], [-821, -299]] {
        assert!(!in_corridor(rail, card, point, 9), "{point:?}");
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
pub(super) fn ring_corridor(app: AppHandle, window: tauri::WebviewWindow) -> bool {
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
pub(super) enum RingMode {
    Preview,
    Pinned,
    Hidden,
}

pub(super) fn close_ring_details(card: tauri::WebviewWindow) {
    // 主窗接管或 Alt+F4 时先解除页面的固定状态，不能等已隐藏的细环再转发关闭事件。
    let _ = card.emit_to("ring-details", "ring-target", ());
    let _ = set_ring_details(card, RingMode::Hidden, None);
}

#[tauri::command]
pub(super) fn set_ring_details(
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
