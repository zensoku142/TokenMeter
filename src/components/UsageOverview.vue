<script setup lang="ts">
import { computed, onMounted, ref, shallowRef, watch } from 'vue'
import { invoke } from '@tauri-apps/api/core'
import { languageTag, t } from '../i18n'
import { clock, compactQuotas, money, quotaName, quotaPercent, tokens } from '../metrics'
import {
  overviewCalendar,
  overviewCells,
  overviewDay,
  overviewSources,
  type ActivityMode,
  type Overview,
} from '../overview'
import { dayKey, error, icon, local, prefs, providers, shortcuts, status } from '../state'
import type { Account, Reading } from '../types'
import Rings from './Rings.vue'
import codexMark from '../../assets/providers/codex.svg'

defineEmits<{ open: [account: Account] }>()
const report = shallowRef<Overview>()
const loading = ref(false)
const warning = ref('')
const period = ref(30)
const mode = ref<ActivityMode>('week')
const modes = { day: '按日', week: '按周', total: '累计' }
const colors = ['var(--accent)', '#1eb482', '#e6a345', '#9570d6', '#d57294', '#3695a5']
const periodNames = ['今日', '近 7 天', '近 30 天', '近一年']
const today = computed(() => dayKey())
const visible = computed(() => shortcuts.value.filter((a) => a.revision))
const sources = computed(() => overviewSources(report.value?.days ?? {}))
const codexSource = computed(() => {
  const days = sources.value.codex
  if (!days) return ''
  const last = Object.keys(days).sort().at(-1)
  if (!last) return ''
  const source = t(report.value?.codex_billing ? '账户日统计' : '本机日志')
  const year = totals.value[3].sources.get('codex')
  return [
    'Codex ' + t('近一年') + ' ' + display(year),
    source,
    t('截至{date}').replace('{date}', last),
  ].join(' · ')
})
const hasLocalSource = (id: string) => !!local[id] || (id === 'deepseek' && !!report.value?.days.dsh)
// 本机记录没有账户标识，多账户时不能把 Harness 标到其中某个账户上。
const sharedBalance = computed(
  () => !!report.value?.days.dsh && visible.value.filter((a) => a.provider === 'deepseek').length === 1,
)
const scope = computed(() =>
  JSON.stringify([
    today.value,
    prefs.value.roots,
    visible.value.map((a) => a.id + ':' + a.revision).sort(),
  ]),
)
const label = (id: string) => t(local[id] || providers[id] || id)
// 跨日、另一窗口切换账户或日志目录后都不能再使用旧汇总。
function invalidate() {
  report.value = undefined
  warning.value = '用量数据已过期，请刷新'
}
watch(scope, invalidate)
async function reload(force = true) {
  if (loading.value) return
  const source = scope.value
  loading.value = true
  warning.value = ''
  try {
    const result = await invoke<Overview>('usage_overview', { force })
    if (source !== scope.value) return
    if (overviewDay(new Date(result.at * 1000)) !== today.value) return invalidate()
    report.value = result
  } catch {
    if (source === scope.value) warning.value = '刷新失败，请重试'
  } finally {
    loading.value = false
  }
}
onMounted(() => reload(false))

const updated = computed(() => (report.value?.at ? clock(report.value.at, 'clock') : ''))
const issues = computed(() => report.value?.issues || 0)
const note = computed(() =>
  [
    t('汇总本机日志与账单缓存，仅统计有 Token 记录的来源'),
    report.value?.days.dsh &&
      t(
        report.value.days.deepseek
          ? '仅在缺少日账单时计入 Harness 本机用量。'
          : '当前仅统计 Harness 本机记录，费用以 DeepSeek 账单为准。',
      ),
    issues.value && t('部分记录未计入统计'),
  ]
    .filter(Boolean)
    .join(' · '),
)
defineExpose({ reload, loading, updated, issues, note })

