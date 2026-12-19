<script setup lang="ts">
import { computed, ref, shallowRef, watch, onMounted, onBeforeUnmount } from 'vue'
import { invoke } from '@tauri-apps/api/core'
import { ChevronLeft, ChevronRight, X } from '@lucide/vue'
import { languageTag, t } from '../i18n'
import {
  active,
  current,
  accounts,
  creditProviders,
  status,
  icon,
  error,
  page,
  analyticalDate,
  dayKey,
  duration,
  now,
  notices,
  prefs,
  providers,
  interval,
} from '../state'
import {
  clock,
  dateLabel,
  heat,
  money,
  percent,
  quotaName,
  resetCountdown,
  tokens,
  tone,
  taskDuration,
} from '../metrics'
import type { ActivityRow, Report } from '../types'
import ActivityChart from './ActivityChart.vue'
import Checkins from './Checkins.vue'
const emit = defineEmits<{ edit: []; api: []; height: [number] }>()
type Point = {
  tokens: number
  cost: number
  read: number
  calls: number
  output: number
  duration: number
  timed_output: number
}
type History = {
  archives: number
  cleared?: [string, string][]
  expires?: number
  days: Record<string, Record<string, Point>>
  minutes: Record<string, Record<string, Point>>
  activity?: Record<string, ActivityRow[]>
  stats: Record<string, number>
  unit: string
  stale: boolean
  at: number
}
const provider = active.value!.provider
const title = providers[provider]
const subscription = ['codex', 'claude', 'cursor', 'antigravity'].includes(provider)
const credit = creditProviders.includes(provider)
const creditHistory = provider === 'workbuddy'
const creditGroups =
  provider === 'trae'
    ? ['credits']
    : provider === 'qoder'
      ? ['plan_base', 'extra']
      : ['plan_base', 'benefit']
