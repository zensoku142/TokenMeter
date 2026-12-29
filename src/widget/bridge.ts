import { invoke } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'
import { getCurrentWebview } from '@tauri-apps/api/webview'
import { currentMonitor, getCurrentWindow, LogicalSize, PhysicalPosition } from '@tauri-apps/api/window'
import { computed, onScopeDispose, ref, shallowReactive, watch } from 'vue'
import { version } from '../../package.json'
import { accounts, applySurface, choose, config, dark, nativeMaterial, option, prefs, readings, refresh, rendered, tasksAvailable } from '../state'
import { t } from '../i18n'
import { usePanelTray } from '../panelTray'
import { defaultMotionReduction } from '../appearance'
import { resizeBackground } from '../background'
import { checkUpdates, update, updateStatus, watchUpdates } from '../updates'
import { overviewDay } from '../overview'
import { accountLimits, widgetStats, type Snapshot } from '../dashboard/model'
import { rates, type RatePoint } from '../tokenRate'
import { systemTheme } from '../dashboard/appearance'
import { activeSessions, monitoredCount } from '../taskDisplay'
import type { Account, DashboardState, Task } from '../types'
import { saveSettings, settingsFor, type View } from './settings'
import { readView, saveView, widgetKey, type WidgetSettings } from './display'
import { manage, management, nativeDialog, openingDialog } from './management'

type Data = ReturnType<typeof widgetStats>
type Signal = (value?: string) => void
const win = getCurrentWindow()

// 细环与外观设置共用同一个弹层及其键盘、指针事件。
export let colorPicker: {
  open(target: {
    button: HTMLButtonElement
    name: string
    preview(value: string): void
    save(value: string): Promise<void>
  }, keyboard: boolean): void
  close(): void
  enqueue<T>(write: () => Promise<T>): Promise<T>
}

export const quotaPanel = shallowReactive({
  visible: false, refresh: 0,
  usageStatus: '正在读取本机用量…',
  syncStatus: '仅本机',
  target: null as HTMLElement | null,
  accountId: '',
  hiddenItems: undefined as unknown,
  onRate: null as ((points: RatePoint[]) => void) | null,
})

export const sessions = shallowReactive({ rows: [] as Task[], error: false })
export const monitoring = computed(() => tasksAvailable && monitoredCount(prefs.value.task_monitor) > 0)
export async function readSessions() {
  if (!monitoring.value) return
  const before = sessions.rows
  try {
    const rows = await invoke<Task[]>('task_snapshot')
    // 关闭监控或收到实时快照后，丢弃之前发起的查询。
    if (before === sessions.rows) {
      sessions.rows = activeSessions(rows)
      sessions.error = false
    }
  } catch {
    if (before === sessions.rows) sessions.error = true
  }
}

let syncDisplay: () => void
// 旧版可单独隐藏整个平台。只有用户明确打开其账户时才恢复这个平台，不改动其他隐藏项。
export function restoreQuotaProvider(provider: string) {
  const hidden = readView().hiddenLimitProviders
  if (!Array.isArray(hidden) || !hidden.includes(provider)) return
  saveView({ hiddenLimitProviders: hidden.filter(id => id !== provider) })
  syncDisplay()
}

// 额度账户和多账户页共用同一套显示开关，包含旧版整个平台隐藏的情况。
export function useAccountVisibility() {
  const savedHidden = readView().hiddenLimitProviders
  const hidden = ref(new Set<string>(Array.isArray(savedHidden) ? savedHidden : []))
  function shown(a: Account) {
    return a.pinned && !hidden.value.has(a.provider)
  }
  async function setPinned(a: Account, event?: Event) {
    const next = !shown(a)
    const input = event?.target as HTMLInputElement | undefined
    if (a.pinned !== next && !await option(a, { pinned: next })) {
      if (input) input.checked = !next
      return
    }
    if (next && hidden.value.has(a.provider)) {
      restoreQuotaProvider(a.provider)
      hidden.value.delete(a.provider)
    }
  }
  return { shown, setPinned }
}

// 共享原生端生成的匿名键，避免 Web Crypto 不可用时整窗初始化和采集一起中断。
const homeKeys = new Map<string, string>()
async function panelState() {
  const value = await invoke<DashboardState>('dashboard_state')
  for (const a of value.accounts) {
    if (a.id) homeKeys.set(a.id, a.provider + ':' + a.key)
  }
  return value
}

