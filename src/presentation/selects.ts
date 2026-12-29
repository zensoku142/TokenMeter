import { popupPosition } from './popup'
import { fontFamilyForPreset } from './fonts'
export { popupPosition }

type Icon = (doc: Document) => Node
type Detail = { description?: string; annotation?: string; fontFamily?: string; icon?: Icon }
type Entry = Detail & { label: string; value: string; disabled: boolean; group: string }
type Options = {
  align?: string
  searchable?: boolean | 'auto'
  minPopupWidth?: number
  maxPopupHeight?: number
  getOptionMeta?: (option: HTMLOptionElement) => Detail
  getValueLabel?: (item: Entry) => string
  searchLabel?: () => string
  emptyLabel?: () => string
}
type Control = {
  trigger: HTMLButtonElement
  close: () => void
  sync: () => void
  destroy: () => void
  isFocused: () => boolean
}

const controls = new WeakMap<HTMLSelectElement, Control>()
let active: Control | undefined
let serial = 0

function element<T extends keyof HTMLElementTagNameMap>(tag: T, suffix: string, text = '') {
  const el = document.createElement(tag)
  el.className = 'select-control-' + suffix
  if (text) el.textContent = text
  return el
}

function icon(factory?: Icon) {
  const span = element('span', 'icon')
  span.setAttribute('aria-hidden', 'true')
  span.hidden = !factory
  if (factory) span.append(factory(document))
  return span
}

function attr(el: HTMLElement, name: string, value?: string | null) {
  if (!value) el.removeAttribute(name)
  else if (el.getAttribute(name) !== value) el.setAttribute(name, value)
}

function labelFor(select: HTMLSelectElement) {
  const label = select.getAttribute('aria-label')
  if (label) return label
  return Array.from(select.labels, label => {
    const copy = (label.querySelector('.settings-item-title') || label).cloneNode(true) as HTMLElement
    copy.querySelectorAll('input, button, textarea, select, svg').forEach(el => el.remove())
    return copy.textContent
  }).join(' ').replace(/\s+/g, ' ').trim()
}

export function isFocused(select: HTMLSelectElement) {
  return controls.get(select)?.isFocused() ?? document.activeElement === select
}

