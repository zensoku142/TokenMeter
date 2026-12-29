<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, shallowReactive, shallowRef, watch, watchEffect } from 'vue'
import { invoke } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'
import { getCurrentWindow } from '@tauri-apps/api/window'
import { RefreshCw, ArrowLeft, X, Minus, Zap, Database, Info, CalendarDays, GitFork } from '@lucide/vue'
import { languageTag, locale, t } from '../i18n'
import { dark, dayKey, local, now } from '../state'
import { clock, tokens } from '../metrics'
import {
  activitySummary, collectorNote, dashboardChoices, dashboardPeriods, dashboardRange, overviewPeriodKeys,
  sourceColors, type DashboardPeriod,
} from '../overview'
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
const saved = shallowRef(defaults)
type Change = (current: DashboardOptions) => Partial<DashboardOptions>
const pending = shallowReactive<Change[]>([])
const options = computed(() => pending.reduce((current, change) => ({ ...current, ...change(current) }), saved.value))
const failed = ref(false)
// 移植 dashboard.js 的顺序保存。预览叠加在最近一次成功值上，失败只撤回对应的改动。
async function save(patch: Partial<DashboardOptions> | Change) {
  failed.value = false
  if (pending.push(typeof patch === 'function' ? patch : () => patch) !== 1) return
  while (pending.length) {
    const next = { ...saved.value, ...pending[0](saved.value) }
    try {
      await invoke('save_dashboard_settings', { options: next })
      // 原生快照按实际材质返回经典或深色的等级，切换后重新取一次。
      const p = state.value
      if (p?.theme === 'classic' && isFrosted(p, next.backdrop) !== isFrosted(p, saved.value.backdrop)) void syncState()
      saved.value = next
      if (!next.show_velocity) rateBatch.value = []
    } catch {
      failed.value = true
    } finally {
      pending.shift()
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
    if (!state.value) saved.value = data.options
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
// 移植 Token Monitor v0.111.0 dashboardUsage.js 的 computeTokenAnatomy。
// Rust 按笔剔除了含义不确定的缓存，不能从总量倒推输入或命中率。
const anatomy = computed(() => {
  const r = report.value
  if (!r) return { segments: [], cacheHitRate: null }
  const { input, read, write, output, unknown } = r.parts
  const rawSegments = [
    { key: 'input', label: t('未缓存输入'), tokens: input },
    { key: 'read', label: t('读缓存'), tokens: read },
    { key: 'write', label: t('写缓存'), tokens: write },
    { key: 'output', label: t('输出'), tokens: output },
    { key: 'unknown', label: t('未分类'), tokens: unknown },
  ]
  const segments = rawSegments.filter(s => s.tokens > 0)
  const cacheHitRate = r.eligible_input > 0 ? Math.max(0, Math.min(1, r.eligible_read / r.eligible_input)) : null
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
// 沿用 renderHero 的工具分段权重，图例仍列出各自的精确读数。
const ribbon = computed(() => {
  const r = report.value
  if (!r || options.value.ribbon === 'tokens')
    return anatomy.value.segments.map(s => ({ ...s, weight: s.tokens, color: '' }))
  return Object.entries(r.tools)
    .filter(([, item]) => item.total > 0)
    .sort((a, b) => b[1].total - a[1].total || a[0].localeCompare(b[0]))
    .slice(0, 8)
    .map(([key, item], index) => ({
      key, label: local[key] || key, tokens: item.total, color: sourceColors[index % sourceColors.length],
      weight: Math.max(1, Math.round(item.total / r.totals.total * 1000)),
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
/* 移植 Token Monitor v0.111.0 dashboard.css，配色跟随本机预设。MIT 许可见 third_party/token-monitor。 */
.dash {
  --blue: #64acf1;
  --gap: 14px;
  --muted: #b7bbc3;
  --border: #ffffff1c;
  --selection: #ffffff21;
  --surface: #ffffff09;
  --canvas: linear-gradient(160deg, #191d24, var(--bg) 54%, #211e21);
  height: 100vh;
  overflow: auto;
  color: var(--text);
  background: var(--canvas);
  font: calc(12px * var(--ui-scale))/1.5 'Segoe UI', 'Microsoft YaHei UI', sans-serif;
  font-variant-numeric: tabular-nums;
}
[data-theme='light'] .dash {
  --text: #1f1e1c;
  --value: #1f1e1c;
  --muted: #595b60;
  --border: #20232b17;
  --surface: #20232b05;
  --selection: #161b2215;
  --canvas: linear-gradient(170deg, #f4f8fb 0%, #f7f7f7 45%, #fbf4ef 100%);
}
[data-preset='classic'] .dash {
  --canvas: var(--bg);
  --surface: #ffffff0a;
}
[data-material='glass'] .dash { --canvas: var(--window-glass); }
[data-material='basic'] .dash { --canvas: var(--glass); }
[data-material='solid'] .dash { --canvas: var(--bg); }
[data-palette] .dash, [data-frosted] .dash {
  --text: inherit;
  --value: inherit;
  --muted: inherit;
}
[data-palette] .dash { --blue: var(--chart-color); }
[data-frosted] .dash {
  --surface: var(--card);
  --border: var(--line);
  isolation: isolate;
}
.workspace.single:not(:has(.velocity)) { grid-template-columns: minmax(0, 1fr); }
@media (min-width: 661px) {
  .workspace.single:has(.velocity) .usage { display: contents; }
  .workspace.single .sidebar { grid-area: 1 / 2; }
  .workspace.single .usage > :not(.hero, .blank) { grid-column: 1 / -1; }
}
@media (max-width: 660px) {
  .sidebar:has(.velocity) { grid-row: 1; }
}
.sidebar:has(.velocity) { --velocity-space: 170px; }
.dash > header, .workspace, .dash > .trends {
  width: min(100%, 1380px);
  margin: 0 auto;
  padding-inline: 22px;
}
header {
  display: grid;
  align-items: center;
  grid-template-columns: 1fr auto 1fr;
  gap: 10px;
  min-height: 56px;
  padding-block: 10px;
}
.updated, .reading, .legend, .legend span, .source-info div {
  display: flex;
  align-items: center;
  gap: 6px;
}
.views { justify-self: start; }
.views svg { width: 15px; height: 15px; stroke-width: 2.5; }
.updated {
  grid-column: 3;
  justify-content: end;
  font-size: calc(11px * var(--ui-scale));
  color: var(--muted);
  gap: 10px;
}
.updated > button {
  height: 28px;
  width: 28px;
  padding: 0;
  color: var(--text);
  background: var(--control);
}
.updated svg { width: 14px; height: 14px; }
.workspace, .usage, .sidebar {
  display: grid;
  gap: var(--gap);
  align-items: start;
  min-width: 0;
}
.workspace {
  padding-bottom: 22px;
  grid-template-columns: minmax(0, 1.85fr) minmax(292px, .95fr);
}
.dash :deep(.surface) {
  min-width: 0;
  padding: 16px 18px;
  border-radius: 14px;
  background: var(--surface);
  border: 1px solid var(--border);
}
[data-frosted][data-material='glass'] .dash :deep(.surface) { border: 0; }
.dash :deep(.periods) {
  display: flex;
  flex-wrap: wrap;
  border: 1px solid var(--border);
  border-radius: 9px;
  padding: 2px;
  background: var(--control);
  gap: 1px;
  justify-content: center;
}
.dash :deep(.periods button) {
  padding-inline: clamp(7px, .92vw, 14px);
  height: 26px;
  font-size: calc(11px * var(--ui-scale));
  border-radius: 6px;
  color: var(--muted);
}
.dash :deep(.periods [aria-pressed='true']) {
  background: var(--selection);
  color: var(--text);
  box-shadow: inset 0 0 0 1px var(--border);
}
.flow-head { flex-wrap: wrap; gap: 6px; margin-bottom: 10px; }
.flow-head h2 { display: flex; align-items: center; gap: 7px; font-size: calc(13px * var(--ui-scale)); font-weight: 600; margin: 0; }
.flow-head small { font-size: calc(10.5px * var(--ui-scale)); color: var(--muted); font-weight: 400; }
.flow-head svg { width: 14px; height: 14px; }
.flow-head .fork { transform: rotate(90deg); }
.flow-head .periods button { height: 22px; padding-inline: 8px; }
.sessions-link { color: var(--link); font-weight: 600; }
.hero {
  display: flex;
  flex-direction: column;
  justify-content: space-between;
  gap: 9px;
}
.eyebrow, .hero-body {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  min-height: 18px;
  flex-wrap: wrap;
}
.eyebrow, .eyebrow b, .reading span, .cost, .legend, .source-info {
  font-size: calc(11px * var(--ui-scale));
  color: var(--muted);
}
.eyebrow b { letter-spacing: .07em; }
.hero-body { align-items: flex-end; }
.reading { align-items: baseline; flex-wrap: wrap; gap: 2px 10px; }
.total {
  font-size: clamp(30px, 3.6vw, 46px);
  line-height: 1.12;
  font-weight: 600;
  letter-spacing: -.025em;
  overflow-wrap: anywhere;
  user-select: text;
}
.reading span { font-size: calc(13px * var(--ui-scale)); }
.cost { margin-top: 4px; }
.legend svg, .source-info svg { width: 13px; height: 13px; }
.legend { align-items: baseline; flex-wrap: wrap; gap: 4px 14px; }
.ribbon {
  display: flex;
  height: 6.5px;
  width: 100%;
  border-radius: 999px;
  overflow: hidden;
  gap: 2px;
  margin-top: 5px;
  background: var(--control);
}
.ribbon i {
  height: 100%;
  min-width: 3px;
  border-radius: 2px;
  flex: var(--seg-weight, 1) 0 0%;
}
.legend i { width: 6px; height: 6px; border-radius: 2px; }
.input { background: #69b4f6; }
.read { background: var(--green); }
.write { background: #ab8af0; }
.output { background: #fc9859; }
.unknown { background: var(--muted); }
/* Token Monitor dashboard.css 的指标带，常用模型和峰值日期预留更多空间。 */
.dash .surface.summary { padding: 11px 0 13px; container-type: inline-size; }
.summary-head { padding: 0 16px 10px; gap: 6px; flex-wrap: wrap; font-size: calc(11px * var(--ui-scale)); color: var(--muted); }
.dash-cards { display: grid; grid-template-columns: 1fr 1fr 1.45fr 1.65fr 1fr; }
.dash-card {
  position: relative;
  min-width: 0;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 5px;
  padding: 2px clamp(8px, 1vw, 14px);
}
.dash-card + .dash-card::before {
  content: '';
  position: absolute;
  left: 0;
  top: 50%;
  transform: translateY(-50%);
  width: 1px;
  height: 28px;
  background: var(--border);
}
.dash-card-v, .dash-card-k {
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  max-width: 100%;
}
.dash-card-v { font-size: calc(17px * var(--ui-scale)); font-weight: 650; line-height: 1.15; }
.dash-card-k { font-size: calc(10.5px * var(--ui-scale)); color: var(--muted); letter-spacing: .01em; }
@container (max-width: 600px) {
  .dash-cards { grid-template-columns: repeat(3, minmax(0, 1fr)); row-gap: 10px; }
  .dash-card:nth-child(4) { grid-column: span 2; }
  .dash-card:nth-child(4)::before { display: none; }
  .dash-card-v { font-size: calc(15px * var(--ui-scale)); }
}
.rankings {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: var(--gap);
}
.narrow-time { display: none; }
@media (max-width: 960px) {
  .rankings { grid-template-columns: minmax(0, 1fr); }
  .workspace { grid-template-columns: minmax(0, 1fr) minmax(242px, 35%); }
  .updated span { display: none; }
  .narrow-time { display: block; }
}
@media (max-width: 760px) {
  .dash > header, .workspace, .dash > .trends { padding-inline: 12px; }
  header { grid-template-columns: auto 1fr auto; }
}
@media (max-width: 660px) {
  .workspace { grid-template-columns: minmax(0, 1fr); }
}
.hit { margin-inline-start: auto; }
.source-info { display: grid; gap: 3px; padding-inline: 4px; }
.source-info > span { padding-left: 19px; }
.blank {
  min-height: 172px;
  display: flex;
  align-items: center;
  justify-content: center;
  flex-direction: column;
  gap: 12px;
  color: var(--muted);
}
.blank > svg { width: 24px; height: 24px; }
</style>
