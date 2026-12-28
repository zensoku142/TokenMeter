import { reorderEntries } from './state'
import type { Account } from './types'

export function startReorder(
  event: PointerEvent,
  item: Account,
  items: Account[],
  ring = false,
) {
  if (event.button !== 0 || !event.isPrimary || items.length < 2) return
  const handle = (event.target as HTMLElement).closest('button') ?? (event.currentTarget as HTMLElement)
  function suppress(click: MouseEvent) {
    if (!click.detail) return
    click.preventDefault()
    click.stopImmediatePropagation()
  }
  const list = handle.closest<HTMLElement>('.provider-list')!
  const row = handle.closest<HTMLElement>('[data-entry]')!
  let target: HTMLElement | undefined
  let sorting = false
  let scroll = 0
  let timer = 0
  function hit(x: number, y: number) {
    const rect = list.getBoundingClientRect()
    scroll = y < rect.top + 18 ? -7 : y > rect.bottom - 18 ? 7 : 0
    if (!timer && scroll)
      timer = window.setInterval(() => {
        if (scroll) list.scrollBy(0, scroll)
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
    if (!sorting) {
      if (Math.abs(e.screenX - event.screenX) + Math.abs(e.screenY - event.screenY) < 5) return
      // 越过阈值再拦截点击，普通单击仍交给原来的控件。
      window.addEventListener('click', suppress, true)
      sorting = true
      handle.setPointerCapture(event.pointerId)
      row.classList.add('sorting')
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
    if (sorting) window.setTimeout(() => window.removeEventListener('click', suppress, true), 0)
    row.classList.remove('sorting')
    target?.removeAttribute('data-drop')
    if (sorting && e?.type === 'pointerup') {
      const drop = items.find((a) => a.id === target?.dataset.entry)
      if (drop) void reorderEntries(items, item, drop, ring)
    }
  }
  const cancel = () => finish()
  window.addEventListener('pointermove', move)
  window.addEventListener('pointerup', finish)
  window.addEventListener('pointercancel', finish)
  window.addEventListener('blur', cancel)
}
