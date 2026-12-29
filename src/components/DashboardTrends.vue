<script setup lang="ts">
import { computed, nextTick, reactive, ref, shallowRef, watch } from 'vue'
import { invoke } from '@tauri-apps/api/core'
import { ChevronLeft, ChevronRight, Download, X } from '@lucide/vue'
import { t, languageTag } from '../i18n'
import { local } from '../state'
import { quotaPercent, tokens } from '../metrics'
import { sourceColors } from '../overview'
import { costText, costTrend, modelLabel, periodDates, requestSpeed, trendLedger,
  type Cost, type ModelRate, type Trend, type TrendAxis } from '../trends'
import ModelPrice from './ModelPrice.vue'

const props = defineProps<{
  range: { start: string; end: string }
  report?: { last_scan: number; snapshot_id?: number; tools: object; models: object; projects: object; daily: Record<string, unknown>; prices?: Record<string, ModelRate> }
  warning: string
}>()
const emit = defineEmits<{ retry: [] }>()
const axis = ref<TrendAxis>('tool')
const modes = ['Token', '本机估价', '平台账单']
const mode = ref(0)
const fees = computed(() => mode.value !== 0)
const billed = computed(() => mode.value === 2)
const localFilters = reactive({ provider: '', model: '', project: '' })
const billFilters = reactive({ provider: '', model: '', project: '' })
const filters = computed(() => billed.value ? billFilters : localFilters)
const scope = computed(() => ({ ...props.range, ...filters.value }))
const costs = shallowRef<{ rows: Cost[]; issues: number }>()
const currency = ref('CNY')
const currencies = computed(() => [...new Set(costs.value?.rows.map(r => r.unit))].sort())
const unit = computed(() => billed.value ? (currencies.value.includes(currency.value) ? currency.value : currencies.value[0] ?? 'CNY') : 'USD')
const available = computed(() => costs.value?.rows.filter(r => r.unit === unit.value) ?? [])
const matched = computed(() => available.value.filter(r =>
  (!filters.value.provider || r.provider === filters.value.provider) && (!filters.value.model || r.model === filters.value.model)))
const amounts = computed(() => costTrend(matched.value))
const coverage = computed(() => matched.value.reduce((sum, r) => ({
  tokens: sum.tokens + r.tokens, missing: sum.missing + r.missing, free: sum.free + r.free,
}), { tokens: 0, missing: 0, free: 0 }))
const incomplete = computed(() => new Set(matched.value.filter(r => r.incomplete).map(r => r.day)))
const labels = { standard: '内置单价', custom: '自定义单价', missing: '缺价', bill: '平台账单' }
function switchCurrency() {
  billFilters.provider = billFilters.model = ''
  message.value = ''
}
// 切换时间时保留已选条件，即使新范围没有这个工具或模型。
const providers = computed(() => new Set([...(billed.value ? available.value.map(r => r.provider) : Object.keys(props.report?.tools ?? {})), filters.value.provider].filter(Boolean)))
const models = computed(() => new Set([...(billed.value ? available.value.map(r => r.model) : Object.keys(props.report?.models ?? {})), filters.value.model].filter(Boolean)))
const tokenTrend = shallowRef<Trend>()
const result = computed(() => fees.value ? costs.value && amounts.value : tokenTrend.value)
const failed = ref(false)
const message = ref('')
const exporting = ref(false)
const day = ref('')
const dialog = ref<HTMLDialogElement>()
const selected = ref('')
const page = ref(0)
const detail = shallowRef<Trend>()
const detailError = ref(false)
const expanded = ref<number>()
const priceParts = { input: '未缓存输入', read: '读缓存', write: '写缓存', output: '输出' } as const
const count = (n: number) => n.toLocaleString(languageTag.value)
const exact = (n: number) => fees.value ? costText(n, languageTag.value) : count(n)
const compact = (n: number) => fees.value || n < 10000 ? exact(n) : tokens(n)
const suffix = computed(() => fees.value ? unit.value : 'Token')
const name = (key: string) => (axis.value === 'tool' ? label(key) : modelLabel(key, props.report?.prices)) || t('未知')
const dates = computed(() => {
  const { start, end } = props.range
  if (!start) return fees.value ? [...new Set(matched.value.map(r => r.day))].sort() : Object.keys(props.report?.daily ?? {}).sort()
  return periodDates(1 + (Date.parse(end) - Date.parse(start)) / 86400000, end)
})
const ledger = computed(() => {
  if (!result.value || !props.report) return []
  const days = trendLedger(result.value, axis.value, dates.value, fees.value ? {} : props.report.daily)
  // 两天有任意一边缺价时，不将覆盖变化显示成消费涨跌。
  if (fees.value) days.forEach((d, i) => {
    if (incomplete.value.has(d.date) || incomplete.value.has(days[i - 1]?.date)) d.delta = null
  })
  return days
})
const total = computed(() => ledger.value.reduce((n, d) => n + d.total, 0))
const peak = computed(() => ledger.value.reduce((n, d) => Math.max(n, d.total), 0) || 1)
const legend = computed(() => {
  const sums = new Map<string, number>()
  for (const d of ledger.value) for (const [key, n] of d.parts) sums.set(key, (sums.get(key) ?? 0) + n)
  return new Map([...sums].sort((a, b) => b[1] - a[1]).map(([key, n], i) =>
    [key, { n, order: i, color: sourceColors[i] ?? 'hsl(' + (i * 137.5) + ' 56% 55%)' }]))
})
const picked = computed(() => ledger.value.find(d => d.date === day.value))
const dayRows = computed(() => matched.value.filter(r => r.day === day.value &&
  (!selected.value || (axis.value === 'tool' ? r.provider : r.model) === selected.value)))