// 表单和旧设置仍写入原生 select。这里只维护按钮和已打开的菜单，不在启动时构造全部选项。
export function enhance(select: HTMLSelectElement, opts: Options = {}): Control | null {
  if (!select || select.multiple || select.size > 1 || !HTMLElement.prototype.showPopover) return null
  const managed = controls.get(select)
  if (managed) return managed
  const id = 'select-control-' + (++serial)
  const button = element('button', 'trigger')
  button.id = (select.id || id) + '-trigger'
  button.type = 'button'
  button.setAttribute('role', 'combobox')
  button.setAttribute('aria-haspopup', 'listbox')
  button.setAttribute('aria-expanded', 'false')
  button.setAttribute('aria-controls', id + '-listbox')
  const value = element('span', 'value')
  const arrow = element('span', 'arrow')
  arrow.setAttribute('aria-hidden', 'true')
  button.append(icon(), value, arrow)
  const popup = element('div', 'popup')
  popup.setAttribute('popover', 'manual')
  const list = opts.searchable ? element('div', 'list') : popup
  const search = element('input', 'search')
  const empty = element('div', 'empty')
  list.id = id + '-listbox'
  list.setAttribute('role', 'listbox')
  if (opts.searchable) {
    popup.classList.add('has-search')
    search.type = 'search'
    search.autocomplete = 'off'
    search.spellcheck = false
    search.setAttribute('role', 'combobox')
    search.setAttribute('aria-controls', list.id)
    search.setAttribute('aria-autocomplete', 'list')
    empty.setAttribute('role', 'status')
    popup.append(search, list, empty)
  }
  const original = { hidden: select.hidden, tab: select.getAttribute('tabindex'), aria: select.getAttribute('aria-hidden') }
  const life = new AbortController()
  const events = { signal: life.signal }
  let menu: AbortController | undefined
  let entries: Entry[] = []
  let rows: HTMLElement[] = []
  let enabled: number[] = []
  let index = -1
  let hover = -1
  let keyboard = false
  let frame = 0
  let typed = ''
  let at = 0
  let lastIcon: Icon | undefined

  function describe(option: HTMLOptionElement): Entry {
    const group = option.parentElement instanceof HTMLOptGroupElement ? option.parentElement : undefined
    return { value: option.value, label: option.text.trim(), disabled: option.disabled || !!group?.disabled,
      group: group?.label || '', ...opts.getOptionMeta?.(option) }
  }
  function name() {
    const text = labelFor(select)
    const by = select.getAttribute('aria-labelledby')
    for (const target of [button, search, list]) attr(target, 'aria-labelledby', by)
    attr(button, 'aria-label', text)
    attr(list, 'aria-label', by ? null : text)
    if (opts.searchable) {
      search.placeholder = opts.searchLabel?.() || ''
      attr(search, 'aria-label', text || search.placeholder)
      empty.textContent = opts.emptyLabel?.() || ''
    }
  }
  function sync() {
    if (life.signal.aborted) return
    const prior = entries[index]?.value
    entries = Array.from(select.options, describe)
    const chosen = entries.find(item => item.value === select.value)
    button.className = ('select-control-trigger ' + select.className).trim()
    if (original.hidden) button.classList.add('hidden')
    button.disabled = select.disabled || entries.every(item => item.disabled)
    button.tabIndex = Number(original.tab ?? 0)
    for (const key of ['aria-invalid', 'aria-describedby', 'title', 'interestfor', 'data-control-key'])
      attr(button, key, select.getAttribute(key))
    const title = chosen && (opts.getValueLabel?.(chosen) || chosen.label)
    if (value.textContent !== (title || '')) value.textContent = title || ''
    if (lastIcon !== chosen?.icon) button.firstElementChild!.replaceWith(icon(lastIcon = chosen?.icon))
    name()
    search.hidden = opts.searchable !== true && !(opts.searchable === 'auto' && entries.length >= 12)
    if (menu) {
      if (button.disabled || !visible()) return close()
      index = entries.findIndex(item => item.value === prior && !item.disabled)
      draw()
      position()
    }
  }

  function mark(scroll = false) {
    rows.forEach((row, i) => {
      const selected = String(entries[i].value === select.value)
      row.dataset.selected = selected
      row.dataset.highlighted = String(hover >= 0 ? hover === i : keyboard && index === i)
      row.setAttribute('aria-selected', selected)
    })
    for (const target of [button, search]) attr(target, 'aria-activedescendant', menu && rows[index]?.id)
    if (scroll) rows[index]?.scrollIntoView({ block: 'nearest' })
  }

  function draw() {
    const filter = search.value.trim().toLocaleLowerCase()
    enabled = []
    const content = document.createDocumentFragment()
    let group = ''
    rows = entries.map((item, i) => {
      const row = element('div', 'option')
      const title = element('span', 'option-label', item.label)
      const more = element('span', 'description', item.description)
      const text = element('span', 'option-text')
      more.hidden = !item.description
      text.append(title, more)
      if (item.fontFamily) title.style.fontFamily = item.fontFamily
      row.id = id + '-option-' + i
      row.classList.toggle('has-description', !!item.description)
      row.setAttribute('role', 'option')
      row.setAttribute('aria-label', item.label)
      row.setAttribute('aria-disabled', String(item.disabled))
      row.append(icon(item.icon), text)
      const notes: string[] = []
      if (item.description) notes.push(more.id = row.id + '-description')
      if (item.annotation) {
        const note = element('span', 'annotation', item.annotation)
        notes.push(note.id = row.id + '-annotation')
        row.append(note)
      }
      attr(row, 'aria-describedby', notes.join(' '))
      row.hidden = !!filter && ![item.label, item.description, item.annotation, item.group].join(' ').toLocaleLowerCase().includes(filter)
      if (!row.hidden) {
        if (item.group && item.group !== group) {
          const heading = element('div', 'group', item.group)
          heading.setAttribute('role', 'presentation')
          content.append(heading)
        }
        group = item.group
        if (!item.disabled) enabled.push(i)
      }
      if (!item.disabled) {
        row.onclick = () => { index = i; close(true, true) }
        row.onpointermove = e => {
          if (e.pointerType !== 'touch' && hover !== i) { hover = i; keyboard = false; mark() }
        }
        row.onpointerleave = () => { if (hover === i) { hover = -1; mark() } }
      }
      content.append(row)
      return row
    })
    list.replaceChildren(content)
    empty.hidden = rows.some(x => !x.hidden)
    if (!enabled.includes(index)) index = enabled[0] ?? -1
    hover = -1
    mark()
  }

  function visible() {
    if (!button.isConnected || button.closest('[hidden], .hidden, [aria-hidden=true]')) return false
    const r = button.getBoundingClientRect()
    if (!r.width || !r.height || r.bottom <= 0 || r.top >= innerHeight || getComputedStyle(button).visibility === 'hidden') return false
    for (let p = button.parentElement; p; p = p.parentElement) {
      if (getComputedStyle(p).overflow === 'visible') continue
      const clip = p.getBoundingClientRect()
      if (r.bottom <= clip.top || r.top >= clip.bottom || r.right <= clip.left || r.left >= clip.right) return false
    }
    return true
  }
  function position() {
    if (!menu) return
    if (!visible()) return close()
    const rect = button.getBoundingClientRect()
    const min = Math.max(rect.width, opts.minPopupWidth ?? 0)
    const available = Math.max(innerWidth - 16, 0)
    popup.style.maxWidth = Math.min(360, available) + 'px'
    popup.style.width = entries.some(v => v.description) ? Math.max(min, 220) + 'px' : 'max-content'
    const width = Math.min(available, Math.max(min, search.hidden ? 0 : 220, popup.getBoundingClientRect().width))
    popup.style.maxWidth = available + 'px'
    popup.style.width = width + 'px'
    const bounds = popupPosition(rect, { width: innerWidth, height: innerHeight }, {
      width, height: popup.offsetHeight + popup.scrollHeight - popup.clientHeight,
      align: opts.align, heightLimit: opts.maxPopupHeight,
    })
    popup.style.left = bounds.left + 'px'
    popup.style.top = bounds.top + 'px'
    popup.style.maxHeight = bounds.maxHeight + 'px'
    popup.dataset.side = bounds.opensAbove ? 'top' : 'bottom'
    if (list !== popup) list.style.maxHeight = Math.max(0, bounds.maxHeight - (search.hidden ? 8 : search.offsetHeight + 16)) + 'px'
  }
  function schedule() {
    if (!frame) frame = requestAnimationFrame(() => { frame = 0; position() })
  }
  function expanded(open: boolean) {
    for (const target of [button, search]) target.setAttribute('aria-expanded', String(open))
  }
  function close(commit = false, focus = false) {
    if (!menu) return
    const choice = commit && !select.disabled && visible() ? entries[index] : undefined
    const restore = focus || document.activeElement === search
    active = undefined
    menu.abort()
    menu = undefined
    cancelAnimationFrame(frame)
    frame = 0
    typed = search.value = ''
    hover = -1
    keyboard = false
    mark()
    expanded(false)
    popup.hidePopover()
    if (restore && button.isConnected) button.focus({ preventScroll: true })
    if (choice && !choice.disabled && select.value !== choice.value) {
      select.value = choice.value
      for (const event of ['input', 'change']) select.dispatchEvent(new Event(event, { bubbles: true }))
    }
  }

  function open(keys: boolean) {
    if (menu || life.signal.aborted) return
    sync()
    if (!visible() || button.disabled) return
    active?.close()
    button.focus({ preventScroll: true })
    active = api
    menu = new AbortController()
    const { signal } = menu
    keyboard = keys
    index = entries.findIndex(v => v.value === select.value)
    draw()
    // 兼容库没有独立的顶层，嵌套菜单必须离开可滚动设置卡，避免被裁切。
    const owner = select.closest('dialog, [popover]')
    const host = owner?.classList.contains(':popover-open') ? select.closest('dialog') || document.body : owner || document.body
    if (popup.parentElement !== host) host.append(popup)
    popup.showPopover()
    expanded(true)
    position()
    mark(true)
    if (!search.hidden) search.focus({ preventScroll: true })
    document.addEventListener('pointerdown', e => {
      if (!button.contains(e.target as Node) && !popup.contains(e.target as Node)) close()
    }, { signal, capture: true })
    document.addEventListener('scroll', e => { if (!popup.contains(e.target as Node)) schedule() }, { signal, capture: true })
    window.addEventListener('resize', schedule, { signal })
    window.addEventListener('blur', () => close(), { signal })
    document.addEventListener('visibilitychange', () => { if (document.hidden) close() }, { signal })
    const moved = new ResizeObserver(schedule)
    const changed = new MutationObserver(schedule)
    for (let p: HTMLElement | null = button; p; p = p.parentElement) {
      moved.observe(p)
      if (p !== button) changed.observe(p, { attributeFilter: ['hidden', 'style', 'class', 'aria-hidden'], childList: true })
    }
    signal.addEventListener('abort', () => { moved.disconnect(); changed.disconnect() })
  }

  function keydown(e: KeyboardEvent) {
    if (e.isComposing || e.ctrlKey || e.metaKey) return
    const k = e.key
    const editing = e.target === search
    if (k === 'Tab') return close(keyboard)
    if (k === 'Escape') {
      if (menu) { e.stopPropagation(); e.preventDefault(); close() }
      return
    }
    if (k === 'Enter' || k === ' ' && !editing || e.altKey && (k === 'ArrowDown' || k === 'ArrowUp' && menu)) {
      e.preventDefault()
      if (e.altKey && k === 'ArrowDown' || !menu) open(true)
      else close(true)
      return
    }
    const jump: Record<string, number> = { ArrowDown: 1, ArrowUp: -1, PageDown: 10, PageUp: -10, Home: -Infinity, End: Infinity }
    if (editing && (k === 'Home' || k === 'End')) return
    const wasOpen = !!menu
    const move = Object.hasOwn(jump, k)
    if (!move && (editing || k.length !== 1 || e.altKey)) return
    e.preventDefault()
    open(true)
    if (!menu) return
    hover = -1
    keyboard = true
    if (move) {
      if (wasOpen || Math.abs(jump[k]) !== 1) {
        const next = enabled.indexOf(index) + jump[k]
        index = enabled[Math.max(0, Math.min(next, enabled.length - 1))] ?? -1
      }
    } else if (!search.hidden) {
      search.value = k
      draw()
      position()
    } else {
      // 快速连打按前缀查找，重复同一个字母时在同前缀项目间循环。
      const now = Date.now()
      typed = (now - at > 700 ? k : typed + k).toLocaleLowerCase()
      at = now
      const repeat = new Set(typed).size === 1
      const first = enabled.indexOf(index) + Number(repeat)
      const match = [...enabled.slice(first), ...enabled.slice(0, first)].find(i =>
        entries[i].label.toLocaleLowerCase().startsWith(repeat ? typed[0] : typed))
      if (match != null) index = match
    }
    mark(true)
  }

  const api: Control = {
    trigger: button, sync, close: () => close(),
    isFocused: () => document.activeElement === button || popup.contains(document.activeElement),
    destroy() {
      close()
      life.abort()
      observer.disconnect()
      captions.disconnect()
      for (const reset of restore) reset()
      button.remove()
      popup.remove()
      select.hidden = original.hidden
      attr(select, 'tabindex', original.tab)
      attr(select, 'aria-hidden', original.aria)
      controls.delete(select)
    },
  }
  controls.set(select, api)
  select.hidden = true
  select.tabIndex = -1
  select.setAttribute('aria-hidden', 'true')
  select.after(button)
  button.onclick = () => menu ? close() : open(false)
  button.onkeydown = search.onkeydown = keydown
  button.onblur = search.onblur = e => {
    if (e.relatedTarget === button || popup.contains(e.relatedTarget as Node)) return
    close()
    select.dispatchEvent(new Event('blur'))
  }
  search.oninput = () => { index = -1; keyboard = true; draw(); position() }
  popup.onpointerdown = e => { if (e.target !== search) e.preventDefault() }
  select.addEventListener('change', sync, events)
  select.form?.addEventListener('reset', () => queueMicrotask(sync), events)

  // 旧脚本与 Vue 都会直接回填 DOM 属性，MutationObserver 看不到这些赋值。
  const restore: (() => void)[] = []
  for (const key of ['value', 'selectedIndex', 'focus', 'blur'] as const) {
    const previous = Object.getOwnPropertyDescriptor(select, key)
    const descriptor = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, key)
    const redirect = descriptor?.set ? {
      get: () => descriptor.get!.call(select),
      set: (v: unknown) => { descriptor.set!.call(select, v); sync() },
    } : { value: (args?: FocusOptions) => key === 'focus' ? button.focus(args)
      : document.activeElement === search ? search.blur() : button.blur() }
    Object.defineProperty(select, key, { configurable: true, ...redirect })
    restore.push(() => { if (previous) Object.defineProperty(select, key, previous); else Reflect.deleteProperty(select, key) })
  }
  const observer = new MutationObserver(sync)
  observer.observe(select, { attributes: true, childList: true, characterData: true, subtree: true })
  const captions = new MutationObserver(records => {
    if (records.some(r => !button.contains(r.target))) name()
  })
  for (const label of select.labels) captions.observe(label, { subtree: true, childList: true, characterData: true })
  sync()
  return api
}