function consumption(provider: string, data?: Reading) {
  if (!data) return []
  const metrics = data.metrics ?? {}
  const readDay = overviewDay(new Date(data.at * 1000))
  const sameDay = readDay === today.value
  const sameMonth = readDay.slice(0, 7) === today.value.slice(0, 7)
  const usage: string[] = []
  const costs: string[] = []
  if (provider === 'trae' && metrics.credits_used != null)
    usage.push(t('已用积分') + ' ' + metrics.credits_used.toLocaleString(languageTag.value))
  // Cursor 在后端已将套餐用量从美分转换为美元，无需再次换算。
  if (provider === 'cursor' && metrics.includedSpend != null)
    costs.push(t('本期套餐用量') + ' ' + money(metrics.includedSpend, 'USD'))
  const periods = [
    [sameDay, '今日', metrics.today_tokens, '今日费用', metrics.today_cost],
    [sameMonth, '本月', metrics.month_tokens, '本月费用', metrics.month_cost],
    [true, '累计', metrics.total_tokens, '累计费用', metrics.total_cost],
  ] as const
  for (const [current, period, count, caption, cost] of periods) {
    if (!current) continue
    if (count != null) usage.push(t(period) + ' ' + display(count) + ' Token')
    if (cost != null) costs.push(t(caption) + ' ' + money(cost, data.currency))
  }
  return [...usage.slice(0, 1), ...costs.slice(0, 1)]
}

