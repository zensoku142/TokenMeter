// 弹层和纵向列表的滚动条悬浮在可视区域外层，不能改变内容宽度和标题对齐。
const widget = [
  '.view-switcher-menu', '.live-token-rate-card-body', '.settings-help-popover', '.app-update-popover',
  '.app-update-popover-body', '.tray-composer-popover', '.tray-composer-picker-list', '.appearance-color-picker',
  '.vendor-color-list', '.codex-login-output', '#diagnosticReportText', '.plugin-catalog-dialog-body',
  '.plugin-menu', '.plugin-log-lines', '.plugin-main-content', '.notch-limits-composer .edge-dock-composer-rail',
]
const dashboard = ['.dash-device-menu', '.dash-trend-filter-options', '.dash-ledger', '.dash-drawer-body', '.dash-settings']
const floating = '[popover]:popover-open, dialog[open]'
const layerClass = 'tm-overlay-scrollbar-layer'

type Bar = { track: HTMLElement; grip: HTMLElement; container: Pane; vertical: boolean; ratio: number }
type Pane = {
  node: HTMLElement
  host?: Element
  layer?: HTMLElement
  timer?: number
  scrolled?: boolean
  bars: Map<string, Bar>
}

function bounds(el: HTMLElement) {
  const r = el.getBoundingClientRect()
  const sx = r.width / (el.offsetWidth || r.width || 1)
  const sy = r.height / (el.offsetHeight || r.height || 1)
  const left = r.left + el.clientLeft * sx
  const top = r.top + el.clientTop * sy
  return { left, top, right: left + el.clientWidth * sx, bottom: top + el.clientHeight * sy }
}

function clipped(el: HTMLElement, host: Element) {
  const clip = bounds(el)
  clip.left = Math.max(0, clip.left)
  clip.top = Math.max(0, clip.top)
  clip.right = Math.min(innerWidth, clip.right)
  clip.bottom = Math.min(innerHeight, clip.bottom)
  for (let parent = el.parentElement; el !== host && parent; parent = parent.parentElement) {
    const style = getComputedStyle(parent)
    if (style.overflow !== 'visible') {
      const b = bounds(parent)
      if (style.overflowX !== 'visible') {
        clip.left = Math.max(clip.left, b.left)
        clip.right = Math.min(clip.right, b.right)
      }
      if (style.overflowY !== 'visible') {
        clip.top = Math.max(clip.top, b.top)
        clip.bottom = Math.min(clip.bottom, b.bottom)
      }
    }
    if (parent === host) break
  }
  return clip
}

function axis(pane: Pane, vertical: boolean, cross: boolean, clip: ReturnType<typeof bounds>, rtl: boolean) {
  const el = pane.node
  const view = vertical ? el.clientHeight : el.clientWidth
  const range = (vertical ? el.scrollHeight : el.scrollWidth) - view
  const box = bounds(el)
  const edge = (vertical ? box.right : box.bottom) - 1
  if (edge > (vertical ? clip.right : clip.bottom)) return
  const from = Math.max(edge - 10, vertical ? clip.left : clip.top)
  const start = (vertical ? clip.top : clip.left) + 3
  const length = (vertical ? clip.bottom : clip.right) - start - 3 - (cross ? 10 : 0)
  if (view <= 0 || range <= 1 || from >= edge || length <= 0) return
  const size = Math.min(length, Math.max(20, length * view / (range + view)))
  const offset = vertical ? el.scrollTop : el.scrollLeft + (rtl ? range : 0)
  const travel = length - size
  return {
    vertical, key: vertical ? 'y' : 'x', ratio: travel ? range / travel : 0,
    left: vertical ? from : start, top: vertical ? start : from,
    width: vertical ? edge - from : length, height: vertical ? length : edge - from,
    percent: Math.min(1, Math.max(0, offset / range)) * travel / length * 100, size: size / length * 100,
  }
}

function layout(pane: Pane) {
  const el = pane.node
  if (!el.getClientRects().length || el.closest('[popover]:not(:popover-open),dialog:not([open])')) return
  const css = getComputedStyle(el)
  if (css.visibility === 'hidden' || css.pointerEvents === 'none' ||
    el.checkVisibility?.({ opacityProperty: true, visibilityProperty: true }) === false) return
  const scroll = /^(scroll|auto|overlay)$/
  const y = scroll.test(css.overflowY) && el.scrollHeight - el.clientHeight > 1
  const x = scroll.test(css.overflowX) && el.scrollWidth - el.clientWidth > 1
  if (!x && !y) return
  const host = el.closest(floating) ?? document.body
  const clip = clipped(el, host)
  const tracks = [y && axis(pane, true, x, clip, false), x && axis(pane, false, y, clip, css.direction === 'rtl')]
    .filter(v => !!v)
  if (tracks.length) return { tracks, host, tint: css.getPropertyValue('--overlay-rgb') }
}

