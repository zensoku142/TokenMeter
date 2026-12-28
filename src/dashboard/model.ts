import { dashboardChoices, dashboardRange, overviewDay, type DashboardPeriod } from '../overview'
import type { DashboardState, Quota } from '../types'
import { t } from '../i18n'

type Counts = Record<string, number>
type Range = { start: string; end: string }
type Live = {
  lastActivityMs?: number
  archived?: boolean
  turnEnded?: boolean
  waitingForInput?: boolean
  reasoningEffort?: string
  sessionKind?: string
  latestModel?: string
  contextTokens?: number
  contextWindow?: number
  parentSessionId?: string
}
interface Group {
  day: string
  provider: string
  project: string
  session: string
  model: string
  at: number
  input: number
  read: number
  write: number
  output: number
  unknown: number
  priced_usd: number
  unpriced_tokens: number
}
export interface Snapshot {
  last_scan: number
  revalidate?: boolean
  verify_after_ms?: number
  summary_only?: boolean
  issues: number
  groups: Group[]
  activity: Record<string, [number, number | null]>
  partial_activity?: boolean
  titles: Record<string, string>
  live: Record<string, Live>
  recent?: { provider: string; session_key: string; start: string; end: string }
}

const amounts = () => ({
  tokens: 0, cost: 0, unpricedTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0, unclassifiedTokens: 0,
})
type Amounts = ReturnType<typeof amounts>
const rollup = () => ({
  ...amounts(), perClient: Object.create(null) as Record<string, Amounts>, perModel: Object.create(null) as Record<string, Amounts>,
})
type Rollup = ReturnType<typeof rollup>
interface Day extends Rollup {
  date: string
  activeTimeMs: number | null
  messages: number | null
  tokenComponentsAvailable: boolean
}
interface Session extends Live {
  client: string
  sessionId: string
  title: string
  projectLabel: string
  latestModel: string
  models: Counts
  totalTokens: number
  inputTokens: number
  cacheReadTokens: number
  cacheWriteTokens: number
  outputTokens: number
  costUsd: number
  unpricedTokens: number
  lastUsedAt: string
}
type Project = { label: string; tokens: number; costUsd: number; unpricedTokens: number; clients: Counts; models: Counts }
interface Period {
  clients: Counts
  projects: Record<string, Project>
  sessions: Record<string, Session>
  clientModels: Record<string, Counts>
  capabilities: { clientModels: boolean }
  totalTokens: number
}

declare global {
  interface Window {
    TokenMonitorFixedPeriodRanges: {
      derivePeriod: (daily: Day[], range: Range, options: { sparse: boolean }) => Period
      dayKeyAddDays: (day: string, delta: number) => string
    }
    TokenMonitorDashboardModel: { summarizeDaily: (daily: Day[]) => { currentStreak: number; activeTimeMs: number; messages: number } }
    TokenMonitorUsageCharts: { computeHeatmapIntensities: (daily: Day[]) => Day[] }
  }
}

function tokens(g: Group) {
  return g.input + g.read + g.write + g.output + g.unknown
}
function add(bucket: Amounts, g: Group) {
  bucket.tokens += tokens(g)
  bucket.cost += g.priced_usd
  bucket.unpricedTokens += g.unpriced_tokens
  bucket.cacheReadTokens += g.read
  bucket.cacheWriteTokens += g.write
  bucket.outputTokens += g.output
  bucket.unclassifiedTokens += g.unknown
}

function addUsage(row: Rollup, g: Group) {
  add(row, g)
  add(row.perClient[g.provider] ??= amounts(), g)
  if (g.model) add(row.perModel[g.model] ??= amounts(), g)
}

