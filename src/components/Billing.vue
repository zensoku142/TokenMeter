<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import { invoke } from '@tauri-apps/api/core'
import { Clock3 } from '@lucide/vue'
import { languageTag, t } from '../i18n'
import { creditProviders, status, error, dayKey, duration, now, prefs, providers } from '../state'
import { clock, currentMetrics, dateLabel, money, percent, quotaName, tokens, tone } from '../metrics'
import type { Account, Quota } from '../types'

const props = defineProps<{ account: Account; windows: Quota[] }>()
type Point = { tokens: number; reported_tokens?: boolean; cost: number; calls: number }
type History = {
  days: Record<string, Record<string, Point>>
  unit: string
  stale: boolean
  at: number
  cleared?: [string, string][]
}

// 父组件按账户及连接版本重新挂载，切换时不沿用上一个账户的读数。
const source = props.account
const current = computed(() => status(source))
const provider = source.provider
const title = providers[provider]
const subscription = ['codex', 'claude', 'cursor', 'antigravity'].includes(provider)
const credit = creditProviders.includes(provider)
const workbuddy = provider === 'workbuddy'
const creditGroups =
  provider === 'trae'
    ? ['credits']
    : provider === 'qoder'
      ? ['plan_base', 'extra']
      : ['plan_base', 'benefit']
const pay = !subscription && !credit
const codex = provider === 'codex'
const google = provider === 'antigravity'
const data = computed(() => current.value?.data)
const metrics = computed(() => currentMetrics(data.value))
// 空数组表示额度全部被隐藏，不能回退到账户原始列表。
const quotas = computed(() => props.windows)
const quotasHidden = computed(() => !quotas.value.length && !!data.value?.windows.length)
function expired(w: Quota) {
  return !!w.reset && w.reset * 1000 <= now.value
}
const first = computed(() => quotas.value[0])
const firstExpired = computed(() => !!(first.value && expired(first.value)))
// 沿用现有的向上取整和本地化单位，只将数字与单位分开排版。
const countdown = computed(() => {
  const reset = first.value?.reset
  if (!reset || firstExpired.value) return []
  return duration(reset - now.value / 1000).match(/\d+|[^\d\s]+/g) ?? []
})
// 有些 Antigravity 套餐只提供剩余次数，不能展示为百分比或由此推断会员等级。
const counted = computed(() => (google && !first.value ? Object.entries(metrics.value)[0] : undefined))
const primaryValue = computed(() => {
  if (first.value) return firstExpired.value ? '—' : percent(first.value.remaining)
  if (data.value?.unlimited) return t('不限量')
  return counted.value ? counted.value[1].toLocaleString() : '--'
})
const plan = computed(() =>
  google
    ? data.value?.plan?.replace(/^Antigravity /, '').replace(/ Quota$/, '') ||
      (data.value ? t('已连接') : title)
    : data.value?.plan || title,
)
const extra = computed(() => quotas.value.slice(1))
const stale = computed(() => {
  if (current.value?.error) return true
  if (!data.value) return false
  const seconds = prefs.value.active === source.id ? prefs.value.interval : 60
  return !!data.value.warning || !data.value.at || now.value >= (data.value.at + seconds * 2) * 1000
})
const staleNote = computed(() => {
  const issue = current.value?.error || data.value?.warning
  return issue ? error(issue) : clock(data.value?.at)
})
const showBalance = computed(() => !first.value && !credit && !counted.value &&
  !data.value?.unlimited && (pay || data.value?.balance != null || metrics.value.Credits != null))
const quotaLabel = computed(() => {
  if (quotasHidden.value) return t('额度')
  if (credit || (showBalance.value && metrics.value.Credits != null)) return t('剩余积分')
  if (showBalance.value) return t(provider === 'openai' ? 'API 余额' : '账户余额')
  return counted.value ? quotaName(counted.value[0]) : t('订阅额度')
})
const metricLabels: Record<string, string> = {
  plan_base: '套餐基础', benefit: '平台奖励', credits: '可用积分', extra: '附加积分',
}
const report = shallowRef<History>()
const loading = ref(false)
const warning = ref('')
const balanceOnly = ref(provider === 'openai')
const currency = computed(() => data.value?.currency || report.value?.unit || 'CNY')
const formatMoney = (value?: number | null) => money(value, currency.value)
let seq = 0
const managed = !!source.fields.CC_SWITCH_ACCOUNT_ID
// Claude 和 Antigravity 的日统计来自本机，Codex 的日统计来自平台。
const historyStopped = computed(() => (google || provider === 'claude') &&
  prefs.value.disabled_clients?.includes(provider))