const shown = computed(() => ledger.value.some(d => d.known) ? exact(total.value) : '—')
const label = (id: string) => (local as Record<string, string>)[id] || ({ deepseek: 'DeepSeek', mimo: 'MiMo', nayuto: 'NayutoAI' } as Record<string, string>)[id] || id
const pages = computed(() => Math.ceil((detail.value?.detail_calls ?? 0) / 50))
const requestTime = computed(() => new Intl.DateTimeFormat(languageTag.value, {
  hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false,
}).format)
function clear() {
  filters.value.model = filters.value.project = filters.value.provider = ''
}
function hint(d: typeof ledger.value[number]) {
  return [d.date, d.known ? exact(d.total) + ' ' + suffix.value : t(incomplete.value.has(d.date) ? '金额未知' : '暂无记录'),
    ...d.parts.map(([key, n]) => name(key) + ' ' + exact(n))].join(' · ')
}
async function inspect(date: string) {
  selected.value = ''
  page.value = 0
  day.value = date
  await nextTick()
  dialog.value?.showModal()
}
watch([scope, mode, unit], () => { message.value = '' })
// 金额按日、工具和原模型返回。选择模型或切换币种无需重新打开账单数据库。
const query = computed(() => fees.value ? { ...props.range, project: filters.value.project } : scope.value)
watch([query, () => props.report, mode], async ([filter, snapshot], _, cleanup) => {
  dialog.value?.close()
  day.value = ''
  message.value = ''
  failed.value = false
  tokenTrend.value = undefined
  costs.value = undefined
  if (!snapshot) return
  let active = true
  cleanup(() => { active = false })
  try {
    if (fees.value) {
      const data = await invoke<{ rows: Cost[]; issues: number }>('dashboard_costs', {
        ...filter, bills: billed.value, lastScan: snapshot.last_scan, snapshotId: snapshot.snapshot_id,
      })
      if (active) costs.value = data
    } else {
      const data = await invoke<Trend>('dashboard_trend', { filter, lastScan: snapshot.last_scan, snapshotId: snapshot.snapshot_id })
      if (active) tokenTrend.value = data
    }
  } catch {
    if (active) failed.value = true
  }
}, { immediate: true })