function usageByDay(source: Snapshot, includeMonths: boolean) {
  const days = new Map<string, Day>()
  const months = new Map<string, Rollup>()
  for (const g of source.groups) {
    if (!days.has(g.day)) {
      const [messages, activeTimeMs] = source.activity[g.day] ?? [null, null]
      days.set(g.day, { ...rollup(), date: g.day, messages, activeTimeMs, tokenComponentsAvailable: true })
    }
    const day = days.get(g.day)!
    if (g.unknown) day.tokenComponentsAvailable = false
    addUsage(day, g)
    if (includeMonths) {
      const month = g.day.slice(0, 7)
      if (!months.has(month)) months.set(month, rollup())
      addUsage(months.get(month)!, g)
    }
  }
  return { daily: [...days.values()].sort((a, b) => a.date.localeCompare(b.date)), months }
}

function historyFor(days: Day[], months: Map<string, Rollup>, today: string) {
  const daily = window.TokenMonitorUsageCharts.computeHeatmapIntensities(days)
  const monthly = [...months].sort(([a], [b]) => a.localeCompare(b)).map(([month, row]) => ({ month, ...row }))
  const summary = window.TokenMonitorDashboardModel.summarizeDaily(daily)
  return {
    daily, monthly, fixedPeriods: { historyTransportAvailable: true },
    summary: {
      ...summary, activeDaysComplete: true,
      currentStreak: daily.at(-1)?.date === today ? summary.currentStreak : 0,
      activeTimeMs: daily.some(row => row.activeTimeMs != null) ? summary.activeTimeMs : null,
      messages: daily.some(row => row.messages != null) ? summary.messages : null,
    },
  }
}

function increment(map: Counts, key: string, value: number) {
  if (key) map[key] = (map[key] || 0) + value
}

// 上游 derivePeriod 提供日期、费用及 Token 拆分。补上本机保留的项目、会话、模型联合归属，
// 不从分离的排行拼接连线，也不把无法确认身份的记录虚构成一场会话。
function addPeriodDetails(periods: Record<string, Period>, ranges: Record<string, Range>, source: Snapshot, today: string, now: number) {
  const windows = Object.entries(periods).map(([name, period]) => {
    period.capabilities.clientModels = true
    period.clientModels = Object.create(null)
    period.projects = Object.create(null)
    return { period, range: ranges[name], active: [] as Session[] }
  })
  // 一天内的分组命中相同的周期。按源顺序分发，避免重复转换时间，保留同刻的模型优先级。
  let day = ''
  let targets = windows
  for (const g of source.groups) {
    if (day !== g.day) {
      day = g.day
      targets = windows.filter(({ range }) => day >= range.start && day <= range.end)
    }
    const total = tokens(g)
    const key = g.session && g.provider + ':' + g.session
    const at = key && Number.isSafeInteger(g.at) && g.at > 0 && g.at <= now ? new Date(g.at).toISOString() : ''
    for (const { period, active } of targets) {
      increment(period.clientModels[g.provider] ??= Object.create(null), g.model, total)
      if (g.project) {
        const project = period.projects[g.project] ??= {
          label: g.project, tokens: 0, costUsd: 0, unpricedTokens: 0, clients: Object.create(null), models: Object.create(null),
        }
        project.tokens += total
        project.costUsd += g.priced_usd
        project.unpricedTokens += g.unpriced_tokens
        increment(project.clients, g.provider, total)
        increment(project.models, g.model, total)
      }
      if (!key) continue
      let session = period.sessions[key]
      if (!session) {
        const live = source.live[g.session]
        session = period.sessions[key] = {
          client: g.provider, sessionId: g.session, title: source.titles[g.session] || g.session.slice(0, 12),
          ...live, projectLabel: g.project, models: Object.create(null), latestModel: g.model,
          totalTokens: 0, inputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0,
          costUsd: 0, unpricedTokens: 0, lastUsedAt: '',
        }
        if (live) active.push(session)
      }
      session.totalTokens += total
      session.inputTokens += g.input
      session.cacheReadTokens += g.read
      session.cacheWriteTokens += g.write
      session.outputTokens += g.output
      session.costUsd += g.priced_usd
      session.unpricedTokens += g.unpriced_tokens
      increment(session.models, g.model, total)
      if (at > session.lastUsedAt) {
        session.lastUsedAt = at
        session.projectLabel = g.project || session.projectLabel
        session.latestModel = g.model
      }
    }
  }
  // 同一会话各模型共享 CLI 的末次时间。只在本期出现过的模型中采用客户端的确切读数。
  for (const { range, active } of windows) {
    if (range.end !== today) continue
    for (const session of active) {
      const live = source.live[session.sessionId]
      const last = live.latestModel
      if (last && Object.hasOwn(session.models, last)) session.latestModel = last
      // 只给含今天的视图补充日志活动。跨日续聊由上游从本月或全部会话带回，
      // 不挪动昨天的用量，也不把本次刷新当成一次新的会话活动。
      const at = live.lastActivityMs
      if (!at || !Number.isSafeInteger(at) || at <= 0 || at > now || live.archived) continue
      const date = new Date(at)
      if (overviewDay(date) < range.start) continue
      const latest = date.toISOString()
      if (latest > session.lastUsedAt) session.lastUsedAt = latest
    }
  }
}

