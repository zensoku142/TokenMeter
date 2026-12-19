<script setup lang="ts">
import { languageTag, t } from '../i18n'
import { computed, onMounted, onUnmounted, reactive, ref, shallowRef, watch } from 'vue'
import { invoke } from '@tauri-apps/api/core'
import { tokens } from '../metrics'
import { timeLabel } from '../activity'
import { open } from '@tauri-apps/plugin-dialog'
import { ChevronLeft, ChevronRight, FolderOpen, Download } from '@lucide/vue'
import { analyticalDate, analyticsFilter, local, notify, prefs, save, interval } from '../state'
import type { Report, Totals } from '../types'
function date(offset = 0) {
  const d = new Date()
  d.setDate(d.getDate() + offset)
  return [
    d.getFullYear(),
    String(d.getMonth() + 1).padStart(2, '0'),
    String(d.getDate()).padStart(2, '0'),
  ].join('-')
}
const filter = reactive({
  provider: '',
  model: '',
  project: '',
  start: date(-6),
  end: date(),
  interval: interval.value,
})
const emit = defineEmits<{ busy: [value: boolean] }>()
const recordPage = ref(0)
const view = ref('trend')
const mode = ref('trend')
const showExport = ref(false)
const report = shallowRef<Report>()
const busy = ref(false)
const exporting = ref(false)
const by = ref<'by_project' | 'by_model' | 'day' | 'session'>('by_model')
const dimension = computed(() =>
  view.value === 'groups' || (view.value === 'trend' && mode.value === 'rank')
    ? by.value.replace('by_', '')
    : view.value === 'trend' && mode.value === 'daily'
      ? 'daily_model'
      : '',
)
const period = ref(7)
const detail = ref('')
// 从平台的日历临时查看某天时，不把那一天或临时来源覆盖到本机统计原有的筛选。
function resumeFilters() {
  if (!analyticsFilter.value) return
  const { period: days, ...saved } = analyticsFilter.value
  Object.assign(filter, saved)
  period.value = days
  if (days >= 0) choosePeriod(days)
}
let fromPanel = !!analyticalDate.value
if (analyticalDate.value) {
  filter.provider = analyticalDate.value.provider
  detail.value = analyticalDate.value.day
  analyticalDate.value = undefined
} else resumeFilters()
let sequence = 0
function resetSource() {
  filter.model = ''
  filter.project = ''
  detail.value = ''
}
function choosePeriod(days: number) {
  if (days === -1) {
    period.value = -1
    detail.value = ''
    return
  }
  period.value = days
  detail.value = ''
  filter.start = days ? date(1 - days) : ''
  filter.end = date()
}
function parameters() {
  return detail.value ? { ...filter, start: detail.value, end: detail.value } : { ...filter }
}
async function load(page = 0) {
  recordPage.value = page
  const revision = ++sequence
  try {
    const result = await invoke<Report>('local_report', {
      filter: {
        ...parameters(),
        record_page: view.value === 'records' ? page : undefined,
        group: dimension.value,
      },
    })
    if (revision === sequence) report.value = result
  } catch (e) {
    if (revision === sequence) notify(e)
  }
}
async function scan() {
  if (busy.value) return
  busy.value = true
  try {
    await invoke('scan_usage', { roots: prefs.value.roots })
    await load(recordPage.value)
  } catch (e) {
    notify(e)
  } finally {
    busy.value = false
  }
}
async function download() {
  exporting.value = true
  try {
    if (await invoke<boolean>('export_usage', { filter: parameters() })) notify('已导出 Excel 文件')
  } catch (e) {
    notify(e)
  } finally {
    exporting.value = false
  }
}
// 筛选变化和页码归零只请求一次，翻页和重新扫描才显式传入页码。
watch([filter, detail, dimension, view], () => load())
watch(busy, (value) => emit('busy', value))
onMounted(async () => {
  window.addEventListener('scan', scan)
  await load()
  await scan()
})
onUnmounted(() => {
  if (!fromPanel || !detail.value) {
    const { provider, model, project, start, end } = filter
    analyticsFilter.value = { provider, model, project, start, end, period: period.value }
  }
  emit('busy', false)
  sequence++
  window.removeEventListener('scan', scan)
})
const total = computed(() => report.value?.totals)
const list = computed(() =>
  Object.entries(
    by.value === 'by_model' || by.value === 'by_project' ? report.value?.[by.value] || {} : {},
  ).sort(([, a], [, b]) => b.total - a.total),
)
const series = computed(() => {
  const r = report.value
  if (!r) return []
  if (mode.value === 'rank')
    return groups.value.slice(0, 10).map(({ label, p, provider }) => ({
      label: provider && !filter.provider ? (local[provider] || provider) + ' · ' + label : label,
      value: p.total,
    }))
  if (mode.value === 'daily')
    return Object.entries(r.grouped || {})
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([label, models]) => ({
        label,
        value: Math.max(0, ...Object.values(models).map((p) => p.total)),
      }))
  if (detail.value) {
    return Object.entries(r.minutes)
      .filter(([, p]) => p.total > 0)
      .sort(([a], [b]) => Number(a) - Number(b))
      .map(([m, p]) => ({ label: timeLabel(Number(m)), value: p.total }))
  }
  const keys =
    period.value > 0
      ? Array.from({ length: period.value }, (_, i) => date(i - period.value + 1))
      : Object.keys(r.daily)
  return keys.map((label) => ({ label, value: r.daily[label]?.total || 0 }))
})
const peak = computed(() => Math.max(1, ...series.value.map((v) => v.value)))
const columns = computed(() => {
  const v = total.value
  const rate = report.value?.eligible_input ?? v?.input
  const hits = report.value?.eligible_read ?? v?.read
  return [
    ['总 Token', v?.total],
    ['输入', v?.input],
    ['输出', v?.output],
    ['缓存命中率', rate && hits != null ? ((100 * hits) / rate).toFixed(1) + '%' : '--'],
  ] as const
})
function count(n?: number | string) {
  if (!total.value?.calls || n == null) return '--'
  return typeof n === 'number' && n >= 10000 ? tokens(n) : String(n)
}
const pages = computed(() => Math.max(1, Math.ceil((total.value?.calls || 0) / 50)))
const groups = computed(() => {
  const entries = Object.entries(report.value?.grouped || {})
  if (!entries.length) return list.value.map(([label, p]) => ({ provider: filter.provider, label, p }))
  return entries
    .flatMap(([provider, groups]) =>
      Object.entries(groups).map(([label, p]) => ({ provider, label, p })),
    )
    .sort((a, b) => b.p.total - a.p.total)
})
const modelNames = computed(() =>
  mode.value === 'daily'
    ? Object.keys(report.value?.by_model || {}).sort(
        (a, b) => report.value!.by_model[b].total - report.value!.by_model[a].total,
      )
    : [],
)
const palette = ['var(--accent)', '#28b080', '#ec8441', '#9156cc', '#d96482', '#4097b4']
const recordTime = computed(
  () =>
    new Intl.DateTimeFormat(languageTag.value, {
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).format,
)
async function selectRoot(key: string) {
  const dir = await open({ directory: true, multiple: false })
  if (dir) await save({ roots: { ...prefs.value.roots, [key]: dir } })
}
function toggleDay(label: string) {
  if (mode.value === 'rank' || detail.value) return
  detail.value = label
}
function restore() {
  detail.value = ''
  if (fromPanel) {
    fromPanel = false
    filter.provider = ''
    filter.project = ''
    filter.model = ''
    resumeFilters()
  }
}
</script>
<template>
  <section class="analytics">
    <div class="between">
      <h2>{{ t('本机统计') }}</h2>
      <button class="outline" :aria-expanded="showExport" @click="showExport = !showExport">
        {{ t('日志与导出') }}<ChevronRight v-if="!showExport" class="down" /><ChevronLeft v-else />
      </button>
    </div>
    <div v-if="showExport" class="card export">
      <div v-for="(dir, key) in prefs.roots" class="row" :key="key">
        <span>{{ key === 'antigravity' ? 'Gemini / Antigravity' : local[key] }}</span>
        <button class="clip push" @click="selectRoot(String(key))" :title="dir">
          <span class="clip">{{ dir }}</span
          ><FolderOpen />
        </button>
      </div>
      <div class="row end">
        <button class="outline" :disabled="busy" @click="scan">{{ t('重新扫描') }}</button>
        <button class="action" @click="download" :disabled="exporting || !total?.calls || busy">
          <Download />{{ t('导出 Excel') }}
        </button>
      </div>
    </div>
    <div class="filters">
      <select :aria-label="t('来源')" v-model="filter.provider" @change="resetSource">
        <option value="">{{ t('全部平台') }}</option>
        <option v-for="(label, k) in local" :key="k" :value="k">{{ label }}</option>
      </select>
      <select :aria-label="t('模型')" v-model="filter.model">
        <option value="">{{ t('全部模型') }}</option>
        <option v-for="model in report?.models" :key="model">{{ model }}</option>
      </select>
      <select
        :aria-label="t('日期')"
        :value="detail ? -1 : period"
        @change="choosePeriod(+($event.target as HTMLSelectElement).value)"
      >
        <option
          v-for="[days, label] in [
            [1, '今日'],
            [7, '最近 7 天'],
            [30, '最近 30 天'],
            [0, '全部'],
            [-1, '自定义'],
          ]"
          :key="days"
          :value="days"
        >
          {{ t(String(label)) }}
        </option>
      </select>
    </div>
    <div class="row" v-if="detail">
      <span>{{ detail }}</span
      ><button class="link push" @click="restore">{{ t('恢复筛选') }}</button>
    </div>
    <div class="row" v-else-if="period === -1">
      <input type="date" :aria-label="t('开始日期')" v-model="filter.start" :max="filter.end" />
      <span>{{ t('至') }}</span
      ><input
        type="date"
        :aria-label="t('结束日期')"
        v-model="filter.end"
        :min="filter.start"
        :max="date()"
      />
    </div>
    <div class="row dimension">
      <input
        class="project"
        type="search"
        :placeholder="t('筛选项目')"
        v-model="filter.project"
        list="projects"
      />
      <select
        v-if="view === 'groups' || (view === 'trend' && mode === 'rank')"
        v-model="by"
        :aria-label="t('分组')"
      >
        <option value="by_model">{{ t('模型') }}</option>
        <option value="by_project">{{ t('项目') }}</option>
        <option value="day">{{ t('日期') }}</option>
        <option value="session">{{ t('会话') }}</option>
      </select>
    </div>
    <datalist id="projects">
      <option v-for="p in report?.projects" :key="p" :value="p"></option>
    </datalist>
    <div class="cards">
      <div class="card" v-for="[label, value] in columns" :key="label">
        <small>{{ t(label) }}</small
        ><strong class="clip" :title="String(value ?? '')">{{ count(value) }}</strong>
      </div>
    </div>
    <div class="row analytic-tabs">
      <div class="segments">
        <button
          v-for="(label, id) in { trend: '趋势', groups: '分组汇总', records: '用量记录' }"
          :key="id"
          :class="{ selected: view === id }"
          @click="view = id"
        >
          {{ t(label) }}
        </button>
      </div>
      <select v-if="view === 'trend'" v-model="mode" class="push" :aria-label="t('图表')">
        <option value="trend">{{ t('用量趋势') }}</option>
        <option value="rank">{{ t('Top 排行') }}</option>
        <option value="daily">{{ t('按日模型对比') }}</option>
      </select>
    </div>
    <div v-if="view === 'trend'" class="plot">
      <p>
        {{
          !total?.calls
            ? t(busy ? '扫描中' : '暂无本机统计')
            : mode === 'daily'
              ? t('各模型每日 Token 使用量')
              : mode === 'rank'
                ? t('用量排行')
                : detail
                  ? t('分时用量')
                  : t('每日 Token')
        }}
      </p>
      <div class="row local-legend" v-if="mode === 'daily'">
        <small
          v-for="(label, i) in modelNames"
          :key="label"
          :style="{ color: palette[i % palette.length] }"
          >{{ label }}</small
        >
      </div>
      <div class="bars">
        <div v-for="n in 4" :key="n" class="tick" :style="{ bottom: n * 21.5 + '%' }">
          <span v-if="total?.calls">{{ count(Math.round((peak * n) / 4)) }}</span>
        </div>
        <div class="points">
          <button
            v-for="(item, i) in series"
            :key="item.label"
            :title="item.label + ' · ' + item.value.toLocaleString() + ' Token'"
            @click="toggleDay(item.label)"
          >
            <template v-if="mode === 'daily'">
              <i
                v-for="(label, j) in modelNames"
                :key="label"
                :style="{
                  height: ((report?.grouped?.[item.label]?.[label]?.total || 0) / peak) * 86 + '%',
                  background: palette[j % palette.length],
                  width: 72 / modelNames.length + '%',
                }"
                :title="
                  item.label +
                  ' · ' +
                  label +
                  ' · ' +
                  count(report?.grouped?.[item.label]?.[label]?.total || 0) +
                  ' Token'
                "
              />
            </template>
            <i v-else :style="{ height: (item.value / peak) * 86 + '%' }"></i>
            <small v-if="i % Math.max(1, Math.ceil(series.length / 8)) === 0">{{
              mode === 'rank' ? item.label : item.label.slice(-5)
            }}</small>
          </button>
        </div>
      </div>
    </div>
    <div class="table" v-else-if="view === 'groups'">
      <table>
        <thead>
          <tr>
            <th v-if="!filter.provider">{{ t('平台') }}</th>
            <th>{{ t('分组') }}</th>
            <th>Token</th>
            <th>{{ t('输入') }}</th>
            <th>{{ t('输出') }}</th>
            <th>{{ t('读缓存') }}</th>
            <th>{{ t('写缓存') }}</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="{ provider, label, p } in groups" :key="provider + label">
            <td v-if="!filter.provider">{{ local[provider] || '--' }}</td>
            <td class="clip" :title="label">{{ label || '--' }}</td>
            <td v-for="key in ['total', 'input', 'output', 'read', 'write'] as const" :key="key">
              {{ count(p[key]) }}
            </td>
          </tr>
        </tbody>
      </table>
    </div>
    <template v-else>
      <div class="table">
        <table>
          <thead>
            <tr>
              <th>{{ t('时间') }}</th>
              <th v-if="!filter.provider">{{ t('平台') }}</th>
              <th>{{ t('模型') }}</th>
              <th>Token</th>
              <th>{{ t('速度') }}</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="(r, i) in report?.records" :key="i">
              <td>{{ recordTime(r.at) }}</td>
              <td v-if="!filter.provider">{{ local[r.provider] }}</td>
              <td class="clip" :title="r.model">{{ r.model }}</td>
              <td>{{ count(r.total) }}</td>
              <td>{{ r.duration ? ((1000 * r.output) / r.duration).toFixed(1) : '—' }}</td>
            </tr>
          </tbody>
        </table>
      </div>
      <div class="row end">
        <button class="outline" :disabled="!recordPage" @click="load(recordPage - 1)"><ChevronLeft /></button
        >{{ recordPage + 1 }} / {{ pages
        }}<button class="outline" :disabled="recordPage >= pages - 1" @click="load(recordPage + 1)">
          <ChevronRight />
        </button>
      </div>
    </template>
    <div class="between status">
      <small>{{ t('本机日志 · 账户归属未知') }}</small>
      <small v-if="report" :title="t('本机日志无法确认账号归属，实际费用以平台账单为准。')"
        >{{ report.totals.calls }} {{ t('条记录') }} · {{ report.issues }} {{ t('项读取异常') }}</small
      >
    </div>
    <div v-if="detail && total" class="row end">
      <small v-if="total.duration"
        >{{ ((total.timed_output * 1000) / total.duration).toFixed(1) }} Token/s</small
      ><small v-if="total.first_count"
        >{{ t('首字') }} {{ (total.first / total.first_count / 1000).toFixed(2) }} s</small
      >
    </div>
  </section>
