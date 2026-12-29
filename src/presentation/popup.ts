export function popupPosition(anchor: DOMRect, view: { width: number; height: number },
  options: { width?: number; height?: number; align?: string; heightLimit?: number; preferAbove?: boolean } = {}) {
  const outer = 8
  const gap = 4
  const width = Math.max(0, Math.min(view.width - 2 * outer, Math.max(anchor.width, options.width ?? anchor.width)))
  const height = options.height ?? 320
  const limit = options.heightLimit ?? 320
  const up = Math.max(0, anchor.top - outer - gap)
  const down = Math.max(0, view.height - anchor.bottom - gap - outer)
  const opensAbove = !!options.preferAbove && Math.min(height, limit) <= up || down < height && down < up
  const maxHeight = Math.min(opensAbove ? up : down, limit)
  const x = options.align === 'end' ? anchor.right - width
    : options.align === 'center' ? anchor.left + (anchor.width - width) / 2 : anchor.left
  const left = Math.max(outer, Math.min(x, view.width - width - outer))
  const top = opensAbove ? anchor.top - gap - Math.min(height, maxHeight) : anchor.bottom + gap
  return { left, top, width, maxHeight, opensAbove }
}