export function monitorPeriod(key: string) {
  return key === 'all' ? 'allTime' : key
}
export function localPeriod(key: string): DashboardPeriod {
  return key === 'allTime' ? 'all' : key as DashboardPeriod
}

// 两个窗口用同一组标签和时长匹配额度项的可见性及历史记录。
export function limitWindow(provider: string, q: Quota, now = Date.now() / 1000) {
  const expired = !!q.reset && q.reset <= now
  const kind = q.minutes === 10080 || /(?:7d|weekly)$/i.test(q.title) ? 'weekly'
    : q.minutes === 300 || /(?:5h|5-hour)$/i.test(q.title) ? 'session'
    : q.minutes === 1440 ? 'daily' : provider === 'antigravity' ? 'weekly' : 'billing'
  const label = provider === 'antigravity'
    ? q.title.replace(/ · 7d$/, ' Weekly').replace(/ · 5h$/, ' 5-hour') : q.title
  return {
    kind, label, windowMinutes: q.minutes, usedPercent: expired ? null : 100 - q.remaining,
    resetsAt: !expired && q.reset ? new Date(q.reset * 1000).toISOString() : undefined,
    remainingPercent: expired ? null : q.remaining, value: expired ? '—' : undefined, showMeter: !expired,
  }
}

export function accountLimits(p: DashboardState, includeHidden = false, month?: Period) {
  const now = Date.now() / 1000
  const providers = p.accounts.filter(a => includeHidden || !p.options.hidden_cards.includes(a.key)).map(a => {
    const data = a.data
    const stale = !!(data && (a.error || data.warning || data.at + a.interval * 2 <= now))
    const windows: Record<string, unknown>[] = (data?.windows ?? []).map(q => limitWindow(a.provider, q, now))
    const credits = data?.currency === 'credits' ? data.balance : data?.metrics?.Credits
    if (credits != null) windows.push({ kind: 'credits', label: t('剩余积分'), value: credits.toLocaleString(), showMeter: false })
    const usage = p.workbuddyUsage?.[a.key]
    if (a.provider === 'workbuddy' && usage) windows.push({
      kind: 'monthly-credits', label: t('本月积分消耗') + (usage[1] ? ' · ' + t('缓存数据') : ''),
      value: usage[0]?.toLocaleString(undefined, { maximumFractionDigits: 2 }) ?? t('暂无记录'), showMeter: false,
    })
    // 本机用量没有账户标识，多连接时仅在工具统计中展示，不能重复分配到账户。
    if (a.provider === 'workbuddy' && !includeHidden && month && !a.alias) windows.push({
      kind: 'local-tokens', label: t('本机本月 Token'),
      value: month.clients.workbuddy?.toLocaleString() ?? t('暂无记录'), showMeter: false,
    })
    if (data?.balance != null && data.currency !== 'credits') windows.push({
      kind: 'balance', metric: 'credits', label: t('账户余额'), showMeter: false, remaining: data.balance, currency: data.currency,
    })
    if (data?.unlimited) windows.push({ label: t('订阅额度'), value: t('不限量'), showMeter: false })
    if (!windows.length && a.provider === 'antigravity') {
      for (const [label, v] of Object.entries(data?.metrics ?? {}))
        windows.push({ label, value: v.toLocaleString(), showMeter: false })
    }
    if (!windows.length) windows.push({ label: '', value: a.loading ? '…' : '—', showMeter: false })
    return {
      provider: a.provider, accountKey: a.key, accountName: a.alias, accountLabel: a.alias,
      updatedAt: data?.at ? new Date(data.at * 1000).toISOString() : undefined,
      balance: data?.balance == null ? undefined : { amount: data.balance, currency: data.currency },
      status: data && !a.error ? 'ok' : 'unavailable', stale,
      planLabel: [data?.plan, stale ? t('缓存数据') : ''].filter(Boolean).join(' · '), windows,
    }
  })
  return { providers }
}

