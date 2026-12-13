<script setup lang="ts">
import { t } from '../i18n'
import { computed, ref, watch } from 'vue'
import { invoke } from '@tauri-apps/api/core'
import { RefreshCw, ArrowLeft, ArrowUpRight } from '@lucide/vue'
import { active, current, compact, error, page, analyticalDate } from '../state'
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
  expires?: number
  days: Record<string, Record<string, Point>>
  minutes: Record<string, Record<string, Point>>
  stats: Record<string, number>
  unit: string
  stale: boolean
  at: number
}
const report = ref<History>()
const archive = ref(false)
const slot = ref(0)
const mode = ref<'cost' | 'tokens'>('tokens')
const period = ref('week')
const date = ref('')
const loading = ref(false)
const warning = ref('')
let seq = 0
const provider = computed(() => active.value?.provider || '')
const credits = computed(() => provider.value === 'workbuddy')
const activity = computed(() => ['codex', 'cursor'].includes(provider.value))
const unit = computed(() =>
  mode.value === 'tokens'
    ? 'Token'
    : report.value?.unit === 'credits'
      ? t('积分')
      : report.value?.unit === 'USD'
        ? 'USD'
        : 'CNY',
)
const delta = (offset = 0) => {
  const t = new Date()
  t.setDate(t.getDate() + offset)
  return [
    t.getFullYear(),
    String(t.getMonth() + 1).padStart(2, '0'),
    String(t.getDate()).padStart(2, '0'),
  ].join('-')
}
const statLabels: Record<string, string> = {
  lifetime_tokens: '累计 Token',
  peak_daily_tokens: '单日峰值',
  current_streak_days: '连续天数',
  longest_streak_days: '历史最高连续天数',
  longest_running_turn_sec: '最长任务',
}
const today = delta()
const periods = computed(
  (): Record<string, string> =>
    archive.value
      ? { all: t('全部') }
      : activity.value
        ? { week: t('7 天'), month: t('本月'), year: t('一年') }
        : { today: t('今日'), week: t('7 天'), month: t('本月'), recent: t('30 天') },
)
const daily = computed(() => {
  const first =
    period.value === 'today'
      ? today
      : period.value === 'week'
        ? delta(-6)
        : period.value === 'recent'
          ? delta(-29)
          : period.value === 'year'
            ? delta(-364)
            : period.value === 'month'
              ? today.slice(0, 8) + '01'
              : ''
  const days = report.value?.days || {}
  const keys = first
    ? Array.from({ length: 365 }, (_, i) => delta(-i))
        .filter((v) => v >= first)
        .reverse()
    : Object.keys(days)
  return keys.map((label) => ({
    label,
    models: days[label] || {},
    value: Object.values(days[label] || {}).reduce((s, b) => s + b[mode.value], 0),
  }))
})
const groups = computed(() => {
  const models = new Map<string, number>()
  for (const day of daily.value) {
    if (date.value && day.label !== date.value) continue
    for (const [model, item] of Object.entries(day.models))
      models.set(model, (models.get(model) || 0) + item[mode.value])
  }
  return Array.from(models).sort((a, b) => b[1] - a[1])
})
const sum = computed(() => groups.value.reduce((s, [, n]) => s + n, 0))
const chart = computed(() => {
  if (!date.value) return daily.value
  const minutes = report.value?.minutes[date.value]
  if (!minutes) return daily.value.filter((day) => day.label === date.value)
  const slots = Array.from({ length: 48 }, (_, i) => ({
    label: String(Math.floor(i / 2)).padStart(2, '0') + ':' + (i % 2 ? '30' : '00'),
    value: 0,
  }))
  for (const [minute, row] of Object.entries(minutes))
    slots[Math.floor(+minute / 30)].value += row[mode.value]
  return slots
})
const peak = computed(() => Math.max(0.000001, ...chart.value.map((v) => v.value)))
const speed = computed(() => {
  let output = 0,
    time = 0
  for (const day of daily.value.filter((v) => !date.value || date.value === v.label)) {
    for (const m of Object.values(day.models)) {
      output += m.timed_output
      time += m.duration
    }
  }
  return time > 0 ? ((output * 1000) / time).toFixed(1) : ''
})
function format(n: number) {
  return mode.value === 'tokens' ? compact(n) : n.toLocaleString(undefined, { maximumFractionDigits: 5 })
}
async function load(force = false) {
  const account = active.value
  if (!account) return
  const revision = ++seq
  loading.value = true
  warning.value = ''
  try {
    const result = await invoke<History>('billing_history', {
      id: account.id,
      archive: archive.value,
      slot: slot.value,
      force,
    })
    if (revision === seq) report.value = result
  } catch (e) {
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
function reset() {
  date.value = ''
  period.value = archive.value ? 'all' : 'week'
  mode.value = activity.value ? 'tokens' : 'cost'
  report.value = undefined
  void load()
}
watch(archive, () => {
  slot.value = 0
  reset()
})
watch(
  () => active.value?.revision,
  () => {
    if (archive.value) archive.value = false
    else reset()
  },
  { immediate: true },
)
watch(
  () => current.value?.data?.at,
  () => {
    if (!archive.value && !loading.value) void load()
  },
)
function drill(label: string) {
  if (!date.value) date.value = label
}
function localDetails() {
  analyticalDate.value = { day: date.value, provider: provider.value }
  page.value = 'analytics'
}
</script>
<template>
  <section class="card billing">
    <div class="row between">
      <button v-if="date" @click="date = ''"><ArrowLeft />{{ date }}</button>
      <h2 v-else>
        {{
          archive
            ? t('旧版用量历史')
            : credits
              ? t('积分消耗')
              : activity
                ? t('Token 活动')
                : t('消耗趋势')
        }}
      </h2>
      <div class="row">
        <div v-if="!date" class="segments">
          <button
            v-for="(label, k) in periods"
            :key="k"
            :class="{ selected: period === k }"
            @click="period = k"
          >
            {{ t(label) }}
          </button>
        </div>
        <button :title="t('重新查询明细')" :disabled="loading" @click="load(true)">
          <RefreshCw :class="{ spin: loading }" />
        </button>
      </div>
    </div>
    <div class="row" v-if="report">
      <strong>{{ format(sum) }} {{ t(unit) }}</strong>
      <small v-if="speed">{{ speed }} Token/s</small>
      <small v-if="report.expires"
        >{{ t('套餐到期') }} · {{ new Date(report.expires * 1000).toLocaleDateString() }}</small
      >
      <small v-if="report.stale">{{ t('离线缓存') }}</small>
      <button
        v-if="!activity && !credits"
        class="push accent"
        @click="mode = mode === 'tokens' ? 'cost' : 'tokens'"
      >
        {{ mode === 'cost' ? t('切换到 Token') : t('切换到费用') }}
      </button>
    </div>
    <div v-if="warning" class="small muted">{{ warning }}</div>
    <div v-else-if="loading && !report" class="small muted">{{ t('正在加载明细…') }}</div>
    <template v-if="report">
      <div v-if="chart.length > 90" class="calendar">
        <button
          v-for="item in chart"
          :key="item.label"
          :style="{ opacity: 0.12 + 0.88 * Math.sqrt(item.value / peak) }"
          :title="item.label + ' · ' + format(item.value) + ' ' + unit"
          @click="drill(item.label)"
        ></button>
      </div>
      <div v-else-if="chart.length > 1" class="bars">
        <button
          v-for="(item, i) in chart"
          :key="item.label"
          :title="item.label + ' · ' + format(item.value) + ' ' + unit"
          @click="drill(item.label)"
        >
          <i
            :style="{
              height: Math.max(3, (item.value / peak) * 96) + '%',
              opacity: item.value ? 1 : 0.2,
            }"
          ></i>
          <small v-if="i % Math.ceil(chart.length / 8) === 0">{{ item.label.slice(-5) }}</small>
        </button>
      </div>
      <div v-if="provider === 'codex' && Object.keys(report.stats).length" class="metric-grid">
        <div v-for="(n, k) in report.stats" :key="k">
          <small>{{ t(statLabels[k] || k) }}</small>
          <b>{{
            k === 'longest_running_turn_sec' ? Math.round(n / 60) + ' ' + t('分钟') : compact(n)
          }}</b>
        </div>
      </div>
      <div v-if="groups.length && !activity" class="ranking">
        <div class="row" v-for="[model, n] in groups" :key="model">
          <span class="clip" :title="model">{{ model || t('未知') }}</span>
          <div class="meter">
            <div
              :style="{ width: (sum ? (n * 100) / sum : 0) + '%', background: 'var(--accent)' }"
            ></div>
          </div>
          <b>{{ format(n) }}</b>
        </div>
      </div>
      <div v-if="date && provider === 'codex'">
        <button class="accent" @click="localDetails">
          {{ t('查看当天本机记录') }} <ArrowUpRight />
        </button>
      </div>
    </template>
    <div class="row between" v-if="!activity && !credits && !active?.profile">
      <small>{{ archive ? t('旧版记录单独展示，不计入当前账户') : t('数据来自平台账单') }}</small>
      <button class="accent" @click="archive = !archive">
        {{ archive ? t('返回平台账单') : t('旧版历史') }}
      </button>
    </div>
  </section>
</template>
<style scoped>
.billing {
  padding: 16px 20px;
  margin-top: 16px;
  display: grid;
  gap: 10px;
}
.billing strong {
  font-size: 20px;
}
.bars {
  height: 98px;
  display: flex;
  padding-bottom: 22px;
}
.bars button {
  flex: 1;
  border-radius: 0;
  padding: 0;
  height: 100%;
  position: relative;
  align-items: end;
}
.bars button i {
  background: var(--accent);
  width: 67%;
  max-width: 32px;
  border-radius: 4px 4px 0 0;
}
.bars button small {
  position: absolute;
  top: 100%;
  font-size: 11px;
  margin-top: 4px;
}
.bars button:first-child small {
  left: 0;
}
.calendar {
  display: grid;
  grid-template-rows: repeat(7, 9px);
  grid-auto-flow: column;
  gap: 3px;
  overflow: auto;
}
.calendar button {
  height: 9px;
  background: var(--accent);
  padding: 0;
  min-width: 5px;
  border-radius: 2px;
}
.ranking {
  max-height: 148px;
  overflow-y: auto;
}
.ranking .row {
  font-size: 12px;
  display: grid;
  grid-template-columns: 32% 1fr 20%;
  min-height: 28px;
}
.ranking b {
  text-align: right;
}
</style>