export function mountScrollbars(surface: 'dashboard' | 'widget') {
  const selector = ['.select-control-popup', '.select-control-list', ...(surface === 'widget' ? widget : dashboard)].join(',')
  const panes = new Map<HTMLElement, Pane>()
  const listeners = new AbortController()
  const events = { signal: listeners.signal, capture: true }
  let scheduled = 0
  let hover: Bar | undefined
  let drag: { id: number; bar: Bar; start: number; offset: number } | undefined
  let blockClick: HTMLElement | undefined

  function show(pane: Pane) {
    clearTimeout(pane.timer)
    pane.layer?.classList.add('is-visible')
    if (hover?.container !== pane && drag?.bar.container !== pane)
      pane.timer = window.setTimeout(() => pane.layer?.classList.remove('is-visible'), 800)
  }

  function highlight(bar?: Bar) {
    if (hover === bar) return
    const last = hover
    hover = bar
    if (last) { last.track.classList.remove('is-hovered'); show(last.container) }
    if (bar) { bar.track.classList.add('is-hovered'); show(bar.container) }
  }

  function release() {
    if (!drag) return
    const { id, bar } = drag
    drag = undefined
    if (bar.container.node.hasPointerCapture(id)) bar.container.node.releasePointerCapture(id)
    bar.track.classList.remove('is-dragging')
    show(bar.container)
  }

  function remove(pane: Pane) {
    if (hover?.container === pane) highlight()
    if (drag?.bar.container === pane) release()
    clearTimeout(pane.timer)
    pane.layer?.remove()
    pane.bars.clear()
    pane.layer = undefined
    pane.host = undefined
  }

  function render(pane: Pane, measure: ReturnType<typeof layout>) {
    const reveal = pane.scrolled
    pane.scrolled = false
    if (!measure) return remove(pane)
    const { host, tracks, tint } = measure
    if (host !== pane.host || !pane.layer?.isConnected) {
      remove(pane)
      const layer = document.createElement('div')
      layer.className = layerClass
      layer.setAttribute('aria-hidden', 'true')
      // 能滚动的弹层会裁剪其子元素，因此滚动条需作为同层的非交互弹层。
      if (host !== document.body && host.matches(selector)) {
        layer.setAttribute('popover', 'manual')
        let parent = host.parentElement?.closest(floating)
        while (parent?.matches(selector)) parent = parent.parentElement?.closest(floating)
        ;(parent || document.body).append(layer)
        layer.showPopover()
      } else host.append(layer)
      pane.layer = layer
      pane.host = host
    }
    const layer = pane.layer
    layer.style.setProperty('--overlay-rgb', tint)
    const r = layer.getBoundingClientRect()
    if (!r.width || !r.height) return remove(pane)
    for (const [key, bar] of pane.bars) {
      if (tracks.some(t => t.key === key)) continue
      if (hover === bar) highlight()
      if (drag?.bar === bar) release()
      bar.track.remove()
      pane.bars.delete(key)
    }
    for (const t of tracks) {
      let bar = pane.bars.get(t.key)
      if (!bar) {
        const track = document.createElement('div')
        const grip = document.createElement('div')
        track.className = 'tm-overlay-scrollbar-track'
        track.dataset.axis = t.key
        grip.className = 'tm-overlay-scrollbar-thumb'
        track.append(grip)
        layer.append(track)
        bar = { track, grip, vertical: t.vertical, container: pane, ratio: 0 }
        pane.bars.set(t.key, bar)
      }
      bar.ratio = t.ratio
      // 固定层可能处于缩放后的父元素中，转换为层内百分比避免重复缩放。
      const style = bar.track.style
      style.left = (t.left - r.left) / r.width * 100 + '%'
      style.top = (t.top - r.top) / r.height * 100 + '%'
      style.width = t.width / r.width * 100 + '%'
      style.height = t.height / r.height * 100 + '%'
      bar.grip.style.setProperty('--tm-thumb-start', t.percent + '%')
      bar.grip.style.setProperty('--tm-thumb-length', t.size + '%')
    }
    if (reveal) show(pane)
  }

  function repaint() {
    scheduled = 0
    const frames = []
    for (const [el, pane] of panes) {
      if (!el.isConnected || !el.matches(selector)) {
        remove(pane)
        el.classList.remove('tm-overlay-scroll')
        resize.unobserve(el)
        panes.delete(el)
      } else frames.push({ pane, size: layout(pane) })
    }
    for (const { pane, size } of frames) render(pane, size)
  }
  const request = () => { if (!scheduled) scheduled = requestAnimationFrame(repaint) }
  const resize = new ResizeObserver(request)
  resize.observe(document.body)
  function attach(el: Element) {
    if (!(el instanceof HTMLElement) || panes.has(el) || getComputedStyle(el).scrollbarWidth === 'none') return
    const native = getComputedStyle(el, '::-webkit-scrollbar')
    if (native.display === 'none' || native.width === '0px' && native.height === '0px') return
    panes.set(el, { node: el, bars: new Map() })
    el.classList.add('tm-overlay-scroll')
    resize.observe(el)
  }
  const mutations = new MutationObserver(records => {
    for (const change of records) {
      const source = change.target
      if (source instanceof Element && source.closest('.' + layerClass)) continue
      if (change.type === 'childList') {
        for (const added of change.addedNodes) {
          if (!(added instanceof Element) || added.classList.contains(layerClass)) continue
          if (added.matches(selector)) attach(added)
          added.querySelectorAll(selector).forEach(attach)
        }
      } else if (source instanceof Element && source.matches(selector)) attach(source)
      request()
    }
  })
  document.querySelectorAll(selector).forEach(attach)
  mutations.observe(document.documentElement, { childList: true, subtree: true, characterData: true,
    attributeFilter: ['class', 'style', 'hidden', 'open', 'id', 'popover', 'src', 'data-reduce-motion'] })
  request()

  const inside = (event: PointerEvent, el: HTMLElement) => {
    const r = el.getBoundingClientRect()
    return r.left <= event.clientX && r.right >= event.clientX && r.top <= event.clientY && r.bottom >= event.clientY
  }
  function hit(event: PointerEvent) {
    for (const target of event.composedPath()) {
      if (!(target instanceof HTMLElement)) continue
      const pane = panes.get(target)
      if (pane) for (const bar of pane.bars.values()) if (inside(event, bar.track)) return bar
      if (target.matches(floating)) break
    }
  }
  window.addEventListener('pointerdown', e => {
    blockClick = undefined
    if (e.button || drag || e.pointerType === 'touch') return
    const bar = hit(e)
    if (!bar || !bar.container.layer?.classList.contains('is-visible') || !inside(e, bar.grip)) return
    e.preventDefault()
    e.stopPropagation()
    const el = blockClick = bar.container.node
    el.setPointerCapture(e.pointerId)
    drag = { bar, id: e.pointerId, start: bar.vertical ? e.clientY : e.clientX,
      offset: bar.vertical ? el.scrollTop : el.scrollLeft }
    bar.track.classList.add('is-dragging')
    show(bar.container)
  }, events)
  function move(e: PointerEvent) {
    if (e.pointerType === 'touch') return
    if (!drag) return highlight(hit(e))
    if (drag.id !== e.pointerId) return
    const { bar, start, offset } = drag
    const target = bar.container.node
    if (bar.vertical) target.scrollTop = offset + (e.clientY - start) * bar.ratio
    else target.scrollLeft = offset + (e.clientX - start) * bar.ratio
  }
  window.addEventListener('pointermove', move, events)
  window.addEventListener('pointerover', move, events)
  window.addEventListener('pointerout', e => { if (!e.relatedTarget) highlight() }, events)
  for (const type of ['pointerup', 'lostpointercapture', 'pointercancel'] as const) {
    window.addEventListener(type, e => {
      if (drag?.id !== e.pointerId) return
      release()
      highlight(type === 'pointerup' ? hit(e) : undefined)
    }, events)
  }
  window.addEventListener('click', e => {
    if (e.target === blockClick && e.detail) { e.preventDefault(); e.stopPropagation(); blockClick = undefined }
  }, events)
  window.addEventListener('scroll', e => {
    const pane = panes.get(e.target as HTMLElement)
    if (pane) pane.scrolled = true
    request()
  }, events)
  window.addEventListener('blur', () => { release(); highlight() }, events)
  for (const type of ['resize', 'transitionend', 'toggle', 'load', 'beforetoggle'])
    window.addEventListener(type, request, events)
  window.addEventListener('pagehide', () => {
    listeners.abort()
    mutations.disconnect()
    resize.disconnect()
    cancelAnimationFrame(scheduled)
    panes.forEach(remove)
    panes.clear()
  }, { once: true })
}
