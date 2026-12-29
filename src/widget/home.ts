import { computed, onBeforeUnmount, onMounted, ref, shallowRef, watchEffect } from 'vue'
import { loadBackground } from '../background'
import { message, nativeMaterial } from '../state'
import type { accountLimits, widgetStats } from '../dashboard/model'
import { systemTheme } from '../dashboard/appearance'
import { configureRates } from '../presentation/amounts'
import { resolveEffectiveFontSettings, textScaleForSize, shouldReduceMotion } from '../presentation/fonts'
import { themeCssVarEntries, themePalette, themePaletteKey } from '../presentation/palette'
import type { LiveRate } from '../tokenRate'
import { createWidgetBridge, quotaPanel, showNote } from './bridge'
import { initialView, type settingsFor } from './settings'
import { management } from './management'
import type { Section } from './preferences'

export type Options = ReturnType<typeof settingsFor> & {
  settingsInTitlebar?: boolean
  homeLimitDisplayMode?: 'default' | 'text' | 'bars'
  hiddenHomeLimitProviders?: string
  limitProviderHiddenItems?: unknown
  homeVendorColors?: boolean
  vendorColors?: Record<string, string>
}
export type Stats = ReturnType<typeof widgetStats>
export type Limit = ReturnType<typeof accountLimits>['providers'][number]
type Bridge = ReturnType<typeof createWidgetBridge>

export const tabNames: Record<string, string> = {
  today: 'DAY', yesterday: 'YDAY', week: 'WEEK', last7: '7D', last30: '30D', month: 'MONTH', year: 'DAY', allTime: 'TOTAL',
}
export const monthModes = ['month', 'yesterday', 'week', 'last7', 'last30'] as const

export function showDetailHint(event: Event) {
  const trigger = event.currentTarget as HTMLElement
  const hint = trigger.querySelector<HTMLElement>('.limit-detail-tooltip')
  if (!hint || hint.matches(':popover-open')) return
  const rect = trigger.getBoundingClientRect()
  hint.showPopover()
  const half = hint.getBoundingClientRect().width / 2
  const center = rect.left + rect.width / 2
  const x = Math.max(8 + half, Math.min(center, innerWidth - half - 8))
  hint.style.left = center + 'px'
  hint.style.bottom = innerHeight - rect.top + 5 + 'px'
  hint.style.setProperty('--shift', x - center + 'px')
}

export function homeTabs(order: unknown, mode = 'month') {
  const custom = Array.isArray(order) ? [...new Set(order.filter((k): k is string => Object.hasOwn(tabNames, k)))].slice(0, 6) : []
  const keys = custom.length >= 3 ? custom : ['today', 'month', 'allTime']
  return keys.map(slot => {
    const middle = slot === 'month' && custom.length < 3
    const key = middle && monthModes.some(item => item === mode) ? mode : slot
    return { key, slot, title: tabNames[key], middle, custom: custom.length >= 3 }
  })
}

function panelStyle(settings: Options, scheme: string) {
  const doc = document.documentElement
  const css = doc.style
  const palette = themePalette(settings, themePaletteKey(settings, scheme))
  const { frosted, glassOpacity, glassBlur, textSize } = settings
  const colors = themeCssVarEntries(palette, frosted ?? undefined)
  for (const {name,value} of colors) {
    if (value == null) css.removeProperty(name)
    else css.setProperty(name, value)
  }
  const fonts = resolveEffectiveFontSettings(settings, { ...settings.fontContext, preferredLanguages: [...navigator.languages] })
  const depth = frosted ? 0 : glassBlur / 100
  css.setProperty('--ui-font', fonts.interfaceFont)
  css.setProperty('--display-font', fonts.displayFont)
  css.setProperty('--ui-text-scale', String(textScaleForSize(textSize)))
  css.setProperty('--glass-alpha', frosted ? 'var(--surface-alpha)' : (glassOpacity / 100).toFixed(2))
  css.setProperty('--background-image-alpha', (settings.backgroundImageOpacity / 100).toFixed(2))
  css.setProperty('--line-alpha', (.1 + depth * .09).toFixed(3))
  css.setProperty('--line-strong-alpha', (.18 + depth * .14).toFixed(3))
  css.setProperty('--control-alpha', (.03 + depth * .045).toFixed(3))
  doc.lang = settings.locale
  doc.dataset.textSize = textSize
  doc.dataset.reduceMotion = settings.reduceMotion
  if (frosted) {
    doc.dataset.frosted = frosted.dark ? 'dark' : 'light'
    css.setProperty('--surface-alpha', String(frosted.alpha))
  } else {
    delete doc.dataset.frosted
    css.removeProperty('--surface-alpha')
  }
  doc.classList.toggle('system-glass-disabled', !settings.systemGlass)
  for (const target of [doc, document.body]) {
    target.classList.add('is-windows')
    target.classList.toggle('native-material-opaque', nativeMaterial.value === 'solid')
  }
  configureRates(settings.currencyRatesEffective as Record<string, number>)
}

