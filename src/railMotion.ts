import { horizontalRail, railLayout, railOutline, railShoulder, type Edge, type railDock } from './railGeometry'

type Rail = ReturnType<typeof railDock>
export type Bounds = [number, number, number, number]
const mix = (a: number, b: number, t: number) => a + (b - a) * t

const settle = 'cubic-bezier(.333333, 1, .666667, 1)'

export function edgeFade(node: HTMLElement, visible: boolean) {
  const opacity = visible ? 0 : Number(getComputedStyle(node).opacity)
  return node.animate([{ opacity }, { opacity: Number(visible) }], {
    id: visible ? 'edge-fade-in' : 'edge-fade-out',
    duration: visible ? 150 : 120,
    easing: settle,
    fill: visible ? 'backwards' : 'both',
  })
}

// 只移动绘制遮罩，点击范围与原生玻璃始终使用完整轮廓。
// 先收集可见按钮并读取布局，再创建动画，避免在测量中插入写操作。
export function prepareRailReveal(root: HTMLElement, edge: Edge) {
  const across = horizontalRail(edge)
  const rect = root.getBoundingClientRect()
  const half = (across ? rect.width : rect.height) / 2 || 1
  const buttons = []
  for (const button of root.querySelectorAll<HTMLElement>('.float-items > button')) {
    const box = button.getBoundingClientRect()
    const center = across ? box.left - rect.left + box.width / 2 : box.top - rect.top + box.height / 2
    const offset = Math.abs(center - half)
    if (offset <= half) buttons.push({ button, delay: 140 + offset / half * 160 })
  }

  const direction = across ? 'right' : 'bottom'
  const curtain = (length: string) => ({
    maskPosition: 'center',
    maskRepeat: 'no-repeat',
    maskImage: 'linear-gradient(to ' + direction + ', transparent, #000 24px, #000 calc(100% - 24px), transparent)',
    maskSize: across ? length + ' 100%' : '100% ' + length,
  })
  const animations: Animation[] = []
  function prepare(target: Element, frames: Keyframe[], timing: KeyframeAnimationOptions) {
    const animation = target.animate(frames, { ...timing, fill: 'backwards' })
    animation.pause()
    animations.push(animation)
  }

  prepare(root, [curtain('68px'), curtain('calc(100% + 48px)')], { id: 'rail-unfurl', duration: 600, easing: settle })
  const easing = 'cubic-bezier(.22, 1, .36, 1)'
  const sweep = 560
  for (const { button, delay } of buttons) {
    for (const circle of button.querySelectorAll('.ring-progress')) {
      const length = Number.parseFloat(circle.getAttribute('stroke-dasharray') ?? '')
      if (!(length > 0)) continue
      prepare(circle, [length, 0].map(n => ({ strokeDashoffset: n + 'px' })),
        { id: 'rail-sweep', duration: sweep, delay, easing })
    }
    const label = button.querySelector('b')
    if (label) {
      // 数字从弧线进度的四成处开始。宿主确认窗口显示后统一播放。
      const frames = [0, 1].map(opacity => ({ opacity, transform: opacity ? 'none' : 'translateY(2px)' }))
      prepare(label, frames, { id: 'rail-figure', duration: sweep / 2, delay: delay + sweep * .4, easing })
    }
  }
  return animations
}

// 把四段曲线统一为从左上角开始的顺时针顺序。直接插值镜像轮廓会在中途交叉。
function contour(width: number, length: number, side: Edge) {
  const points = railOutline(width, length, side).map(([x, y]) => [
    (x - 0.5) * width,
    (y - 0.5) * length,
  ])
  if (side === 'right') {
    const half = points.length / 2
    return [...points.slice(0, half).reverse(), ...points.slice(half).reverse()]
  }
  if (!side) points.unshift(...points.splice(-points.length / 4))
  return points
}

