//! 参考 Token Monitor v0.111.0 的 DockBackdrop.cs 和 NativeCurve.cs（MIT）。
//! WebView2 是子窗口，HostBackdrop 可直接挂在同一宿主的下层，随细环或气泡移动和隐藏。
use std::{cell::Cell, mem::size_of};
use windows::{
    Graphics::{IGeometrySource2D, IGeometrySource2D_Impl},
    System::{DispatcherQueue, DispatcherQueueController},
    Win32::{
        Foundation::{E_NOTIMPL, HWND},
        Graphics::Direct2D::{
            Common::{D2D1_FIGURE_BEGIN_FILLED, D2D1_FIGURE_END_CLOSED},
            D2D1CreateFactory, ID2D1Factory, ID2D1Geometry, D2D1_FACTORY_TYPE_SINGLE_THREADED,
        },
        System::WinRT::{
            Composition::ICompositorDesktopInterop,
            CreateDispatcherQueueController, DispatcherQueueOptions,
            Graphics::Direct2D::{IGeometrySource2DInterop, IGeometrySource2DInterop_Impl},
            DQTAT_COM_STA, DQTYPE_THREAD_CURRENT,
        },
    },
    UI::Composition::{
        CompositionBorderMode, CompositionPath, CompositionPathGeometry, Compositor,
        Desktop::DesktopWindowTarget, SpriteVisual,
    },
};
use windows_core::{implement, Interface, Ref, Result};
use windows_numerics::Vector2;
use windows_sys::Win32::Graphics::Dwm::DWMWA_USE_HOSTBACKDROPBRUSH;

// CompositionPath 通过这两个接口取得 Direct2D 路径。只提供已经建好的几何对象。
#[implement(IGeometrySource2D, IGeometrySource2DInterop)]
struct Shape(ID2D1Geometry);

impl IGeometrySource2D_Impl for Shape_Impl {}
impl IGeometrySource2DInterop_Impl for Shape_Impl {
    fn GetGeometry(&self) -> Result<ID2D1Geometry> {
        Ok(self.0.clone())
    }

    fn TryGetGeometryUsingFactory(&self, _: Ref<'_, ID2D1Factory>) -> Result<ID2D1Geometry> {
        Err(E_NOTIMPL.into())
    }
}

// 与 SVG 共用归一化轮廓。GDI 命中区域为抗锯齿外扩过，直接用它会漏出雾边。
fn geometry(
    factory: &ID2D1Factory,
    [width, height]: [i32; 2],
    outline: &[[f64; 2]],
) -> Result<ID2D1Geometry> {
    let point =
        |[x, y]: [f64; 2]| Vector2::new((x * width as f64) as f32, (y * height as f64) as f32);
    unsafe {
        let path = factory.CreatePathGeometry()?;
        let sink = path.Open()?;
        sink.BeginFigure(point(outline[0]), D2D1_FIGURE_BEGIN_FILLED);
        for &p in &outline[1..] {
            sink.AddLine(point(p));
        }
        sink.EndFigure(D2D1_FIGURE_END_CLOSED);
        sink.Close()?;
        Ok(path.into())
    }
}

struct Glass {
    target: DesktopWindowTarget,
    sprite: SpriteVisual,
    path: CompositionPathGeometry,
    factory: ID2D1Factory,
    _queue: Option<DispatcherQueueController>,
}