const pay = !subscription && !credit
const codex = provider === 'codex'
const google = provider === 'antigravity'
const canDrill = codex || google || provider === 'claude'
const data = computed(() => current.value?.data)
const metrics = computed(() => data.value?.metrics || {})
const quotas = computed(
  () =>
    data.value?.windows.filter((w) => !codex || !w.title.toLowerCase().includes('codex-spark')) || [],
)
const first = computed(() => quotas.value[0])
// 有些 Antigravity 套餐只提供剩余次数，不能展示为百分比或由此推断会员等级。
const counted = computed(() => (google && !first.value ? Object.entries(metrics.value)[0] : undefined))
const plan = computed(() =>
  google
    ? data.value?.plan?.replace(/^Antigravity /, '').replace(/ Quota$/, '') ||
      (data.value ? t('已连接') : title)
    : data.value?.plan || title,
)
const extra = computed(() => quotas.value.slice(1, 3))
const stale = computed(() => !!current.value?.error)
const metricLabels: Record<string, string> = {
  bonusSpend: 'Bonus',
  autoSpend: 'Auto',
  apiSpend: '指定模型',
  autoPercentUsed: 'Auto',
  apiPercentUsed: '指定模型',
  includedSpend: '套餐用量',
  limit: '额度',
  plan_base: '套餐基础',
  plan_bonus: '赠送积分',
  benefit: '平台奖励',
  addon: '购买积分',
  plan_base_total: '套餐基础积分总量',
  benefit_total: '平台奖励积分总量',
  addon_total: '购买积分总量',
  plan_bonus_total: '赠送积分总量',
  credits: '可用积分',
  credits_total: '积分总量',
  credits_used: '已用积分',
  extra: '附加积分',
  extra_total: '附加积分总量',
}
function metricText(key: string, n: number) {
  if (n == null) return '--'
  if (key.endsWith('PercentUsed')) return percent(n)
  if (provider === 'cursor') return money(n, 'USD')
  if (key.endsWith('_tokens')) return tokens(n)
  if (key.endsWith('_cost')) return formatMoney(n)
  return n.toLocaleString(languageTag.value)
}
const statLabels: Record<string, string> = {
  lifetime_tokens: '累计 Token',
  peak_daily_tokens: '峰值 Token',
  current_streak_days: '连续天数',
  longest_streak_days: '历史最高连续天数',
  longest_running_turn_sec: '最长任务',
}
// 账单和分时记录由 IPC 整批替换，逐条代理会让分时聚合跟踪每个请求字段。
const report = shallowRef<History>()
const detailTitle = computed(() =>
  t(google ? '全部额度' : subscription ? '额度明细' : credit ? '积分明细' : '账单明细'),
)
// 账号统计按含义排列，避免服务端字段顺序影响阅读；保留有效的零值。
const detailStats = computed(() =>
  Object.keys(statLabels).flatMap((key) => {
    const n = report.value?.stats[key]
    return n == null ? [] : [[key, n] as const]
  }),
)
const requests = shallowRef<ActivityRow[]>([])
const readingMinutes = ref(false)
const minutesFailed = ref(false)
const loading = ref(false)
const warning = ref('')
const balanceOnly = ref(provider === 'openai')
const archive = ref(false)
const slot = ref(0)
const day = ref('')
const selectedDay = computed(() => day.value || dayKey())
const firstDay = computed(() => {
  // 日历只展示一年，分时选择器仍需能回看更早的已保存记录。
  const dates = Object.keys(report.value?.days || {})
  return dates.reduce((first, date) => (date < first ? date : first), dayKey(-364))
})
const monthLabel = computed(() =>
  new Date(now.value).toLocaleDateString(
    prefs.value.language === 'system' ? navigator.language : prefs.value.language,
    { year: 'numeric', month: 'short' },
  ),
)
const creditPeriod = ref('month')
const creditModels = ref('month')
const mode = ref('calendar')
const showActivity = computed(() => mode.value !== 'calendar')
const dashboard = ref<HTMLElement>()
// 顶部额度行、订阅信息和空状态会在请求返回后变化，观察内容本身，避免把窗口高度再算回内容里。
const fit = new ResizeObserver(([entry]) => emit('height', Math.ceil(entry.contentRect.height)))
onMounted(() => {
  if (dashboard.value) fit.observe(dashboard.value)
})
onBeforeUnmount(() => fit.disconnect())
const detail = ref<HTMLDialogElement>()
const detailType = ref('account')
const currency = computed(() => data.value?.currency || report.value?.unit || 'CNY')
const formatMoney = (value?: number | null) => money(value, currency.value)
let seq = 0
let minuteSeq = 0
const source = active.value!
const managed = !!source.fields.CC_SWITCH_ACCOUNT_ID
async function reload(force = false) {
  if (managed || provider === 'openai' || (credit && !creditHistory)) return
  if (force && codex && showActivity.value) void loadMinutes()
  const revision = ++seq
  loading.value = true
  warning.value = ''
  try {
    const result = await invoke<History>('billing_history', {
      id: source.id,
      archive: archive.value,
      slot: slot.value,
      force,
    })
    if (revision === seq) {
      report.value = result
      balanceOnly.value = false
    }
  } catch (e) {
    if (revision === seq && e === 'BALANCE_ONLY') balanceOnly.value = true
    if (revision === seq)
      warning.value =
        e === 'BALANCE_ONLY'
          ? t('当前连接仅提供余额')
          : e === 'NO_DATA'
            ? t('暂无历史记录')
            : e === 'SYNC_INCOMPLETE'
              ? t('使用明细尚未完整加载')
              : error(String(e))
  } finally {
    if (revision === seq) loading.value = false
  }
}
defineExpose({ reload })
onMounted(() => reload())
onBeforeUnmount(() => {
  seq++
  minuteSeq++
})
watch(
  () => data.value?.at,
  () => {
    if (codex && showActivity.value) void loadMinutes()
    if (!archive.value && !loading.value) void reload()
  },
)
watch([archive, slot], () => {
  report.value = undefined
  void reload()
})
const daily = computed(() => {
  const values: Record<string, { tokens: number; cost: number; calls: number }> = {}
  for (const [key, models] of Object.entries(report.value?.days || {})) {
    const total = { tokens: 0, cost: 0, calls: 0 }
    for (const p of Object.values(models)) {
      total.tokens += p.tokens
      total.cost += p.cost
      total.calls += p.calls
    }
    values[key] = total
  }
  return values
})
const today = computed(() => daily.value[dayKey()])
const week = computed(() =>
  Array.from({ length: 7 }, (_, i) => {
    const label = dayKey(i - 6)
    const row = daily.value[label]
    return { label, value: row?.[subscription ? 'tokens' : 'cost'] || 0, tokens: row?.tokens || 0 }
  }),
)
const hasHistory = computed(() => !!Object.keys(daily.value).length)
const weekValue = computed(() => week.value.reduce((s, p) => s + p.value, 0))
const weekTokens = computed(() => week.value.reduce((s, p) => s + p.tokens, 0))
const weekMax = computed(() => Math.max(0.00001, ...week.value.map((p) => p.value)))
const modelView = ref(false)
const weekModels = computed(() => {
  const totals = new Map<string, number>()
  for (const { label } of week.value) {
    for (const [model, point] of Object.entries(report.value?.days[label] || {})) {
      totals.set(model, (totals.get(model) || 0) + point.tokens)
    }
  }
  const colors = ['var(--accent)', '#00b488', '#ec8c43', '#ad7beb', '#e26b87', '#45b3da']
  return [...totals]
    .sort(([, a], [, b]) => b - a)
    .map(([model, total], i) => ({ model, total, color: colors[i % colors.length] }))
})
const modelMax = computed(() =>
  Math.max(
    1,
    ...week.value.flatMap(({ label }) =>
      Object.values(report.value?.days[label] || {}).map((p) => p.tokens),
    ),
  ),
)
function modelHint(label: string, model: string) {
  const p = report.value?.days[label]?.[model]
  return [
    label,
    model,
    tokens(p?.tokens || 0) + ' Token',
    ...(p
      ? [formatMoney(p.cost), t('命中缓存') + ' ' + tokens(p.read), t('输出') + ' ' + tokens(p.output)]
      : []),
  ].join('\n')
}
const trendValue = (n: number) => (!hasHistory.value ? '--' : subscription ? tokens(n) : formatMoney(n))
const monthly = computed(() =>
  Object.entries(daily.value).filter(([date]) => date.startsWith(dayKey().slice(0, 7))),
)
const monthlyTotal = computed(() => monthly.value.reduce((s, [, p]) => s + p.tokens, 0))
const monthlyCost = computed(() => monthly.value.reduce((s, [, p]) => s + p.cost, 0))
const monthCalls = computed(() => monthly.value.reduce((s, [, p]) => s + p.calls, 0))
const dayAmount = computed(() => metrics.value.today_cost ?? today.value?.cost)
const dayTokens = computed(() => metrics.value.today_tokens ?? today.value?.tokens)
const stats = computed(() => {
  const values = report.value?.stats || {}
  if (credit)
    return !hasHistory.value
      ? []
      : [
          ['本月消耗', hasHistory.value ? formatMoney(monthlyCost.value) : '--'],
          ['今日消耗', formatMoney(today.value?.cost)],
          ['本月调用', hasHistory.value ? String(monthCalls.value) : '--'],
        ]
  if (pay)
    return [
      ['历史总金额', formatMoney(metrics.value.total_cost)],
      [
        '本月 Token',
        tokens(metrics.value.month_tokens ?? (hasHistory.value ? monthlyTotal.value : undefined)),
      ],
      ['近 7 天 Token', tokens(hasHistory.value ? weekTokens.value : undefined)],
    ]
  if (google) {
    if (hasHistory.value)
      return [
        ['今日 Token', tokens(dayTokens.value)],
        ['近 7 天 Token', tokens(weekTokens.value)],
        ['累计 Token', tokens(Object.values(daily.value).reduce((sum, p) => sum + p.tokens, 0))],
      ]
    const limits = quotas.value
    return [
      ['额度项', String(limits.length)],
      ['已用尽', String(limits.filter((w) => w.remaining === 0).length)],
      ['最低剩余', limits.length ? percent(Math.min(...limits.map((w) => w.remaining))) : '--'],
    ]
  }
  if (provider === 'cursor')
    return ['bonusSpend', 'autoSpend', 'apiSpend'].map((key, i) => [
      ['Bonus', 'Auto', '指定模型'][i],
      metrics.value[key] != null
        ? money(metrics.value[key], 'USD')
        : percent(metrics.value[i === 1 ? 'autoPercentUsed' : i === 2 ? 'apiPercentUsed' : '']),
    ])
  if (!Object.keys(values).length) return []
  const sec = values.longest_running_turn_sec
  return [
    ['累计 Token', tokens(values.lifetime_tokens, 1)],
    ['峰值 Token', tokens(values.peak_daily_tokens, 1)],
    values.current_streak_days != null
      ? ['当前连续', values.current_streak_days + ' ' + t('天')]
      : ['最长任务', taskDuration(sec)],
  ]
})
// Pro Lite 有连写、空格和连字符三种形式。余额始终来自单独的组织连接。
const showApi = computed(() => codex && /^pro(?:[ _-]?lite)?$/i.test(data.value?.plan?.trim() || ''))
const apiAccount = computed(() => accounts.value.find((a) => a.provider === 'openai' && !a.profile))
const apiStatus = computed(() => status(apiAccount.value))
const expiry = computed(() =>
  subscription && report.value?.expires ? clock(report.value.expires, 'date').replace('/', '-') : '',
)
const art = computed(() =>
  [title, subscription ? data.value?.plan : ''].filter(Boolean).join(' · ').toUpperCase(),
)
// 社区重置公告只在细环和通知里展示，不能代替个人额度预估。
const forecastText = computed(() => {
  const reading = current.value
  if (!prefs.value.forecast || stale.value || !reading) return ''
  if (!codex)
    return reading.forecast ? t('预计') + ' ' + duration(reading.forecast) + ' ' + t('后耗尽额度') : ''
  const window = quotas.value.find(
    (w) =>
      (reading.forecast_window ? w.title === reading.forecast_window : ['5h', '7d'].includes(w.title)) &&
      w.remaining > 0 &&
      w.reset &&
      w.reset * 1000 > now.value,
  )
  if (!window) return ''
  const amount = reading.remaining_tokens
  if (amount)
    return t('{window} · 约剩 {tokens} Token')
      .replace('{window}', quotaName(window.title))
      .replace('{tokens}', amount < 10000 ? String(amount) : tokens(amount, 1))
  switch (reading.forecast_note) {
    case 'sampling':
      return t('额度预估 · 正在积累样本')
    case 'low_spend':
      return t('额度预估 · 降幅不足 2 个百分点')
    case 'local_usage':
      return t('额度预估 · 缺少同期本机用量')
    case 'unavailable':
      return t('暂时无法预估额度')
    default:
      return ''
  }
})
const forecastTip = computed(() => {
  if (!codex) return forecastText.value
  return current.value?.remaining_tokens
    ? t('按近期本机 Token 用量和同期额度变化估算。模型、缓存命中率和多账号使用都会影响结果。')
    : t('Codex 按近 1 小时本机用量估算剩余 Token，需至少 10 分钟连续样本，额度下降至少 2 个百分点。')
})
function resetText(at?: number) {
  if (!at) return t('重置时间未知')
  const remaining = at - now.value / 1000
  if (remaining <= 0) return t('未更新')
  return resetCountdown(remaining)
}
const calendar = ref<HTMLElement>()
const dayTip = ref<{ label: string; x: number; y: number }>()
function inspectDay(e: MouseEvent, label: string) {
  const r = (e.currentTarget as HTMLElement).getBoundingClientRect()
  dayTip.value = {
    label,
    x: Math.min(innerWidth - 218, Math.max(6, r.left - 95)),
    y: innerHeight - r.top + 6,
  }
}
const columns = 53
// 按周一排列完整的 365 天，跨年的首尾补齐整周，但补位格不能参与统计和跳转。
const days = computed(() => {
  const weekday = (new Date(now.value).getDay() + 6) % 7
  return Array.from({ length: columns * 7 }, (_, i) => {
    const offset = i - 364 - weekday
    const label = dayKey(offset)
    const filler = offset > 0 || offset < -364
    return { label, future: filler, amount: filler ? 0 : daily.value[label]?.tokens || 0 }
  })
})
watch(
  calendar,
  (el) => {
    if (el) el.scrollLeft = el.scrollWidth
  },
  { flush: 'post' },
)
const scale = computed(() => {
  const start = dayKey(-364),
    end = dayKey()
  const positive = Object.entries(daily.value)
    .filter(([key]) => key >= start && key <= end)
    .map(([, r]) => r.tokens)
    .filter((n) => n > 0)
    .sort((a, b) => a - b)
  return positive.length
    ? Math.min(positive[positive.length - 1], positive[Math.floor((positive.length - 1) * 0.75)] * 2)
    : 0
})
const monthLabels = computed(() => {
  const seen = new Set<string>()
  return days.value.flatMap((p, i) => {
    const month = p.label.slice(0, 7)
    if (seen.has(month) || p.future) return []
    seen.add(month)
    const column = Math.floor(i / 7)
    if (i < 7 && days.value[15]?.label.slice(0, 7) !== month) return []
    return [
      {
        column,
        label: new Date(p.label + 'T12:00:00').toLocaleDateString(languageTag.value, {
          month: 'short',
        }),
      },
    ]
  })
})
const summary = computed(() => {
  if (provider === 'openai' || warning.value === t('当前连接仅提供余额'))
    return t('平台未提供 Token 明细')
  if (loading.value && !report.value) return t('正在加载用量…')
  const all = days.value.reduce((s, d) => s + d.amount, 0)
  if (report.value?.stale) return t('使用明细尚未完整加载')
  return days.value.some((d) => !d.future && !!daily.value[d.label])
    ? t('12 个月') + ' ' + tokens(all, codex ? 1 : 2)
    : t('暂无 Token 活动')
})
function selectDate(label: string) {
  if (canDrill) {
    analyticalDate.value = { day: label, provider }
    page.value = 'analytics'
  } else {
    day.value = label
    showDetails('day')
  }
}
function showDetails(kind: string) {
  detailType.value = kind
  detail.value?.showModal()
}
const ranks = computed(() => {
  const entries: Record<string, number> = {}
  for (const [key, models] of Object.entries(report.value?.days || {})) {
    if (
      detailType.value === 'day'
        ? key !== selectedDay.value
        : creditModels.value === 'today'
          ? key !== dayKey()
          : !key.startsWith(dayKey().slice(0, 7))
    )
      continue
    for (const [name, point] of Object.entries(models))
      entries[name] = (entries[name] || 0) + point[subscription ? 'tokens' : 'cost']
  }
  return Object.entries(entries).sort(([, a], [, b]) => b - a)
})
const creditBars = computed(() =>
  creditPeriod.value === 'month'
    ? monthly.value.map(([label, r]) => ({ label, value: r.cost }))
    : week.value,
)
const creditMax = computed(() => Math.max(0, ...creditBars.value.map((r) => r.value)))
const creditTotal = computed(() => (creditPeriod.value === 'month' ? monthlyCost.value : weekValue.value))
// 月账单只返回有请求的日期，日均按本月已过的自然日（含今天）计算。
const creditAverage = computed(() =>
  creditTotal.value / (creditPeriod.value === 'month' ? Number(dayKey().slice(-2)) : 7),
)
const rankedTotal = computed(() => ranks.value.reduce((sum, [, amount]) => sum + amount, 0))
const showModes = computed(
  () =>
    (codex && !managed) || (pay && provider !== 'openai' && warning.value !== t('当前连接仅提供余额')),
)
const speedEnabled = codex || provider === 'nayuto'
// 分时和速度共用同一批请求。切换视图或调整间隔只重新分组，按日期或刷新才重读日志。
async function loadMinutes() {
  const key = ++minuteSeq
  if (!showActivity.value || !codex) return
  const date = selectedDay.value
  readingMinutes.value = true
  minutesFailed.value = false
  try {
    await invoke('scan_usage', { roots: { codex: prefs.value.roots.codex } })
    if (key !== minuteSeq) return
    const result = await invoke<Report>('local_report', {
      filter: { provider, start: date, end: date, interval: interval.value, activity: true },
    })
    if (key === minuteSeq) requests.value = result.activity || []
  } catch {
    if (key === minuteSeq) minutesFailed.value = true
  } finally {
    if (key === minuteSeq) readingMinutes.value = false
  }
}
watch([showActivity, selectedDay], () => {
  requests.value = []
  void loadMinutes()
})
const activityRows = computed<ActivityRow[]>(() => {
  const key = selectedDay.value
  // Codex 分时从原始日志读取，面板仍须遵循当前账户已清除的日期。
  if (report.value?.cleared?.some(([start, end]) => start <= key && key <= end)) return []
  if (codex) return requests.value
  const rows = report.value?.activity?.[key]
  if (rows) return rows
  // 早期缓存只有每分钟汇总；可还原三类 Token，不能用汇总值冒充单次速度。
  return Object.entries(report.value?.minutes?.[key] || {}).map(([minute, p]) => ({
    minute: Number(minute),
    at: 0,
    model: '',
    output: p.output,
    read: p.read,
    miss: Math.max(0, p.tokens - p.read - p.output),
    cost: p.cost,
  }))
})
function shiftDay(n: number) {
  const d = new Date(selectedDay.value + 'T12:00:00')
  d.setDate(d.getDate() + n)
  day.value = [
    d.getFullYear(),
    String(d.getMonth() + 1).padStart(2, '0'),
    String(d.getDate()).padStart(2, '0'),
  ].join('-')
}
// 隐藏滚动条后，鼠标可直接拖动日历。超过阈值才捕获，避免松手时打开日期。
function panYear(e: PointerEvent) {
  const el = e.currentTarget as HTMLElement
  const start = el.scrollLeft
  el.onpointermove = (move) => {
    if (!(move.buttons & 1) || move.pointerId !== e.pointerId) return
    const delta = move.clientX - e.clientX
    if (!el.hasPointerCapture(e.pointerId) && Math.abs(delta) < 5) return
    el.setPointerCapture(e.pointerId)
    dayTip.value = undefined
    el.scrollLeft = start - delta
  }
  el.onpointerup = el.onpointercancel = () => {
    el.onpointermove = null
  }
}
function calendarTitle(label: string) {
  const point = daily.value[label]
  return (
    label +
    ' · ' +
    (point ? point.tokens.toLocaleString(languageTag.value) + ' Token' : t('暂无 Token 活动'))
  )
}
</script>
<template>
  <div ref="dashboard" class="dashboard" :class="{ credits: credit }">
    <section
      class="top-cards"
      :class="{
        'with-stats': stats.length && extra.length,
        single: !stats.length || !extra.length,
        pay,
        dense: extra.length > 1,
      }"
    >
      <div class="card main-card">
        <template v-if="balanceOnly">
          <div class="main-line">{{ t(provider === 'openai' ? 'API 余额' : '可用余额') }}</div>
          <div class="hero row">
            <strong class="balance-value">{{ formatMoney(data?.balance) }}</strong>
          </div>
        </template>
        <template v-else-if="subscription">
          <div class="between main-line">
            <span class="clip" :title="first?.title">{{
              first ? quotaName(first.title) : counted ? quotaName(counted[0]) : t('订阅额度')
            }}</span>
            <span v-if="first" :title="clock(first.reset, 'full', codex)">{{
              resetText(first.reset)
            }}</span>
          </div>
          <div class="hero row" :class="first ? tone(first, stale) : ''">
            <strong>{{
              first
                ? percent(first.remaining)
                : data?.unlimited
                  ? t('不限量')
                  : counted
                    ? counted[1].toLocaleString()
                    : '--'
            }}</strong>
            <span v-if="first || counted">{{ t('剩余') }}</span
            ><span class="push" v-if="first">{{ t('已用') }} {{ percent(100 - first.remaining) }}</span>
          </div>
          <div v-if="first" class="progress" :class="tone(first, stale)">
            <i :style="{ width: first.remaining + '%' }"></i>
          </div>
          <div
            v-for="w in extra"
            :key="w.title"
            class="secondary"
            :class="tone(w, stale)"
            :title="w.title + ' · ' + clock(w.reset, 'full', codex)"
          >
            <div class="row">
              <span class="clip">{{ quotaName(w.title) }}</span>
              <div class="progress"><i :style="{ width: w.remaining + '%' }"></i></div>
              <b>{{ percent(w.remaining) }}</b>
              <span v-if="w.reset">{{ clock(w.reset, 'date', codex) }} {{ t('重置') }}</span>
            </div>
          </div>
          <div
            class="hint clip"
            v-if="forecastText"
            :class="{ muted: current?.forecast_note }"
            :title="forecastTip"
          >
            {{ forecastText }}
          </div>
        </template>
        <template v-else-if="credit">
          <div class="main-line">{{ t('剩余积分') }}</div>
          <div class="hero row">
            <strong class="clip" :title="formatMoney(data?.balance)">{{
              formatMoney(data?.balance)
            }}</strong>
            <span v-if="metrics.addon" class="push clip">
              {{ t('购买积分') }} {{ formatMoney(metrics.addon) }}
            </span>
          </div>
          <div class="credit-groups">
            <template v-for="key in creditGroups" :key="key">
              <div v-if="metrics[key] != null && metrics[key + '_total'] !== 0" class="secondary row">
                <span>{{ t(metricLabels[key]) }}</span>
                <div class="progress" v-if="metrics[key + '_total'] > 0">
                  <i
                    :style="{ width: Math.min(100, (100 * metrics[key]) / metrics[key + '_total']) + '%' }"
                  />
                </div>
                <b
                  >{{ formatMoney(metrics[key])
                  }}<template v-if="metrics[key + '_total'] != null">
                    / {{ formatMoney(metrics[key + '_total']) }}</template
                  ></b
                >
              </div>
            </template>
          </div>
        </template>
        <template v-else>
          <div class="main-line between">
            {{ t('今日使用金额') }}
            <span v-if="provider === 'deepseek' && notices.peak != null" class="badge">{{
              t(notices.peak ? '高峰时段' : '谷时优惠中')
            }}</span>
          </div>
          <div class="hero row">
            <strong>{{ formatMoney(dayAmount) }}</strong
            ><span v-if="dayTokens != null" class="push"
              >{{ t('今日') }} {{ tokens(dayTokens) }} Token</span
            >
          </div>
        </template>
        <div v-if="!balanceOnly && stats.some(([, value]) => value !== '--')" class="statistics">
          <div v-for="[label, value] in stats" :key="label" class="clip">
            <small :title="t(label)">{{ t(label === '近 7 天 Token' ? '7日 Token' : label) }}</small
            ><b class="clip" :title="value">{{ value }}</b>
          </div>
        </div>
      </div>
      <div class="card account-card" :class="{ compact: showApi || google, google }">
        <div class="main-line between">
          <span class="clip">{{
            t(stale ? '上次记录' : subscription || credit || balanceOnly ? '账户' : '账户余额')
          }}</span>
          <button class="link quota-detail" :aria-label="detailTitle" @click="showDetails('account')">
            {{ detailTitle }}
          </button>
        </div>
        <strong class="account-value clip" :class="{ wrapped: google }" :title="data?.plan || title">{{
          subscription
            ? plan
            : credit || balanceOnly
              ? active?.name || title
              : formatMoney(data?.balance)
        }}</strong>
        <div class="clip" v-if="subscription">
          {{
            active?.name || (google && data?.quota_source ? data.quota_source : title + ' ' + t('订阅'))
          }}
        </div>
        <div class="clip" v-if="pay && metrics.balance_tokens > 0">
          {{ t('约') }} {{ tokens(metrics.balance_tokens) }} Token
        </div>
        <div v-if="credit && hasHistory" class="between">
          <span>{{ t('本月活跃') }}</span
          ><b>{{ monthly.length ? monthly.length + ' ' + t('天') : '--' }}</b>
        </div>
        <button
          v-if="current?.error && current.error !== 'NETWORK_TIMEOUT'"
          class="action"
          @click="$emit('edit')"
        >
          {{ t('重新连接') }}
        </button>
        <button
          v-else-if="!balanceOnly && (!credit || hasHistory)"
          class="bank"
          @click="showDetails('account')"
          :title="art"
        >
          <span class="clip">{{ art }}</span
          ><i></i>
        </button>
        <div v-if="subscription && !expiry && first?.reset" class="between next-reset">
          <span class="clip">{{ t('下次重置') }}</span
          ><b>{{ clock(first.reset, 'full', codex) }}</b>
        </div>
        <div v-if="expiry" class="between">
          {{ t('套餐到期') }} <b>{{ expiry }}</b>
        </div>
        <div v-if="showApi && (apiAccount ? apiAccount.pinned : metrics.Credits == null)" class="between api-row">
          {{ t(apiStatus?.error && apiStatus.data ? 'API · 未更新' : 'API 余额') }}
          <button
            v-if="!apiAccount || apiStatus?.error === 'AUTH_EXPIRED'"
            class="link"
            @click="$emit('api')"
          >
            {{ t(apiAccount ? '复查' : '设置') }}
          </button>
          <b
            v-else
            :class="{ muted: apiStatus?.error }"
            :title="t('已连接组织的总可用余额，可能包含赠金和充值。')"
            >{{ money(apiStatus?.data?.balance, 'USD') }}</b
          >
        </div>
        <div v-if="pay && !balanceOnly" class="between">
          {{ t('本月累计') }}
          <b>{{ formatMoney(metrics.month_cost ?? (hasHistory ? monthlyCost : undefined)) }}</b>
        </div>
        <div v-else-if="credit && hasHistory" class="between next-reset">
          {{ t('使用模型数') }}<b>{{ ranks.length || '--' }}</b>
        </div>
        <div v-else-if="codex && (metrics.Credits != null || data?.unlimited)" class="between">
          Credits<b>{{ data?.unlimited ? t('不限量') : metrics.Credits }}</b>
        </div>
        <small v-if="creditHistory && !hasHistory" class="credit-status">{{ t('使用明细暂不可用') }}</small>
        <button
          v-if="credit && !creditHistory && !current?.error"
          class="link push"
          @click="$emit('edit')"
        >
          {{ t('编辑连接') }}
        </button>
      </div>
    </section>
    <Checkins v-if="credit" />
    <section v-if="balanceOnly" class="card balance-note between">
      <small>{{ t('当前连接仅提供余额') }}</small>
      <button class="link" @click="$emit('edit')">{{ t('编辑连接') }}</button>
    </section>
    <template v-else-if="!credit">
      <Teleport to="body">
        <section
          v-if="dayTip && mode === 'calendar'"
          class="day-tip"
          role="tooltip"
          :style="{ left: dayTip.x + 'px', bottom: dayTip.y + 'px' }"
        >
          <b>{{ dayTip.label }}</b>
          <template v-if="daily[dayTip.label]">
            <span>{{ tokens(daily[dayTip.label].tokens) }} Token</span>
            <span v-if="pay">{{ t('金额') }} {{ formatMoney(daily[dayTip.label].cost) }}</span>
            <span v-if="daily[dayTip.label].calls"
              >{{ t('请求数') }} {{ daily[dayTip.label].calls }}</span
            >
            <small v-if="canDrill">{{ t('点击查看当天的本机统计') }}</small>
          </template>
          <span v-else>{{ t('暂无 Token 活动') }}</span>
        </section>
      </Teleport>
      <section class="card trend" :title="warning || undefined">
        <div class="between">
          <h3>{{ t(subscription || modelView ? '近 7 天 Token 使用量' : '近 7 天使用金额') }}</h3>
          <div class="segments" v-if="pay && provider !== 'openai' && hasHistory">
            <button :class="{ selected: !modelView }" @click="modelView = false">{{ t('金额') }}</button>
            <button :class="{ selected: modelView }" @click="modelView = true">{{ t('模型') }}</button>
          </div>
        </div>
        <div v-if="modelView && weekModels.length" class="model-spend">
          <div class="model-legend row">
            <span v-for="m in weekModels" :key="m.model" :title="tokens(m.total) + ' Token'"
              ><i :style="{ background: m.color }" />{{ m.model }}</span
            >
          </div>
          <div class="model-days">
            <button v-for="d in week" :key="d.label" @click="selectDate(d.label)">
              <span class="model-bars">
                <i
                  v-for="m in weekModels"
                  :key="m.model"
                  :title="modelHint(d.label, m.model)"
                  :style="{
                    height:
                      Math.max(1, ((report?.days[d.label]?.[m.model]?.tokens || 0) * 100) / modelMax) +
                      '%',
                    background: m.color,
                  }"
                />
              </span>
              <small>{{ dateLabel(d.label) }}</small>
            </button>
          </div>
        </div>
        <div v-else class="trend-body">
          <div class="trend-values">
            <strong class="clip">{{ trendValue(weekValue) }}</strong>
            <span>{{ t('日均') }} {{ trendValue(weekValue / 7) }}</span>
            <span>{{
              subscription
                ? t('今日') + ' ' + trendValue(week.at(-1)!.value)
                : tokens(hasHistory ? weekTokens : undefined) + ' Token'
            }}</span>
          </div>
          <div class="weekly">
            <button
              v-for="(d, i) in week"
              :key="d.label"
              :title="d.label + ' · ' + trendValue(d.value)"
              @click="selectDate(d.label)"
            >
              <i
                :style="{
                  height: (d.value ? Math.max(3, (56 * d.value) / weekMax) : 2) + 'px',
                  background: i === 6 ? 'var(--accent)' : 'var(--bar)',
                }"
              ></i>
              <small>{{ dateLabel(d.label) }}</small>
            </button>
          </div>
        </div>
      </section>
      <section class="card activity" :class="{ minute: mode !== 'calendar' }">
        <div class="row activity-heading">
          <h3>{{ t('Token 活动') }}</h3>
          <div class="segments" v-if="showModes">
            <button :class="{ selected: mode === 'calendar' }" @click="mode = 'calendar'">
              {{ t('年度') }}
            </button>
            <button :class="{ selected: mode === 'minute' }" @click="mode = 'minute'">
              {{ t('今日分时') }}
            </button>
            <button v-if="speedEnabled" :class="{ selected: mode === 'speed' }" @click="mode = 'speed'">
              {{ t('速度') }}
            </button>
          </div>
          <span class="push clip" v-if="mode === 'calendar'" :title="summary">{{ summary }}</span>
          <div class="segments push day-picker" v-else>
            <button
              :title="t('前一天')"
              :disabled="selectedDay <= firstDay"
              @click="shiftDay(-1)"
            >
              <ChevronLeft />
            </button>
            <button class="pick-day">
              {{ selectedDay.slice(5)
              }}<input
                type="date"
                v-model="day"
                :min="firstDay"
                :max="dayKey()"
                :aria-label="t('日期')"
              />
            </button>
            <button :title="t('后一天')" :disabled="selectedDay >= dayKey()" @click="shiftDay(1)">
              <ChevronRight />
            </button>
          </div>
        </div>
        <div
          v-if="mode === 'calendar'"
          class="year-scroll"
          ref="calendar"
          tabindex="0"
          @pointerdown.left="panYear"
          @pointerleave="dayTip = undefined"
          @scroll="dayTip = undefined"
          @wheel.prevent="calendar?.scrollBy({ left: $event.deltaX || $event.deltaY })"
        >
          <div class="heatmap" :style="{ '--columns': columns }">
            <div class="months">
              <span
                v-for="m in monthLabels"
                :key="m.label"
                :style="{ left: 'min(calc(100% - 28px),' + (m.column / columns) * 100 + '%)' }"
                >{{ m.label }}</span
              >
            </div>
            <button
              v-for="cell in days"
              :key="cell.label"
              :disabled="cell.future || !daily[cell.label]"
              :aria-label="cell.future ? '' : calendarTitle(cell.label)"
              @pointerenter="cell.future ? (dayTip = undefined) : inspectDay($event, cell.label)"
              @pointerleave="dayTip = undefined"
              :style="{
                backgroundColor: heat(cell.amount, scale),
              }"
              :class="{ today: cell.label === dayKey() }"
              @click="selectDate(cell.label)"
            ></button>
          </div>
        </div>
        <ActivityChart
          v-else
          :key="selectedDay"
          :rows="activityRows"
          :speed="mode === 'speed'"
          :local="codex"
          :estimated="['mimo', 'deepseek'].includes(provider)"
          :currency="currency"
          :loading="codex ? readingMinutes : loading"
          :failed="codex ? minutesFailed : !!warning"
        />
      </section>
    </template>
    <template v-else-if="creditHistory">
      <section class="card trend credit-trend" :class="{ vacant: !hasHistory || !creditBars.length }">
        <div class="between">
          <div class="row">
            <h3>{{ t('积分消耗') }}</h3>
            <small v-if="creditPeriod === 'month'" class="clip">{{ monthLabel }}</small>
          </div>
          <div class="segments">
            <button
              v-for="(text, key) in { month: '本月', week: '近 7 天' }"
              :key="key"
              :class="{ selected: creditPeriod === key }"
              @click="creditPeriod = key"
            >
              {{ t(text) }}
            </button>
          </div>
        </div>
        <div v-if="creditBars.length && hasHistory" class="trend-body">
          <div class="trend-values">
            <strong class="clip" :title="formatMoney(creditTotal)">{{ formatMoney(creditTotal) }}</strong>
            <span>{{ t('日均') }} {{ formatMoney(creditAverage) }}</span>
            <span>{{ t('单日峰值') }} {{ formatMoney(creditMax) }}</span>
          </div>
          <div class="weekly">
            <button
              v-for="(item, i) in creditBars"
              :key="item.label"
              :title="item.label + ' · ' + formatMoney(item.value)"
              @click="selectDate(item.label)"
            >
              <i
                :style="{
                  height: (item.value ? Math.max(3, (56 * item.value) / creditMax) : 2) + 'px',
                  background: item.label === dayKey() ? 'var(--accent)' : 'var(--bar)',
                }"
              ></i>
              <small>{{
                creditPeriod === 'week'
                  ? dateLabel(item.label)
                  : creditBars.length <= 15 || i % 3 === 0
                    ? item.label.slice(-2)
                    : ' '
              }}</small>
            </button>
          </div>
        </div>
        <div v-else class="no-rows">{{ t('本月暂无积分统计') }}</div>
      </section>
      <section v-if="hasHistory" class="card credit-rank" :class="{ vacant: !ranks.length }">
        <div class="between">
          <h3>{{ t('模型积分消耗') }}</h3>
          <div class="segments">
            <button
              v-for="(text, key) in { month: '本月', today: '今日' }"
              :key="key"
              :class="{ selected: creditModels === key }"
              @click="creditModels = key"
            >
              {{ t(text) }}
            </button>
          </div>
        </div>
        <div class="ranking" v-if="ranks.length">
          <div class="row" v-for="[label, n] in ranks" :key="label">
            <span class="clip" :title="label">{{ label }}</span>
            <div class="progress">
              <i :style="{ width: (rankedTotal ? (100 * n) / rankedTotal : 0) + '%' }" />
            </div>
            <b>{{ formatMoney(n) }}</b>
          </div>
        </div>
        <div class="no-rows" v-else>{{ t('使用明细暂不可用') }}</div>
      </section>
    </template>
  </div>
  <dialog
    ref="detail"
    class="details"
    aria-labelledby="detail-heading"
    @click.self="detail?.close()"
    @close="detailType = 'account'"
  >
    <header class="between detail-head">
      <div class="row">
        <img class="logo" :class="provider" :src="icon(provider)" alt="" />
        <h2 id="detail-heading" class="clip">{{ active?.name || title }}</h2>
        <small class="clip">{{ detailType === 'day' ? selectedDay : detailTitle }}</small>
      </div>
      <button class="round" :aria-label="t('关闭')" :title="t('关闭')" @click="detail?.close()">
        <X />
      </button>
    </header>
    <div class="detail-content">
      <template v-if="detailType === 'account'">
        <div v-if="quotas.length" class="limits">
          <div
            v-for="(w, i) in quotas"
            :key="w.title"
            class="limit"
            :class="[tone(w, stale), { primaryLimit: !i }]"
          >
            <div class="between">
              <span>{{ quotaName(w.title) }}</span>
              <div class="remaining">
                <strong>{{ percent(w.remaining) }}</strong> {{ t('剩余') }}
              </div>
            </div>
            <div class="progress"><i :style="{ width: w.remaining + '%' }"></i></div>
            <div class="between reset">
              <span>{{ resetText(w.reset) }}</span
              ><span v-if="w.reset">{{ clock(w.reset, 'full', codex) }}</span>
            </div>
          </div>
        </div>
        <div class="limit primaryLimit" v-else>
          <div class="between">
            <span>{{ t(credit ? '剩余积分' : pay ? '账户余额' : '订阅额度') }}</span>
            <strong>{{
              counted
                ? counted[1].toLocaleString(languageTag)
                : data?.unlimited
                  ? t('不限量')
                  : formatMoney(data?.balance)
            }}</strong>
          </div>
        </div>
        <div
          v-if="codex && forecastText"
          class="hint"
          :class="{ muted: current?.forecast_note }"
          :title="forecastTip"
        >
          {{ forecastText }}
        </div>
        <template v-if="detailStats.length">
          <h3>{{ t('使用统计') }}</h3>
          <dl>
            <div v-for="[key, n] in detailStats" :key="key">
              <dt>{{ t(statLabels[key]) }}</dt>
              <dd>
                {{
                  key === 'longest_running_turn_sec'
                    ? taskDuration(n)
                    : key.endsWith('_tokens')
                      ? tokens(n, 1)
                      : n + ' ' + t('天')
                }}
              </dd>
            </div>
          </dl>
        </template>
        <template v-if="Object.keys(metrics).length">
          <h3>{{ t('账户信息') }}</h3>
          <div class="detail-rows">
            <div v-for="(n, key) in metrics" :key="key" class="between">
              <span>{{ t(metricLabels[key] || key) }}</span>
              <b>{{ metricText(key, n) }}</b>
            </div>
          </div>
        </template>
        <div v-if="pay && provider !== 'openai' && !source.profile">
          <button class="link" @click="archive = !archive">
            {{ t(archive ? '返回平台账单' : '旧版历史') }}
          </button>
          <select v-if="archive && report && report.archives > 1" v-model="slot">
            <option v-for="n in report.archives" :key="n" :value="n - 1">
              {{ t('历史账户') }} {{ n }}
            </option>
          </select>
          <p v-if="archive">{{ t('旧版记录单独展示，不计入当前账户') }}</p>
        </div>
      </template>
      <template v-else>
        <div class="detail-rows" v-if="ranks.length">
          <div v-for="[label, n] in ranks" :key="label" class="between">
            <span>{{ label }}</span
            ><b>{{ subscription ? tokens(n) + ' Token' : formatMoney(n) }}</b>
          </div>
        </div>
        <p v-else>{{ warning || t('暂无历史记录') }}</p>
      </template>
    </div>
    <footer class="row end detail-foot" v-if="detailType === 'account'">
      <button
        v-if="showApi && !apiAccount"
        class="link"
        @click="
          () => {
            detail?.close()
            $emit('api')
          }
        "
      >
        {{ t('API 余额') }} · {{ t('设置') }}
      </button>
      <button
        class="action"
        @click="
          () => {
            detail?.close()
            $emit('edit')
          }
        "
      >
        {{ t('编辑连接') }}
      </button>
    </footer>
  </dialog>