// 查看某天和点选贡献者不会覆盖范围筛选。翻页只换这一层的请求。
watch([day, selected, page], async ([date, key, index], _, cleanup) => {
  expanded.value = undefined
  detailError.value = false
  detail.value = undefined
  if (!date || !props.report || billed.value || !picked.value || (fees.value ? !dayRows.value.length : !picked.value.total)) return
  const filter = { ...scope.value, start: date, end: date }
  if (key) filter[axis.value === 'tool' ? 'provider' : 'model'] = key
  let active = true
  cleanup(() => { active = false })
  try {
    const data = await invoke<Trend>('dashboard_trend', { filter, page: index, lastScan: props.report.last_scan, snapshotId: props.report.snapshot_id })
    if (active) detail.value = data
  } catch {
    if (active) detailError.value = true
  }
})
async function download(singleDay = false) {
  if (!props.report || exporting.value) return
  const filter = scope.value
  const snapshot = props.report
  exporting.value = true
  message.value = ''
  try {
    if (fees.value) {
      const rows = singleDay ? dayRows.value : matched.value
      const saved = await invoke<boolean>('dashboard_export_costs', { rows })
      if (saved && scope.value === filter && props.report === snapshot) message.value = t('已导出脱敏 CSV')
      return
    }
    const partial = await invoke<boolean | null>('dashboard_export_trend', { filter, lastScan: snapshot.last_scan, snapshotId: snapshot.snapshot_id })
    if (partial != null && scope.value === filter && props.report === snapshot) {
      message.value = t('已导出 Excel 文件')
      if (partial) message.value += ' · ' + t('可查明细和汇总覆盖不同')
    }
  } catch (error) {
    if (scope.value === filter && props.report === snapshot)
      message.value = error === '请在仪表盘刷新本机记录' || error === '设置已变更，请刷新'
        ? t('请在仪表盘刷新本机记录') : t('导出失败，请检查文件是否被占用')
  } finally {
    exporting.value = false
  }
}
</script>

