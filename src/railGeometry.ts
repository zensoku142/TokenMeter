// WebView、Windows 磨砂层和点击区域共用相对坐标，避免 DPI 取整后错位。
export type Edge = 'left' | 'right' | 'top' | 'bottom' | ''
export type RailActivity = 'running' | 'waiting' | 'idle' | 'unknown'
export type RingTarget = { id: string; top: number; centerX?: number }
type WorkArea = { position: { x: number; y: number }; size: { width: number; height: number } }
export function horizontalRail(edge: Edge) {
  return edge === 'top' || edge === 'bottom'
}

export type Bubble = { side: Exclude<Edge, ''>; width: number; height: number; anchor: number }

// 贴边与自由悬浮共用同一个顶点序号。每条三次曲线均包含两个端点，
// 否则转向时前端、原生点击区和玻璃裁剪的分段会错开。
type Coordinates = [number, number, number, number]
const divisions = 12
const weights = Array.from({ length: divisions + 1 }, (_, step) => {
  const t = step / divisions
  const u = 1 - t
  return [u ** 3, 3 * u * u * t, 3 * u * t * t, t ** 3] as const
})

function outline(side: Edge, w: number, h: number, spans: [Coordinates, Coordinates][]) {
  const transpose = horizontalRail(side)
  const mirror = side === 'left' || side === 'top'
  const result: number[][] = []
  for (const [x, y] of spans) {
    for (const [a, b, c, d] of weights) {
      const across = (a * x[0] + b * x[1] + c * x[2] + d * x[3]) / w
      const along = (a * y[0] + b * y[1] + c * y[2] + d * y[3]) / h
      const offset = mirror ? 1 - across : across
      result.push(transpose ? [along, offset] : [offset, along])
    }
  }
  return result
}

export function bubbleOutline({ side, width, height, anchor }: Bubble): number[][] {
  const [w, h] = horizontalRail(side) ? [height, width] : [width, height]
  const tip = Math.min(12, w / 2)
  const right = w - tip
  const corner = Math.min(18, h / 2, right / 2)
  const reach = Math.min(18, h / 2 - corner)
  const center = Math.max(corner + reach, Math.min(anchor, h - corner - reach))
  const inset = .448 * corner
  const middle = right + tip / 2
  // 正文四个圆角，另两段从正文边缘到尖端再折回。尖端向内留一像素。
  return outline(side, w, h, [
    [[0, 0, inset, corner], [corner, inset, 0, 0]],
    [[right - corner, right - inset, right, right], [0, 0, inset, corner]],
    [[right, right, middle, w - 1], [center - reach, center - .4 * reach, center - 1.5, center]],
    [[w - 1, middle, right, right], [center, center + 1.5, center + .4 * reach, center + reach]],
    [[right, right, right - inset, right - corner], [h - corner, h - inset, h, h]],
    [[corner, inset, 0, 0], [h, h, h - inset, h - corner]],
  ])
}

export const railWidth = 64
export const railShoulder = 28

// 参考 Agent HUD 的 logoStrip / compactMark。保留展开窗口的坐标系，
// 只改变居中的底板轮廓和行距，防止收展触发移动事件、覆盖停靠位置。
export function foldedRail(width: number, height: number, edge: Edge, count: number, quota: boolean) {
  const [w, h] = horizontalRail(edge) ? [height, width] : [width, height]
  const cell = quota ? 34 : 23
  const inset = quota ? Math.min(4, (w - cell) / 2) : 7
  const gap = quota ? 6 : 9
  const depth = cell + 2 * inset
  const length = Math.min(h - 16, 2 * inset + count * cell + Math.max(0, count - 1) * gap)
  const start = (h - length) / 2
  const left = w - depth
  const bottom = h - start
  const radius = Math.min(length / 2, depth / 2)
  const bend = .448 * radius
  const shape = outline(edge, w, h, [
    [[w, w, w - 4, w - 8], [start - 8, start - 4, start, start]],
    [[left + radius, left + bend, left, left], [start, start, start + bend, start + radius]],
    [[left, left, left + bend, left + radius], [bottom - radius, bottom - bend, bottom, bottom]],
    [[w - 8, w - 4, w, w], [bottom, bottom, bottom + 4, bottom + 8]],
  ])
  return { shape, inset, padding: start + inset, cell, gap }
}

export function railOutline(width: number, height: number, edge: Edge): number[][] {
  if (edge) {
    const [w, h] = horizontalRail(edge) ? [height, width] : [width, height]
    const top = Math.min(h / 2, railShoulder)
    const bottom = h - top
    const shoulder = w - Math.min(w * .53, w - 20)
    const corner = Math.max(0, Math.min(20, (h - 2 * top) / 2, shoulder))
    const inset = .448 * corner
    const bend = .76 * top
    return outline(edge, w, h, [
      [[w, w, w * .75, shoulder], [0, bend, top, top]],
      [[corner, inset, 0, 0], [top, top, top + inset, top + corner]],
      [[0, 0, inset, corner], [bottom - corner, bottom - inset, bottom, bottom]],
      [[shoulder, w * .75, w, w], [bottom, bottom, h - bend, h]],
    ])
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
    for (let i = 0; i <= divisions; i++) {
      const angle = ((index - 1 + i / divisions) * Math.PI) / 2
      points.push([(cx + Math.cos(angle) * radius) / width, (cy + Math.sin(angle) * radius) / height])
    }
  })
  return points
}

// 横排保留任务位宽度，竖排用固定高度。沿边留白已包含两端的肩部。
export function railLayout(width: number, edge: Edge) {
  if (!edge) return { padding: 8, cell: 62, gap: 8 }
  const padding = railShoulder + 4
  return horizontalRail(edge)
    ? { padding, cell: width - 4, gap: 8 }
    : { padding, cell: 70, gap: 2 }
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
