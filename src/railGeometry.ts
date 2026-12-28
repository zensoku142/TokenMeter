// WebView、Windows 磨砂层和点击区域共用相对坐标，避免 DPI 取整后错位。
export type Edge = 'left' | 'right' | 'top' | 'bottom' | ''
export type RingTarget = { id: string; top: number; centerX?: number }
type WorkArea = { position: { x: number; y: number }; size: { width: number; height: number } }
export function horizontalRail(edge: Edge) {
  return edge === 'top' || edge === 'bottom'
}

export type Bubble = { side: Exclude<Edge, ''>; width: number; height: number; anchor: number }

// Token Monitor v0.111.0 edgeDock/shapes.js 的三次曲线。横排只交换坐标轴。
// 每段保留首尾，四段共 52 点，与自由悬浮的轮廓一一对应，转向时可直接插值。
function curves(width: number, height: number, side: Edge) {
  const horizontal = horizontalRail(side)
  const w = horizontal ? height : width
  const h = horizontal ? width : height
  const points: number[][] = []
  function curve(x0: number, y0: number, ax: number, ay: number, bx: number, by: number, x1: number, y1: number) {
    for (let i = 0; i <= 12; i++) {
      const t = i / 12, s = 1 - t
      const x = (s ** 3 * x0 + 3 * s * s * t * ax + 3 * s * t * t * bx + t ** 3 * x1) / w
      const y = (s ** 3 * y0 + 3 * s * s * t * ay + 3 * s * t * t * by + t ** 3 * y1) / h
      const across = side === 'left' || side === 'top' ? 1 - x : x
      points.push(horizontal ? [y, across] : [across, y])
    }
  }
  return { w, h, points, curve }
}

export function bubbleOutline({ side, width, height, anchor }: Bubble): number[][] {
  const { w, h, points, curve } = curves(width, height, side)
  const tail = Math.min(12, w / 2)
  const body = w - tail
  const r = Math.min(18, h / 2, body / 2)
  const neck = Math.min(18, h / 2 - r)
  const y = Math.max(r + neck, Math.min(h - r - neck, anchor))
  const arc = r * 0.448
  curve(0, r, 0, arc, arc, 0, r, 0)
  curve(body - r, 0, body - arc, 0, body, arc, body, r)
  curve(body, y - neck, body, y - neck * .4, body + tail / 2, y - 1.5, w - 1, y)
  curve(w - 1, y, body + tail / 2, y + 1.5, body, y + neck * .4, body, y + neck)
  curve(body, h - r, body, h - arc, body - arc, h, body - r, h)
  curve(r, h, arc, h, 0, h - arc, 0, h - r)
  return points
}

export const railWidth = 64
export const railShoulder = 28

export function railOutline(width: number, height: number, edge: Edge): number[][] {
  if (edge) {
    // 移植 railCommands 的贴边路径，凹弧在屏幕边缘垂直收尾，另一端与圆角相切。
    const { w, h, points, curve } = curves(width, height, edge)
    const s = Math.min(railShoulder, h / 2)
    const spread = Math.min(w * 0.53, w - 20)
    const r = Math.max(0, Math.min(20, (h - 2 * s) / 2, w - spread))
    const arc = r * 0.448
    curve(w, 0, w, s * 0.76, w * 0.75, s, w - spread, s)
    curve(r, s, arc, s, 0, s + arc, 0, s + r)
    curve(0, h - s - r, 0, h - s - arc, arc, h - s, r, h - s)
    curve(w - spread, h - s, w * 0.75, h - s, w, h - s * 0.76, w, h)
    return points
  }
  // 自由悬浮的四角仍然内缩，给抗锯齿留出空间。
  const points: number[][] = []
  const radius = Math.min(20, (width - 4) / 2)
  const r = radius + 2
  const corners = [
    [width - r, r],
    [width - r, height - r],
    [r, height - r],
    [r, r],
  ]
  corners.forEach(([cx, cy], index) => {
    for (let i = 0; i <= 12; i++) {
      const angle = ((index - 1 + i / 12) * Math.PI) / 2
      points.push([(cx + Math.cos(angle) * radius) / width, (cy + Math.sin(angle) * radius) / height])
    }
  })
  return points
}

