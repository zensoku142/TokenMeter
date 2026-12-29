import { popupPosition } from './popup'

let dismiss: (() => void) | undefined
type Help = { trigger: HTMLButtonElement; popover: HTMLElement }

// 从按钮移动到提示正文时，保留短暂的跨越时间，允许选中文字。
export function createHelpPopover({ trigger, popover }: Help) {
  const life = new AbortController()
  const events = { signal: life.signal }
  let timer: number | undefined
  let picking = false
  const inside = (target: EventTarget | null) => target instanceof Node &&
    (trigger.contains(target) || popover.contains(target))
  const isOpen = () => popover.matches(':popover-open')
  const canOpen = () => trigger.isConnected && !trigger.disabled && !trigger.closest('[hidden], [inert], .hidden')
  const changes = new MutationObserver(() => { if (!canOpen()) close() })
  function close() {
    clearTimeout(timer)
    picking = false
    changes.disconnect()
    if (dismiss === close) dismiss = undefined
    if (isOpen()) popover.hidePopover()
    trigger.setAttribute('aria-expanded', 'false')
  }
  function open() {
    clearTimeout(timer)
    if (!canOpen() || life.signal.aborted) return
    if (dismiss !== close) dismiss?.()
    dismiss = close
    if (!isOpen()) popover.showPopover()
    trigger.setAttribute('aria-expanded', 'true')
    const width = Math.max(0, Math.min(innerWidth - 16, 280))
    popover.style.width = width + 'px'
    popover.style.maxHeight = ''
    const rect = popupPosition(trigger.getBoundingClientRect(), { width: innerWidth, height: innerHeight }, {
      align: 'end', width, heightLimit: innerHeight,
      height: popover.offsetHeight + popover.scrollHeight - popover.clientHeight,
    })
    popover.style.left = rect.left + 'px'
    popover.style.top = rect.top + 'px'
    popover.style.maxHeight = rect.maxHeight + 'px'
    changes.observe(document.body, { childList: true, subtree: true, attributeFilter: ['class', 'hidden', 'inert', 'disabled'] })
  }
  const leave = (e: PointerEvent) => {
    if (inside(e.relatedTarget) || inside(document.activeElement)) return
    clearTimeout(timer)
    timer = window.setTimeout(close, 150)
  }
  const blur = (e: FocusEvent) => {
    if (!inside(e.relatedTarget) && !(picking && (!e.relatedTarget || e.relatedTarget === document.body))) close()
  }
  const escape = (e: KeyboardEvent) => {
    if (e.key === 'Escape' && isOpen()) { e.preventDefault(); close() }
  }
  trigger.setAttribute('aria-controls', popover.id)
  trigger.setAttribute('aria-describedby', popover.id)
  trigger.setAttribute('aria-expanded', 'false')
  trigger.addEventListener('focus', open, events)
  trigger.addEventListener('click', open, events)
  trigger.addEventListener('pointerenter', open, events)
  trigger.addEventListener('pointerleave', leave, events)
  trigger.addEventListener('blur', blur, events)
  trigger.addEventListener('keydown', escape, events)
  popover.addEventListener('pointerenter', () => clearTimeout(timer), events)
  popover.addEventListener('pointerleave', leave, events)
  popover.addEventListener('focusout', blur, events)
  popover.addEventListener('toggle', () => { if (!isOpen()) close() }, events)
  document.addEventListener('keydown', escape, events)
  document.addEventListener('pointerdown', e => {
    picking = popover.contains(e.target as Node)
    if (inside(e.target)) clearTimeout(timer)
    else if (isOpen()) close()
  }, { ...events, capture: true })
  document.addEventListener('pointerup', () => { picking = false }, { ...events, capture: true })
  document.addEventListener('focusin', e => {
    if (inside(e.target)) clearTimeout(timer)
    else if (isOpen() && !(picking && e.target === document.body)) close()
  }, events)
  document.addEventListener('scroll', e => {
    if (isOpen() && !popover.contains(e.target as Node)) close()
  }, { ...events, capture: true })
  window.addEventListener('blur', close, events)
  window.addEventListener('resize', close, events)
  return { open, close, isOpen, dispose() { close(); life.abort() } }
}
