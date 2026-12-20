// 以 Qt 版的二次曲线同时裁剪 WebView 和 Windows 磨砂层。内部用相对坐标，避免 DPI 取整后错位。
export type Edge = 'left' | 'right' | 'top' | 'bottom' | ''
export type RingTarget = { id: string; top: number; centerX?: number }
type WorkArea = { position: { x: number; y: number }; size: { width: number; height: number } }
export function horizontalRail(edge: Edge) {
  return edge === 'top' || edge === 'bottom'
}
export function railOutline(w: number, h: number, edge: Edge): number[][] {
  // 横排只交换轮廓坐标，图标和文字仍正向显示。
  if (horizontalRail(edge))
    return railOutline(h, w, edge === 'top' ? 'left' : 'right').map(([x, y]) => [y, x])
  const points: number[][] = []
  const radius = Math.min(20, (w - 4) / 2)
  function point(x: number, y: number) {
    points.push([edge === 'left' ? 1 - x / w : x / w, y / h])
  }
  function curve(x: number, y: number, cx: number, cy: number, ex: number, ey: number) {
    for (let i = 0; i <= 12; i++) {
      const t = i / 12,
        s = 1 - t
      point(s * s * x + 2 * s * t * cx + t * t * ex, s * s * y + 2 * s * t * cy + t * t * ey)
    }
  }
  const r = radius + 2
  if (!edge) {
    // 自由悬浮时四角为圆弧，贴边后才改成与屏幕相接的二次曲线。
    const corners = [
      [w - r, r],
      [w - r, h - r],
      [r, h - r],
      [r, r],
    ]
    corners.forEach(([cx, cy], index) => {
      for (let i = 0; i <= 12; i++) {
        const angle = ((index - 1 + i / 12) * Math.PI) / 2
        point(cx + Math.cos(angle) * radius, cy + Math.sin(angle) * radius)
      }
    })
    return points
  }
  const top = 14,
    bottom = h - top
  curve(w, 0, w, top, w - top, top)
  curve(r, top, 2, top, 2, top + radius)
  curve(2, bottom - radius, 2, bottom, r, bottom)
  curve(w - top, bottom, w, bottom, w, h)
  return points
}

// 切换方向前就需要新尺寸，不能用上一次布局的 DOM 高度计算横排宽度。
export function railSize(width: number, count: number, edge: Edge) {
  const gaps = Math.max(0, count - 1) * 8
  return horizontalRail(edge)
    ? { width: (width - 4) * count + gaps + 44, height: 62 + 16 }
    : { width, height: 62 * count + gaps + (edge ? 44 : 16) }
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