type MountOptions = { root?: HTMLElement; t: (key: string) => string; providerIcon?: (provider: string) => Icon }
export function mount({ root = document.body, t, providerIcon }: MountOptions) {
  const managed = new Map<HTMLSelectElement, Control>()
  function add(select: HTMLSelectElement) {
    if (select.id === 'deviceIconInput' || select.hasAttribute('data-tm-native-select')) return
    const existing = managed.get(select)
    if (existing) {
      if (existing.trigger !== select.nextElementSibling) select.after(existing.trigger)
      return
    }
    const id = select.id
    const model = id === 'customPricingModelSelect' || /^modelAliases.*Select$/.test(id)
    const antigravity = id === 'antigravityQuotaSourceSelect'
    const font = id === 'interfaceFontPreset' || id === 'displayFontPreset'
    const focused = document.activeElement === select
    const control = enhance(select, {
      align: antigravity || id === 'hubProfileSelect' ? 'start' : 'end',
      minPopupWidth: model ? 260 : antigravity ? 250 : 0,
      searchable: model || (id === 'trayContentInput' || id === 'floatingBubbleContentInput' ? false : 'auto'),
      searchLabel: () => t('trayComposer.search'),
      emptyLabel: () => t('settings.search.noMatches'),
      getOptionMeta(option) {
        const key = option.dataset.selectDescription
        return {
          description: option.dataset.tmSelectDescription ?? (key ? t(key) : ''),
          annotation: id === 'languageInput' && option.value !== 'auto' ? option.value : '',
          fontFamily: font ? fontFamilyForPreset(option.value, '', id === 'displayFontPreset' ? 'display' : 'interface') : '',
          icon: id === 'subscriptionProviderInput' ? providerIcon?.(option.value) : undefined,
        }
      },
    })
    if (control) {
      managed.set(select, control)
      if (focused) control.trigger.focus({ preventScroll: true })
    }
  }
  const scan = (node: Node) => {
    if (node instanceof HTMLSelectElement) add(node)
    else if (node instanceof Element) node.querySelectorAll('select').forEach(add)
  }
  scan(root)
  const observer = new MutationObserver(records => {
    if (records.some(r => r.removedNodes.length)) {
      for (const [el, instance] of managed) {
        if (root.contains(el)) continue
        instance.destroy()
        managed.delete(el)
      }
    }
    for (const record of records) record.addedNodes.forEach(scan)
  })
  observer.observe(root, { childList: true, subtree: true })
  return { destroy() {
    observer.disconnect()
    managed.forEach(control => control.destroy())
    managed.clear()
  } }
}