</template>
<style scoped>
.dashboard {
  display: flex;
  flex-direction: column;
  gap: 10px;
  flex: 0 0 auto;
  color: var(--sub);
}
.top-cards {
  display: grid;
  grid-template-columns: minmax(0, 255fr) minmax(0, 169fr);
  gap: 10px;
  align-items: stretch;
}
.main-card,
.account-card {
  padding: 13px 14px;
  display: flex;
  flex-direction: column;
  align-items: stretch;
}
.main-card {
  padding-bottom: 10px;
}
.main-card > .progress {
  margin-top: 2px;
}
.main-card:not(:has(.statistics)) .hero {
  flex: 1 0 46px;
}
.main-card:has(.hint) .secondary {
  margin-top: 5px;
}
.main-card:has(.hint) .statistics {
  margin-top: 6px;
  padding-top: 4px;
}
.main-line {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 3px;
}
.main-line span:last-child {
  flex-shrink: 0;
}
.main-line .quota-detail::after {
  content: '›';
  margin-left: 3px;
}
.main-line .quota-detail {
  gap: 0;
  height: 19px;
  padding: 0;
  align-self: center;
  flex-shrink: 0;
  font-size: 12px;
}
.pay .main-card .statistics {
  margin-top: 11px;
  padding-top: 9px;
}
.pay .main-card .hero strong {
  max-width: 130px;
  overflow: hidden;
  text-overflow: ellipsis;
}
.pay .main-card .hero .push {
  font-size: 12px;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
}
.pay .main-card .hero {
  height: 50px;
}
.pay .account-card .bank {
  margin-block: 5px 3px;
}
.pay .account-card > .between:last-child {
  margin-top: auto;
}