<template>
  <main class="trends">
    <section class="surface">
      <div class="metric-row">
        <div class="periods" role="group" :aria-label="t('趋势指标')">
          <button v-for="(item, i) in modes" :key="item" :aria-pressed="mode === i" @click="mode = i">{{ t(item) }}</button>
        </div>
        <ModelPrice v-if="report && !billed" :models="[...models]" :selected="filters.model" :prices="report.prices ?? {}" @saved="emit('retry')" />
        <select v-if="billed && currencies.length" :value="unit" :aria-label="t('币种')"
          @change="currency = ($event.target as HTMLSelectElement).value; switchCurrency()">
          <option v-for="c in currencies" :key="c">{{ c }}</option>
        </select>
        <button class="download" :disabled="exporting || (fees ? !matched.length : !total)" @click="download()">
          <Download />{{ t(fees ? '导出脱敏 CSV' : '导出 Excel') }}
        </button>
      </div>
      <div class="controls">
        <div class="periods">
          <button :aria-pressed="axis === 'tool'" @click="axis = 'tool'">{{ t('按工具') }}</button>
          <button :aria-pressed="axis === 'model'" @click="axis = 'model'">{{ t('按模型') }}</button>
        </div>
        <select v-model="filters.provider" :aria-label="t('来源')">
          <option value="">{{ t('全部平台') }}</option>
          <option v-for="key in providers" :key="key" :value="key">{{ label(key) }}</option>
        </select>
        <select v-model="filters.model" :aria-label="t('模型')">
          <option value="">{{ t('全部模型') }}</option>
          <option v-for="key in models" :key="key" :value="key">{{ modelLabel(key, report?.prices) }}</option>
        </select>
        <input v-if="!billed" v-model="filters.project" type="search" :aria-label="t('筛选项目')" list="trend-projects" :placeholder="t('筛选项目')" />
        <datalist id="trend-projects"><option v-for="key in Object.keys(report?.projects ?? {})" :key="key">{{ key }}</option></datalist>
        <button v-if="filters.model || filters.project || filters.provider" @click="clear">{{ t('清除筛选') }}</button>
      </div>
      <p v-if="fees" class="summary-note">{{ t(billed ? '仅显示已缓存的平台金额，按币种分开。订阅用量和积分不折算。' : '按本机日志和 API 单价估算，未计订阅、折扣或加速服务，不代表实际扣费。') }}</p>
      <p v-if="message" role="status">{{ message }}</p>
      <div v-if="warning || failed" class="empty">{{ t(warning || '刷新失败，请重试') }} <button @click="emit('retry')">{{ t('重试') }}</button></div>
      <div v-else-if="!result" class="empty">{{ t('正在读取本机用量…') }}</div>
      <div v-else-if="!ledger.length || (fees && !matched.length)" class="empty">{{ t(billed ? '暂无匹配的账单，可在小窗「额度」页刷新对应平台' : '暂无记录') }}</div>
      <template v-else>
        <div class="headline">
          <div><strong>{{ shown }}</strong> {{ suffix }}</div>
          <span v-if="fees && !billed" class="coverage">
            {{ t('已计价') }} {{ count(coverage.tokens - coverage.missing) }} / {{ count(coverage.tokens) }} Token
            · {{ t('缺价') }} {{ count(coverage.missing) }} · {{ t('零价') }} {{ count(coverage.free) }}
          </span>
          <span v-else>{{ t(billed ? '点击日期查看平台金额' : '点击日期查看请求') }}</span>
        </div>
        <p v-if="fees && (incomplete.size || costs?.issues)" class="summary-note">{{ t('仅合计已知金额，未覆盖部分不按零计算。') }}</p>
        <div class="chart">
          <div class="scale"><span v-for="v in [4, 3, 2, 1, 0]" :key="v">{{ fees ? exact(Number((peak * v / 4).toPrecision(4))) : compact(Math.round(peak * v / 4)) }}</span></div>
          <div class="plot">
            <div class="bars" :style="{ minWidth: ledger.length * 13 + 'px' }">
              <button v-for="(d, i) in ledger" :key="d.date" :data-day="d.date" :title="hint(d)" :aria-label="hint(d)" @click="inspect(d.date)">
                <i v-for="[key, n] in d.parts" :key="key" :style="{ height: n * 100 / peak + '%',
                  order: legend.get(key)?.order, background: legend.get(key)?.color }" />
                <b v-if="!d.total && d.known">0</b><b v-else-if="incomplete.has(d.date) && !d.known">—</b>
                <small v-if="i % Math.max(1, Math.ceil(Math.min(ledger.length, 50) / 8)) === 0">{{ d.date.slice(5) }}</small>
              </button>
            </div>
          </div>
        </div>
        <div class="keys">
          <span v-for="[key, item] in legend" :key="key" :title="name(key) + ' · ' + exact(item.n)">
            <i :style="{ background: item.color }" /><b class="clip">{{ name(key) }}</b>{{ compact(item.n) }}
            <small>{{ quotaPercent(item.n * 100 / total) }}</small>
          </span>
        </div>
      </template>
    </section>
    <section v-if="ledger.length && (!fees || matched.length)" class="surface">
      <div class="between"><h2>{{ t('逐日明细') }}</h2><span>{{ fees ? unit : t('总 Token') }} · {{ shown }}</span></div>
      <div class="daily">
        <div class="line labels">
          <span>{{ t('日期') }}</span><span>{{ t(axis === 'tool' ? '主要工具' : '主要模型') }}</span><span>{{ suffix }}</span><span>{{ t('较前日') }}</span>
        </div>
        <button v-for="d in ledger.slice().reverse()" :key="d.date" class="line" :data-day="d.date" @click="inspect(d.date)">
          <span>{{ d.date }}</span>
          <span v-if="d.parts.length" class="clip"><i :style="{ background: legend.get(d.parts[0][0])?.color }" />{{ name(d.parts[0][0]) }}</span>
          <span v-else>—</span>
          <b>{{ d.known ? exact(d.total) : '—' }}<small v-if="incomplete.has(d.date)"> · {{ t(billed ? '不完整' : '缺价') }}</small></b>
          <span :class="{ up: (d.delta ?? 0) > 0, down: (d.delta ?? 0) < 0 }">{{ d.delta == null ? '—' : (d.delta > 0 ? '+' : '') + quotaPercent(d.delta) }}</span>
        </button>
      </div>
    </section>
    <dialog ref="dialog" :aria-label="t('逐日明细')" @close="day = ''">
      <template v-if="picked">
        <header>
          <button @click="dialog?.close()"><ChevronLeft />{{ t('返回') }}</button>
          <h2>{{ day }} · {{ picked.known ? exact(fees && selected ? dayRows.reduce((sum, r) => sum + (r.amount ?? 0), 0) : picked.total) : '—' }} {{ suffix }}</h2>
          <button class="download" :disabled="exporting || (fees ? !dayRows.length : !total)" @click="download(true)"><Download />{{ t(fees ? '导出当日 CSV' : '导出整个筛选范围') }}</button>
          <button :aria-label="t('关闭')" @click="dialog?.close()"><X /></button>
        </header>
        <p v-if="message" role="status">{{ message }}</p>
        <div v-if="fees ? !dayRows.length : !picked.total" class="empty">{{ t(picked.known ? '暂无 Token 消耗' : '暂无记录') }}</div>
        <template v-else>
          <div class="contributors">
            <button :aria-pressed="!selected" @click="selected = ''; page = 0">{{ t('全部') }}</button>
            <button v-for="[key, n] of picked.parts" :key="key" :aria-pressed="selected === key" :disabled="!key"
              @click="selected = key; page = 0">
              <i :style="{ background: legend.get(key)?.color }" />{{ name(key) }} · {{ exact(n) }}
            </button>
          </div>
          <div v-if="fees" class="fee-list">
            <div v-for="r in dayRows" :key="r.provider + ':' + r.model">
              <span>{{ label(r.provider) }} · {{ modelLabel(r.model, report?.prices) || t('未知') }}</span>
              <b>{{ r.amount == null ? '—' : exact(r.amount) + ' ' + r.unit }}</b>
              <small>{{ t(labels[r.origin]) }} · {{ count(r.tokens) }} Token
                <template v-if="!billed"> · {{ t('缺价') }} {{ count(r.missing) }} · {{ t('零价') }} {{ count(r.free) }}</template>
                <template v-else-if="r.incomplete"> · {{ t('不完整') }}</template>
              </small>
            </div>
          </div>
          <p v-if="billed" class="summary-note">{{ t('平台日账单不拆分到本机请求。') }}</p>
          <p v-else-if="detailError" role="alert">{{ t('刷新失败，请重试') }}</p>
          <p v-else-if="!detail">{{ t('正在读取本机用量…') }}</p>
          <template v-else>
            <div class="pages">
              <span>{{ t('可查记录') }} · {{ count(detail.detail_calls) }}</span>
              <template v-if="pages > 1">
                <button :aria-label="t('上一页')" :disabled="!page" @click="page--"><ChevronLeft /></button>
                {{ page + 1 }} / {{ pages }}
                <button :aria-label="t('下一页')" :disabled="page + 1 >= pages" @click="page++"><ChevronRight /></button>
              </template>
            </div>
            <p v-if="detail.partial" role="status">{{ t('可查明细和汇总覆盖不同') }}</p>
            <div class="records">
              <table>
                <thead><tr><th>{{ t('时间') }}</th><th>{{ t('平台') }}</th><th>{{ t('模型') }}</th><th>Token</th><th>{{ fees ? 'USD' : 'Token/s' }}</th></tr></thead>
                <tbody><template v-for="(r, i) in detail.records" :key="i"><tr>
                  <td>{{ requestTime(r.at) }}</td><td>{{ local[r.provider] || r.provider }}</td>
                  <td class="clip" :title="r.model">{{ modelLabel(r.model, report?.prices) || t('未知') }}</td><td>{{ count(r.total) }}</td>
                  <td v-if="fees">
                    <button v-if="r.rate" class="cost-expand" :title="t('单笔估算明细')" :aria-expanded="expanded === i" @click="expanded = expanded === i ? undefined : i">
                      {{ r.unpriced_tokens === r.total || r.priced_usd == null ? '—' : exact(r.priced_usd) }}
                      <small>{{ expanded === i ? '▴' : '▾' }}</small>
                    </button>
                    <small v-if="r.unpriced_tokens">{{ t('缺价') }}</small>
                  </td>
                  <td v-else>{{ requestSpeed(r) }}</td>
                </tr>
                <tr v-if="fees && r.rate && expanded === i" class="calculation">
                  <td colspan="5">
                    <b>{{ t('美元 / 百万 Token') }}</b>
                    <span v-for="(text,key) in priceParts" :key="key">
                      {{ t(text) }} {{ count(r[key === 'input' ? 'uncached' : key]) }} × {{ r.rate[key] ?? '—' }}
                    </span>
                  </td>
                </tr></template></tbody>
              </table>
            </div>
          </template>
        </template>
      </template>
    </dialog>
  </main>
