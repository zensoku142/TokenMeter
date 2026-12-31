<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, shallowRef, watch, watchEffect } from 'vue'
import { invoke } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'
import { getCurrentWindow } from '@tauri-apps/api/window'
import { RefreshCw, ArrowLeft, X, Minus, Zap, Database, Info, CalendarDays, GitFork } from '@lucide/vue'
import { languageTag, locale, t } from '../i18n'
import { dark, dayKey, local, now } from '../state'
import { clock, tokens } from '../metrics'
import {
  activitySummary, collectorNote, dashboardChoices, dashboardPeriods, dashboardRange, overviewPeriodKeys,
  type DashboardPeriod,
} from '../overview'
import { rankedTools } from '../usageFlow'
import type { DashboardDay, DashboardOptions, DashboardState, Totals, UsageRelation } from '../types'
import ActivityHeatmap from './ActivityHeatmap.vue'
import UsageFlow from './UsageFlow.vue'
import UsageRanking from './UsageRanking.vue'
import SessionAnalysis from './SessionAnalysis.vue'
import DashboardTrends from './DashboardTrends.vue'
import { costText, type ModelRate } from '../trends'
import type { SessionSelection } from '../sessions'
import CurrentLimits from './CurrentLimits.vue'
import { loadBackground } from '../background'
import { applyPalette, isFrosted, materialKind, surfaceAlpha, type NativeMaterial } from '../appearance'
import LiveRate from './LiveRate.vue'
import type { RatePoint } from '../tokenRate'
import DashboardSettings from './DashboardSettings.vue'

type DirectSession = SessionSelection & { start?: string; end?: string }
interface Usage {
  recent?: DirectSession
  prices?: Record<string, ModelRate>
  last_scan: number
  snapshot_id?: number
  issues: number
  collectors: Record<string, string>
  first_day: string | null
  last_day: string | null
  daily: Record<string, DashboardDay>
  totals: Totals
  parts: Record<'input' | 'read' | 'write' | 'output' | 'unknown', number>
  eligible_read: number
  eligible_input: number
  tools: Record<string, Totals>
  models: Record<string, Totals>
  projects: Record<string, Totals>
  sessions: Record<string, Record<string, Totals>>
  relations: UsageRelation[]
}

const report = shallowRef<Usage>()
const state = shallowRef<DashboardState>()
const rateBatch = shallowRef<RatePoint[]>([])
const accountError = ref(false)
const defaults: DashboardOptions = {
  show_velocity: true,
  periods: dashboardChoices, follow_periods: false, show_quotas: true, hidden_cards: [],
  highlight_low: true, ribbon: 'tokens', window: 'normal', backdrop: 'inherit',
  flow_animation: true, flow_mode: 'sync', flow_tooltips: true,
}
type Change = (current: DashboardOptions) => Partial<DashboardOptions>
const options = shallowRef(defaults)
const failed = ref(false)
let committed = defaults
const pending: { apply: Change; preview: DashboardOptions }[] = []

// 每次操作立即预览，原生只接收一个正在写入的版本。成功时后续预览可直接沿用。
function save(patch: Partial<DashboardOptions> | Change) {
  failed.value = false
  const apply = typeof patch === 'function' ? patch : () => patch
  const preview = { ...options.value, ...apply(options.value) }
  options.value = preview
  pending.push({ apply, preview })
  if (pending.length === 1) void writeChanges()
}

async function writeChanges() {
  while (pending.length) {
    const { preview } = pending[0]
    try {
      await invoke('save_dashboard_settings', { options: preview })
    } catch {
      failed.value = true
      pending.shift()
      // 失败后在最近成功值上重放尚未落盘的操作，不能把失败项带入下一次写入。
      let base = committed
      for (const edit of pending) {
        base = { ...base, ...edit.apply(base) }
        edit.preview = base
      }
      options.value = base
      continue
    }
    const old = committed
    committed = preview
    pending.shift()
    if (!preview.show_velocity) rateBatch.value = []
    const surface = state.value
    if (surface?.theme === 'classic' && isFrosted(surface, old.backdrop) !== isFrosted(surface, preview.backdrop)) {
      void syncState()
    }
  }
}