.pay .account-value {
  line-height: 25px;
  margin-top: -3px;
}
.pay .main-card {
  padding-bottom: 7px;
}
.main-line {
  line-height: 19px;
  white-space: nowrap;
}
.hero {
  height: 46px;
  align-items: center;
  gap: 6px;
  white-space: nowrap;
}
.hero strong {
  font-size: 30px;
  font-weight: 700;
  line-height: 41px;
}
.progress {
  height: 6px;
  border-radius: 3px;
  background: var(--track);
  overflow: hidden;
}
.progress i {
  display: block;
  height: 100%;
  background: var(--tone, var(--green));
  border-radius: inherit;
}
.low {
  --tone: var(--warn);
}
.empty-quota {
  --tone: var(--red);
}
.stale {
  --tone: var(--muted);
}
.hero strong,
.secondary b {
  color: var(--tone, var(--value));
}
.secondary:not(:empty) {
  margin-top: 10px;
}
.secondary .row {
  line-height: 19px;
  white-space: nowrap;
  gap: 7px;
}
.secondary .progress {
  height: 4px;
  flex: 1;
  min-width: 23px;
}
.secondary .row .clip {
  max-width: 90px;
}
.secondary .row b {
  color: var(--tone, var(--text));
}

.hint.muted {
  color: var(--muted);
}
.hint {
  font-size: 11px;
  color: var(--warn);
  margin-top: 4px;
}
.statistics {
  margin-top: 10px;
  border-top: 1px solid var(--stroke);
  padding-top: 8px;
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, 1fr) minmax(71px, max-content);
  gap: 8px;
}
.statistics small {
  display: block;
  font:
    400 11px/18px 'Microsoft YaHei UI',
    'Segoe UI',
    sans-serif;
}
.statistics b {
  display: block;
  font-weight: 700;
  font-size: 16px;
  line-height: 21px;
  margin-top: 2px;
  padding-bottom: 2px;
}
.statistics > div:last-child {
  max-width: 94px;
}
:lang(ko) .statistics > div:last-child b,
:lang(ja) .statistics > div:last-child b {
  font-size: 14px;
}
.statistics small {
  white-space: nowrap;
  text-overflow: ellipsis;
  overflow: hidden;
}
.dense .main-card {
  padding-block: 7px;
}
.dense .hero {
  height: 45px;
}
.dense .secondary {
  margin-top: 3px;
}
.dense .statistics {
  margin-top: 4px;
  padding-top: 4px;
}
.badge {
  border-radius: 12px;
  padding: 1px 7px;
  background: color-mix(in srgb, var(--green) 17%, transparent);
  color: var(--green);
  font-size: 11px;
  font-weight: 600;
}
.account-card {
  padding: 11px 14px;
  gap: 5px;
}
.account-card .bank {
  margin: 2px 0;
}
.account-card.compact {
  padding: 11px 14px;
  gap: 4px;
}
.account-card.compact .account-value {
  margin-bottom: -1px;
}
.account-card:has(.api-row):has(.bank) {
  gap: 3px;
  padding-block: 11px;
}
.account-card .between {
  white-space: nowrap;
}
:lang(ja) .account-card .main-line,
:lang(ja) .account-card > .clip:not(strong),
:lang(ja) .main-line .quota-detail,
:lang(en) .account-card .main-line,
:lang(ko) .account-card .main-line,
:lang(en) .main-line .quota-detail,
:lang(ko) .main-line .quota-detail {
  font-size: 11px;
}
.account-card .next-reset {
  font-size: 11px;
  gap: 4px;
}
.account-card .next-reset b {
  flex-shrink: 0;
}
.account-card:not(:has(.api-row)) .bank {
  flex: 1 0 36px;
  max-height: 50px;
  margin-block: auto;
}
.account-card .next-reset:last-child {
  margin-top: auto;
  padding-top: 6px;
  border-top: 1px solid var(--line);
}
.balance-note {
  padding: 11px 14px;
}
.balance-note .link {
  flex-shrink: 0;
}
.pay .main-card .hero .balance-value {
  max-width: 100%;
}
.account-card .main-line .clip {
  min-width: 0;
}
.account-card .main-line .quota-detail {
  max-width: 100%;
}
.account-card .between b:not(.muted) {
  color: var(--text);
}
.api-row .link {
  height: 18px;
  padding: 0;
}
.account-value {
  font-size: 20px;
  line-height: 26px;
  font-weight: 700;
}
.account-value.wrapped {
  display: -webkit-box;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 2;
  overflow-wrap: anywhere;
  white-space: normal;
  font-size: 20px;
  line-height: 23px;
}
.account-card .link {
  align-self: start;
}
.bank {
  height: 36px;
  flex-shrink: 0;
  width: 100%;
  padding: 0 10px 8px;
  justify-content: space-between;
  align-items: end;
  border-radius: 6px;
  background: linear-gradient(120deg, #e0e0e2, #9fa2a9);
  color: #3f434b;
  font: 10px 'Microsoft YaHei UI';
  letter-spacing: 1px;
}
.bank .clip {
  letter-spacing: 0;
}
.bank i {
  height: 12px;
  width: 18px;
  flex-shrink: 0;
  background: #c9a74c;
  border-radius: 4px;
}
[data-theme='light'] .bank {
  color: #535a66;
  background: linear-gradient(120deg, #fff, #d9dce4);
}
.trend {
  height: 118px;
  flex-shrink: 0;
  padding: 12px 14px;
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.trend h3,
.activity h3 {
  font-size: 12px;
  font-weight: 700;
}
.trend > .between {
  height: 22px;
}
.trend-body {
  display: grid;
  grid-template-columns: minmax(0, 103px) minmax(0, 1fr);
  gap: 7px;
  flex: 1;
  min-height: 0;
}
.trend-values {
  display: flex;
  min-width: 0;
  flex-direction: column;
  justify-content: center;
  gap: 3px;
  line-height: 17px;
}
.trend-values span {
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.trend-values strong {
  font-size: 20px;
  font-weight: 700;
  line-height: 27px;
}
.model-spend {
  display: flex;
  flex-direction: column;
  min-height: 0;
  flex: 1;
  gap: 4px;
}
.model-legend {
  overflow: auto;
  scrollbar-width: none;
  font-size: 10px;
  height: 16px;
  flex-shrink: 0;
  white-space: nowrap;
}
.model-legend i {
  display: inline-block;
  width: 7px;
  height: 7px;
  border-radius: 2px;
  margin-right: 5px;
}
.model-days,
.model-bars {
  display: flex;
  gap: 2px;
  flex: 1;
  min-height: 0;
}
.model-days button {
  height: auto;
  flex: 1;
  min-width: 0;
  flex-direction: column;
  gap: 0;
  padding: 0 3px;
}
.model-days small {
  font-size: 10px;
}
.model-bars {
  width: 100%;
  align-items: flex-end;
}
.model-bars i {
  min-width: 0;
  flex: 1;
  border-radius: 2px 2px 0 0;
}
.weekly {
  display: flex;
  align-items: stretch;
  flex: 1;
  min-height: 0;
}
.weekly button {
  flex: 1;
  min-width: 0;
  flex-direction: column;
  align-items: center;
  justify-content: end;
  gap: 1px;
  padding: 0;
  height: auto;
  border-radius: 4px;
}
.weekly i {
  width: 76%;
  background: var(--accent);
  border-radius: 4px;
  min-height: 2px;
  flex-shrink: 1;
}
.weekly small {
  font-size: 10px;
  line-height: 13px;
  color: var(--sub);
}
.activity {
  height: 149px;
  flex-shrink: 0;
  padding: 12px 14px;
}
.activity.minute {
  height: 203px;
}
.day-tip {
  position: fixed;
  z-index: 9;
  pointer-events: none;
  display: grid;
  gap: 4px;
  max-width: 212px;
  border-radius: 10px;
  border: 1px solid var(--line);
  background: var(--popup);
  box-shadow: 0 4px 16px var(--shadow);
  padding: 10px 13px;
}
.year-scroll {
  overflow-x: auto;
  overflow-y: hidden;
  margin-top: 5px;
  padding: 1px;
  touch-action: pan-y;
  cursor: grab;
}
.year-scroll:active {
  cursor: grabbing;
}
.year-scroll button:disabled {
  pointer-events: none;
}
.activity-heading {
  height: 24px;
  gap: 9px;
  white-space: nowrap;
}
.activity-heading .segments button {
  padding-inline: 10px;
}
.activity-heading .push {
  max-width: 100%;
}
.activity-heading .segments.push button {
  padding-inline: 5px;
}
.activity-heading .segments.push svg {
  width: 12px;
}
.pick-day {
  position: relative;
}
.pick-day input {
  position: absolute;
  opacity: 0;
  inset: 0;
  width: 100%;
  height: 100%;
  padding: 0;
}
.pick-day input::-webkit-calendar-picker-indicator {
  position: absolute;
  inset: 0;
  padding: 0;
  width: 100%;
  height: 100%;
}
.heatmap {
  position: relative;
  display: grid;
  grid-template-rows: repeat(7, 9px);
  grid-auto-flow: column;
  grid-template-columns: repeat(var(--columns), 9px);
  row-gap: 3px;
  justify-content: space-between;
  width: calc(var(--columns) * 12px - 3px);
  margin: 0;
  padding-top: 16px;
}
.months {
  position: absolute;
  left: 0;
  top: 0;
  width: 100%;
  font-size: 10px;
  line-height: 13px;
  color: var(--sub);
}
.months span {
  position: absolute;
  white-space: nowrap;
}
.heatmap button {
  width: 9px;
  height: 9px;
  border-radius: 2px;
  padding: 0;
}
.heatmap button:hover {
  outline: 1px solid var(--value);
  outline-offset: 1px;
}
.heatmap button:disabled {
  opacity: 1;
  cursor: default;
}
.heatmap button:disabled:hover {
  outline: none;
}
.heatmap button.today {
  outline: 1px solid var(--accent);
  outline-offset: 0;
}
.activity-heading .day-picker {
  width: 100px;
  justify-content: space-between;
}
.no-rows {
  height: calc(100% - 30px);
  display: grid;
  place-items: center;
  color: var(--muted);
}
.credit-status {
  margin-top: auto;
  padding-top: 6px;
  border-top: 1px solid var(--line);
}
.credit-groups {
  display: grid;
  grid-template-columns: auto minmax(23px, 1fr) auto;
  column-gap: 7px;
}
.credit-groups .secondary {
  margin-top: 3px;
  line-height: 19px;
  white-space: nowrap;
}
.credit-groups b {
  grid-column: 3;
  text-align: right;
}
.credit-trend.vacant {
  height: auto;
}
.credits .vacant .no-rows {
  padding: 10px 0 4px;
  height: auto;
  font-size: 12px;
}
.credit-trend .weekly i {
  max-width: 32px;
}
.credit-rank {
  padding: 12px 14px;
  display: flex;
  flex-direction: column;
  gap: 6px;
  max-height: 168px;
}
.credit-rank h3 {
  font-weight: 700;
}
.ranking {
  overflow: auto;
  display: grid;
  grid-template-columns: minmax(0, 32%) 1fr minmax(48px, max-content);
  column-gap: 12px;
}
.credit-groups .secondary,
.ranking .row {
  display: grid;
  grid-template-columns: subgrid;
  grid-column: 1 / -1;
  column-gap: inherit;
}
.ranking .row {
  padding: 6px 0;
}
.ranking .progress {
  height: 5px;
  --tone: var(--accent);
}
.ranking b {
  text-align: right;
  font-variant-numeric: tabular-nums;
}
.details {
  width: 394px;
  max-width: calc(100vw - 32px);
  max-height: calc(100vh - 38px);
  color: var(--text);
  background: var(--popup);
  padding: 0;
  overflow: hidden;
  border-radius: 15px;
  border: 1px solid var(--line);
  box-shadow: 0 12px 42px var(--shadow);
}
.details[open] {
  display: flex;
  flex-direction: column;
}
.details::backdrop {
  background: #0d132035;
}
.detail-head,
.detail-foot {
  flex-shrink: 0;
  padding: 12px 16px;
}
.detail-head h2 {
  font-size: 15px;
}
.detail-head .logo {
  width: 20px;
  height: 20px;
}
.detail-head .round {
  flex: none;
  width: 26px;
  height: 26px;
}
.detail-head small {
  color: var(--muted);
}
.detail-foot {
  border-top: 1px solid var(--line);
}
.detail-content {
  padding: 0 16px 15px;
  overflow: auto;
  overscroll-behavior: contain;
}
.detail-content h3 {
  margin: 16px 0 7px;
  color: var(--sub);
}
.limit {
  padding: 12px 2px 0;
}
.limit.primaryLimit {
  padding: 12px 14px;
  border-radius: 11px;
  background: color-mix(in srgb, var(--accent) 8%, var(--popup));
  box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--accent) 16%, transparent);
}
.limit .between > span {
  font-weight: 600;
  overflow-wrap: anywhere;
}
.limit .remaining {
  white-space: nowrap;
  color: var(--sub);
  font-size: 11px;
}
.limit strong {
  font-size: 16px;
  line-height: 21px;
  color: var(--tone, var(--value));
  font-variant-numeric: tabular-nums;
}
.limit.primaryLimit strong {
  font-size: 26px;
  line-height: 32px;
}
.limit .progress {
  height: 5px;
  margin: 6px 0;
}
.limit.primaryLimit .progress {
  height: 7px;
  margin: 8px 0;
}
.limit .reset span {
  font-weight: 400;
  font-size: 11px;
  color: var(--sub);
}
.details dl {
  margin: 0;
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 1px;
  border-radius: 10px;
  overflow: hidden;
  background: var(--line);
  border: 1px solid var(--line);
}
.details dl > div {
  padding: 9px 12px;
  background: var(--popup);
}
.details dl > div:last-child:nth-child(odd) {
  grid-column: 1/-1;
  display: flex;
  align-items: center;
  justify-content: space-between;
}
.details dt {
  font-size: 11px;
  color: var(--muted);
}
.details dd {
  margin: 2px 0 0;
  font-size: 15px;
  line-height: 21px;
  font-weight: 600;
  color: var(--value);
}
.detail-rows .between {
  padding: 7px 1px;
}
.detail-rows span {
  overflow-wrap: anywhere;
  color: var(--sub);
}
.detail-rows b {
  flex-shrink: 0;
}
.detail-rows .between + .between {
  border-top: 1px solid var(--line);
}
</style>
