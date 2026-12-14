// 以 Qt 版的二次曲线同时裁剪 WebView 和 Windows 磨砂层。内部用相对坐标，避免 DPI 取整后错位。
export type Edge = 'left' | 'right' | ''
export function railOutline(w: number, h: number, edge: Edge) {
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

export function railPlacement(
  area: { position: { x: number; y: number }; size: { width: number; height: number } },
  scale: number,
  pos: { x: number; y: number },
  oldWidth: number,
  width: number,
  content: number,
) {
  const { x: left, y: top } = area.position
  const right = left + area.size.width
  const pixels = Math.round(width * scale)
  // 缩窄或放大已吸附的细环时先看旧右边界，否则右侧会随宽度漂移。
  const atRight = Math.abs(pos.x + oldWidth - right) <= 20 * scale
  const x0 = atRight ? right - pixels : Math.min(Math.max(pos.x, left), right - pixels)
  const edge: Edge = x0 - left <= 20 * scale ? 'left' : right - x0 - pixels <= 20 * scale ? 'right' : ''
  const x = edge === 'left' ? left : edge === 'right' ? right - pixels : x0
  const height = Math.min(
    Math.round((content + (edge ? 44 : 16)) * scale),
    Math.max(1, area.size.height - Math.round(32 * scale)),
  )
  const y = Math.max(top, Math.min(pos.y, top + area.size.height - height))
  return { edge, x, y, width: pixels, height }
}