const background = ref<'glass' | 'solid' | 'basic'>('solid')
watch([() => state.value?.glass, () => options.value.backdrop, () => state.value?.windows_backdrop,
  () => state.value?.transparent, dark], async ([glass, mode, style, transparent, dark], _, onCleanup) => {
  if (glass == null) return
  let current = true
  onCleanup(() => { current = false })
  const result = await invoke<NativeMaterial>('dashboard_background', {
    inherit: mode !== 'solid', glass: mode === 'inherit' ? glass : mode !== 'solid',
    backdrop: { style: mode === 'inherit' ? style || 'acrylic' : mode, transparent: mode === 'inherit' && !!transparent, dark },
  })
    .catch(() => 'solid' as const)
  if (current) {
    background.value = materialKind(result)
    document.documentElement.dataset.backdrop = result
  }
})
watchEffect(() => {
  const p = state.value
  if (!p) return
  const frosted = isFrosted(p, options.value.backdrop)
  applyPalette(p, dark.value, dark.value ? p.dark : p.light, frosted)
  const level = background.value === 'basic'
    ? (dark.value ? p.dark_transparency : p.light_transparency)
    : (dark.value ? p.dark_opacity : p.light_opacity)
  const root = document.documentElement
  root.dataset.material = background.value
  root.style.setProperty('--surface-alpha', String(surfaceAlpha(background.value, level, p.theme === 'classic' && !frosted, dark.value)))
})
const scheme = matchMedia('(prefers-color-scheme: dark)')
function paint() {
  const p = state.value
  if (!p) return
  locale.value = p.language || 'system'
  dark.value = p.theme === 'system' ? scheme.matches : p.theme !== 'light'
  const root = document.documentElement
  root.lang = languageTag.value
}
let stateTicket = 0
async function syncState() {
  const ticket = ++stateTicket
  try {
    const data = await invoke<DashboardState>('dashboard_state')
    if (ticket !== stateTicket) return
    if (!data.visible) rateBatch.value = []
    // 只有本窗可写这些设置，后续额度事件的旧快照不回填用户刚做的选择。
    if (!state.value) options.value = committed = data.options
    state.value = data
    accountError.value = false
    paint()
    updateDate()
  } catch {
    if (ticket === stateTicket) accountError.value = true
  }
}
const loading = ref(true)
const warning = ref('')
const visiblePeriods = computed<DashboardPeriod[]>(() => {
  if (options.value.follow_periods) return overviewPeriodKeys
  const choices = dashboardChoices.filter(key => options.value.periods.includes(key))
  return choices.length ? choices : dashboardChoices
})
const selected = ref<DashboardPeriod>(history.state?.period || 'today')
const period = computed(() => visiblePeriods.value.includes(selected.value) ? selected.value : visiblePeriods.value[0])
const showQuotas = computed(() => options.value.show_quotas && (
  accountError.value || !state.value?.accounts.length || state.value.accounts.some(a => !options.value.hidden_cards.includes(a.key))
))
const byModel = ref(false)
const bySession = ref(false)
const trends = ref(false)
const analysis = shallowRef<DirectSession | undefined>(history.state?.recent)
function back() {
  history.replaceState({ period: period.value }, '', '#dashboard')
  location.reload()
}
function drag(e: MouseEvent) {
  if (options.value.window === 'desktop' || e.button !== 0 || (e.target as Element).closest('button,select,input,nav,section')) return
  if (e.detail === 2) void getCurrentWindow().toggleMaximize()
  else void getCurrentWindow().startDragging()
}
// 细环入口限定近七天，退出后仍回到仪表盘原有日期和视图。
const recentRange = computed(() => {
  const s = analysis.value
  return s?.start && s.end ? { start: s.start, end: s.end } : undefined
})
const stage = ref<'flow' | 'list' | 'heat'>('flow')
const heatmap = computed(() => stage.value === 'heat' || !report.value?.relations.length)
const range = computed(() => dashboardRange(period.value, dayKey()))
const date = computed(() => {
  const all = period.value === 'all'
  const { start, end } = all
    ? { start: report.value?.first_day, end: report.value?.last_day }
    : range.value
  if (!start || !end) return t('全部')
  return (all ? t('可用记录') + ' · ' : '') + (start === end ? start : start + ' – ' + end)
})
const partLabels = { input: '未缓存输入', read: '读缓存', write: '写缓存', output: '输出', unknown: '未分类' } as const
const anatomy = computed(() => {
  const data = report.value
  const segments: { key: string; label: string; tokens: number }[] = []
  let cacheHitRate: number | null = null
  if (data) {
    for (const key of Object.keys(partLabels) as (keyof Usage['parts'])[]) {
      const amount = data.parts[key]
      if (amount > 0) segments.push({ key, label: t(partLabels[key]), tokens: amount })
    }
    // Rust 只计入可确定缓存含义的请求。未分类部分不能反推成输入。
    if (data.eligible_input > 0) cacheHitRate = Math.min(1, Math.max(0, data.eligible_read / data.eligible_input))
  }
  return { segments, cacheHitRate }
})
const number = (v: number) => v.toLocaleString(languageTag.value)
const compact = (v: number) => v >= 10000 ? tokens(v) : number(v)
// 指标始终取整个所选范围，在年历翻页或查看某天时不改变。
const cards = computed(() => {
  const r = report.value
  if (!r) return []
  const summary = activitySummary(r.daily, r.models, range.value.end)
  const { activeDays, currentStreak, peakDayTokens, peakDates, favoriteModel } = summary
  const days = (n?: number) => n == null ? '—' : number(n) + ' ' + t('天')
  const peakLabel = peakDayTokens ? ' · ' + peakDates[0].slice(5) + (peakDates.length > 1 ? ' +' + (peakDates.length - 1) : '') : ''
  return [
    { key: 'activeDays', label: t('活跃日'), value: days(activeDays), hint: t('用量大于零的日期') },
    { key: 'currentStreak', label: t('连续天数'), value: days(currentStreak),
      hint: t('截至{date}').replace('{date}', range.value.end) + ' · ' + t('仅计连续有用量的日期') },
    { key: 'peakDayTokens', label: t('单日峰值') + peakLabel, value: peakDayTokens == null ? '—' : compact(peakDayTokens),
      hint: peakDayTokens == null ? t('暂无记录') : number(peakDayTokens) + ' Token · ' + peakDates.join('、') },
    { key: 'favoriteModel', label: t('常用模型'), value: favoriteModel || '—',
      hint: favoriteModel ? favoriteModel + ' · ' + number(r.models[favoriteModel].total) + ' Token' : t('暂无记录') },
    { key: 'calls', label: t('请求数'), value: r.first_day ? number(r.totals.calls) : '—', hint: date.value },
  ]
})
const ribbon = computed(() => {
  const data = report.value
  if (!data || options.value.ribbon === 'tokens') {
    return anatomy.value.segments.map(segment => ({ ...segment, weight: segment.tokens, color: '' }))
  }
  const totals = new Map<string, number>()
  for (const [key, item] of Object.entries(data.tools)) {
    if (item.total > 0) totals.set(key, item.total)
  }
  // 只给最多八个工具分段。权重取千分位，图例保留完整数值。
  return rankedTools(totals).slice(0, 8).map(tool => ({
    ...tool, label: local[tool.key] || tool.key,
    weight: Math.max(1, Math.round(tool.tokens / data.totals.total * 1000)),
  }))
})
const sources = computed(() => collectorNote(report.value?.collectors, local, t))
let sequence = 0
async function reload() {
  const ticket = ++sequence
  // 详情打开时保留背后的仪表盘与滚动位置，刷新后由新快照重新查询。
  if (!analysis.value) report.value = undefined
  loading.value = true
  warning.value = ''
  try {
    const result = await invoke<Usage>('dashboard_report', { ...range.value })
    if (result.recent && !disposed) analysis.value = result.recent
    if (ticket === sequence) report.value = result
  } catch (err) {
    if (ticket !== sequence) return
    analysis.value = undefined
    report.value = undefined
    warning.value = err === '请在仪表盘刷新本机记录' ? err : '刷新失败，请重试'
  } finally {
    if (ticket === sequence) loading.value = false
  }
}

