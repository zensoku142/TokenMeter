import { invoke } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'
import { revealDashboard } from './ready'
import { getCurrentWindow } from '@tauri-apps/api/window'
import { locale, t } from '../i18n'
import { interfaceLocale } from '../presentation/language'
import { dashboardRange, overviewDay } from '../overview'
import { readView, saveView, widgetKey } from '../widget/display'
import type { SessionPage } from '../sessions'
import { rates, type RatePoint, type LiveRate } from '../tokenRate'
import type { DashboardOptions, DashboardState, WorkBuddyUsage } from '../types'
import { appearanceSettings, material, refreshImage, systemTheme } from './appearance'
import { isFrosted } from '../appearance'
import { accountLimits, localPeriod, monitorPeriod, monitorSnapshot, type Snapshot } from './model'
import { intervalLabel, timeLabel } from '../activity'
import { projectActivity, showActivity, type ActivityDays } from './activity'

export type MonitorData = ReturnType<typeof monitorSnapshot>
type Settings = Record<string, unknown>
type Material = Awaited<ReturnType<typeof material>>
type StatsEvent = { data: { stats: MonitorData['stats']; reason: 'local' } }
const optionKeys = {
  dashboardFollowPeriodTabs: 'follow_periods', dashboardShowVelocity: 'show_velocity',
  dashboardShowQuotas: 'show_quotas', dashboardHighlightLowLimits: 'highlight_low',
  dashboardRibbonMode: 'ribbon', dashboardFlowMode: 'flow_mode', dashboardShowFlowTooltips: 'flow_tooltips',
  dashboardWindowBehavior: 'window', dashboardBackdrop: 'backdrop', dashboardQuotaProviderOrder: 'quota_order',
  dashboardStageView: 'stage', dashboardHeatmapMetric: 'heatmap_metric', tokenRateMode: 'rate_mode',
  dashboardTheme: 'theme',
} as const

type Choices = { [K in keyof typeof optionKeys]: DashboardOptions[typeof optionKeys[K]] }
export type DashboardSettings = ReturnType<typeof monitorSettings>
function monitorSettings(p: DashboardState) {
  const options = p.options
  const display = readView()
  const language = p.language === 'system' ? navigator.language : p.language
  return {
    ...Object.fromEntries(Object.entries(optionKeys).map(([key, field]) => [key, options[field]])) as Choices,
    ...(p.platform === 'darwin' ? { dashboardShowQuotas: false, dashboardShowVelocity: false, dashboardFollowPeriodTabs: false } : {}),
    ...appearanceSettings(p), locale: language, calendarLocale: 'zh-CN',
    fontContext: { platform: p.platform || 'win32', locale: interfaceLocale(language) },
    hubMode: 'local', deviceId: 'local', compactTokenUnits: display.compactTokenUnits ?? 'localized',
    currency: display.currency ?? 'USD', currencyRatesEffective: display.currencyRates ?? {},
    tokenNumberAnimation: display.tokenNumberAnimation === 'count' ? 'count' : 'roll',
    dashboardFlowMode: options.flow_animation === false ? 'off' : options.flow_mode,
    minuteInterval: p.minute_interval || 5, minuteChart: p.minute_chart || 'bar',
    tokenRateMode: display.tokenRateMode ?? options.rate_mode,
    displayFontFamily: display.displayFontFamily, interfaceFontFamily: display.interfaceFontFamily,
    periodTabOrder: display.periodTabOrder ?? [], periodMonthMode: display.periodMonthMode ?? 'month',
    dashboardVisiblePeriods: options.periods.map(monitorPeriod), vendorColors: display.vendorColors,
    defaultUsageRange: monitorPeriod(history.state?.period || 'today'), periodYearLabel: t('近一年'),
    showHomeLimitProviderNames: display.showHomeLimitProviderNames ?? true,
    showToolIcons: display.showToolIcons ?? true, maskLimitAccountEmails: true,
    showLimitUsed: display.showLimitUsed ?? false, limitProviderHiddenItems: display.limitProviderHiddenItems,
    deviceIconOverrides: display.deviceIconOverrides,
    limitProviders: [...new Set(p.accounts.map(a => a.provider))],
    sessionTitlesEnabled: display.sessionTitlesEnabled ?? true,
    sessionContextMetric: display.sessionContextMetric ?? 'used',
  }
}