let onView: (view: string, key?: string) => void
export async function selectAccount(account: Account) {
  if (!account.pinned) return manage('edit:' + account.id)
  const { hiddenLimitProviders, hiddenHomeLimitProviders } = readView()
  if ((Array.isArray(hiddenLimitProviders) && hiddenLimitProviders.includes(account.provider)) ||
    String(hiddenHomeLimitProviders || '').split(',').includes(account.provider)) {
    showNote(t('该平台已在主页隐藏'))
    return
  }
  const origin = management.value
  if (!homeKeys.has(account.id)) await panelState()
  const key = homeKeys.get(account.id)
  if (prefs.value.active !== account.id && !(await choose(account))) return
  if (management.value !== origin) return
  management.value = undefined
  onView?.('home', key)
}

function updateInfo() {
  const release = update.value
  const items = release?.notes.split(/\r?\n/).map(line => line.trim()).filter(Boolean) ?? []
  return {
    currentVersion: version, ...updateStatus, lastErrorKind: 'metadata', installSupported: true,
    hasUpdate: !!release?.newer, showUpdateNotice: !!release?.newer && release.hash !== prefs.value.skipped,
    latest: release && { version: release.version, releaseNotes: { zh: [{ title: t('应用更新'), items }] } },
  }
}

async function chooseBackgroundImage() {
  const file = await nativeDialog(() => new Promise<File | undefined>(resolve => {
    const picker = document.createElement('input')
    picker.type = 'file'
    picker.accept = 'image/png,image/jpeg,image/webp'
    picker.onchange = () => resolve(picker.files?.[0])
    picker.oncancel = () => resolve(undefined)
    picker.click()
  }))
  if (!file) return { canceled: true }
  const png = await resizeBackground(file)
  const bytes = new Uint8Array(await png.arrayBuffer())
  await invoke('save_background', bytes)
  return { bytes }
}

let fitRevision = 0
async function fitWidget() {
  const request = ++fitRevision
  const [monitor, old] = await Promise.all([currentMonitor(), win.outerSize()])
  if (!monitor || request !== fitRevision) return
  const { scaleFactor, workArea: { position, size } } = monitor
  // 与主窗初始尺寸一致。换平台和数据刷新只更新卡片，工作区更小时在窗内滚动。
  const width = Math.min(360, size.width / scaleFactor)
  const height = Math.min(650, size.height / scaleFactor)
  const next = new LogicalSize(width, height).toPhysical(scaleFactor)
  const resized = old.width !== next.width || old.height !== next.height
  if (resized) await win.setSize(next)
  const pos = await win.outerPosition()
  if (request !== fitRevision) return
  const x = Math.max(position.x, Math.min(pos.x, position.x + size.width - next.width))
  const y = Math.max(position.y, Math.min(pos.y, position.y + size.height - next.height))
  if (x !== pos.x || y !== pos.y) await win.setPosition(new PhysicalPosition(x, y))
  return resized
}