const stop: (() => void)[] = []
let disposed = false
let nextChange: number
function updateDate() {
  now.value = Date.now()
  const next = new Date(now.value)
  next.setHours(24, 0, 0, 0)
  // 只在本地换日、缓存逾期或额度重置时更新显示，不定时访问平台。
  let when = next.getTime()
  for (const { data, interval } of state.value?.accounts ?? []) {
    if (!data) continue
    for (const at of [data.at + 2 * interval, ...data.windows.map(q => q.reset ?? 0)]) {
      if (at * 1000 > now.value) when = Math.min(when, at * 1000)
    }
  }
  clearTimeout(nextChange)
  nextChange = window.setTimeout(updateDate, Math.ceil(when - now.value))
}
// 先恢复窗口设置，避免已隐藏「今日」时重复查询一份无用的报表。
const ready = ref(false)
function refreshImage() {
  return loadBackground(options.value.backdrop === 'inherit')
}
watch(() => options.value.backdrop, () => { if (ready.value) void refreshImage() })
watch([ready, range], () => { if (ready.value) void reload() })
onMounted(async () => {
  for (const [event, fn] of [['dashboard-usage', reload], ['dashboard-state', syncState], ['background-changed', refreshImage]] as const) {
    const off = await listen(event, () => void fn())
    if (disposed) return off()
    stop.push(off)
  }
  const off = await listen<RatePoint[]>('dashboard-rate', event => { rateBatch.value = event.payload })
  if (disposed) return off()
  stop.push(off)
  scheme.addEventListener('change', paint)
  window.addEventListener('focus', updateDate)
  await syncState()
  if (!disposed) void refreshImage()
  if (!disposed) ready.value = true
  if (!disposed && history.state?.recent) void invoke('dashboard_ready').catch(() => { failed.value = true })
})
function release() {
  if (disposed) return
  disposed = true
  sequence++
  stateTicket++
  clearTimeout(nextChange)
  scheme.removeEventListener('change', paint)
  window.removeEventListener('focus', updateDate)
  window.removeEventListener('pagehide', release)
  stop.forEach(fn => fn())
}
window.addEventListener('pagehide', release)
onUnmounted(release)
</script>