async function reload(force = false) {
  // 积分账单只有扣费和调用次数，不能将它们当作 Token 用量。
  if (managed || provider === 'openai' || (credit && !workbuddy)) return
  if (historyStopped.value) {
    seq++
    loading.value = false
    report.value = undefined
    return
  }
  const revision = ++seq
  loading.value = true
  warning.value = ''
  try {
    const result = await invoke<History>('billing_history', {
      id: source.id,
      archive: false,
      slot: 0,
      force,
    })
    if (revision === seq) {
      report.value = result
      balanceOnly.value = false
    }
  } catch (e) {
    if (revision !== seq) return
    report.value = undefined
    if (e === 'BALANCE_ONLY') balanceOnly.value = true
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
onBeforeUnmount(() => { seq++ })
watch(() => data.value?.at, () => {
  if (!loading.value) void reload()
})
watch(historyStopped, () => {
  report.value = undefined
  void reload()
})
const weekLabels = computed(() => Array.from({ length: 7 }, (_, i) => dayKey(i - 6)))
const daily = computed(() => {
  const values: Record<string, { tokens: number; cost: number; calls: number }> = {}
  const history = report.value?.days || {}
  // 只汇总最近七天，避免逐日遍历整年账单。
  for (const key of weekLabels.value) {
    const models = history[key]
    if (!models) continue
    const total = { tokens: 0, cost: 0, calls: 0 }
    const points = Object.values(models)
    // 与 billing.rs 的日统计口径一致。只有费用的记录不能证明该日消耗为零。
    if (!points.some(p => p.tokens > 0 || (p.tokens === 0 && (codex || p.reported_tokens)))) continue
    for (const p of points) {
      total.tokens += p.tokens
      total.cost += p.cost
      total.calls += p.calls
    }
    values[key] = total
  }
  return values
})
const week = computed(() =>
  weekLabels.value.map(label => {
    const row = daily.value[label]
    return { label, value: row?.tokens || 0, missing: !row, title: dayTitle(label) }
  }),
)
const hasWeek = computed(() => week.value.some(d => !d.missing))
const usageNotice = computed(() => {
  if (historyStopped.value) return t('已停止采集')
  if (balanceOnly.value) return t('当前连接仅提供余额')
  if ((credit && !workbuddy) || managed) return t('平台未提供 Token 明细')
  if (loading.value) return t('正在加载用量…')
  if (report.value?.stale) return t('使用明细尚未完整加载')
  return warning.value || t('暂无记录')
})
const weekValue = computed(() => week.value.reduce((s, p) => s + p.value, 0))
// 数值和单位用不同字号，保留 tokens 在各语言下的换算与精度。
const weekParts = computed(() => tokens(weekValue.value).split(/(?=\D$)/))
const weekMax = computed(() => Math.max(...week.value.map(p => p.value)))
const peak = computed(() => weekMax.value > 0 ? week.value.find(d => d.value === weekMax.value) : undefined)
const selectedDay = ref('')
const previewDay = ref('')
const activeDay = computed(() => {
  const label = previewDay.value || selectedDay.value
  return week.value.find(d => d.label === label) ?? week.value[6]
})

// 悬停只预览，点击固定当天的读数，再次点击回到今天。换日后不沿用昨天的选择。
function selectDay(label = '') {
  previewDay.value = ''
  selectedDay.value = selectedDay.value === label || label === dayKey() ? '' : label
}
watch(weekLabels, () => selectDay())

function dayTitle(label: string) {
  const row = daily.value[label]
  if (!row) return label + ' · ' + t('暂无记录')
  const lines = [label + ' · ' + tokens(row.tokens)]
  if (pay) lines.push(t('金额') + ' ' + formatMoney(row.cost))
  if (row.calls) lines.push(t('请求数') + ' ' + row.calls)
  return lines.join('\n')
}

// 官方账单按北京时间分日。两个切换器共享一次查询，和本机 Token 统计分别展示。
const creditPeriod = ref('week')
const creditModels = ref('today')
const creditDay = ref('')
const beijingDay = (ms: number) => new Date(ms + 8 * 3600_000).toISOString().slice(0, 10)
const today = computed(() => beijingDay(now.value))
watch([today, creditPeriod], () => { creditDay.value = '' })
const creditAmount = (value: number) => value.toLocaleString(languageTag.value, { maximumFractionDigits: 2 })
const creditBars = computed(() => {
  const history = report.value
  if (!history || history.unit !== 'credits') return []
  const count = creditPeriod.value === 'month' ? Number(today.value.slice(-2)) : 7
  const through = history.at ? beijingDay(history.at * 1000) : today.value
  return Array.from({ length: count }, (_, i) => {
    const label = dayKey(i + 1 - count, today.value)
    const missing = label > through || history.cleared?.some(([a, b]) => a <= label && label <= b)
    const points = Object.values(history.days[label] ?? {})
    const value = points.reduce((sum, p) => sum + p.cost, 0)
    const calls = points.reduce((sum, p) => sum + p.calls, 0)
    const title = label + ' · ' + (missing ? t('暂无记录') :
      creditAmount(value) + ' ' + t('积分') + ' · ' + t('请求数') + ' ' + calls)
    return { label, missing, value, title, calls }
  })
})
const creditTotal = computed(() => creditBars.value.reduce((sum, d) => sum + d.value, 0))
const creditMax = computed(() => Math.max(0, ...creditBars.value.map(d => d.value)))
const creditIncomplete = computed(() => creditBars.value.some(d => d.missing))
const creditRanks = computed(() => {
  const sums = new Map<string, number>()
  const prefix = creditDay.value || (creditModels.value === 'month' ? today.value.slice(0, 7) : today.value)
  for (const [day, models] of Object.entries(report.value?.days ?? {})) {
    if (day > today.value || !day.startsWith(prefix)) continue
    for (const [name, point] of Object.entries(models))
      sums.set(name, (sums.get(name) ?? 0) + point.cost)
  }
  return [...sums].sort((a, b) => b[1] - a[1])
})
const rankedTotal = computed(() => creditRanks.value.reduce((sum, [, amount]) => sum + amount, 0))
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
</script>
<template>
  <div class="dashboard widget-billing">
    <section class="top-cards">
      <div class="card main-card" :class="{ stale }" :data-window="first?.title">
        <div v-if="!first" class="main-line widget-quota">
          <span class="clip" :title="quotaLabel">{{ quotaLabel }}</span>
          <small v-if="stale" class="clip" :title="staleNote">
            {{ t(data ? '上次记录' : '未更新') }}
          </small>
          <small v-if="data?.plan" class="quota-plan" :title="plan">{{ plan }}</small>
        </div>
        <div v-if="quotasHidden" class="hero row">{{ t('已隐藏') }}</div>
        <template v-else-if="balanceOnly || showBalance">
          <div class="hero row">
            <strong class="balance-value">{{ metrics.Credits != null
              ? metrics.Credits.toLocaleString(languageTag) : formatMoney(data?.balance) }}</strong>
            <span v-if="metrics.balance_tokens > 0" class="push clip">
              {{ t('约') }} {{ tokens(metrics.balance_tokens) }} Token
            </span>
          </div>
        </template>
        <template v-else-if="subscription || first">
          <div v-if="first" class="between main-line">
            <div class="row">
              <span class="clip quota-name" :title="first.title">{{ quotaName(first.title, !firstExpired) }}</span>
              <small v-if="stale" :title="staleNote">{{ t('上次记录') }}</small>
            </div>
            <span class="quota-reset" :title="clock(first.reset, 'full', codex)">
              <Clock3 :size="13" aria-hidden="true" />
              {{ firstExpired ? t('已过期') : t(first.reset ? '距重置' : '重置时间未知') }}
            </span>
          </div>
          <div class="hero row" :class="first ? tone(first, stale) : ''">
            <strong class="clip" :title="primaryValue">{{ primaryValue }}</strong>
            <span v-if="counted">{{ t('剩余') }}</span>
            <div v-if="countdown.length" class="countdown push" :title="clock(first?.reset, 'full', codex)">
              <span v-for="(part, i) in countdown" :key="i">{{ part }}</span>
            </div>
          </div>
          <div v-if="first && !firstExpired" class="progress" :class="tone(first, stale)" role="meter"
            :aria-label="quotaName(first.title)" aria-valuemin="0" aria-valuemax="100" :aria-valuenow="first.remaining">
            <i :style="{ width: first.remaining + '%' }"></i>
          </div>
          <div v-if="(first && !firstExpired) || forecastText" class="quota-note">
            <span v-if="first && !firstExpired" class="used">{{ t('已用') }} {{ percent(100 - first.remaining) }}</span>
            <span v-if="forecastText" class="hint push" :title="forecastTip">{{ forecastText }}</span>
          </div>
          <div
            v-for="w in extra"
            :key="w.title"
            class="secondary"
            :data-window="w.title"
            :class="tone(w, stale)"
            :title="w.title + ' · ' + clock(w.reset, 'full', codex)"
          >
            <div class="row">
              <span class="clip quota-name">{{ quotaName(w.title) }}</span>
              <span v-if="expired(w)" class="push quota-reset">{{ t('已过期') }}</span>
              <template v-else>
                <div class="progress" role="meter" :aria-label="quotaName(w.title)"
                  aria-valuemin="0" aria-valuemax="100" :aria-valuenow="w.remaining">
                  <i :style="{ width: w.remaining + '%' }"></i>
                </div>
                <b>{{ percent(w.remaining) }}</b>
                <span v-if="w.reset" class="quota-reset">{{ clock(w.reset, 'date', codex) }} {{ t('重置') }}</span>
              </template>
            </div>
          </div>
        </template>
        <template v-else-if="credit">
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
        <small v-if="!data" class="usage-empty">
          {{ current?.error ? error(current.error) : t(current?.loading ? '刷新中' : '等待同步') }}
        </small>
      </div>
    </section>
    <template v-if="workbuddy">
      <section class="card trend credit-trend" :aria-busy="loading">
        <div class="between">
          <h3>{{ t('积分消耗') }}</h3>
          <span class="muted clip">{{ creditPeriod === 'month' ? today.slice(0, 7) : '' }}</span>
          <div class="credit-period">
            <button v-for="(label, key) in { month: '本月', week: '近 7 天' }" :key="key"
              :aria-pressed="creditPeriod === key" @click="creditPeriod = key">{{ t(label) }}</button>
          </div>
        </div>
        <small v-if="report?.stale" class="muted">{{ t('缓存数据') }} · {{ clock(report.at) }}</small>
        <small v-else-if="creditIncomplete" class="muted">{{ t('使用明细尚未完整加载') }}</small>
        <div v-if="creditBars.some(d => !d.missing && d.calls)" class="trend-body">
          <div class="trend-values">
            <strong class="clip" :title="creditAmount(creditTotal)">{{ creditAmount(creditTotal) }}</strong>
            <span>{{ t('日均') }} <b>{{ creditIncomplete ? '—' : creditAmount(creditTotal / creditBars.length) }}</b></span>
            <span>{{ t('单日峰值') }} <b>{{ creditAmount(creditMax) }}</b></span>
          </div>
          <div class="weekly" :class="{ monthly: creditPeriod === 'month' }">
            <button v-for="(d, i) in creditBars" :key="d.label" :title="d.title" :aria-label="d.title"
              :aria-pressed="d.label === (creditDay || today)" :disabled="d.missing"
              @click="creditDay = creditDay === d.label ? '' : d.label">
              <i v-show="!d.missing" :style="d.value ? { '--ratio': d.value / creditMax } : { height: '2px' }" />
              <small v-if="creditBars.length <= 7 || i % 4 === 0">{{ d.label.slice(-2) }}</small>
            </button>
          </div>
        </div>
        <div v-else class="usage-empty">{{ usageNotice }}</div>
      </section>
      <section v-if="creditBars.length && Object.keys(report?.days ?? {}).length" class="card trend credit-rank">
        <div class="between">
          <h3>{{ t('模型积分消耗') }}</h3>
          <span v-if="creditDay" class="muted">{{ dateLabel(creditDay) }}</span>
          <div class="credit-period">
            <button v-for="(label, key) in { month: '本月', today: '今日' }" :key="key"
              :aria-pressed="!creditDay && creditModels === key" @click="creditModels = key; creditDay = ''">{{ t(label) }}</button>
          </div>
        </div>
        <div v-if="creditRanks.length" class="ranking">
          <div class="row" v-for="[name, value] in creditRanks" :key="name">
            <span class="clip" :title="name">{{ name || '—' }}</span>
            <div class="progress"><i :style="{ width: (rankedTotal ? value * 100 / rankedTotal : 0) + '%' }" /></div>
            <b>{{ creditAmount(value) }}</b>
          </div>
        </div>
        <div v-else class="usage-empty">{{ t('暂无记录') }}</div>
      </section>
    </template>
    <section v-else class="card trend" :title="warning || undefined" :aria-busy="loading">
      <div class="between">
        <h3>{{ t('近 7 天 Token 使用量') }}</h3>
        <span v-if="hasWeek && report?.stale" class="muted">{{ t('上次记录') }}</span>
        <span class="muted range">{{ dateLabel(weekLabels[0]) }} – {{ dateLabel(weekLabels[6]) }}</span>
      </div>
      <div v-if="!hasWeek" class="usage-empty">
        {{ usageNotice }}
      </div>
      <div v-else class="trend-body">
        <div class="trend-values">
          <strong class="clip">{{ weekParts[0] }}<small v-if="weekParts[1]">{{ weekParts[1] }}</small></strong>
          <span>{{ t('日均') }} <b>{{ tokens(week.some(d => d.missing) ? undefined : weekValue / 7) }}</b></span>
          <span>{{ activeDay.label === dayKey() ? t('今日') : dateLabel(activeDay.label) }} <b>{{ tokens(daily[activeDay.label]?.tokens) }}</b></span>
        </div>
        <div class="weekly">
          <button
            v-for="d in week"
            :key="d.label"
            type="button"
            :title="d.title"
            :aria-label="d.title"
            :aria-pressed="activeDay === d"
            @pointerenter="previewDay = $event.pointerType === 'touch' ? '' : d.label"
            @pointerleave="previewDay = ''"
            @focus="previewDay = d.label"
            @blur="previewDay = ''"
            @click="selectDay(d.label)"
          >
            <i v-show="!d.missing" :style="d.value ? { '--ratio': d.value / weekMax } : { height: '2px' }">
              <span v-if="d === peak && d !== activeDay" class="peak">{{ tokens(d.value) }}</span>
            </i>
            <small>{{ d.label.slice(-2) }}</small>
          </button>
        </div>
      </div>
    </section>
  </div>
</template>
<style scoped>
.widget-billing {
  --usage-color: light-dark(color-mix(in srgb, var(--chart-color) 49%, #00537a), var(--chart-color));
  display: flex;
  flex: none;
  flex-direction: column;
  min-width: 0;
  color: var(--text);
  font-variant-numeric: tabular-nums;
}
.top-cards { display: grid; grid-template-columns: minmax(0, 1fr); }
.main-card {
  display: flex;
  flex-direction: column;
  padding-bottom: 7px;
  color: var(--muted);
}
.main-line, .quota-reset, .countdown, .quota-note {
  display: flex;
  align-items: center;
  gap: 7px;
  min-width: 0;
}
.main-line { line-height: 1.27; }
.main-line small, .quota-reset, .used { font-size: inherit; white-space: nowrap; }
.main-line .quota-plan {
  max-width: 48%;
  white-space: normal;
  overflow-wrap: anywhere;
  text-align: right;
  margin-left: auto;
}
.quota-reset { gap: 5px; flex: none; }
.hero { margin-top: 4px; align-items: baseline; }
.hero strong, .trend-values strong {
  color: var(--tone, var(--number));
  font: 500 1.5625rem/1.1 var(--display-font);
  font-variant-numeric: tabular-nums;
  letter-spacing: -.025em;
}
.countdown { flex: none; align-items: baseline; gap: 4px; }
.countdown span:nth-child(odd) {
  font: 500 1.0625rem/1 var(--display-font);
  color: var(--number);
  font-variant-numeric: tabular-nums;
}
.countdown span:nth-child(3) { margin-left: 4px; }
.low { --tone: var(--warn); }
.empty-quota { --tone: var(--red); }
.stale { --tone: var(--muted); }
.progress {
  height: 4px;
  border-radius: 2px;
  background: var(--track);
  overflow: hidden;
}
.progress i {
  display: block;
  height: 100%;
  background: linear-gradient(90deg, color-mix(in srgb, var(--tone, var(--text)) 72%, transparent) calc(100% - 18px), var(--tone, var(--number)));
  border-radius: inherit;
}
.main-card > .progress { margin-top: 5px; }
.quota-note { margin-top: 4px; flex-wrap: wrap; row-gap: 2px; }
.hint { text-align: right; }
.main-card > .secondary { margin-top: 4px; }
.secondary .row { gap: 8px; white-space: nowrap; }
.secondary .progress { flex: 1; min-width: 28px; }
.secondary b { color: var(--tone, var(--number)); font-weight: 600; }
.main-card:has(> .secondary + .secondary) .secondary .quota-name { flex-basis: 7rem; }
.credit-groups {
  display: grid;
  grid-template-columns: auto minmax(23px, 1fr) auto;
  gap: 6px 7px;
  margin-top: 10px;
}
.credit-groups .secondary {
  display: grid;
  grid-template-columns: subgrid;
  grid-column: 1 / -1;
  column-gap: inherit;
  line-height: 19px;
  white-space: nowrap;
}
.credit-groups b { grid-column: 3; text-align: right; }
.usage-empty {
  display: grid;
  place-items: center;
  align-content: center;
  gap: 10px;
  color: var(--muted);
  text-align: center;
  font-size: .75rem;
  overflow-wrap: anywhere;
}
.trend {
  display: flex;
  flex-direction: column;
  border-top: 1px solid var(--row-divider);
  padding: 7px 0;
}
.trend h3 { font: 600 .75rem/1.5 var(--display-font); }
.trend .range { white-space: nowrap; }
.credit-period {
  display: flex;
  flex: none;
  margin-left: auto;
  padding: 2px;
  border-radius: 12px;
  background: var(--track);
}
.credit-period button { padding: 2px 8px; border-radius: 10px; font-size: .6875rem; color: var(--muted); }
.credit-period button[aria-pressed=true] { background: var(--selected); color: var(--text); }
.credit-trend .weekly i { width: 75%; height: max(3px, 44px * var(--ratio)); }
.credit-trend .monthly small { position: absolute; bottom: 0; }
.ranking { margin-top: 4px; max-height: 8rem; overflow-y: auto; }
.ranking .row {
  display: grid;
  grid-template-columns: minmax(0, 43%) 1fr minmax(4.25rem, max-content);
  min-height: 1.45rem;
}
.ranking .progress i { background: var(--usage-color); }
.ranking b { text-align: right; color: var(--number); }
.trend .usage-empty { justify-content: start; margin-top: 5px; font-size: inherit; }
/* 展开靠下的账户时预留柱图高度，账单返回后速度行仍在视口内。 */
.trend[aria-busy=true] .usage-empty { min-height: 68px; }
.trend-body {
  display: grid;
  grid-template-columns: minmax(6.25rem, max-content) minmax(0, 1fr);
  align-items: center;
  gap: 14px;
  margin-top: 1px;
}
.trend-values {
  display: flex;
  flex-direction: column;
  min-width: 0;
  gap: 3px;
  color: var(--muted);
}
.trend-values strong { margin-bottom: 4px; font-size: 1.25rem; line-height: 1.15; letter-spacing: -.02em; }
.trend-values small { margin-left: 3px; font-size: .875rem; }
.trend-values span { display: flex; gap: 5px; justify-content: space-between; align-items: baseline; white-space: nowrap; }
.trend-values b {
  color: var(--number);
  font: 600 .75rem/1.35 var(--display-font);
  font-variant-numeric: tabular-nums;
}
.trend-values span:last-child b { color: var(--usage-color); }
.weekly {
  --axis: 21px;
  position: relative;
  display: flex;
  height: 72px;
}
.weekly::before {
  content: '';
  position: absolute;
  inset: auto 0 var(--axis);
  height: 1px;
  background: var(--row-divider);
}
.weekly button {
  position: relative;
  flex: 1;
  min-width: 0;
  align-items: flex-end;
  color: var(--muted);
  font: .6875rem/16px var(--display-font);
}
.weekly small { font: inherit; }
.weekly i {
  position: absolute;
  bottom: var(--axis);
  width: 56%;
  height: max(3px, (100% - var(--axis) - 19px) * var(--ratio));
  border-radius: 3px 3px 1px 1px;
  background: color-mix(in srgb, var(--usage-color) 50%, transparent);
}
.weekly button[aria-pressed="true"] { color: var(--usage-color); font-weight: 600; }
.weekly button[aria-pressed="true"] i { background: var(--usage-color); }
.peak {
  position: absolute;
  bottom: calc(100% + 3px);
  left: 50%;
  transform: translateX(-50%);
  font: 600 .625rem/14px var(--display-font);
}
.weekly button:first-child .peak { left: 0; transform: none; }
.weekly button:last-child .peak { left: auto; right: 0; transform: none; }
@media (max-width: 359px), (max-height: 599px) {
  .secondary .row { gap: 5px; }
  .trend-body { gap: 8px; }
  .weekly button { font-size: 11px; }
}
</style>
