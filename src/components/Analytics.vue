<script setup lang="ts">
import { t } from '../i18n'
import { computed, onMounted, onUnmounted, reactive, ref, watch } from 'vue'
import { invoke } from '@tauri-apps/api/core'
import { ArrowLeft, Download, RefreshCw } from '@lucide/vue'
import { analyticalDate, compact, local, notify, prefs } from '../state'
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
  interval: 30,
})
const report = ref<Report>()
const busy = ref(false)
const exporting = ref(false)
const by = ref<'by_project' | 'by_model'>('by_model')
const period = ref(7)
const detail = ref('')
if (analyticalDate.value) {
  filter.provider = analyticalDate.value.provider
  detail.value = analyticalDate.value.day
  analyticalDate.value = undefined
}
let sequence = 0
function resetSource() {
  filter.model = ''
  filter.project = ''
}
function manualRange() {
  period.value = 0
  detail.value = ''
}
function choosePeriod(days: number) {
  period.value = days
  detail.value = ''
  filter.start = days ? date(1 - days) : ''
  filter.end = date()
}
function parameters() {
  return detail.value ? { ...filter, start: detail.value, end: detail.value } : { ...filter }
}
async function load() {
  const revision = ++sequence
  try {
    const result = await invoke<Report>('local_report', { filter: parameters() })
    if (revision === sequence) report.value = result
  } catch (e) {
    notify(e)
  }
}
async function scan() {
  if (busy.value) return
  busy.value = true
  try {
    await invoke('scan_usage', { roots: prefs.value.roots })
    await load()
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
watch([filter, detail], load)
onMounted(async () => {
  window.addEventListener('scan', scan)
  await load()
  await scan()
})
onUnmounted(() => {
  sequence++
  window.removeEventListener('scan', scan)
})
const total = computed(() => report.value?.totals)
const list = computed(() =>
  Object.entries(report.value?.[by.value] || {}).sort(([, a], [, b]) => b.total - a.total),
)
const series = computed(() => {
  const r = report.value
  if (!r) return []
  const interval = filter.interval
  if (detail.value) {
    return Array.from({ length: Math.ceil(1440 / interval) }, (_, i) => {
      const m = i * interval
      return {
        label: String(Math.floor(m / 60)).padStart(2, '0') + ':' + String(m % 60).padStart(2, '0'),
        value: r.minutes[m]?.total || 0,
      }
    })
  }
  const keys = period.value
    ? Array.from({ length: period.value }, (_, i) => date(i - period.value + 1))
    : Object.keys(r.daily)
  return keys.map((label) => ({ label, value: r.daily[label]?.total || 0 }))
})
const peak = computed(() => Math.max(1, ...series.value.map((v) => v.value)))
const metrics = computed(() => {
  const t = total.value
  return t
    ? [
        ['总 Token', compact(t.total)],
        ['请求数', t.calls.toLocaleString()],
        ['输入', compact(t.input)],
        ['输出', compact(t.output)],
      ]
    : []
})
function percent(row: Totals) {
  return (row.total / Math.max(1, total.value?.total || 0)) * 100
}
</script>
<template>
  <div class="heading">
    <h1>{{ t('本机统计') }}</h1>
    <div class="row">
      <button class="outline" @click="scan" :disabled="busy">
        <RefreshCw :class="{ spin: busy }" />{{ busy ? t('扫描中') : t('重新扫描') }}
      </button>
      <button class="primary" @click="download" :disabled="exporting || !total?.calls || busy">
        <Download />{{ t('导出 Excel') }}
      </button>
    </div>
  </div>
  <div class="row filters">
    <select
      :aria-label="t('来源')"
      v-model="filter.provider"
      @change="resetSource"
    >
      <option value="">{{ t('全部来源') }}</option>
      <option v-for="(v, k) in local" :key="k" :value="k">{{ t(v) }}</option>
    </select>
    <select :aria-label="t('模型')" v-model="filter.model">
      <option value="">{{ t('全部模型') }}</option>
      <option v-for="m in report?.models" :key="m">{{ m }}</option>
    </select>
    <select :aria-label="t('项目')" v-model="filter.project">
      <option value="">{{ t('全部项目') }}</option>
      <option v-for="p in report?.projects" :key="p">{{ p }}</option>
    </select>
    <div class="segments push">
      <button
        v-for="days in [1, 7, 30, 0]"
        :key="days"
        :class="{ selected: days === period && !detail }"
        @click="choosePeriod(days)"
      >
        {{ days === 1 ? t('今日') : days ? days + t(' 天') : t('全部') }}
      </button>
    </div>
  </div>
  <div class="row filters">
    <input
      type="date"
      :aria-label="t('开始日期')"
      v-model="filter.start"
      :max="filter.end"
      @change="manualRange"
    />
    <span class="muted">{{ t('至') }}</span>
    <input
      type="date"
      :aria-label="t('结束日期')"
      v-model="filter.end"
      :min="filter.start"
      :max="date()"
      @change="manualRange"
    />
    <small class="push" v-if="report"
      >{{ report.files }} {{ t('个文件 ·') }} {{ report.issues }} {{ t('条异常') }}</small
    >
  </div>
  <template v-if="total">
    <section class="card metric-grid numbers">
      <div v-for="m in metrics" :key="m[0]">
        <small>{{ t(m[0] as string) }}</small
        ><strong>{{ m[1] }}</strong>
      </div>
    </section>
    <section class="card chart">
      <div class="row between">
        <h2 v-if="!detail">{{ t('Token 用量趋势') }}</h2>
        <button v-else @click="detail = ''"><ArrowLeft />{{ detail }} {{ t('· 恢复筛选') }}</button>
        <select v-if="detail" v-model="filter.interval" :aria-label="t('分时粒度')">
          <option v-for="m in [5, 15, 30, 60]" :value="m" :key="m">{{ m }} {{ t('分钟') }}</option>
        </select>
        <small v-else
          >{{ t('缓存命中') }} {{ compact(total.read) }} {{ t('· 写入') }}
          {{ compact(total.write) }}</small
        >
      </div>
      <div class="bars" v-if="total.calls">
        <button
          v-for="(item, i) in series"
          :key="item.label"
          :title="item.label + ' · ' + item.value.toLocaleString() + ' Token'"
          :disabled="!!detail"
          @click="detail = item.label"
          :style="{ minWidth: series.length <= 31 ? '0' : '8px' }"
        >
          <small v-if="series.length <= 7 && item.value">{{ compact(item.value) }}</small>
          <i
            :style="{
              height: Math.max(2, (item.value / peak) * 75) + '%',
              opacity: item.value ? 1 : 0.15,
            }"
          ></i>
          <small class="tick" v-if="i % Math.max(1, Math.ceil(series.length / 8)) === 0">{{
            item.label.slice(-5)
          }}</small>
        </button>
      </div>
      <div v-else class="no-data">{{ busy ? t('正在读取本机用量…') : t('当前筛选范围内暂无记录') }}</div>
      <div class="row stats">
        <small v-if="total.duration"
          >{{ t('输出') }} {{ ((total.timed_output * 1000) / total.duration).toFixed(1) }} Token/s</small
        >
        <small v-if="total.first_count"
          >{{ t('首字') }} {{ (total.first / total.first_count / 1000).toFixed(2) }} s</small
        >
        <small v-if="total.usd != null">{{ t('等价估算 &#36;') }}{{ total.usd.toFixed(3) }}</small>
      </div>
    </section>
    <section v-if="total.calls" class="card table">
      <div class="segments">
        <button :class="{ selected: by === 'by_model' }" @click="by = 'by_model'">
          {{ t('按模型') }}
        </button>
        <button :class="{ selected: by === 'by_project' }" @click="by = 'by_project'">
          {{ t('按项目') }}
        </button>
      </div>
      <table>
        <thead>
          <tr>
            <th>{{ t('名称') }}</th>
            <th>{{ t('请求') }}</th>
            <th>{{ t('输入') }}</th>
            <th>{{ t('输出') }}</th>
            <th>{{ t('Token 总量') }}</th>
            <th>{{ t('占比') }}</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="[key, row] in list" :key="key">
            <td class="clip" :title="key">{{ key || t('未知') }}</td>
            <td>{{ row.calls }}</td>
            <td>{{ compact(row.input) }}</td>
            <td>{{ compact(row.output) }}</td>
            <td>{{ compact(row.total) }}</td>
            <td>{{ percent(row).toFixed(1) }}%</td>
          </tr>
        </tbody>
      </table>
    </section>
    <p class="small muted">{{ t('本机日志无法确认账号归属，实际费用以平台账单为准。') }}</p>
  </template>
</template>
<style scoped>
.filters {
  margin: 12px 0;
  flex-wrap: wrap;
}
.filters select {
  max-width: 23%;
  flex: 1;
  min-width: 90px;
}
.numbers {
  grid-template-columns: repeat(4, 1fr);
  margin: 18px 0;
  padding: 19px;
}
.numbers strong {
  font-size: clamp(18px, 2.4vw, 27px);
  font-weight: 600;
  letter-spacing: -0.04em;
}
.chart,
.table {
  padding: 18px 20px;
  margin-bottom: 16px;
}
.bars {
  display: flex;
  height: 156px;
  overflow-x: auto;
  background: repeating-linear-gradient(
    to top,
    transparent 0,
    transparent 31px,
    var(--line) 31px,
    var(--line) 32px
  );
  background-clip: content-box;
  padding: 0 0 28px;
  align-items: stretch;
  margin-top: 8px;
}
.bars button {
  flex: 1;
  position: relative;
  display: flex;
  flex-direction: column;
  justify-content: end;
  align-items: center;
  height: auto;
  padding: 0;
  gap: 3px;
  border-radius: 0;
}
.bars button:disabled {
  opacity: 1;
}
.bars i {
  width: 64%;
  max-width: 36px;
  background: var(--accent);
  border-radius: 4px 4px 0 0;
}
.bars button:hover i {
  background: var(--mint);
}
.tick {
  position: absolute;
  top: calc(100% + 5px);
  font-size: 11px;
}
.bars button:first-child .tick {
  left: 0;
}
.no-data {
  display: grid;
  place-items: center;
  height: 130px;
  color: var(--muted);
}
.stats {
  gap: 16px;
}
table {
  width: 100%;
  font-size: 12px;
  text-align: right;
  margin-top: 10px;
  border-collapse: collapse;
}
th,
td {
  font-weight: 400;
  height: 36px;
  border-bottom: 1px solid var(--line);
}
th {
  color: var(--muted);
}
td:first-child,
th:first-child {
  text-align: left;
  max-width: 180px;
}
</style>