const logo = (id: string) => (id === 'codex' ? codexMark : icon(id))
const cards = computed(() =>
  visible.value.map((account) => {
    const current = status(account)
    const data = current?.data
    const id = account.provider
    const problem = current?.error || data?.warning
    const windows =
      data?.windows.filter((q) => id !== 'codex' || !q.title.toLowerCase().includes('codex-spark')) ?? []
    // 不把不同模型的配额画成一组内外环。
    const models =
      id === 'antigravity'
        ? ['Gemini', 'Claude/GPT'].flatMap((name) => {
            const group = windows.filter((w) => w.title.startsWith(name + ' · '))
            return group.length ? [{ name, windows: group }] : []
          })
        : []
    const quota = windows[0]
    const metrics = data?.metrics ?? {}
    const count = id === 'antigravity' ? Object.entries(metrics)[0] : undefined
    const balance = data?.balance
    const value = quota
      ? quotaPercent(quota.remaining)
      : balance != null
        ? money(balance, data?.currency)
        : data?.unlimited
          ? t('不限量')
          : ((count?.[1] ?? metrics.Credits)?.toLocaleString(languageTag.value) ?? '')
    const caption = quota
      ? quotaName(quota.title)
      : balance != null
        ? t(
            data?.currency === 'credits'
              ? '剩余积分'
              : id === 'deepseek' && sharedBalance.value
                ? 'API 与 Harness 共用余额'
                : '账户余额',
          )
        : count?.[0] || t(metrics.Credits != null ? '剩余积分' : '订阅额度')
    const alias = account.name.replace(/^([^@\s])[^@\s]*@/, '$1***@')
    const name = label(id)
    const details = windows.map((q) =>
      [q.title, quotaPercent(q.remaining), q.reset ? clock(q.reset) + ' ' + t('重置') : '']
        .filter(Boolean)
        .join(' '),
    )
    const costs = consumption(id, data)
    return {
      account,
      name,
      value,
      windows,
      models,
      paired: compactQuotas(windows).length === 2,
      caption,
      alias: visible.value.some((a) => a.id !== account.id && a.provider === id) ? alias : '',
      description: [name, alias, caption, value, problem && error(problem), ...details, ...costs]
        .filter(Boolean)
        .join('\n'),
      status: problem ? t(data ? '缓存数据' : '刷新失败，请重试') : data ? '' : t('等待同步'),
      stale: !!problem,
    }
  }),
)
const calendar = computed(() => overviewCalendar(today.value, sources.value))
const totals = computed(() => calendar.value.totals)
const hasHistory = computed(() => totals.value[3].total != null)
const week = computed(() => {
  const last = calendar.value.days.filter((d) => !d.padding).slice(-7)
  const max = Math.max(1, ...last.map((day) => day.value ?? 0))
  return last.map((d) => ({ ...d, height: d.value ? Math.max(2, Math.round((38 * d.value) / max)) : 0 }))
})
// 仅有本机日志的平台按近 30 天列出。更早的记录仍参与年度合计，不占空行。
const localCards = computed(() =>
  [...totals.value[2].sources]
    .filter(
      ([id, count]) => count > 0 && hasLocalSource(id) && !visible.value.some((a) => a.provider === id),
    )
    .map(([id, total]) => ({ id, total })),
)
const columns = computed(() => {
  const count = cards.value.length + localCards.value.length
  if (count === 4 && cards.value.some((item) => item.models.length > 1)) return 2
  return count <= 4 ? count : count <= 6 || count === 9 ? 3 : 4
})
const range = computed(() => totals.value.find((r) => r.span === period.value)!)
// 按全年用量分配颜色，切换周期时同一来源不换色。
const sourceOrder = computed(() =>
  [...totals.value[3].sources].sort((a, b) => b[1] - a[1]).map(([id]) => id),
)
const shares = computed(() => {
  const total = range.value.total
  if (!total) return []
  return [...range.value.sources]
    .filter(([, n]) => n > 0)
    .sort((a, b) => b[1] - a[1])
    .map(([id, count]) => ({
      id,
      count,
      percent: quotaPercent((count / total) * 100),
      color: colors[sourceOrder.value.indexOf(id) % colors.length],
    }))
})
const cells = computed(() => overviewCells(calendar.value.days, mode.value))
const months = computed(() => {
  const formatter = new Intl.DateTimeFormat(languageTag.value, { month: 'short' })
  return calendar.value.days.flatMap(({ key, padding }, index) =>
    !padding && key.endsWith('-01') && index < 357
      ? [{ col: Math.floor(index / 7) + 1, text: formatter.format(new Date(key + 'T12:00:00')) }]
      : [],
  )
})
const hovered = ref<number>()
const plot = ref<HTMLElement>()
const fitYear = ref(false)
// 默认与平台页一样靠右显示最近几个月，折回全年时不改变统计范围。
watch(
  [plot, fitYear],
  ([el]) => {
    hovered.value = undefined
    if (el) el.scrollLeft = el.scrollWidth
  },
  { flush: 'post' },
)
function scrollPlot(event: WheelEvent) {
  const el = event.currentTarget as HTMLElement
  const delta = event.deltaX || event.deltaY
  if (
    event.ctrlKey ||
    !delta ||
    (delta < 0 ? el.scrollLeft <= 0 : el.scrollLeft + el.clientWidth >= el.scrollWidth - 1)
  )
    return
  event.preventDefault()
  el.scrollLeft += event.deltaMode === 0 ? delta : delta * 16
}
function pan(event: PointerEvent) {
  const el = event.currentTarget as HTMLElement
  if (event.button !== 0 || el.scrollWidth <= el.clientWidth) return
  const start = el.scrollLeft
  el.setPointerCapture(event.pointerId)
  el.onpointermove = (move) => {
    if (move.pointerId === event.pointerId) el.scrollLeft = start + event.clientX - move.clientX
  }
  el.onlostpointercapture = () => {
    el.onpointermove = null
  }
}
const tooltip = ref({ left: '', bottom: '' })
function inspect(index: number, event: PointerEvent) {
  const grid = (event.currentTarget as HTMLElement).parentElement!
  const viewport = plot.value!
  const x = event.clientX - viewport.getBoundingClientRect().left
  const y = mode.value === 'day' ? ((index % 7) * grid.clientHeight) / 7 : 0
  tooltip.value = {
    left: Math.min(viewport.clientWidth - 82, Math.max(82, x)) + 'px',
    bottom: viewport.clientHeight - y + 7 + 'px',
  }
  hovered.value = index
}
const hoverDate = computed(() => {
  if (hovered.value == null) return ''
  const index = hovered.value
  const first = index - (index % 7)
  const days = calendar.value.days
  const key =
    mode.value === 'day'
      ? days[index].key
      : mode.value === 'week'
        ? days[first].key
        : days[first + 6].key
  const date = new Date(key > today.value ? today.value : key)
  const label = date.toLocaleDateString(languageTag.value, {
    year: 'numeric',
    month: 'long',
    day: 'numeric',
    timeZone: 'UTC',
  })
  return mode.value === 'day'
    ? label
    : t(mode.value === 'week' ? '{date}起的一周' : '截至{date}').replace('{date}', label)
})
const cell = computed(() => (hovered.value == null ? undefined : cells.value[hovered.value]))
function display(count?: number) {
  if (count == null) return '—'
  return count < 10000 ? count.toLocaleString(languageTag.value) : tokens(count, 1)
}
const exact = (n?: number) =>
  n == null ? t('暂无记录') : n.toLocaleString(languageTag.value) + ' Token'