// WebView2 从托盘恢复时可能把焦点留在关闭按钮上。只移开这类自动焦点，保留键盘导航和编辑框。
function handleActivation(bridge: Bridge) {
  const shell = document.querySelector<HTMLElement>('.shell')!
  let keyboard: Element | null = null
  let navigating = false
  let until = 0
  let frame = 0
  function stop() {
    until = 0
    cancelAnimationFrame(frame)
  }
  function settle() {
    if (!until || performance.now() > until || !document.hasFocus()) return false
    const active = document.activeElement
    if (!active || active === document.body || active === shell) return false
    stop()
    if (active === keyboard || !active.matches('.titlebar button')) return false
    shell.focus({ preventScroll: true })
    return true
  }
  function check() {
    cancelAnimationFrame(frame)
    if (until) frame = requestAnimationFrame(settle)
  }
  const controller = new AbortController()
  const options = { signal: controller.signal, capture: true }
  document.addEventListener('keydown', e => {
    if ((e.key === 'Enter' || e.key === ' ') && settle()) {
      e.preventDefault()
      e.stopImmediatePropagation()
    }
    stop()
    navigating = !e.altKey && !e.ctrlKey && !e.metaKey && /^(Tab|Arrow(Up|Down|Left|Right)|Home|End)$/.test(e.key)
    if (navigating) keyboard = document.activeElement
  }, options)
  document.addEventListener('focusin', e => {
    if (navigating && e.target !== document.body) { keyboard = document.activeElement; navigating = false }
    check()
  }, options)
  document.addEventListener('pointerdown', () => { stop(); navigating = false; keyboard = null }, options)
  window.addEventListener('focus', check, { signal: controller.signal })
  bridge.onWindowSummoned(() => { navigating = false; until = performance.now() + 250; check() })
  bridge.onWindowSummonCancelled(stop)
  return () => { stop(); controller.abort() }
}

export function useHome() {
  const options = shallowRef<Options>()
  const stats = shallowRef<Stats>()
  const limits = shallowRef<Limit[]>([])
  const rate = shallowRef<LiveRate>({ sample: null, history: [] })
  const api = shallowRef<Bridge>()
  const settings = ref(false)
  const section = ref<Section>()
  const period = ref(initialView().period)
  const selected = ref('')
  const all = ref(false)
  const tabs = computed(() => homeTabs(options.value?.periodTabOrder,
    monthModes.some(item => item === period.value) ? period.value : options.value?.periodMonthMode))
  const current = computed(() => stats.value?.periods[period.value])
  const system = matchMedia('(prefers-reduced-motion: reduce)')
  const reduced = ref(system.matches)
  const noMotion = computed(() => !quotaPanel.visible || shouldReduceMotion(options.value?.reduceMotion, reduced.value))
  const scheme = ref(systemTheme.matches ? 'dark' : 'light')
  const changeScheme = () => { scheme.value = systemTheme.matches ? 'dark' : 'light' }
  const changeMotion = () => { reduced.value = system.matches }
  let disposed = false
  let deferred: Stats | undefined
  let poll: number | undefined
  let releaseFocus: (() => void) | undefined
  let pendingSettings = false

  function configure(next: Options) {
    options.value = next
    const visible = tabs.value
    if (!visible.some(tab => tab.key === period.value)) period.value = visible[0].key
  }

  function accept(data: Stats) {
    if (disposed) return
    if (!quotaPanel.visible) { deferred = data; return }
    stats.value = data
    limits.value = data.limits.providers
  }

  function toggleSettings() {
    management.value = undefined
    section.value = undefined
    if (!options.value) { pendingSettings = true; return }
    settings.value = !settings.value
  }

  function selectPeriod(key: string) {
    period.value = key
    api.value?.setViewState({ period: key, breakdown: 'home' })
  }

  function openAccount(key = '') {
    pendingSettings = false
    section.value = undefined
    settings.value = false
    management.value = undefined
    selected.value = key
    if (key) all.value = true
  }

  async function read(force = false) {
    if (!api.value || !quotaPanel.visible) return false
    try {
      const data = await api.value.getStats(force ? { force } : { streamCache: true })
      if ('devices' in data) accept(data)
      return true
    } catch {
      // 桥接层已保留最后一次有效快照并提示错误，不能用零值替换。
      return false
    }
  }

  watchEffect(() => { if (options.value) panelStyle(options.value, scheme.value) })
  watchEffect(() => { if (message.value && api.value) showNote(message.value) })
  onMounted(async () => {
    // 原生拖动依赖标题栏，必须等 Vue 挂上实际节点后再启动同一套窗口监听。
    const bridge = api.value = createWidgetBridge()
    releaseFocus = handleActivation(bridge)
    void loadBackground()
    Object.assign(window, { tokenMonitor: bridge })
    system.addEventListener('change', changeMotion)
    systemTheme.addEventListener('change', changeScheme)
    bridge.onOpenView((view, key) => { if (view === 'home') openAccount(key) })
    bridge.onOpenSettings(target => {
      section.value = target === 'appearance' ? target : undefined
      if (options.value) settings.value = true
      else pendingSettings = true
    })
    bridge.onStatsPush(event => accept((event as { data: { stats: Stats } }).data.stats))
    bridge.onSettingsPush(next => configure(next as Options))
    bridge.onLiveTokenRatePush(next => { rate.value = next })
    bridge.onWindowVisibilityPush(visible => {
      if (visible && deferred) { accept(deferred); deferred = undefined }
    })
    const initial = await bridge.getSettings()
    if (disposed) return
    configure(initial)
    bridge.setViewState({ period: period.value, breakdown: 'home' })
    limits.value = bridge.initialStats().limits.providers
    if (pendingSettings) settings.value = true
    if (quotaPanel.visible) void read()
    poll = window.setInterval(read, 15000)
  })
  onBeforeUnmount(() => {
    disposed = true
    releaseFocus?.()
    clearInterval(poll)
    system.removeEventListener('change', changeMotion)
    systemTheme.removeEventListener('change', changeScheme)
  })
  return { api, options, stats, limits, period, current, tabs, selectPeriod, noMotion, settings, toggleSettings,
    rate, selected, all, read, section }
}
