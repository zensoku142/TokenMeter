import { getCurrentWindow, PhysicalPosition } from '@tauri-apps/api/window'
import { reorderEntries } from './state'
import type { Account } from './types'

// 标题行几乎被控件占满。空白、图标和按钮都能起拖，只有平台标签的横向手势才用于排序。
export function startPanelDrag(event: PointerEvent) {
  const hit = event.target as HTMLElement
  if (hit.closest('.chip')) return
  if (
    hit !== event.currentTarget &&
    !hit.closest('.titlebar') &&
    !(hit.closest('.statusbar') && !hit.closest('button'))
  )
    return
  startReorder(event, undefined, [], true)
}
export function startReorder(
  event: PointerEvent,
  item: Account | undefined,
  items: Account[],
  horizontal = false,
  ring = false,
) {
  if (event.button !== 0 || !event.isPrimary) return
  const handle = (event.target as HTMLElement).closest('button') ?? (event.currentTarget as HTMLElement)
  const win = getCurrentWindow()
  const anchor = horizontal ? win.outerPosition() : undefined
  const scale = window.devicePixelRatio
  let moving = false
  let frame = 0
  let dx = 0,
    dy = 0
  if (horizontal) handle.setPointerCapture(event.pointerId)
  function position() {
    frame = 0
    void anchor?.then((pos) =>
      win.setPosition(
        new PhysicalPosition(pos.x + Math.round(dx * scale), pos.y + Math.round(dy * scale)),
      ),
    )
  }
  function suppress(click: MouseEvent) {
    if (!click.detail) return
    click.preventDefault()
    click.stopImmediatePropagation()
  }
  const list = handle.closest<HTMLElement>('.chip-scroll,.provider-list')!
  const row = handle.closest<HTMLElement>('[data-entry]')!
  let target: HTMLElement | undefined
  let sorting = false
  let scroll = 0
  let timer = 0
  function hit(x: number, y: number) {
    if (!item) return
    const rect = list.getBoundingClientRect()
    const along = horizontal ? x : y
    const margin = horizontal ? rect.left : rect.top
    const end = horizontal ? rect.right : rect.bottom
    scroll = along < margin + 18 ? -7 : along > end - 18 ? 7 : 0
    if (!timer && scroll)
      timer = window.setInterval(() => {
        if (scroll) list.scrollBy(horizontal ? scroll : 0, horizontal ? 0 : scroll)
      }, 24)
    const node = document.elementFromPoint(x, y)?.closest<HTMLElement>('[data-entry]')
    target?.removeAttribute('data-drop')
    target = undefined
    if (!node || node === row || !list.contains(node)) return
    const index = items.findIndex((a) => a.id === node.dataset.entry)
    if (index < 0) return
    target = node
    target.dataset.drop = index > items.indexOf(item) ? 'after' : 'before'
  }
  function move(e: PointerEvent) {
    if (e.pointerId !== event.pointerId) return
    dx = e.screenX - event.screenX
    dy = e.screenY - event.screenY
    const started = moving
    if (!sorting && !moving) {
      if (Math.abs(dx) + Math.abs(dy) < 5) return
      // 越过阈值再拦截点击，普通单击仍交给原来的控件。
      window.addEventListener('click', suppress, true)
      moving = horizontal && (!item || items.length < 2 || Math.abs(dy) >= Math.abs(dx))
      if (!moving) {
        if (items.length < 2) {
          finish()
          return
        }
        sorting = true
        handle.setPointerCapture(event.pointerId)
        row.classList.add('sorting')
      }
    }
    if (moving) {
      // 原生标题栏已关闭，按屏幕坐标跟随指针，避免窗口移动时 clientX/Y 反复变化。
      if (!started) position()
      else if (!frame) frame = requestAnimationFrame(position)
      return
    }
    hit(e.clientX, e.clientY)
  }
  function finish(e?: PointerEvent) {
    if (e && e.pointerId !== event.pointerId) return
    window.removeEventListener('pointermove', move)
    window.removeEventListener('pointerup', finish)
    window.removeEventListener('pointercancel', finish)
    window.removeEventListener('blur', cancel)
    window.clearInterval(timer)
    if (moving || sorting)
      window.setTimeout(() => window.removeEventListener('click', suppress, true), 0)
    if (frame) {
      cancelAnimationFrame(frame)
      position()
    }
    row?.classList.remove('sorting')
    target?.removeAttribute('data-drop')
    if (sorting && e?.type === 'pointerup') {
      const drop = items.find((a) => a.id === target?.dataset.entry)
      if (drop && item) void reorderEntries(items, item, drop, ring)
    }
  }
  const cancel = () => finish()
  window.addEventListener('pointermove', move)
  window.addEventListener('pointerup', finish)
  window.addEventListener('pointercancel', finish)
  window.addEventListener('blur', cancel)
}