<template>
  <div class="dash">
    <header @mousedown="drag">
      <div class="views periods" role="group" :aria-label="t('仪表盘视图')">
        <button :title="t('仪表盘')" @click="back"><ArrowLeft /></button>
        <button :aria-pressed="!trends" @click="trends = false">{{ t('总览') }}</button>
        <button :aria-pressed="trends" @click="trends = true">{{ t('趋势') }}</button>
      </div>
      <nav class="periods" :aria-label="t('统计范围')">
        <button v-for="key in visiblePeriods" :key="key"
          :aria-pressed="key === period" @click="selected = key">{{ t(dashboardPeriods[key]) }}</button>
      </nav>
      <div class="updated">
        <span v-if="report">{{ t('本机快照') }} {{ clock(report.last_scan) }}</span>
        <button :title="t('重新读取快照')" :disabled="loading" @click="reload(); syncState()"><RefreshCw /></button>
        <DashboardSettings v-if="state" :options="options" :periods="visiblePeriods" :accounts="state.accounts"
          :failed="failed" @change="save" @reset="save(defaults)" />
        <button :title="t('最小化')" @click="getCurrentWindow().minimize()"><Minus /></button>
        <button :title="t('关闭')" @click="getCurrentWindow().close()"><X /></button>
      </div>
    </header>
    <DashboardTrends v-show="trends" :range="range" :report="trends ? report : undefined" :warning="warning" @retry="reload" />
    <div v-show="!trends" class="workspace" :class="{ single: !showQuotas }">
      <div class="usage" :aria-busy="loading">
        <section v-if="warning || !report" class="surface blank" role="status">
          <Database />
          <span>{{ t(warning || '正在读取本机用量…') }}</span>
          <button v-if="warning" class="outline" @click="reload">{{ t('重试') }}</button>
        </section>
        <template v-else>
          <section class="surface hero">
            <div class="eyebrow"><b>TOTAL TOKENS</b><span>{{ date }}</span></div>
            <div class="hero-body">
              <div>
                <div class="reading">
                  <strong class="total">{{ report.first_day ? number(report.totals.total) : '—' }}</strong>
                  <span v-if="report.totals.total >= 10000">≈ {{ compact(report.totals.total) }}</span>
                </div>
                <div v-if="report.totals.total && (report.totals.usd != null || report.totals.unpriced_tokens)" class="cost">
                  {{ t('本机估价') }}
                  <template v-if="report.totals.total !== report.totals.unpriced_tokens">
                    USD {{ costText(report.totals.priced_usd ?? report.totals.usd ?? 0, languageTag) }}
                  </template>
                  <template v-else>—</template>
                  <template v-if="report.totals.unpriced_tokens"> · {{ t('缺价') }} {{ compact(report.totals.unpriced_tokens) }} Token</template>
                </div>
              </div>
            </div>
            <div class="ribbon" aria-hidden="true">
              <i v-for="s in ribbon" :key="s.key" :class="s.key"
                :style="{ '--seg-weight': s.weight, backgroundColor: s.color }" :title="s.label + ' · ' + number(s.tokens)" />
            </div>
            <div class="legend" :aria-label="t(options.ribbon === 'tools' ? 'AI 工具' : 'Token 构成')">
              <span v-for="s in ribbon" :key="s.key" :title="s.label + ' · ' + number(s.tokens)">
                <i :class="s.key" :style="{ backgroundColor: s.color }" />{{ s.label }} <b>{{ compact(s.tokens) }}</b>
              </span>
              <span class="hit"><Zap />{{ t('缓存命中率') }}
                <b>{{ anatomy.cacheHitRate == null ? '—' : (anatomy.cacheHitRate * 100).toFixed(1) + '%' }}</b>
              </span>
            </div>
          </section>
          <section class="surface stage" :class="{ flow: !heatmap }" :aria-label="t(heatmap ? '活动热力图' : '用量流向')">
            <div class="between flow-head">
              <h2 v-if="heatmap"><CalendarDays />{{ t('活动热力图') }}</h2>
              <h2 v-else><GitFork class="fork" />{{ t('用量流向') }}
                <small v-if="stage === 'flow'">{{ t('关系示意，非实时状态') }}</small>
              </h2>
              <div class="periods" role="group" :aria-label="t('活动视图')">
                <button :disabled="!report.relations.length" :aria-pressed="!heatmap && stage === 'flow'" @click="stage = 'flow'">{{ t('流向图') }}</button>
                <button :disabled="!report.relations.length" :aria-pressed="!heatmap && stage === 'list'" @click="stage = 'list'">{{ t('关联列表') }}</button>
                <button :aria-pressed="heatmap" @click="stage = 'heat'">{{ t('热力图') }}</button>
                <button v-if="report.relations.length" class="sessions-link" @click="analysis = {}">{{ t('会话分析') }}</button>
              </div>
            </div>
            <ActivityHeatmap v-if="heatmap" :daily="report.daily" :range="range" :first-day="report.first_day" />
            <UsageFlow v-else :relations="report.relations" :options="options" :shown="!!state?.visible && !analysis && !trends"
              :list="stage === 'list'" @inspect="analysis = $event" />
          </section>
          <section class="surface summary" :aria-label="t('关键指标')">
            <div class="between summary-head">
              <b>{{ t('关键指标') }} · {{ t(dashboardPeriods[period]) }}</b>
              <span>{{ date }}</span>
            </div>
            <div class="dash-cards">
              <div v-for="card in cards" :key="card.key" class="dash-card" :data-stat="card.key" :title="card.hint">
                <strong class="dash-card-v">{{ card.value }}</strong>
                <span class="dash-card-k">{{ card.label }}</span>
              </div>
            </div>
          </section>
          <div v-if="report.totals.calls" class="rankings">
            <UsageRanking v-model="byModel" :title="t('用量归属')" :tools="report.tools" :models="report.models"
              :total="report.totals.total" :relations="report.relations" @inspect="analysis = $event" />
            <UsageRanking v-model="bySession" :title="t('本机活动')" :projects="report.projects" :sessions="report.sessions"
              :total="report.totals.total" :relations="report.relations" @inspect="analysis = $event" />
          </div>
          <div class="source-info">
            <div><Info />{{ t('仅统计本机记录。') }}</div>
            <span class="narrow-time">{{ t('本机快照') }} {{ clock(report.last_scan) }}</span>
            <span v-if="report.issues">{{ report.issues }} {{ t('项读取异常') }}</span>
            <span v-if="sources">{{ sources }}</span>
          </div>
        </template>
      </div>
      <div v-if="showQuotas || options.show_velocity" class="sidebar">
        <LiveRate v-if="options.show_velocity" :batch="rateBatch" :visible="!!state?.visible" />
        <CurrentLimits v-if="showQuotas" :options="options" :state="state" :failed="accountError" />
      </div>
    </div>
    <SessionAnalysis v-if="analysis && report" :key="analysis.session_key" :selection="analysis" :range="recentRange ?? range"
      :date="recentRange ? recentRange.start + ' – ' + recentRange.end : date"
      :last-scan="report.last_scan" :snapshot-id="report.snapshot_id" :relations="report.relations" @close="analysis = undefined" />
  </div>
