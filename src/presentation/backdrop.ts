// WebView 顶层元素不一定能采样透明窗体的背景。只模糊被弹层覆盖的页面内容，文字仍单独绘制。
const surface = [
  '.view-switcher-menu', '.select-control-popup', '.settings-help-popover', '.app-update-popover',
  '.limit-detail-tooltip', '.dash-tooltip', '.tm-ui-tooltip', '.dash-device-menu', '.dash-drawer',
].join(',')
const ns = 'http://www.w3.org/2000/svg'
function svg(tag: string, attrs: Record<string, number | string>) {
  const node = document.createElementNS(ns, tag)
  for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, String(value))
  return node
}
let sequence = 0
type Region = { x: number; y: number; width: number; height: number; opacity: number }

function updateFilter(filter: SVGElement, regions: Region[]) {
  const x = Math.min(...regions.map(r => r.x)) - 18
  const y = Math.min(...regions.map(r => r.y)) - 18
  const width = Math.max(...regions.map(r => r.x + r.width)) + 18 - x
  const height = Math.max(...regions.map(r => r.y + r.height)) + 18 - y
  const bounds = { x, y, width, height }
  const blur = svg('feGaussianBlur', { ...bounds, in: 'SourceGraphic', stdDeviation: 6, result: 'soft' })
  const masks = regions.map(({ opacity, ...rect }, n) => svg('feFlood', {
    ...rect, 'flood-color': 'white', 'flood-opacity': opacity, result: 'pane' + n,
  }))
  let region = 'pane0'
  if (regions.length > 1) {
    region = 'combined'
    const merge = svg('feMerge', { ...bounds, result: region })
    for (const part of masks) merge.append(svg('feMergeNode', { in: part.getAttribute('result')! }))
    masks.push(merge)
  }
  filter.replaceChildren(blur, ...masks,
    svg('feComposite', { in: 'SourceGraphic', in2: region, operator: 'out', result: 'clear' }),
    svg('feComposite', { in: 'soft', in2: region, operator: 'in', result: 'frost' }),
    svg('feComposite', { in: 'clear', in2: 'frost', operator: 'arithmetic', k2: 1, k3: 1 }))
}

function overlap(el: HTMLElement, layers: HTMLElement[]) {
  const r = el.getBoundingClientRect()
  if (!r.width || !r.height) return []
  const x = (v: number) => Math.round(v * 100 * el.offsetWidth / r.width) / 100
  const y = (v: number) => Math.round(v * 100 * el.offsetHeight / r.height) / 100
  const areas: Region[] = []
  for (const layer of layers) {
    // 兼容库的弹层仍在父元素内。给祖先加滤镜会把菜单文字一起模糊，还会改变固定定位的参照。
    if (layer.classList.contains(':popover-open') && el.contains(layer)) continue
    const b = layer.getBoundingClientRect()
    const left = Math.max(r.left, b.left)
    const top = Math.max(r.top, b.top)
    const width = Math.min(r.right, b.right) - left
    const height = Math.min(r.bottom, b.bottom) - top
    if (width > 0 && height > 0) areas.push({
      x: x(left - r.left), y: y(top - r.top), width: x(width), height: y(height),
      opacity: Math.round(Number(getComputedStyle(layer).opacity) * 100) / 100,
    })
  }
  return areas
}

export function mountBackdrop(root: HTMLElement) {
  const defs = svg('svg', { width: 0, height: 0, 'aria-hidden': 'true', class: 'content-blur-definitions' })
  document.body.append(defs)
  const stack = new Set<HTMLElement>()
  const applied = new Map<HTMLElement, { filter: SVGElement; signature: string }>()
  const life = new AbortController()
  const options = { signal: life.signal, capture: true }
  let frame = 0
  function schedule() {
    if (!frame && (stack.size || applied.size)) frame = requestAnimationFrame(paint)
  }
  const resize = new ResizeObserver(schedule)
  const changes = new MutationObserver(schedule)
  changes.observe(document.documentElement, { attributeFilter: ['class', 'data-backdrop'] })
  function clear(node: HTMLElement) {
    node.classList.remove('content-blur-source')
    node.style.removeProperty('--content-blur-filter')
    applied.get(node)?.filter.remove()
    applied.delete(node)
  }
  function paint() {
    frame = 0
    for (const item of stack) {
      if (item.isConnected && (item.matches(':popover-open, :modal') || getComputedStyle(item).getPropertyValue('overlay') === 'auto')) continue
      stack.delete(item)
      resize.unobserve(item)
    }
    const html = document.documentElement
    if (!stack.size || document.hidden || html.dataset.backdrop === 'basic' || html.matches('.native-material-opaque,.native-reduced-transparency')) {
      for (const el of applied.keys()) clear(el)
      return
    }
    const layers = [root, ...stack]
    const areas = layers.map((el, i) => overlap(el, layers.slice(i + 1)))
    for (const el of applied.keys()) if (!layers.includes(el)) clear(el)
    layers.forEach((el,i) => {
      if (!areas[i].length) {
        if (applied.has(el)) clear(el)
        return
      }
      let active = applied.get(el)
      if (!active) {
        const id = 'panel-blur-' + ++sequence
        const filter = svg('filter', { id, x: 0, y: 0, width: '100%', height: '100%', 'color-interpolation-filters': 'sRGB' })
        defs.append(filter)
        el.style.setProperty('--content-blur-filter', 'url(#' + id + ')')
        el.classList.add('content-blur-source')
        active = { filter, signature: '' }
        applied.set(el, active)
      }
      const signature = JSON.stringify(areas[i])
      if (signature === active.signature) return
      updateFilter(active.filter, areas[i])
      active.signature = signature
    })
    // 静止时不轮询。仅在弹层进出或位置过渡尚未结束时继续取样。
    if (document.getAnimations().some(a => {
      const el = (a.effect as KeyframeEffect)?.target
      return el && (a.pending || a.playState === 'running') &&
        (layers.some(node => el.contains(node)) || root.contains(el) && a.effect?.getComputedTiming().endTime !== Infinity)
    })) schedule()
  }
  resize.observe(root)
  document.addEventListener('beforetoggle', e => {
    const el = e.target
    if (!(el instanceof HTMLElement) || !el.matches(surface)) return
    if ((e as ToggleEvent).newState === 'open') {
      el.classList.add('content-blur-surface')
      stack.delete(el)
      stack.add(el)
      resize.observe(el)
    }
    schedule()
  }, options)
  for (const type of ['scroll', 'input', 'toggle', 'change', 'transitionend', 'transitionrun', 'visibilitychange'])
    document.addEventListener(type, schedule, options)
  window.addEventListener('resize', schedule, options)
  window.addEventListener('pagehide', () => {
    life.abort()
    resize.disconnect()
    changes.disconnect()
    cancelAnimationFrame(frame)
    for (const el of applied.keys()) clear(el)
    defs.remove()
  }, { once: true })
}
