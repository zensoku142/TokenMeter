// 以 Qt 版的二次曲线同时裁剪 WebView 和 Windows 磨砂层。内部用相对坐标，避免 DPI 取整后错位。
export type Edge = 'left' | 'right' | 'top' | ''
export type RingTarget = { id: string; top: number; centerX?: number }
export function railOutline(w: number, h: number, edge: Edge): number[][] {
  // 顶边与左边共用凹弧，交换轮廓坐标，图标和文字仍正向显示。
  if (edge === 'top') return railOutline(h, w, 'left').map(([x, y]) => [y, x])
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
  return edge === 'top'
    ? { width: (width - 4) * count + gaps + 44, height: 62 + 16 }
    : { width, height: 62 * count + gaps + (edge ? 44 : 16) }
}

export function railPlacement(
  area: { position: { x: number; y: number }; size: { width: number; height: number } },
  scale: number,
  pos: { x: number; y: number },
  oldWidth: number,
  width: number,
  count: number,
  drag?: { x: number; fromTop: boolean },
) {
  const { x: left, y: top } = area.position
  const right = left + area.size.width
  const threshold = 20 * scale
  const atTop = pos.y - top <= threshold
  const size = railSize(width, count, atTop ? 'top' : '')
  const pixels = Math.min(Math.round(size.width * scale), area.size.width)
  // 仅在拖动改变方向时把新窗口对准抓取点，恢复位置和调整宽度沿用已保存的左上角。
  const start =
    drag && drag.fromTop !== atTop ? pos.x + Math.round(drag.x * scale - pixels / 2) : pos.x
  const clamped = Math.min(Math.max(start, left), right - pixels)
  if (atTop)
    return {
      edge: 'top' as const,
      x: clamped,
      y: top,
      width: pixels,
      height: Math.min(Math.round(size.height * scale), area.size.height),
    }
  // 缩窄或放大已吸附的细环时先看旧右边界，否则右侧会随宽度漂移。
  const atRight = !drag?.fromTop && Math.abs(pos.x + oldWidth - right) <= threshold
  const x0 = atRight ? right - pixels : clamped
  const edge: Edge = x0 - left <= threshold ? 'left' : right - x0 - pixels <= threshold ? 'right' : ''
  const x = edge === 'left' ? left : edge === 'right' ? right - pixels : x0
  const height = Math.min(
    Math.round(railSize(width, count, edge).height * scale),
    Math.max(1, area.size.height - Math.round(32 * scale)),
  )
  const y = Math.max(top, Math.min(pos.y, top + area.size.height - height))
  return { edge, x, y, width: pixels, height }
}
