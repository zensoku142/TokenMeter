import { horizontalRail, railLayout, railOutline, railShoulder, type Edge, type railDock } from './railGeometry'

type Rail = ReturnType<typeof railDock>
export type Bounds = [number, number, number, number]
const mix = (a: number, b: number, t: number) => a + (b - a) * t

// Token Monitor v0.111.0 cardWindow.js 的 easeOutCubic，详情卡和细环共用。
export function edgeFade(node: HTMLElement, visible: boolean) {
  return node.animate(
    [{ opacity: visible ? 0 : Number(getComputedStyle(node).opacity) }, { opacity: visible ? 1 : 0 }],
    { id: visible ? 'edge-fade-in' : 'edge-fade-out', duration: visible ? 150 : 120,
      easing: 'cubic-bezier(.333333, 1, .666667, 1)', fill: visible ? 'backwards' : 'both' },
  )
}

// 移植 Edge Dock 的 railBodyLength 和 sweepRingsIn。遮罩只影响绘制，保持原生轮廓、
// 账户热区和滚动位置；横向停靠时改用水平轴。等宿主显示后再一起播放。
export function prepareRailReveal(root: HTMLElement, edge: Edge) {
  const horizontal = horizontalRail(edge)
  const axis = horizontal ? 'width' : 'height'
  const start = horizontal ? 'left' : 'top'
  const rect = root.getBoundingClientRect()
  const half = rect[axis] / 2 || 1
  const size = (length: string) => horizontal ? length + ' 100%' : '100% ' + length
  const mask = {
    maskPosition: 'center', maskRepeat: 'no-repeat',
    maskImage: 'linear-gradient(to ' + (horizontal ? 'right' : 'bottom') +
      ', transparent, #000 24px, #000 calc(100% - 24px), transparent)',
  }
  const runs = [root.animate([
    { ...mask, maskSize: size('68px') },
    { ...mask, maskSize: size('calc(100% + 48px)') },
  ], { id: 'rail-unfurl', duration: 600, easing: 'cubic-bezier(.333333, 1, .666667, 1)', fill: 'backwards' })]
  const easing = 'cubic-bezier(.22, 1, .36, 1)'
  for (const button of root.querySelectorAll<HTMLElement>('.float-items > button')) {
    const box = button.getBoundingClientRect()
    const center = box[start] - rect[start] + box[axis] / 2
    if (center < 0 || center > half * 2) continue
    const delay = 140 + Math.abs(center - half) / half * 160
    for (const arc of button.querySelectorAll<SVGCircleElement>('.ring-progress')) {
      const remaining = parseFloat(arc.getAttribute('stroke-dasharray') || '0')
      if (remaining > 0) runs.push(arc.animate([
        { strokeDashoffset: remaining + 'px' }, { strokeDashoffset: '0px' },
      ], { id: 'rail-sweep', duration: 560, delay, easing, fill: 'backwards' }))
    }
    const number = button.querySelector('b')
    if (number) runs.push(number.animate([
      { opacity: 0, transform: 'translateY(2px)' }, { opacity: 1, transform: 'none' },
    ], { id: 'rail-figure', duration: 280, delay: delay + 560 * .4, easing, fill: 'backwards' }))
  }
  for (const run of runs) run.pause()
  return runs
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