function localAnalysis(recent?: Snapshot['recent']) {
  const selected = document.querySelector<HTMLElement>('#periodSelect [aria-pressed="true"]')?.dataset.period
  // 同一 Tauri 窗口内保留原有按请求分页、定价和导出。交接只包含脱敏标识。
  history.replaceState({ recent, period: selected && localPeriod(selected) }, '', '#local-analysis')
  location.reload()
}

function showError(message = '') {
  const error = document.getElementById('meterError')!
  error.hidden = !message
  error.textContent = message
}

export function createBridge(onVisibility?: (shown: boolean) => void) {
  const native = getCurrentWindow()
  const rate = rates()
  let current: DashboardState
  let latest: MonitorData | undefined
  let macTimer: number | undefined
  let scan = 0
  let snapshotId: number | undefined
  let selectedPeriod = 'today'
  let loadedRange: Snapshot['detail_range']
  let loading = false
  let reading: Promise<MonitorData> | undefined
  let stateVersion = 0
  let revision = 0
  let ready = false
  let dirty = true
  let shown = false
  let logsChanged = false
  let nextScan = 0
  let scanTimer: number | undefined
  let stopped = false
  let notifySettings: (settings: DashboardSettings) => void
  let notifyMaterial: (data: Material) => void
  let notifyStats: (event: StatsEvent) => void
  let refresh: () => void
  let saveQueue = Promise.resolve()
  const theme = document.getElementById('meterTheme') as HTMLSelectElement
  const local = document.getElementById('meterLocal')!
  const progress = document.getElementById('meterProgress')!
  const workspace = document.getElementById('dashWorkspace')!
  let verifyTimer: number | undefined
  const flowPending = document.getElementById('meterFlowPending')!
  let cachedStamp = ''
  function status(label: string, busy = !!label) {
    progress.textContent = label
    progress.hidden = !label
    workspace.setAttribute('aria-busy', String(busy))
    document.documentElement.toggleAttribute('data-no-usage', !latest)
    flowPending.hidden = !!latest && !document.documentElement.hasAttribute('data-summary-only')
    flowPending.textContent = busy ? t('正在读取工作区和会话…') : t('刷新失败，请重试')
  }
  const dispose: (() => void)[] = []
  let nextChange: number | undefined
  let day = overviewDay(new Date())
  function schedule() {
    clearTimeout(nextChange)
    if (!current.visible || stopped) return
    const now = Date.now()
    const midnight = new Date(now)
    midnight.setHours(24, 0, 0, 0)
    let when = midnight.getTime()
    for (const { data, interval } of current.accounts) {
      if (!data) continue
      for (const at of [data.at + 2 * interval, ...data.windows.map(w => w.reset ?? 0)]) {
        if (at * 1000 > now) when = Math.min(when, at * 1000)
      }
    }
    nextChange = window.setTimeout(() => {
      if (day !== overviewDay(new Date())) refresh?.()
      else pushLimits()
    }, Math.max(1, when - now))
  }
  function pushLimits() {
    if (!current.visible || stopped) return
    if (latest) {
      latest.stats = { ...latest.stats, limits: accountLimits(current, false, latest.stats.devices[0].periods.month) }
      notifyStats?.({ data: { stats: latest.stats, reason: 'local' } })
    }
    schedule()
  }
  async function paint() {
    locale.value = current.language || 'system'
    const mac = current.platform === 'darwin'
    local.textContent = t(mac ? '采集与同步' : '本机明细与导出')
    document.documentElement.toggleAttribute('data-mac-dashboard', mac)
    document.title = 'TokenMeter · ' + t('仪表盘')
    document.getElementById('minBtn')!.setAttribute('aria-label', t('最小化'))
    document.getElementById('closeBtn')!.setAttribute('aria-label', t('关闭'))
    document.getElementById('dashDrawerClose')!.setAttribute('aria-label', t('关闭'))
    theme.value = current.options.theme || 'light'
    document.documentElement.toggleAttribute('data-still-flow', current.options.flow_animation === false)
    const wasSuspended = document.documentElement.hasAttribute('data-suspended')
    document.documentElement.toggleAttribute('data-suspended', !current.visible)
    onVisibility?.(current.visible)
    if (!current.visible) {
      clearTimeout(scanTimer)
      scanTimer = undefined
      clearTimeout(nextChange)
      // 先把最后一条速率清空，避免还原时闪现旧读数。新的额度留到亮窗再播放。
      if (ready && !wasSuspended) rate.clear()
    }
    const p = current
    const actual = await material(p)
    if (p !== current || stopped || !p.visible) return
    if (ready) {
      notifyMaterial?.(actual)
      notifySettings?.(monitorSettings(p))
    }
    if (!p.options.show_velocity) rate.clear()
  }
  // 积分查询可能分页，不能阻塞本机快照。仅在账户读数更新或重新打开时补查，复用账单缓存。
  const pendingCredits = new Map<string, Promise<WorkBuddyUsage>>()
  function syncCredits(previous?: DashboardState) {
    if (!current.visible || !current.options.show_quotas) return
    const usage: Record<string, WorkBuddyUsage> = {}
    current.workbuddyUsage = usage
    for (const a of current.accounts) {
      if (a.provider !== 'workbuddy' || !a.data || current.options.hidden_cards.includes(a.key)) continue
      const old = previous?.accounts.find(row => row.key === a.key)
      const cached = previous?.workbuddyUsage?.[a.key]
      if (previous?.visible && previous.workbuddyUsage && old?.data?.at === a.data.at &&
          !pendingCredits.has(a.key) && !previous.options.hidden_cards.includes(a.key)) {
        if (cached) usage[a.key] = cached
        continue
      }
      const job = pendingCredits.get(a.key) ?? invoke<WorkBuddyUsage>('dashboard_workbuddy', { key: a.key })
        .finally(() => pendingCredits.delete(a.key))
      pendingCredits.set(a.key, job)
      void job.then(result => {
        if (stopped || current.workbuddyUsage !== usage) return
        usage[a.key] = result
        pushLimits()
      }).catch(() => {}) // 账单不可用时保留独立的剩余积分。
    }
  }
  async function syncState(push = true) {
    const ticket = ++stateVersion
    const p = await invoke<DashboardState>('dashboard_state')
    if (p.platform === 'darwin') p.visible = !document.hidden
    if (stopped || ticket !== stateVersion) return
    const opening = !current?.visible && p.visible
    const restored = opening && shown
    const accountsChanged = !current || JSON.stringify(current.accounts) !== JSON.stringify(p.accounts)
    shown ||= p.visible
    // 展示设置由本窗修改，账户刷新时保留当前选择。
    const previous = current
    current = { ...p, options: previous?.options ?? p.options }
    syncCredits(previous)
    await paint()
    if (ready && push && !stopped && (accountsChanged || restored)) pushLimits()
    else if (ready && p.visible) schedule()
    // 缓存可能先于首次显窗通知返回。恢复和首次亮窗都要补上隐藏期间排队的校验。
    if (opening && ready && push && !stopped && (restored || (dirty && latest))) {
      if (restored) dirty = logsChanged = true
      refresh?.()
    }
  }
  function updateSettings(patch: Settings) {
    // 连续操作快捷开关时，依次合并到上次成功保存的展示设置。
    const save = saveQueue.then(async () => {
      if ('reduceMotion' in patch) {
        await invoke('save_motion_preference', { reduction: patch.reduceMotion })
        if (current.reduce_motion !== patch.reduceMotion) await syncState(false)
        return
      }
      if ('tokenNumberAnimation' in patch) {
        saveView({ tokenNumberAnimation: patch.tokenNumberAnimation })
        notifySettings?.(monitorSettings(current))
        return
      }
      const options: DashboardOptions = { ...current.options }
      for (const [key, field] of Object.entries(optionKeys)) {
        if (!Object.hasOwn(patch, key)) continue
        if (key === 'dashboardFlowMode') {
          // 旧版单独保存开关。选择同步或交错也要解除暂停，关闭时保留原来的模式。
          options.flow_animation = patch[key] !== 'off'
          if (!options.flow_animation) continue
        }
        Object.assign(options, { [field]: patch[key] })
      }
      if (Array.isArray(patch.dashboardVisiblePeriods)) options.periods = patch.dashboardVisiblePeriods.map(localPeriod)
      await invoke('save_dashboard_settings', { options }).catch(() => { throw new Error('write_failed') })
      // 经典主题用独立的玻璃等级，磨砂用旧深色等级。切换时只重读外观，不重扫用量。
      const levelsChanged = current.theme === 'classic'
        && isFrosted(current, current.options.backdrop) !== isFrosted(current, options.backdrop)
      current = { ...current, options }
      if (patch.dashboardShowQuotas === true) syncCredits()
      if ('tokenRateMode' in patch) saveView({ tokenRateMode: options.rate_mode })
      if (levelsChanged) await syncState(false).catch(() => paint())
      else await paint()
    })
    saveQueue = save.catch(() => {})
    return save
  }

  const periodRange = (date: string) => dashboardRange(localPeriod(selectedPeriod), date)
  function covers(loaded: Snapshot['detail_range'], date: string) {
    if (!loaded) return true
    const wanted = periodRange(date)
    return loaded.start <= wanted.start && wanted.end <= loaded.end
  }
  function selectPeriod(key: string) {
    if (selectedPeriod === key) return
    selectedPeriod = key
    if (!loadedRange || stopped) return
    // 数字和趋势覆盖全部日期，只有超出当前范围的项目与会话需要补取。
    const missing = !covers(loadedRange, overviewDay(new Date()))
    document.documentElement.toggleAttribute('data-summary-only', missing)
    status(missing ? t('正在读取工作区和会话…') : cachedStamp, missing)
    if (missing && !loading) {
      dirty = true
      refresh?.()
    }
  }

  async function read(force: boolean): Promise<MonitorData> {
    const ticket = ++revision
    loading = true
    const today = overviewDay(new Date())
    dirty = false
    const rescan = force || logsChanged || day !== today
    logsChanged = false
    clearTimeout(verifyTimer)
    if (!latest) status(t('正在读取本机用量…'))
    try {
      if (!current || force) await syncState(false)
      const request = (force: boolean, preferCached: boolean) =>
        invoke<Snapshot>('dashboard_snapshot', { force, preferCached, detailRange: periodRange(today) })
      let requested = selectedPeriod
      let result = await request(rescan, !rescan && (!latest || !covers(loadedRange, today)))
      // 切换周期时合并连续点击。旧范围的结果不能覆盖当前视图或吞掉细环交接。
      while (!stopped && ticket === revision && !result.recent && !covers(result.detail_range, today)) {
        if (requested === selectedPeriod) throw new Error('Dashboard range mismatch')
        requested = selectedPeriod
        result = await request(false, true)
      }
      if (stopped) throw new Error('Dashboard closed')
      // 细环交接只出现在第一份结果中，即使同时刷新也不能丢掉这次点击。
      if (result.recent) localAnalysis(result.recent)
      if (ticket !== revision) return reading!
      day = today
      scan = result.summary_only ? 0 : result.last_scan
      snapshotId = result.summary_only ? undefined : result.snapshot_id
      loadedRange = result.detail_range
      document.documentElement.toggleAttribute('data-summary-only', !!result.summary_only)
      latest = monitorSnapshot(result, current, ticket)
      cachedStamp = ''
      // 小窗已有新鲜的日汇总时，先显示数字，再用同一轮扫描补全项目和会话。
      const fillDetails = !!result.summary_only && !result.revalidate
      if (result.revalidate || fillDetails) {
        const stamp = new Date(result.last_scan * 1000).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
        cachedStamp = t('更新于') + ' ' + stamp
        status(cachedStamp + ' · ' + t('刷新中'))
      } else status('')
      if (result.revalidate || fillDetails || result.verify_after_ms != null) {
        // 先交付上一次完整统计。校验仍通过原来的刷新队列，不能覆盖后来的手动刷新。
        verifyTimer = window.setTimeout(() => {
          if (stopped || ticket !== revision) return
          dirty = true
          if (!fillDetails) logsChanged = true
          if (current.visible) refresh?.()
        }, fillDetails ? 0 : result.verify_after_ms ?? 0)
      }
      document.querySelector<HTMLElement>('.dash-hero-activity')!.title = result.partial_activity
        ? t('消息数和活跃时间仅统计有对应记录的来源') : ''
      const last = result.sync?.last_sync
      const lastSync = last ? ' · ' + t('上次同步') + ' ' + new Date(last * 1000).toLocaleString() : ''
      showError([result.issues ? result.issues + ' ' + t('项读取异常') : '',
        result.sync?.error ? t('同步失败') + ' · ' + t(result.sync.error) + lastSync : ''].filter(Boolean).join(' / '))
      // Mac 没有 Windows 的目录变更通知。窗口在前台时才轮询，共用 Rust 的增量扫描。
      if (current.platform === 'darwin' && !document.hidden) {
        clearTimeout(macTimer)
        macTimer = window.setTimeout(() => {
          if (stopped) return
          dirty = true
          if (!document.hidden) refresh?.()
        }, 30_000)
      }
      schedule()
      return latest
    } catch (e) {
      if (ticket === revision && !stopped) {
        dirty = true
        status(cachedStamp, false)
        showError(t('刷新失败，请重试'))
      }
      throw e
    } finally {
      if (ticket === revision) loading = false
    }
  }

  async function detail({ client, sessionId, period }: { client: string; sessionId: string; period: string }) {
    if (client !== 'codex' && client !== 'claude') return null
    const [, start, end] = period.split(':')
    const range = start && end ? { start, end } : dashboardRange(localPeriod(period === 'total' ? 'allTime' : period), day)
    const page = await invoke<SessionPage>('dashboard_session', {
      lastScan: scan, snapshotId, filter: { ...range, provider: client, session_key: sessionId, record_page: 0 }, groups: null,
    })
    // 抽屉用完整会话的分量，不能只合计明细第一页的 50 条记录。
    const { total, output } = page.totals
    const { read, write, uncached } = page.breakdown
    return { found: true, totals: { totalTokens: total },
      exchanges: [{ tokens: { total, input: uncached, output, cacheRead: read, cacheWrite: write } }] }
  }

  const onChange = () => void syncState().catch(() => showError(t('刷新失败，请重试')))
  function subscribe<T>(name: string, fn: (value: T) => void) {
    void listen<T>(name, event => fn(event.payload)).then(off => stopped ? off() : dispose.push(off))
  }
  subscribe('dashboard-state', onChange)
  subscribe('background-changed', () => void refreshImage())
  subscribe('sync-usage', () => {
    dirty = true
    if (current?.visible && !document.hidden) refresh?.()
  })
  subscribe('dashboard-usage', () => {
    dirty = true
    if (!current?.visible) return
    rate.clear()
    refresh?.()
  })
  // 速率按采样即时更新。连续写日志时合并昂贵的全量汇总，不在空闲时轮询。
  subscribe('dashboard-logs', () => {
    if (stopped || !current?.visible) return
    logsChanged = true
    if (scanTimer != null) return
    scanTimer = window.setTimeout(() => {
      scanTimer = undefined
      if (!logsChanged || stopped) return
      nextScan = Date.now() + 15000
      dirty = true
      refresh?.()
    }, Math.max(1200, nextScan - Date.now()))
  })
  subscribe<RatePoint[]>('dashboard-rate', points => {
    if (current?.visible && current.options.show_velocity) rate.update(points)
  })
  systemTheme.addEventListener('change', onChange)
  window.addEventListener('storage', event => {
    if (event.key === widgetKey && ready && !stopped) notifySettings?.(monitorSettings(current))
  })
  function macVisibility() {
    if (current?.platform !== 'darwin' || stopped) return
    current.visible = !document.hidden
    if (!current.visible) {
      clearTimeout(macTimer)
      clearTimeout(nextChange)
      clearTimeout(verifyTimer)
    }
    // 上游渲染器在重新可见时调用 getStats，恢复已停止的校验和定时检查。
    dirty = true
  }
  document.addEventListener('visibilitychange', macVisibility)
  const initial = syncState().catch(() => showError(t('刷新失败，请重试')))
  window.addEventListener('pagehide', () => {
    stopped = true
    clearTimeout(nextChange)
    clearTimeout(scanTimer)
    clearTimeout(verifyTimer)
    clearTimeout(macTimer)
    document.removeEventListener('visibilitychange', macVisibility)
    rate.clear()
    dispose.forEach(off => off())
    systemTheme.removeEventListener('change', onChange)
  }, { once: true })

  theme.addEventListener('change', () => {
    void updateSettings({ dashboardTheme: theme.value }).catch(() => {
      theme.value = current.options.theme || 'light'
      document.getElementById('dashSettingsError')!.classList.remove('hidden')
    })
  })
  function macSettings() {
    document.getElementById('dashSettings')?.hidePopover?.()
    void import('./macSettings').then(({ openSettings }) => openSettings()).catch(() => showError(t('刷新失败，请重试')))
  }
  local.addEventListener('click', () => current.platform === 'darwin' ? macSettings() : localAnalysis())
  document.querySelector<HTMLElement>('.dash-header')!.addEventListener('mousedown', event => {
    if (event.button !== 0 || current?.options.window === 'desktop' || (event.target as Element).closest('button,select,input,[role=group]')) return
    if (event.detail === 2) void native.toggleMaximize()
    else void native.startDragging()
  })
  return {
    dashboard: {
      selectPeriod,
      initialStats: () => current ? { limits: accountLimits(current) } : null,
      minimize: () => native.minimize(), close: () => native.close(),
      openAppSettings: () => current.platform === 'darwin' ? macSettings() : invoke('dashboard_open_settings'),
      ready() {
        ready = true
        if (!latest) status(t('正在读取本机用量…'))
        document.documentElement.classList.add('meter-ready')
        void revealDashboard(current?.platform).catch(() => showError(t('刷新失败，请重试')))
      },
    },
    async getNativeMaterialState() {
      await initial
      return current && material(current)
    },
    async getAppInfo() {
      await initial
      return current?.platform === 'darwin' ? { platform: 'darwin' } : { platform: 'win32', osRelease: '10.0.' + current?.windows_build }
    },
    async getSettings() {
      await initial
      return current ? monitorSettings(current) : undefined
    },
    updateSettings,
    async getStats(options?: { force?: boolean }) {
      // WebView 获得焦点也会触发上游 refresh。按事件失效，避免每次切回都传输全部会话。
      if (dirty || options?.force || day !== overviewDay(new Date()) || !reading) reading = read(!!options?.force)
      return (await reading).stats
    },
    async getDashboardHistory() {
      return (await reading)?.history
    },
    getDashboardIntraday(start: string, end: string) {
      return invoke<ActivityDays>('dashboard_intraday', { start, end, lastScan: scan, snapshotId })
    },
    localActivityHint: () => t('分时和速度仅保留在本机，请切换到本机查看。'),
    projectActivity, showActivity, timeLabel, intervalLabel,
    getSessionDetail: detail,
    onSettingsPush(fn: typeof notifySettings) { notifySettings = fn },
    onNativeMaterialState(fn: typeof notifyMaterial) { notifyMaterial = fn },
    onStatsPush(fn: typeof notifyStats) { notifyStats = fn },
    onDashboardHistoryChanged(fn: typeof refresh) { refresh = fn },
    onDashboardLiveRates(fn: (data: { all: LiveRate | null; devices: Record<string, LiveRate> }) => void) {
      rate.subscribe(reading => fn(reading.sample
        ? { all: reading, devices: { local: reading } }
        : { all: null, devices: {} }))
    },
  }
}