</template>

<style scoped>
/* 本机报表的侧栏、页签和图表共用这一套字号与留白。 */
.dash {
  --gap: 14px;
  --gutter: 22px;
  --report-caption: calc(10.5px * var(--ui-scale));
  --report-label: calc(11px * var(--ui-scale));
  --report-title: calc(13px * var(--ui-scale));
  --report-tiny: calc(10px * var(--ui-scale));
  --blue: #64acf1;
  --surface: #ffffff09;
  --border: #ffffff1c;
  --selection: #ffffff21;
  --muted: #b7bbc3;
  --canvas: linear-gradient(160deg, #191d24, var(--bg) 54%, #211e21);
  color: var(--text);
  font: calc(12px * var(--ui-scale))/1.5 'Segoe UI', 'Microsoft YaHei UI', sans-serif;
  font-variant-numeric: tabular-nums;
  background: var(--canvas);
  block-size: 100vh;
  overflow: auto;
}
[data-theme=light] .dash {
  --text: #1f1e1c;
  --value: var(--text);
  --muted: #595b60;
  --surface: #20232b05;
  --border: #20232b17;
  --selection: #161b2215;
  --canvas: linear-gradient(170deg, #f4f8fb, #f7f7f7 45%, #fbf4ef);
}
[data-preset=classic] .dash { --surface:#ffffff0a; --canvas:var(--bg); }
[data-material=glass] .dash { --canvas:var(--window-glass); }
[data-material=basic] .dash { --canvas:var(--glass); }
[data-material=solid] .dash { --canvas:var(--bg); }
:is([data-palette],[data-frosted]) .dash { --value:inherit; --text:inherit; --muted:inherit; }
[data-palette] .dash { --blue:var(--chart-color); }
[data-frosted] .dash { isolation:isolate; --border:var(--line); --surface:var(--card); }

.dash > :is(header,.workspace,.trends) {
  inline-size: 100%;
  max-inline-size: 1380px;
  margin-inline: auto;
  padding-inline: var(--gutter);
}
.workspace, .usage, .sidebar, .rankings {
  display: grid;
  gap: var(--gap);
  min-inline-size: 0;
}
.workspace, .usage, .sidebar { align-items:start; }
.workspace {
  grid-template-columns: minmax(0,1.85fr) minmax(292px,.95fr);
  padding-block-end: 22px;
}
.rankings { grid-template-columns:repeat(2,minmax(0,1fr)); }
.sidebar:has(.velocity) { --velocity-space:170px; }
.workspace.single:not(:has(.velocity)) { grid-template-columns:minmax(0,1fr); }
/* 仅显示速率时，让速率与主数值并排，下方整行留给图表。 */
@media (min-width:661px) {
  .single:has(.velocity) > .usage { display:contents; }
  .single > .sidebar { grid-area:1 / 2; }
  .single > .usage > :not(.hero,.blank) { grid-column:1 / -1; }
}
.narrow-time { display:none; }
@media (max-width:960px) {
  .workspace { grid-template-columns:minmax(0,1fr) minmax(242px,35%); }
  .rankings { grid-template-columns:minmax(0,1fr); }
  .updated > span { display:none; }
  .narrow-time { display:block; }
}
@media (max-width:760px) {
  .dash { --gutter:12px; }
  .dash > header { grid-template-columns:auto 1fr auto; }
}
@media (max-width:660px) {
  .workspace { grid-template-columns:minmax(0,1fr); }
  .sidebar:has(.velocity) { grid-row:1; }
}

.dash :deep(.surface) {
  min-inline-size: 0;
  border: 1px solid var(--border);
  background-color: var(--surface);
  border-radius: var(--gap);
  padding: var(--report-inset,16px 18px);
}
[data-frosted][data-material=glass] .dash :deep(.surface) { border:0; }
header {
  display:grid;
  grid-template-columns:1fr auto 1fr;
  padding-block:10px;
  align-items:center;
  min-block-size:56px;
  gap:10px;
}
.views { justify-self:start; }
.views svg { inline-size:15px; block-size:15px; stroke-width:2.5; }
.updated { grid-column:3; justify-content:end; gap:10px; }
.updated > button {
  padding:0;
  inline-size:28px;
  block-size:28px;
  background:var(--control);
  color:var(--text);
}
.updated svg, .flow-head svg { inline-size:14px; block-size:14px; }
.updated, .flow-head h2, .eyebrow, .legend span, .source-info div {
  display:flex;
  align-items:center;
}
.dash :deep(.periods) {
  display:flex;
  flex-flow:row wrap;
  justify-content:center;
  gap:1px;
  padding:2px;
  background:var(--control);
  border-radius:9px;
  border:1px solid var(--border);
}
.dash :deep(.periods button) {
  height:var(--period-height,26px);
  padding-inline:var(--period-side,clamp(7px,.92vw,14px));
  border-radius:6px;
  color:var(--muted);
  font-size:var(--report-label);
}
.dash :deep(.periods [aria-pressed=true]) {
  box-shadow:inset 0 0 0 1px var(--border);
  background:var(--selection);
  color:var(--text);
}
.flow-head { --period-height:22px; --period-side:8px; }
.flow-head, .summary-head { flex-wrap:wrap; gap:6px; }
.flow-head { margin-block-end:10px; }
.flow-head h2 { margin:0; gap:7px; font-size:var(--report-title); font-weight:600; }
.flow-head small { color:var(--muted); font-size:var(--report-caption); font-weight:400; }
.flow-head .fork { transform:rotate(90deg); }
.sessions-link { color:var(--link); font-weight:600; }

.hero, .blank, .dash-card { display:flex; flex-direction:column; }
.hero { justify-content:space-between; gap:9px; }
.hero-body, .reading, .legend { display:flex; }
.hero-body, .eyebrow { justify-content:space-between; gap:8px; min-height:18px; }
.eyebrow, .hero-body, .reading, .legend { flex-wrap:wrap; }
.updated, .eyebrow, .cost, .legend, .source-info, .summary-head, .reading span {
  color:var(--muted);
  font-size:var(--report-label);
}
.eyebrow b { color:inherit; letter-spacing:.07em; }
.hero-body { align-items:flex-end; }
.reading, .legend { align-items:baseline; }
.reading { gap:2px 10px; }
.reading span { font-size:var(--report-title); }
.total {
  user-select:text;
  overflow-wrap:anywhere;
  letter-spacing:-.025em;
  font-weight:600;
  font-size:clamp(30px,3.6vw,46px);
  line-height:1.12;
}
.cost { margin-block-start:4px; }
.legend { gap:4px var(--gap); }
.legend span, .source-info div { gap:6px; }
.hit { margin-inline-start:auto; }
.legend svg, .source-info svg { inline-size:13px; block-size:13px; }
.ribbon {
  display:flex;
  gap:2px;
  overflow:hidden;
  margin-block-start:5px;
  background:var(--control);
  block-size:6.5px;
  border-radius:999px;
}
.legend i, .ribbon i { border-radius:2px; }
.legend i { inline-size:6px; block-size:6px; }
.ribbon i { flex:var(--seg-weight,1) 0 0%; min-inline-size:3px; }
.input { background-color:#69b4f6; }
.read { background-color:var(--green); }
.write { background-color:#ab8af0; }
.output { background-color:#fc9859; }
.unknown { background-color:var(--muted); }

.summary { --report-inset:11px 0 13px; container-type:inline-size; }
.summary-head { padding-inline:16px; padding-block-end:10px; }
.dash-cards {
  display:grid;
  grid-template-columns:repeat(2,1fr) 1.45fr 1.65fr 1fr;
  --summary-value:17px;
}
.dash-card, .blank {
  align-items:center;
  justify-content:center;
}
.dash-card {
  position:relative;
  min-width:0;
  gap:5px;
  padding:2px clamp(8px,1vw,14px);
}
.dash-card:not(:first-child)::before {
  content:'';
  position:absolute;
  inset:0 auto 0 0;
  margin-block:auto;
  width:1px;
  height:28px;
  background-color:var(--border);
}
.dash-card > * { overflow:hidden; white-space:nowrap; text-overflow:ellipsis; max-inline-size:100%; }
.dash-card-v { font-size:calc(var(--summary-value) * var(--ui-scale)); font-weight:650; line-height:1.15; }
.dash-card-k { font-size:var(--report-caption); letter-spacing:.01em; color:var(--muted); }
/* 侧栏开关也会改变卡片宽度，因此看容器宽度而不是屏幕宽度。 */
@container (max-width:600px) {
  .dash-cards { grid-template-columns:repeat(3,minmax(0,1fr)); row-gap:10px; --summary-value:15px; }
  .dash-card[data-stat=favoriteModel] { grid-column:span 2; }
  .dash-card[data-stat=favoriteModel]::before { display:none; }
}
.source-info { display:grid; gap:3px; padding-inline:4px; }
.source-info > span { padding-inline-start:19px; }
.blank { gap:12px; color:var(--muted); min-height:172px; }
.blank > svg { width:24px; height:24px; }

/* 日历和连线提示共用相同的窗口坐标系，外观与控件上的焦点状态分离。 */
.dash :deep(:is(.flow-tip,.heat-tip)) {
  position:fixed;
  display:grid;
  padding:9px 12px;
  border-radius:9px;
  font-size:var(--report-label);
  background:var(--popup);
  box-shadow:0 4px 12px var(--shadow);
  border:1px solid var(--stroke);
  pointer-events:none;
}
</style>