// edgeDock/geometry.js 的贴侧布局。上下停靠保留任务入口宽度，自由悬浮保留原有尺寸。
export function railLayout(width: number, edge: Edge) {
  const horizontal = horizontalRail(edge)
  const side = !!edge && !horizontal
  return {
    padding: edge ? railShoulder + 4 : 8,
    cell: horizontal ? width - 4 : side ? 70 : 62,
    gap: side ? 2 : 8,
  }
}

// 切换方向前就需要新尺寸，不能用上一次布局的 DOM 高度计算横排宽度。
export function railSize(width: number, count: number, edge: Edge) {
  const { padding, cell, gap } = railLayout(width, edge)
  const length = 2 * padding + cell * count + Math.max(0, count - 1) * gap
  return horizontalRail(edge) ? { width: length, height: 78 } : { width, height: length }
}

// 从设置选边时居中；恢复坐标、改变宽度或增减账户时保留沿边位置。
export function railDock(
  area: WorkArea,
  scale: number,
  width: number,
  count: number,
  edge: Edge,
  pos?: { x: number; y: number },
) {
  const { x: left, y: top } = area.position
  const size = railSize(width, count, edge)
  const pixels = Math.min(Math.round(size.width * scale), area.size.width)
  const reserve = horizontalRail(edge) ? 0 : Math.round(32 * scale)
  const height = Math.min(Math.round(size.height * scale), Math.max(1, area.size.height - reserve))
  const right = left + area.size.width - pixels
  const bottom = top + area.size.height - height
  let x = pos ? Math.min(Math.max(pos.x, left), right) : Math.round((left + right) / 2)
  let y = pos ? Math.min(Math.max(pos.y, top), bottom) : Math.round((top + bottom) / 2)
  if (edge === 'left') x = left
  if (edge === 'right') x = right
  if (edge === 'top') y = top
  if (edge === 'bottom') y = bottom
  return { edge, x, y, width: pixels, height }
}

export function railPlacement(
  area: WorkArea,
  scale: number,
  pos: { x: number; y: number; edge?: Edge },
  oldWidth: number,
  width: number,
  count: number,
  drag?: { x: number; y: number; fromHorizontal: boolean; height: number },
  taskSlot = false,
) {
  // 仅顶部额外预留任务入口，转向期间必须按目标方向计算窗口宽度和抓取点。
  const slots = (edge: Edge) => count + Number(taskSlot && edge === 'top')
  if (!drag && pos.edge !== undefined) return railDock(area, scale, width, slots(pos.edge), pos.edge, pos)
  const { x: left, y: top } = area.position
  const right = left + area.size.width
  const bottom = top + area.size.height
  const threshold = 20 * scale
  // 超长竖排两端可能同时进入吸附范围，按抓取点判断，避免左右平移时意外转向。
  const tall = drag && area.size.height - drag.height <= 2 * threshold
  const upper = tall ? pos.y + drag.y * scale : pos.y
  const lower = tall ? upper : pos.y + (drag?.height ?? 0)
  let edge: Edge = ''
  if (upper - top <= threshold) edge = 'top'
  else if (drag && bottom - lower <= threshold) edge = 'bottom'
  const pixels = Math.min(Math.round(railSize(width, slots(edge), edge).width * scale), area.size.width)
  // 仅在拖动改变方向时把新窗口对准抓取点，恢复位置和调整宽度沿用已保存的左上角。
  const start =
    drag && drag.fromHorizontal !== horizontalRail(edge)
      ? pos.x + Math.round(drag.x * scale - pixels / 2)
      : pos.x
  if (!edge) {
    // 缩窄已吸附的细环时先看旧右边界，否则右侧会随宽度漂移。
    if (!drag?.fromHorizontal && Math.abs(pos.x + oldWidth - right) <= threshold) edge = 'right'
    else if (start - left <= threshold) edge = 'left'
    else if (right - start - pixels <= threshold) edge = 'right'
  }
  return railDock(area, scale, width, slots(edge), edge, { x: start, y: pos.y })
}