export function createWidgetBridge() {
  usePanelTray()
  let state: DashboardState
  let last: Data | undefined
  let pending: Promise<Data> | undefined
  let generation = 0
  let nextFallback = 0
  let usageDay = ''
  let stateVersion = 0
  let readingsDirty = false
  let readingFrame = 0
  let write = Promise.resolve()
  let visible = false
  let visibilityVersion = 0
  let focusVersion = 0
  let usageInvalidated = false
  let disposed = false
  const rate = rates()
  let nextScan = 0
  let logTimer: number | undefined
  let revalidateTimer: number | undefined
  let logsWaiting = false
  let onStats: (event: unknown) => void
  let onSettings: (settings: WidgetSettings) => void
  let onMaterial: (settings: object) => void
  let onVisibility: (value: boolean) => void
  let onSummon: Signal
  let onCancel: Signal
  let onSettingsOpen: Signal
  const cleanups: (() => void)[] = []
  const events = new AbortController()
  const { signal } = events
  const register = (off: () => void) => { if (disposed) off(); else cleanups.push(off) }
  const subscribe = <T>(name: string, fn: (payload: T) => void) => {
    void listen<T>(name, event => fn(event.payload)).then(register)
  }
  const material = () => ({
    type: nativeMaterial.value === 'solid' ? 'opaque' : 'transparent',
    colorScheme: systemTheme.matches ? 'dark' : 'light',
  })
  const settings = () => settingsFor(state)
  syncDisplay = () => onSettings?.(settings())
  function syncWatch() {
    if (!state) return
    const watching = visible && !disposed
    const footer = watching && readView().showLiveTokenRate === true
    const velocity = watching && (footer || !!quotaPanel.onRate)
    if (!footer) rate.clear()
    if (!watching) {
      clearTimeout(logTimer)
      logTimer = undefined
    }
    void invoke('widget_watch', { visible: watching, velocity }).catch(() => {
      if (!disposed) showNote(t('刷新失败，请重试'))
    })
  }
  // 展开的账户与底栏共用测速监听，收起后只跟随底栏设置。
  watch(() => !!quotaPanel.onRate, syncWatch)
  const profile = async () => {
    // 窗口外观是可选能力。旧版 WebView2 或多屏信息异常时仍要完成初始化并读取用量。
    await win.setAlwaysOnTop(prefs.value.widget_window === 'floating').catch(() => {})
    const zoom = Number(settings().zoomFactor)
    if (zoom >= .5 && zoom <= 2) await getCurrentWebview().setZoom(zoom).catch(() => {})
    await fitWidget().catch(() => {})
    await applySurface()
  }
  async function readState() {
    const ticket = ++stateVersion
    const value = await panelState()
    if (ticket === stateVersion && !disposed) state = value
  }
  function push(stats: Data) {
    onStats?.({ event: 'stats', data: { stats, mode: stats.mode, reason: 'local' } })
  }
  function updateLimits() {
    if (!state || !last) return
    last = { ...last, limits: accountLimits(state, true) }
    push(last)
  }
  // 与仪表盘共用 Rust 快照。隐藏期间只接收失效通知，聚合只在窗口显示后执行。
  async function usage(force = false) {
    if (pending && !force) return pending
    if (force) usageInvalidated = false
    const id = ++generation
    if (!last) quotaPanel.usageStatus = '正在读取本机用量…'
    const request: Promise<Data> = invoke<Snapshot>('dashboard_snapshot', { force, preferCached: !last && !force }).then(result => {
      // 切换采集范围或连续刷新后，只让最后一次请求决定当前视图。
      if (id !== generation && (pending || last)) return pending ?? last!
      const data = widgetStats(result, state, id)
      if (id === generation && !disposed) {
        last = data
        usageDay = overviewDay(new Date())
        nextFallback = result.revalidate ? 0 : Date.now() + 300000
        quotaPanel.syncStatus = !result.sync ? '仅本机' : result.sync.error ? '同步失败' : '已连接'
        quotaPanel.usageStatus = result.revalidate ? '缓存数据 · 刷新中'
          : result.sync?.error ? '同步失败'
          : result.sync?.peers.length ? '全部设备'
          : !result.groups.length ? (result.issues ? '刷新失败，请重试' : '未找到记录，请检查本机日志目录') : ''
        // 启动时的磁盘摘要仅用于首屏。后台校验与已有预读共用扫描器，避免连续重扫。
        clearTimeout(revalidateTimer)
        if (result.revalidate) revalidateTimer = window.setTimeout(() => {
          if (id === generation) void reload()
        }, 0)
        if (result.issues && visible) showNote(result.issues + ' ' + t('项读取异常'))
      }
      return last ?? data
    })
    pending = request
    try { return await request }
    catch (error) {
      if (id === generation) quotaPanel.usageStatus = '刷新失败，请重试'
      throw error
    }
    finally {
      if (pending === request) {
        pending = undefined
        if (logsWaiting) {
          logsWaiting = false
          scheduleLogs()
        }
      }
    }
  }

  async function reload(force = false) {
    if (!visible || disposed || !state) return
    try {
      const data = await usage(force)
      if (visible && !disposed) push(data)
    } catch { showNote(t('刷新失败，请重试')) }
  }

  function navigate(target: string) {
    if (target === 'settings' || target === 'appearance' || target === 'overview' || target === 'summary') {
      management.value = undefined
      if (target === 'settings' || target === 'appearance') onSettingsOpen?.(target === 'appearance' ? target : undefined)
      else onView?.('home', target === 'overview' ? homeKeys.get(prefs.value.active) : undefined)
      return
    }
    const account = accounts.value.find(a => a.id === target)
    if (account) void selectAccount(account)
    else manage(target)
  }
  const initial = readState().then(async () => {
    if (disposed) return
    if (!visibilityVersion) visible = state.visible
    quotaPanel.visible = visible
    onVisibility?.(visible)
    await profile()
    if (await rendered('.shell .titlebar') || disposed) return
    syncWatch()
    cleanups.push(watchUpdates())
    if (!config.value!.accounts.length || prefs.value.floating === 'hidden') await invoke('show_panel')
  })
  async function save(patch: WidgetSettings) {
    // 外观表单每次都会带上缩放和测速开关。调颜色时不重新定位窗口或重置玻璃层。
    const before = readView()
    const behavior = prefs.value.widget_window || 'normal'
    const next = await saveSettings(patch)
    if (Object.keys(next).length) await readState()
    if (('windowBehavior' in patch && patch.windowBehavior !== behavior) ||
        ('zoomFactor' in patch && patch.zoomFactor !== (before.zoomFactor ?? 1))) await profile()
    if ('showLiveTokenRate' in patch && patch.showLiveTokenRate !== (before.showLiveTokenRate ?? false)) syncWatch()
    return settings()
  }
  async function refreshState() {
    await initial
    await readState()
    updateLimits()
  }
  // 托盘图标直接使用单个账户读数。整窗快照仅在可见时读取，同一帧的多账户通知合并处理。
  function scheduleReadings() {
    if (!visible || disposed || readingFrame) return
    readingFrame = requestAnimationFrame(() => {
      readingFrame = 0
      if (!visible || disposed) return
      readingsDirty = false
      void refreshState()
    })
  }
  // 托盘隐藏和原生关闭不会可靠触发 WebView2 的 visibilitychange。
  // 窗口隐藏时保留最后一次有效读数，重新可见后再绘制。
  function hide() {
    ++visibilityVersion
    if (!visible || disposed) return
    // 隐藏会取消合并日志的计时器，下一次显示仍需重读尚未处理的变化。
    if (logTimer != null) usageInvalidated = true
    quotaPanel.visible = visible = false
    onCancel?.()
    onVisibility?.(false)
    syncWatch()
  }
  function show() {
    if (visible) return
    quotaPanel.visible = visible = true
    onVisibility?.(true)
    syncWatch()
    if (readingsDirty) scheduleReadings()
  }
  // 小窗不在任务栏显示。收起时让原生端通知悬浮窗恢复，不能只隐藏 WebView。
  function collapse() {
    if (disposed) return
    hide()
    return invoke('collapse_panel')
  }
  subscribe('panel-hidden', hide)
  subscribe('panel-shown', async () => {
    const ticket = ++visibilityVersion
    await initial
    if (ticket !== visibilityVersion || disposed) return
    show()
    onSummon?.()
    const resized = await fitWidget().catch(() => false)
    if (ticket !== visibilityVersion || disposed) return
    // 单纯收起/展开不会改变裁剪区域。重置材质会让 DWM 在首帧拆掉再重建模糊层。
    if (resized) await applySurface()
    if (ticket === visibilityVersion && !disposed) void reload(usageInvalidated)
  })
  if (tasksAvailable) {
    subscribe<Task[]>('task_snapshot', rows => {
      if (!monitoring.value) return
      sessions.rows = activeSessions(rows)
      sessions.error = false
    })
    watch(monitoring, () => {
      sessions.rows = []
      sessions.error = false
      void readSessions()
    }, { immediate: true })
  }
  subscribe<string>('navigate', navigate)
  subscribe('prices-changed', () => void reload())
  subscribe('sync-usage', () => {
    nextFallback = 0
    if (pending) logsWaiting = true
    else void reload()
  })
  subscribe('dashboard-usage', () => {
    usageInvalidated = true
    rate.clear()
    quotaPanel.onRate?.([])
    if (visible && state) {
      syncWatch()
      void reload(true)
    }
  })
  subscribe<RatePoint[]>('dashboard-rate', points => {
    if (!visible || !state || disposed) return
    quotaPanel.onRate?.(points)
    if (readView().showLiveTokenRate) rate.update(points)
  })
  function scheduleLogs() {
    if (disposed || logTimer != null) return
    if (!visible) {
      usageInvalidated = true
      return
    }
    // 低配机器首次扫描可能比推送间隔长。先交付这一轮，再合并补扫，避免结果一直被丢弃。
    if (pending) {
      logsWaiting = true
      return
    }
    logTimer = window.setTimeout(() => {
      logTimer = undefined
      if (pending) {
        logsWaiting = true
        return
      }
      nextScan = Date.now() + 15000
      void reload(true)
    }, Math.max(1200, nextScan - Date.now()))
  }
  subscribe('dashboard-logs', scheduleLogs)
  subscribe<[string, string, boolean]>('notice-account', ([id, revision, editing]) => {
    const a = accounts.value.find(a => a.id === id && a.pinned && a.revision === revision)
    if (!a) return
    if (editing) manage('edit:' + id)
    else void selectAccount(a)
  })
  function refreshPanel() {
    if (!visible || disposed) return
    void refresh()
    quotaPanel.refresh++
  }
  function refreshVisible() {
    if (management.value) {
      quotaPanel.refresh++
      return
    }
    refreshPanel()
    void reload(true)
  }
  subscribe('refresh', refreshVisible)
  subscribe<string>('pet_error', reason => showNote(reason))
  // 主面板的原生事件由 state.start 校验账户版本，不能再订阅一份绕过旧读数检查。
  // 每次推送都替换整个账户条目，无需递归遍历其历史数组。
  watch(readings, () => {
    readingsDirty = true
    scheduleReadings()
  }, { deep: 1 })
  window.addEventListener('storage', event => {
    if (event.key === widgetKey && state && !disposed) onSettings?.(settings())
  }, { signal })
  // 账户顺序已成功写回原生配置时，旧平台排序才可退出；隐藏、改名和保存失败均保留原顺序。
  watch(() => prefs.value.provider_order?.join(','), () => {
    if (readView().limitProviderOrder) saveView({ limitProviderOrder: undefined })
  }, { flush: 'sync' })
  watch([prefs, dark], async ([p, isDark], [old, wasDark]) => {
    if (!state) return
    await refreshState()
    const changed = p.glass !== old.glass || p.transparent !== old.transparent ||
      p.windows_backdrop !== old.windows_backdrop || isDark !== wasDark
    if (changed) await applySurface()
    if (changed || p.theme !== old.theme) onMaterial?.(material())
    onSettings?.(settings())
  }, { flush: 'post' })
  void win.onScaleChanged(async () => {
    await fitWidget().catch(() => {})
    if (!disposed) await applySurface()
  }).then(register)
  void win.onFocusChanged(async ({payload: focused}) => {
    const focus = ++focusVersion
    const ticket = visibilityVersion
    if (focused) {
      await initial
      if (focus !== focusVersion || ticket !== visibilityVersion || disposed) return
      if (visible) syncWatch()
      else {
        show()
        void reload(usageInvalidated)
      }
      return
    }
    if (!visible || disposed) return
    const interacting = openingDialog || document.querySelector('.connection[data-authorizing]')
    const minimized = await win.isMinimized()
    // 用户可能已从菜单返回或重新打开面板，不能让迟到的失焦回调收起新窗口。
    if (focus !== focusVersion || ticket !== visibilityVersion || disposed) return
    if (minimized || (prefs.value.auto_collapse && prefs.value.widget_window !== 'floating'
      && !interacting && !openingDialog && !document.querySelector('.connection[data-authorizing]'))) void collapse()
  }).then(register)
  // 热重载、原生关闭、迟到的事件注册都走同一个清理路径。
  function dispose() {
    if (disposed) return
    disposed = true
    events.abort()
    clearTimeout(noteTimeout)
    clearTimeout(logTimer)
    clearTimeout(revalidateTimer)
    cancelAnimationFrame(readingFrame)
    fitRevision++
    syncWatch()
    cleanups.forEach(off => off())
  }
  onScopeDispose(dispose)
  window.addEventListener('pagehide', dispose, {once:true, signal})

  document.querySelector('.titlebar')!.addEventListener('mousedown', event => {
    const e = event as MouseEvent
    if (e.button || prefs.value.widget_window === 'desktop' || (e.target as Element).closest('button,input,select,nav,[role=menu]')) return
    void win.startDragging()
  }, { signal })
  window.addEventListener('keydown', e => {
    if (e.defaultPrevented || e.isComposing) return
    if (e.ctrlKey && e.key.toLowerCase() === 'k') {
      e.preventDefault()
      if (management.value?.page === 'platforms') management.value = undefined
      else manage('platforms')
    } else if (e.ctrlKey && e.key === ',') {
      e.preventDefault()
      navigate('settings')
    } else if (e.key === 'F5') { e.preventDefault(); refreshVisible() }
  }, { signal })
  return {
    setColorPicker(picker: typeof colorPicker) { colorPicker = picker },
    setQuotaTarget(target: HTMLElement | null, hiddenItems?: unknown) {
      const key = target?.dataset.key
      quotaPanel.accountId = key ? accounts.value.find(a => a.pinned && homeKeys.get(a.id) === key)?.id ?? '' : ''
      quotaPanel.target = target
      quotaPanel.hiddenItems = hiddenItems
    },
    async getSettings() { await initial; return settings() },
    clientSources: (client: string) => invoke('widget_sources', { client }),
    async getAppInfo() {
      await initial
      return { platform: 'win32', version, osRelease: '10.0.' + state.windows_build, loginItemSupported: true,
        loginItemOpenAtLogin: prefs.value.autostart,
        resettableSettingsDefaults: {
          language: 'auto', startAtLogin: false, windowBehavior: 'normal', windowsBackdrop: 'acrylic',
          systemGlass: true, textSize: 'standard', reduceMotion: defaultMotionReduction, tokenNumberAnimation: 'roll',
          periodMonthMode: 'month', showToolIcons: true, titleIconOnly: true,
          showCompactTotalTokens: false, compactTokenUnits: 'localized', settingsInTitlebar: false,
          showLiveTokenRate: false, currency: 'USD',
        },
        systemDarkUi: systemTheme.matches, preferredLanguages: navigator.languages }
    },
    async getNativeMaterialState() { await initial; return material() },
    initialStats: () => ({mode: 'local', periods: {}, limits: accountLimits(state, true)}),
    async getStats(options?: { force?: boolean; streamCache?: boolean }) {
      await initial
      if (!visible || disposed) return last ?? {mode: 'local', periods: {}, limits: accountLimits(state, true)}
      // 额度读数和文件变更都有推送，保底轮询复用当天有效的摘要。
      if (last && !pending && !options?.force && options?.streamCache &&
          Date.now() < nextFallback && usageDay === overviewDay(new Date())) {
        return { ...last, limits: accountLimits(state, true) }
      }
      if (options?.force) refreshPanel()
      try { return await usage(!!options?.force) }
      catch (e) {
        if (!disposed && visible) showNote(t('刷新失败，请重试'))
        throw e
      }
    },
    async scanFullUsage() {
      await initial
      const data = await usage(true)
      if (!disposed && visible) push(data)
      return 'done'
    },
    async getAppUpdateState() { return updateInfo() },
    onAppUpdatePush(fn: (info: ReturnType<typeof updateInfo>) => void) {
      cleanups.push(watch([updateStatus, update], () => fn(updateInfo())))
    },
    async checkAppUpdateNow() { await checkUpdates(false); return updateInfo() },
    async dismissAppUpdate(target: string) {
      const release = update.value
      if (release?.version === target) {
        await invoke('save_preferences', { patch: { skipped: release.hash } })
        if (release === update.value) update.value = undefined
      }
      return updateInfo()
    },
    // 原生更新会验证发布版本和哈希并展示安装确认。这里仅打开对应版本的更新页。
    async downloadAppUpdate() { if (update.value?.newer) manage('updates'); return updateInfo() },
    updateSettings(patch: WidgetSettings) {
      const result = write.then(() => save(patch))
      write = result.then(() => {}, () => {})
      return result
    },
    setViewState(view: View) {
      saveView({lastViewState:view})
    },
    accountsLabel: () => t('额度账户'),
    openAccounts: () => manage('platforms'),
    getBackgroundImage: async () => new Uint8Array(await invoke<ArrayBuffer>('read_background')),
    chooseBackgroundImage,
    clearBackgroundImage: () => invoke('clear_background'),
    copyText: (text:string) => navigator.clipboard.writeText(text),
    openDashboard: () => invoke('open_dashboard').catch(() => showNote(t('无法打开仪表盘'))),
    onStatsPush(fn: typeof onStats) { onStats = fn },
    onLiveTokenRatePush: rate.subscribe,
    onSettingsPush(fn: typeof onSettings) { onSettings = fn },
    onNativeMaterialState(fn: typeof onMaterial) { onMaterial = fn },
    onWindowVisibilityPush(fn: typeof onVisibility) { onVisibility = fn },
    onWindowSummoned(fn: Signal) { onSummon = fn },
    onWindowSummonCancelled(fn: Signal) { onCancel = fn },
    onOpenView(fn: typeof onView) { onView = fn },
    onOpenSettings(fn: Signal) { onSettingsOpen = fn },
    minimize: collapse,
    close: collapse,
  }
}

let noteTimeout: number
export function showNote(text: string) {
  const note = document.getElementById('widgetNotice')
  if (!note) return
  note.textContent = text
  note.hidden = false
  clearTimeout(noteTimeout)
  noteTimeout = window.setTimeout(() => { note.hidden = true }, 3600)
}