</script>

<template>
  <div class="usage-overview">
    <p v-if="warning" class="notice" role="alert">{{ t(warning) }}</p>

    <section
      v-if="cards.length || localCards.length"
      class="account-list"
      :style="{ '--columns': columns }"
    >
      <button
        v-for="item in cards"
        :key="item.account.id"
        class="card overview-card"
        :data-provider="item.account.provider"
        :title="item.description"
        :aria-label="item.description"
        @click="$emit('open', item.account)"
      >
        <span class="row">
          <img class="logo" :src="logo(item.account.provider)" :class="item.account.provider" alt="" />
          <strong class="clip">{{ item.alias || item.name }}</strong>
          <i v-if="item.stale" class="dot warn"></i>
        </span>
        <span v-if="item.models.length > 1" class="model-rings">
          <span v-for="model in item.models" :key="model.name" class="quota-ring">
            <Rings
              kind="rail"
              :windows="model.windows"
              :account-id="item.account.id"
              :stale="item.stale"
            />
            <b>{{ quotaPercent(model.windows[0].remaining) }}</b>
          </span>
        </span>
        <span v-else-if="item.windows.length" class="quota-ring">
          <Rings kind="rail" :windows="item.windows" :account-id="item.account.id" :stale="item.stale" />
          <b>{{ item.value }}</b>
        </span>
        <b v-else class="balance">{{ item.value || '—' }}</b>
        <small v-if="!item.status && item.models.length > 1" class="model-labels"
          ><span>Gemini</span><span>Claude/GPT</span></small
        >
        <small v-else-if="!item.status && item.paired">5h · 7d</small>
        <small v-else>{{
          item.status ||
          (item.account.provider === 'deepseek' && sharedBalance ? t('共用余额') : item.caption)
        }}</small>
      </button>
      <div
        v-for="item in localCards"
        :key="item.id"
        class="card overview-card"
        :data-provider="item.id"
        :title="t('本机日志') + ' · ' + t('近 30 天') + ' · ' + exact(item.total)"
      >
        <span class="row"
          ><img class="logo" :src="icon(item.id)" :class="item.id" alt="" /><strong>{{
            label(item.id)
          }}</strong></span
        >
        <b class="balance">{{ display(item.total) }}</b>
        <small>{{ t('近 30 天') }} Token</small>
      </div>
    </section>
    <section class="card token-summary">
      <div class="between">
        <h3>{{ t('Token 概览') }}</h3>
        <div
          v-if="week.some((d) => d.height)"
          class="overview-week"
          :aria-label="t('近 7 天 Token 使用量')"
        >
          <span v-for="d in week" :key="d.key" :title="d.key + ' · ' + exact(d.value)"
            ><i :style="{ height: d.height / 2 + 'px' }"></i
          ></span>
        </div>
      </div>
      <div class="overview-totals">
        <div v-for="(entry, i) in totals" :key="entry.span" :title="exact(entry.total)">
          <small>{{ t(periodNames[i]) }}</small
          ><b>{{ display(entry.total) }}</b>
        </div>
      </div>
      <small v-if="codexSource" class="codex-source muted">{{ codexSource }}</small>
      <section class="source-share" :title="note">
        <div class="between">
          <h3>{{ t('来源占比') }}</h3>
          <div class="segments">
            <button
              v-for="{ span } in totals"
              :key="span"
              :class="{ selected: period === span }"
              :aria-pressed="period === span"
              @click="period = span"
            >
              {{ t('{days}日').replace('{days}', String(span)) }}
            </button>
          </div>
          <strong :title="exact(range.total)">{{ display(range.total) }} Token</strong>
        </div>
        <template v-if="shares.length">
          <div class="stack" :class="{ compact: shares[0].count > (range.total || 0) * 0.95 }">
            <div
              v-for="s in shares"
              :key="s.id"
              :style="{ flex: s.count, '--segment': s.color }"
              :title="label(s.id) + ' · ' + exact(s.count)"
            >
              <span
                ><b>{{ label(s.id) }}</b
                >{{ s.percent }}</span
              >
            </div>
          </div>
          <div class="legend row">
            <span v-for="s in shares" :key="s.id" :title="exact(s.count)">
              <i :style="{ background: s.color }"></i>{{ label(s.id) }} <b>{{ s.percent }}</b>
            </span>
          </div>
        </template>
        <p v-else class="muted" role="status">
          {{
            t(loading ? '正在读取本机用量…' : range.total === 0 ? '暂无 Token 消耗' : '暂无 Token 活动')
          }}
        </p>
      </section>
    </section>
    <section v-if="hasHistory" class="card token-activity">
      <div class="between">
        <h3>{{ t('Token 活动') }}</h3>
        <button class="link zoom" :aria-pressed="fitYear" @click="fitYear = !fitYear">
          {{ t(fitYear ? '放大' : '查看全年') }}
        </button>
        <div class="segments">
          <button
            v-for="(title, key) in modes"
            :key="key"
            :class="{ selected: mode === key }"
            :aria-pressed="mode === key"
            @click="mode = key"
          >
            {{ t(title) }}
          </button>
        </div>
      </div>
      <div class="activity-plot" @pointerleave="hovered = undefined">
        <div
          ref="plot"
          class="plot-scroll"
          :class="{ fit: fitYear }"
          @pointerdown="pan"
          @scroll="hovered = undefined"
          @wheel="scrollPlot"
        >
          <div class="usage-grid">
            <i
              v-for="(c, index) in cells"
              :key="index"
              :class="{ padding: c.padding }"
              :style="{ '--level': c.intensity ? Math.round(24 + 76 * c.intensity) + '%' : '0%' }"
              @pointerenter="inspect(index, $event)"
            ></i>
          </div>
          <div class="months">
            <span
              v-for="m in months"
              :key="m.col"
              :style="{ gridColumn: m.col + ' / span 3', justifySelf: m.col >= 50 ? 'end' : 'start' }"
              >{{ m.text }}</span
            >
          </div>
        </div>
        <div v-if="cell && !cell.padding" role="tooltip" class="hover-label" :style="tooltip">
          {{ hoverDate }}<br /><strong>{{
            cell.value == null ? t('暂无记录') : display(cell.value) + ' Token'
          }}</strong>
        </div>
      </div>
    </section>
  </div>