</template>

<style scoped>
.trends { display: grid; gap: var(--gap); padding-bottom: 20px; }
.metric-row { margin-bottom: 12px; }
.cost-expand { padding: 0; color: var(--link); height: auto; }
.calculation td { background: var(--control); }
.calculation span { display: inline-block; margin-left: 12px; }
.summary-note + .chart { margin-top: 18px; }
.summary-note, .fee-list small { color: var(--muted); font-size: calc(11px * var(--ui-scale)); margin: 10px 0 0; }
.line small, td small { color: var(--muted); }
.fee-list { max-height: 25vh; overflow: auto; flex-shrink: 0; }
.fee-list > div { display: grid; grid-template-columns: minmax(0, 1fr) auto; padding-block: 6px; gap: 3px 10px; }
.fee-list span { overflow-wrap: anywhere; }
.fee-list small { grid-column: 1 / -1; margin: 0; }
.metric-row, .controls, .contributors, header, .pages, .headline, .keys span {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
.controls select, .controls input { width: clamp(106px, 14vw, 180px); height: 30px; padding-inline: 8px; }
.download { margin-left: auto; color: var(--link); background: var(--control); }
svg { width: 15px; height: 15px; }
.headline { justify-content: space-between; color: var(--muted); margin-block: 16px; }
.headline strong { font-size: calc(25px * var(--ui-scale)); letter-spacing: -.03em; color: var(--value); }
.empty { padding: 42px 0; text-align: center; color: var(--muted); }
.chart { display: flex; gap: 10px; --height: clamp(162px, 27vh, 290px); }
.scale {
  height: var(--height);
  display: flex;
  flex-direction: column;
  align-items: end;
  justify-content: space-between;
  color: var(--muted);
  line-height: 0;
}
.plot { flex: 1; min-width: 0; overflow: auto; padding-bottom: 28px; }
.bars {
  height: var(--height);
  display: flex;
  background: repeating-linear-gradient(to bottom, var(--border) 0 1px, transparent 1px 25%);
  border-bottom: 1px solid var(--border);
}
.bars button {
  flex: 1;
  min-width: 0;
  position: relative;
  height: 100%;
  flex-direction: column-reverse;
  justify-content: flex-start;
  padding: 0;
  gap: 0;
  border-radius: 0;
}
.bars i { width: min(74%, 70px); min-height: 1px; }
.bars small { position: absolute; top: calc(100% + 5px); color: var(--muted); }
.bars b { font-weight: 400; color: var(--muted); }
.bars button:first-child small { left: max(0px, 50% - 15px); }
.bars button:last-child:not(:first-child) small { right: max(0px, 50% - 15px); }
.keys { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(220px, 100%), 1fr)); gap: 9px 24px; margin-top: 13px; }
.keys span { flex-wrap: nowrap; }
.keys b { font-weight: 500; margin-right: auto; }
.keys small, .between span, .labels, th { color: var(--muted); font-size: calc(11px * var(--ui-scale)); }
.keys i, .line i, .contributors i { display: inline-block; width: 9px; height: 9px; border-radius: 3px; flex: none; }
.line i { margin-right: 8px; }
h2 { font-size: calc(14px * var(--ui-scale)); font-weight: 600; margin: 0; }
.daily { max-height: 430px; overflow: auto; margin-top: 12px; }
.line { display: grid; width: 100%; grid-template-columns: 22% minmax(0, 1fr) 28% 15%; text-align: left; padding: 0 8px; min-height: 33px; height: auto; }
.line b, td:last-child, .cost-expand { white-space: normal; overflow-wrap: anywhere; }
.line > :nth-child(n+3), td:nth-child(n+4), th:nth-child(n+4) { text-align: right; }
.line b { font-weight: 500; }
.line > :last-child { color: var(--muted); }
.line .up:last-child { color: color-mix(in srgb, #f06554 80%, var(--text)); }
.line .down:last-child { color: color-mix(in srgb, #15a47e 80%, var(--text)); }
.labels, th { position: sticky; top: 0; background: var(--bg); z-index: 1; }
.labels { gap: 6px; align-items: center; }
dialog {
  width: min(780px, 94vw);
  max-height: 88vh;
  border: 1px solid var(--border);
  border-radius: 16px;
  padding: 16px 20px;
  color: var(--text);
  background: var(--bg);
  box-shadow: 0 18px 60px #0003;
  margin: auto;
}
dialog[open] { display: flex; flex-direction: column; gap: 12px; }
dialog::backdrop { background: #11182755; }
header, .contributors { border-bottom: 1px solid var(--border); padding-bottom: 12px; }
.contributors { max-height: 25vh; overflow: auto; flex: none; }
.contributors button { height: auto; min-height: 29px; white-space: normal; overflow-wrap: anywhere; }
.contributors button[aria-pressed=true] { background: var(--selection); }
.pages span { margin-right: auto; }
.records { overflow: auto; overscroll-behavior: contain; }
table { width: 100%; table-layout: fixed; border-spacing: 0; }
td, th { text-align: left; padding: 8px 6px; border-bottom: 1px solid var(--border); }
th:nth-child(3) { width: 29%; }
@media (max-width: 660px) {
  .line { grid-template-columns: 26% minmax(0, 1fr) 24% 18%; font-size: calc(11px * var(--ui-scale)); }
  table { min-width: 480px; }
}
</style>
