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
#[ignore = "Windows 隔离空白窗口，验证仅托盘启动和首次打开细环"]
fn tray_only_creates_floating_on_first_enable() {
    let profile = tempfile::tempdir().unwrap();
    let mut context = startup_context(true);
    for window in &mut context.config_mut().app.windows {
        window.url = tauri::WebviewUrl::External("about:blank".parse().unwrap());
        window.focus = false;
        window.focusable = false;
        window.always_on_top = false;
        window.data_directory = Some(profile.path().join("webview"));
    }
    let mut config = settings::Config::default();
    config.prefs.floating = "hidden".into();
    let store = std::sync::Arc::new(settings::Store {
        config: std::sync::Mutex::new(config),
        dir: profile.path().to_owned(),
    });
    let mut app = tauri::Builder::default()
        .any_thread()
        .manage(store)
        .manage(usage::rate::Service::default())
        .manage(SharedMonitor::default())
        .build(context)
        .unwrap();
    #[allow(deprecated)]
    app.run_iteration(|_, _| {});
    assert!(app.get_webview_window("floating").is_none());
    let main = app.get_webview_window("main").unwrap();
    for visible in [false, true, false] {
        webview_visible(&main, visible);
        assert_webview_visible(&main, visible);
    }
    for mode in ["light_ring", "ball", "light_ring"] {
        settings::save_preferences(
            app.handle().clone(),
            app.state(),
            serde_json::json!({"floating": mode}),
        )
        .unwrap();
        assert_eq!(app.webview_windows().len(), 2);
        assert_eq!(
            app.state::<settings::Shared>().snapshot().prefs.floating,
            mode
        );
    }
    app.get_webview_window("floating")
        .unwrap()
        .destroy()
        .unwrap();
    main.destroy().unwrap();
    app.cleanup_before_exit();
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