// 两个窗口复用相同的日期边界、金额与 Token 聚合。只有仪表盘需要按月历史和明细。
function snapshotUsage(source: Snapshot, p: DashboardState, revision: number, surface: 'widget' | 'dashboard') {
  // 七个时间窗和滚动一年共用同一个时钟，避免跨过本地午夜后混入不同日期。
  const now = Date.now()
  const today = overviewDay(new Date(now))
  // 只有规范的本地日历日可进入原版图表。特别是超出四位年份时，日期步进会返回空串。
  const valid = new Set([...new Set(source.groups.map(g => g.day))].filter(day =>
    day && day <= today && window.TokenMonitorFixedPeriodRanges.dayKeyAddDays(day, 0) === day))
  source = { ...source, groups: source.groups.filter(g => valid.has(g.day)) }
  const detailed = surface === 'dashboard'
  const { daily, months } = usageByDay(source, detailed)
  const periods: Record<string, Period> = {}
  const nativeRangeWindows: Record<string, Range> = {}
  for (const key of [...dashboardChoices, 'year'] as const) {
    const range = dashboardRange(key, today)
    if (!range.start) range.start = daily[0]?.date ?? today
    const name = monitorPeriod(key)
    nativeRangeWindows[name] = range
    periods[name] = window.TokenMonitorFixedPeriodRanges.derivePeriod(daily, range, { sparse: true })
  }
  if (detailed) addPeriodDetails(periods, nativeRangeWindows, source, today, now)
  const device = {
    deviceId: 'local', displayName: p.device_name || 'Windows', deviceKind: p.device_kind, isLocal: true, platform: 'win32',
    updatedAt: new Date(source.last_scan * 1000).toISOString(), periods, nativeRangeWindows,
    clientStatus: Object.fromEntries(Object.keys(periods.allTime.clientModels ?? periods.allTime.clients).map(id => [id, 'active'])),
  }
  return {
    daily, months, today,
    stats: {
      // 上游以快照版本判断推送和手动刷新谁更新，两次扫描可能落在同一秒。
      snapshot: { source: 'local', id: revision },
      mode: 'local', localDeviceId: device.deviceId, devices: [device], periods, nativeRangeWindows,
      limits: accountLimits(p, surface === 'widget', periods.month),
    },
  }
}

export function widgetStats(source: Snapshot, p: DashboardState, revision: number) {
  return snapshotUsage(source, p, revision, 'widget').stats
}

export function monitorSnapshot(source: Snapshot, p: DashboardState, revision: number) {
  const { daily, today, months, stats } = snapshotUsage(source, p, revision, 'dashboard')
  const history = historyFor(daily, months, today)
  return {
    history,
    stats: {
      ...stats,
      historyPreview: { daily: history.daily.slice(-30), monthly: history.monthly.slice(-12), summary: history.summary },
      historyRevision: String(revision),
    },
  }
}
