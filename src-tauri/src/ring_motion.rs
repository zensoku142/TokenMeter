//! 仅用于细环详情卡。窗口线程拥有计时器，WebView 只提交一次目标位置。
use std::{cell::Cell, f64::consts::TAU, ptr::null_mut, time::Instant};
use windows_sys::Win32::{
    Foundation::{HWND, RECT},
    Graphics::Gdi::{MonitorFromWindow, HMONITOR, MONITOR_DEFAULTTONULL},
    UI::Shell::{DefSubclassProc, RemoveWindowSubclass, SetWindowSubclass},
    UI::WindowsAndMessaging::{
        GetWindowRect, IsWindowVisible, KillTimer, SetTimer, SetWindowPos, SWP_NOACTIVATE,
        SWP_NOOWNERZORDER, SWP_NOSIZE, SWP_NOZORDER, USER_TIMER_MINIMUM, WM_DISPLAYCHANGE,
        WM_DPICHANGED, WM_NCDESTROY, WM_SHOWWINDOW, WM_TIMER,
    },
};

const TIMER: usize = 0x544d_0003;
const MOVE_MS: u64 = 650;
const FLAGS: u32 = SWP_NOACTIVATE | SWP_NOZORDER | SWP_NOOWNERZORDER;
type Point = [i32; 2];

// 以启动时的位置和速度为初值。反向时只从最后绘制的一帧接续，不累计定时器抖动。
#[derive(Clone, Copy)]
struct Spring {
    from: Point,
    to: Point,
    initial: [f64; 2],
}

impl Spring {
    fn sample(self, ms: u64) -> (Point, [f64; 2]) {
        if ms >= MOVE_MS {
            return (self.to, [0.; 2]);
        }

        // 两个轴共用欠阻尼振子的状态转移系数。位移用物理像素，速度按秒计。
        const NATURAL: f64 = 2. * TAU;
        const DRAG: f64 = 0.86 * NATURAL;
        let frequency = (NATURAL * NATURAL - DRAG * DRAG).sqrt();
        let seconds = ms as f64 / 1000.;
        let (sin, cos) = (seconds * frequency).sin_cos();
        let attenuation = (-seconds * DRAG).exp();
        let drive = attenuation * sin / frequency;
        let direct = attenuation * cos;
        let displacement = direct + DRAG * drive;
        let momentum = direct - DRAG * drive;
        let restoring = -NATURAL * NATURAL * drive;

        let mut frame = self.to;
        let mut velocity = [0.; 2];
        for axis in 0..2 {
            let goal = f64::from(self.to[axis]);
            let offset = f64::from(self.from[axis]) - goal;
            let speed = self.initial[axis];
            let position = goal + (offset * displacement + speed * drive);
            // 正负半像素都向坐标增大方向取整，保证跨过屏幕原点时不会跳动。
            frame[axis] = (position + 0.5).floor() as i32;
            velocity[axis] = offset * restoring + speed * momentum;
        }
        (frame, velocity)
    }
}

#[derive(Clone, Copy)]
struct Motion {
    card: HWND,
    rail: HWND,
    monitor: HMONITOR,
    started: Instant,
    spring: Spring,
    last: Point,
    velocity: [f64; 2],
    bounds: [i32; 4],
}

// 主窗口线程只管理唯一的 ring-details，不在消息回调间持有可变引用。
thread_local! {
    static ACTIVE: Cell<Option<Motion>> = const { Cell::new(None) };
    static PINNED: Cell<HWND> = const { Cell::new(null_mut()) };
}

fn clamp([x, y]: Point, [left, top, right, bottom]: [i32; 4]) -> Point {
    [x.clamp(left, right), y.clamp(top, bottom)]
}

fn stop(card: HWND) -> Option<Motion> {
    let motion = ACTIVE.get().filter(|m| m.card == card)?;
    ACTIVE.set(None);
    unsafe {
        KillTimer(card, TIMER);
        RemoveWindowSubclass(card, Some(watch), TIMER);
    }
    Some(motion)
}

pub(super) fn mode(card: HWND, pinned: bool, hidden: bool) {
    PINNED.set(if pinned { card } else { null_mut() });
    if pinned || hidden {
        stop(card);
    }
}

unsafe extern "system" fn watch(
    card: HWND,
    msg: u32,
    wp: usize,
    lp: isize,
    _: usize,
    _: usize,
) -> isize {
    if msg == WM_TIMER && wp == TIMER {
        tick(card);
        return 0;
    }
    if matches!(msg, WM_NCDESTROY | WM_DPICHANGED | WM_DISPLAYCHANGE)
        || (msg == WM_SHOWWINDOW && wp == 0)
    {
        stop(card);
    }
    DefSubclassProc(card, msg, wp, lp)
}