// 统一在竖排坐标系中描述两端，横排相当于底板逆时针转 90°，图标只移动中心。
function layout(box: Rail, scale: number, width: number, tasks: boolean, offset: number) {
  const horizontal = horizontalRail(box.edge)
  const side = box.edge === 'top' ? 'right' : box.edge === 'bottom' ? 'left' : box.edge
  const cross = (horizontal ? box.height : box.width) / scale
  const length = (horizontal ? box.width : box.height) / scale
  const { padding, cell, gap } = railLayout(width, box.edge)
  const step = cell + gap
  const task = tasks && box.edge === 'top'
  const first = padding + cell / 2 - length / 2
  return {
    x: (box.x + box.width / 2) / scale,
    y: (box.y + box.height / 2) / scale,
    horizontal,
    cross,
    body: length - (side ? 2 * railShoulder : 0),
    outline: contour(cross, length, side),
    task,
    along: (i: number) => i < 0 ? first : first + (i + Number(task)) * step - offset,
  }
}

export function railMotion(
  from: Rail,
  to: Rail,
  scale: number,
  width: number,
  tasks: boolean,
  scroll: number,
) {
  const a = layout(from, scale, width, tasks, scroll)
  const turning = a.horizontal !== horizontalRail(to.edge)
  const b = layout(to, scale, width, tasks, turning ? 0 : scroll)
  const x = Math.min(from.x, to.x)
  const y = Math.min(from.y, to.y)
  const w = Math.max(from.x + from.width, to.x + to.width) - x
  const h = Math.max(from.y + from.height, to.y + to.height) - y
  const bounds: Bounds = [x, y, w, h]

  // 松开旧边的凹弧，转向中段用圆角底板包住正向的图标和数字，再贴合新边。
  // 只采样几组关键帧，帧间插值交给 WebView。原生窗口只需在开始和结束时定位。
  const steps = turning ? 16 : 6
  const frames = Array.from({ length: steps + 1 }, (_, index) => {
    const p = index / steps
    const angle = mix(Number(a.horizontal), Number(b.horizontal), p) * Math.PI / 2
    const sin = Math.sin(angle)
    const cos = Math.cos(angle)
    const bend = turning ? Math.sin(Math.PI * p) ** 2 : 0
    const loose = from.edge === to.edge ? 0 : Math.sin(Math.PI * Math.min(0.5, p * 2, 2 - p * 2)) ** 2
    const cross = mix(a.cross, b.cross, p)
    const free = contour(
      mix(cross, Math.max(84, cross), bend),
      mix(a.body, b.body, p) + 18 * bend,
      '',
    )
    const outline = a.outline.map(([u, v], i) => {
      const dx = mix(mix(u, b.outline[i][0], p), free[i][0], loose)
      const dy = mix(mix(v, b.outline[i][1], p), free[i][1], loose)
      return [cos * dx + sin * dy, cos * dy - sin * dx]
    })
    // 宽环转向时投影可能比起点和终点都宽，等比收拢底板和图标，防止末项被裁切。
    const xs = outline.map(([x]) => x)
    const ys = outline.map(([, y]) => y)
    const left = Math.min(...xs), right = Math.max(...xs)
    const top = Math.min(...ys), bottom = Math.max(...ys)
    const fit = Math.min(1, w / scale / (right - left), h / scale / (bottom - top))
    const cx = Math.max(-left * fit, Math.min(mix(a.x, b.x, p) - x / scale, w / scale - right * fit))
    const cy = Math.max(-top * fit, Math.min(mix(a.y, b.y, p) - y / scale, h / scale - bottom * fit))
    const polygon = outline.map(([u, v]) =>
      (cx + u * fit).toFixed(2) + 'px ' + (cy + v * fit).toFixed(2) + 'px',
    )
    return {
      clipPath: 'polygon(' + polygon.join(',') + ')',
      slot(i: number) {
        const at = mix(a.along(i), b.along(i), p)
        const left = cx + sin * at * fit
        const top = cy + cos * at * fit
        // 等第一个账户让出位置再显现任务入口，反向切换时先收起。
        const opacity = i < 0 ? Math.max(0, 4 * mix(Number(a.task), Number(b.task), p) - 3) : 1
        const size = fit * (1 - 0.08 * bend) * (0.7 + 0.3 * opacity)
        return {
          transform: `translate(${left}px,${top}px) translate(-50%,-50%) scale(${size})`,
          opacity,
        }
      },
    }
  })
  const duration = turning ? Math.min(440, 280 + Math.max(a.body, b.body) * 0.25) : 210
  return { bounds, frames, duration }
}