impl Glass {
    fn new(hwnd: HWND) -> Result<Self> {
        // 复用窗口线程已有的队列。自行创建时，控制器要比合成对象活得更久。
        let queue = if DispatcherQueue::GetForCurrentThread().is_ok() {
            None
        } else {
            Some(unsafe {
                CreateDispatcherQueueController(DispatcherQueueOptions {
                    dwSize: size_of::<DispatcherQueueOptions>() as u32,
                    threadType: DQTYPE_THREAD_CURRENT,
                    apartmentType: DQTAT_COM_STA,
                })?
            })
        };
        let compositor = Compositor::new()?;
        let interop: ICompositorDesktopInterop = compositor.cast()?;
        let target = unsafe { interop.CreateDesktopWindowTarget(hwnd, false)? };
        let sprite = compositor.CreateSpriteVisual()?;
        sprite.SetBrush(&compositor.CreateHostBackdropBrush()?)?;
        sprite.SetBorderMode(CompositionBorderMode::Soft)?;
        let path = compositor.CreatePathGeometry()?;
        sprite.SetClip(&compositor.CreateGeometricClipWithGeometry(&path)?)?;
        target.SetRoot(&sprite)?;
        let factory = unsafe { D2D1CreateFactory(D2D1_FACTORY_TYPE_SINGLE_THREADED, None)? };
        Ok(Self {
            target,
            sprite,
            path,
            factory,
            _queue: queue,
        })
    }

    fn update(&self, size: [i32; 2], outline: &[[f64; 2]]) -> Result<()> {
        let source: IGeometrySource2D = Shape(geometry(&self.factory, size, outline)?).into();
        self.path.SetPath(&CompositionPath::Create(&source)?)?;
        self.sprite
            .SetSize(Vector2::new(size[0] as f32, size[1] as f32))
    }
}

impl Drop for Glass {
    fn drop(&mut self) {
        let _ = self.target.Close();
    }
}

// 贴边栏和详情气泡能同时显示。两个宿主各自更新轮廓，不能把材质挂到对方的窗口上。
thread_local! {
    static DETAILS: Cell<Option<Glass>> = const { Cell::new(None) };
    static RAIL: Cell<Option<Glass>> = const { Cell::new(None) };
}

fn layer(label: &str) -> &'static std::thread::LocalKey<Cell<Option<Glass>>> {
    if label == "floating" {
        &RAIL
    } else {
        &DETAILS
    }
}

pub(super) fn apply(label: &str, hwnd: super::HWND, size: [i32; 2], outline: &[[f64; 2]]) -> bool {
    let glass = match layer(label).take() {
        Some(glass) => glass,
        None => {
            if !super::dwm(hwnd, DWMWA_USE_HOSTBACKDROPBRUSH, 1) {
                return false;
            }
            let Ok(glass) = Glass::new(HWND(hwnd)) else {
                return false;
            };
            glass
        }
    };
    if glass.update(size, outline).is_err() {
        return false;
    }
    layer(label).set(Some(glass));
    true
}

pub(crate) fn clear(label: &str) {
    layer(label).take();
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn blur_reaches_all_edges_and_tip_but_stays_inside_bubble() -> Result<()> {
        let factory = unsafe { D2D1CreateFactory(D2D1_FACTORY_TYPE_SINGLE_THREADED, None)? };
        // 右侧尖角偏上。正文四边内侧 2px 都必须有磨砂，外侧和角落不能有。
        let outline = [
            [0., 18.],
            [18., 0.],
            [262., 0.],
            [280., 18.],
            [280., 36.],
            [291., 54.],
            [280., 72.],
            [280., 182.],
            [262., 200.],
            [18., 200.],
            [0., 182.],
        ]
        .map(|[x, y]| [x / 292., y / 200.]);
        for [width, height] in [[292, 200], [365, 250], [438, 300], [584, 400]] {
            let shape = geometry(&factory, [width, height], &outline)?;
            let inside = |x: f32, y: f32| unsafe {
                let point = Vector2::new(x * width as f32 / 292., y * height as f32 / 200.);
                shape.FillContainsPoint(point, None, 0.1).unwrap().as_bool()
            };
            for (x, y) in [
                (2., 100.),
                (278., 100.),
                (140., 2.),
                (140., 198.),
                (288., 54.),
            ] {
                assert!(inside(x, y), "{width}x{height} at ({x}, {y})");
            }
            assert!(!inside(1., 1.) && !inside(285., 100.));
        }
        Ok(())
    }
}