</template>
<style scoped>
.analytics {
  flex: 1;
  padding: 14px 8px;
  display: flex;
  gap: 8px;
  flex-direction: column;
  overflow: auto;
}
.analytics > * {
  flex-shrink: 0;
}
.analytics .outline,
.analytics select,
.project {
  background: var(--input);
  height: 30px;
  padding: 0 9px;
}
.analytics .outline {
  height: 33px;
}
.down {
  transform: rotate(90deg);
  margin-left: 12px;
}
.export {
  padding: 10px;
}
.export .clip {
  max-width: 72%;
}
.filters,
.cards {
  display: grid;
  gap: 8px;
  grid-template-columns: repeat(3, minmax(0, 1fr));
}
.cards {
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 6px;
}
.cards > div {
  height: 57px;
  padding: 8px;
}
.cards strong {
  display: block;
  font-size: 18px;
  line-height: 24px;
}
.dimension .project {
  flex: 1;
  min-width: 0;
}
.dimension select {
  width: 96px;
}
.analytics input[type='search'] {
  height: 35px;
}
.local-legend {
  overflow: auto;
  white-space: nowrap;
  scrollbar-width: none;
}
.points button:has(i + i) {
  gap: 1px;
}
.analytic-tabs {
  gap: 5px;
}
.segments {
  border-radius: 9px;
  height: 30px;
  background: var(--input);
  border: 1px solid var(--stroke);
}
.segments button {
  font-size: 12px;
  padding: 0 8px;
  border-radius: 7px;
}
.segments .selected {
  background: var(--tint);
  color: var(--link);
}
.plot {
  display: flex;
  flex-direction: column;
  min-height: 155px;
  flex: 1;
  color: var(--sub);
  padding: 6px 0 17px 60px;
}
.plot p {
  text-align: center;
  font-size: 13px;
  margin-bottom: 5px;
}
.bars {
  flex: 1;
  border-bottom: 1px solid var(--line);
  border-left: 1px solid var(--line);
  position: relative;
}
.tick {
  border-top: 1px solid var(--line);
  position: absolute;
  left: 0;
  right: 0;
}
.tick span {
  position: absolute;
  right: 101%;
  font-size: 10px;
  transform: translateY(-55%);
}
.points {
  display: flex;
  height: 100%;
  position: absolute;
  inset: 0;
}
.points button {
  height: 100%;
  flex: 1;
  min-width: 0;
  position: relative;
  align-items: end;
  padding: 0;
  border-radius: 0;
}
.points i {
  width: 61%;
  max-width: 40px;
  background: var(--accent);
  border-radius: 4px;
}
.points small {
  position: absolute;
  top: 100%;
  font-size: 10px;
  max-width: 48px;
  overflow: hidden;
  text-overflow: ellipsis;
}
.table {
  flex: 1;
  min-height: 134px;
  overflow: auto;
  background: var(--input);
}
table {
  width: 100%;
  border-collapse: collapse;
  text-align: right;
}
td,
th {
  padding: 6px 4px;
  max-width: 104px;
  font-weight: 400;
}
th {
  border-bottom: 1px solid var(--stroke);
  height: 40px;
  position: sticky;
  top: 0;
  background: var(--input);
}
th:first-child,
td:first-child {
  text-align: left;
}
tbody tr:hover {
  background: var(--control);
}
</style>