</template>

<style scoped>
.usage-overview {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 10px;
  color: var(--sub);
  font-variant-numeric: tabular-nums;
}
/* 亮色桌面透过玻璃时，保留原主题色并提高小字号和图表的对比度。 */
[data-material='glass'] .usage-overview .card {
  background-color: color-mix(in srgb, var(--bg) 30%, var(--card));
}
.token-summary,
.token-activity {
  padding: 12px 14px;
}
.overview-totals {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  margin: 10px 0 12px;
  gap: 5px;
}
.overview-totals b {
  display: block;
  font-size: 16px;
  line-height: 24px;
}
.overview-totals small {
  color: var(--muted);
  font-size: 11px;
}
.overview-week {
  display: flex;
  gap: 3px;
  width: 80px;
  height: 19px;
}
.overview-week span {
  flex: 1;
  height: 100%;
  display: flex;
  align-items: end;
}
.overview-week i {
  display: block;
  width: 100%;
  background: var(--bar);
  border-radius: 3px;
}
.overview-week span:last-child i {
  background: var(--accent);
}
.overview-week span:hover i {
  background: var(--link);
}
.account-list {
  display: flex;
  flex-wrap: wrap;
  gap: 7px;
}
.overview-card {
  flex: 1 1 calc((100% + 7px) / var(--columns) - 7px);
  min-width: 0;
  grid-template-columns: minmax(0, 1fr);
  height: auto;
  display: grid;
  grid-template-rows: auto 51px auto;
  align-items: center;
  justify-content: stretch;
  text-align: center;
  gap: 5px;
  padding: 9px 7px 7px;
  white-space: normal;
}
.overview-card .row {
  gap: 4px;
  min-width: 0;
  font-size: 11px;
}
.overview-card .logo {
  width: 14px;
  height: 14px;
}
.overview-card small {
  color: var(--muted);
  font-size: 10.5px;
}
.overview-card .dot {
  width: 5px;
  height: 5px;
}
.balance {
  font-size: 17px;
  font-weight: 650;
  overflow-wrap: anywhere;
  letter-spacing: -0.35px;
}
.quota-ring {
  position: relative;
  display: grid;
  place-items: center;
  justify-self: center;
  width: 50px;
  height: 50px;
  --accent: var(--green);
}
.quota-ring svg {
  width: 100%;
  height: 100%;
}
.quota-ring b {
  position: absolute;
  font-size: 12px;
}
.model-rings,
.model-labels {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 3px;
}
.model-rings .quota-ring {
  width: min(100%, 48px);
}
.model-rings b,
.overview-card .model-labels {
  font-size: 9px;
}
.source-share {
  border-top: 1px solid var(--line);
  padding-top: 10px;
}
.stack {
  display: flex;
  gap: 2px;
  margin: 9px 0;
  border-radius: 7px;
  overflow: hidden;
}
.stack > div {
  container-type: inline-size;
  display: grid;
  place-items: center;
  min-width: 1px;
  height: 32px;
  background: linear-gradient(
    color-mix(in srgb, var(--segment) 72%, #121926),
    color-mix(in srgb, var(--segment) 50%, #121926)
  );
  border-radius: 4px;
}
.stack span {
  display: none;
  font-size: 11px;
  color: white;
  font-weight: 600;
  white-space: nowrap;
}
.stack b {
  display: none;
  margin-right: 5px;
  color: inherit;
}
@container (min-width:52px) {
  .stack span {
    display: block;
  }
}
@container (min-width:135px) {
  .stack b {
    display: inline;
  }
}
.stack.compact {
  gap: 0;
}
.stack.compact > div {
  height: 6px;
  background: var(--segment);
  border-radius: 0;
}
.stack.compact span {
  display: none;
}
.legend {
  flex-wrap: wrap;
  gap: 5px 18px;
}
.legend span {
  display: inline-flex;
  gap: 5px;
  align-items: center;
  font-size: 11px;
}
.legend i {
  width: 7px;
  height: 7px;
  border-radius: 50%;
}
.source-share p {
  margin: 9px 0 0;
}
.source-share .between,
.token-activity .between {
  justify-content: flex-start;
  flex-wrap: wrap;
}
.source-share .between strong,
.token-activity .segments {
  margin-left: auto;
}
.segments button {
  padding: 0 8px;
}
.codex-source {
  display: block;
  font-size: 11px;
  margin: -4px 0 10px;
}
.zoom {
  font-size: 11px;
  padding: 0 4px;
}
.plot-scroll {
  overflow-x: auto;
  touch-action: pan-y;
}
.plot-scroll:not(.fit) {
  cursor: grab;
}
.plot-scroll:not(.fit):active {
  cursor: grabbing;
}
.plot-scroll:not(.fit) > div {
  min-width: 740px;
  column-gap: 3px;
}
.plot-scroll:not(.fit) .usage-grid {
  row-gap: 3px;
}
.activity-plot {
  position: relative;
  margin-top: 12px;
}
.usage-grid,
.months {
  display: grid;
  grid-template-columns: repeat(53, minmax(0, 1fr));
  column-gap: 1.6px;
}
.usage-grid {
  grid-template-rows: repeat(7, 1fr);
  grid-auto-flow: column;
  row-gap: 1.6px;
  aspect-ratio: 53/7;
}
.usage-grid i {
  border-radius: 32%;
  background: color-mix(
    in srgb,
    var(--accent) var(--level),
    color-mix(in srgb, var(--text) 9%, transparent)
  );
}
.usage-grid .padding {
  visibility: hidden;
}
.months {
  margin-top: 6px;
  font-size: 11px;
  color: var(--muted);
  white-space: nowrap;
}
.hover-label {
  position: absolute;
  transform: translateX(-50%);
  pointer-events: none;
  border-radius: 10px;
  background: #1c1e22;
  color: #fff;
  padding: 6px 10px;
  font-size: 11px;
  line-height: 16px;
  box-shadow: 0 4px 14px #0003;
  width: max-content;
  max-width: 164px;
}
.hover-label strong {
  color: inherit;
}
@container (max-width:405px) {
  .token-summary,
  .token-activity {
    padding: 10px;
  }
  .months span:nth-child(even) {
    display: none;
  }
}
</style>