fn tick(card: HWND) {
    let Some(mut m) = ACTIVE.get().filter(|m| m.card == card) else {
        return;
    };
    if unsafe {
        IsWindowVisible(card) == 0
            || IsWindowVisible(m.rail) == 0
            || MonitorFromWindow(card, MONITOR_DEFAULTTONULL) != m.monitor
            || MonitorFromWindow(m.rail, MONITOR_DEFAULTTONULL) != m.monitor
    } {
        stop(card);
        return;
    }
    let ms = m.started.elapsed().as_millis() as u64;
    let (position, velocity) = m.spring.sample(ms);
    let [x, y] = clamp(position, m.bounds);
    let moved = m.last != [x, y];
    m.last = [x, y];
    m.velocity = velocity;
    // SetWindowPos 会同步派发窗口消息。先提交状态，避免重入时旧帧覆盖新目标。
    if ms >= MOVE_MS {
        stop(card);
    } else {
        ACTIVE.set(Some(m));
    }
    if moved && unsafe { SetWindowPos(card, null_mut(), x, y, 0, 0, FLAGS | SWP_NOSIZE) } == 0 {
        stop(card);
    }
}

pub(super) fn place(
    card: HWND,
    rail: HWND,
    [x, y, w, h]: [i32; 4],
    bounds: [i32; 4],
    animate: bool,
) -> bool {
    let previous = stop(card);
    let mut rect = RECT::default();
    let monitor = unsafe { MonitorFromWindow(rail, MONITOR_DEFAULTTONULL) };
    let moving = animate
        && PINNED.get() != card
        && !monitor.is_null()
        && unsafe {
            IsWindowVisible(card) != 0
                && IsWindowVisible(rail) != 0
                && MonitorFromWindow(card, MONITOR_DEFAULTTONULL) == monitor
                && GetWindowRect(card, &mut rect) != 0
        };
    let from = clamp([rect.left, rect.top], bounds);
    let to = [x, y];
    if moving && from != to {
        let initial = previous
            .filter(|m| m.monitor == monitor && m.last == from)
            .map_or([0.; 2], |m| m.velocity);
        // 一次性更新最终尺寸，随后只移动位置，避免反复缩放 WebView2 和重建圆角区域。
        if unsafe { SetWindowPos(card, null_mut(), from[0], from[1], w, h, FLAGS) } != 0 {
            ACTIVE.set(Some(Motion {
                card,
                rail,
                monitor,
                started: Instant::now(),
                spring: Spring { from, to, initial },
                last: from,
                velocity: initial,
                bounds,
            }));
            // Windows 在默认时钟粒度下会把 16ms 合并成约 31ms。仅在运动期间使用
            // 窗口计时器的最短间隔，位置按真实时间计算，不修改系统计时精度。
            if unsafe {
                SetWindowSubclass(card, Some(watch), TIMER, 0) != 0
                    && SetTimer(card, TIMER, USER_TIMER_MINIMUM, None) != 0
            } {
                return true;
            }
            stop(card);
        }
    }
    unsafe { SetWindowPos(card, null_mut(), x, y, w, h, FLAGS) != 0 }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reversing_keeps_the_velocity_of_the_painted_frame() {
        // 用上游 cardSpring.js 实际计算的双轴轨迹，含坐标为负的副屏。
        let first = Spring {
            from: [360, 94],
            to: [-175, 454],
            initial: [0.; 2],
        };
        assert_eq!(first.sample(0).0, [360, 94]);
        assert_eq!(first.sample(64).0, [251, 167]);
        let (from, initial) = first.sample(128);
        assert_eq!(from, [82, 281]);
        assert!((initial[0] + 2417.192119895977).abs() < 1e-9);
        assert!((initial[1] - 1626.521800303835).abs() < 1e-9);
        let next = Spring {
            from,
            to: [490, 41],
            initial,
        };
        for (ms, frame) in [
            (0, from),
            (16, [57, 299]),
            (96, [154, 245]),
            (320, [466, 56]),
            (480, [492, 40]),
            (649, [491, 40]),
        ] {
            assert_eq!(next.sample(ms).0, frame);
        }
        assert_eq!(next.sample(650), (next.to, [0.; 2]));
        assert_eq!(next.sample(900), (next.to, [0.; 2]));
    }

    #[test]
    fn work_area_contains_rebound_and_edge_positions() {
        let bounds = [-1920, -140, -360, 650];
        assert_eq!(clamp([-1924, 652], bounds), [-1920, 650]);
        assert_eq!(clamp([-359, -145], bounds), [-360, -140]);
        assert_eq!(clamp([-880, 240], bounds), [-880, 240]);
    }
}
