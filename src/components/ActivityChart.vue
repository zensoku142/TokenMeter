<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { t } from '../i18n'
import { tokens } from '../metrics'
import { chartType as savedChartType, interval as savedInterval } from '../state'
import { activitySeries, hitRate, intervalLabel, series, timeLabel } from '../activity'
import type { ActivityRow } from '../types'

const props = defineProps<{
  rows?: ActivityRow[]
  prepared?: ReturnType<typeof activitySeries>
  intervalMinutes?: number
  chartStyle?: 'line' | 'bar'
  modelName?: string
  speed: boolean
  local: boolean
  estimated: boolean
  loading: boolean
  failed: boolean
  currency: string
}>()
const emit = defineEmits<{ selectModel: [name: string] }>()
// 独立仪表盘没有主窗的账户状态，复用它已按日期和筛选项分好的数据。
const interval = computed(() => props.intervalMinutes ?? savedInterval.value)
const chartType = computed(() => props.chartStyle ?? savedChartType.value)
const selected = ref('')
const labels = { read: '命中缓存', miss: '未命中', output: '输出' }
const enabled = ref({ read: true, miss: true, output: true })
const visible = computed(() => series.filter((k) => enabled.value[k]))
const data = computed(() => props.prepared ?? activitySeries(props.rows ?? [], interval.value))
const model = computed(
  () => data.value.models.find((m) => m.name === (props.modelName ?? selected.value)) || data.value.models[0],
)
const points = computed(() => (props.speed ? model.value?.points || [] : data.value.points))
const count = computed(() => points.value.length)
const limit = computed(() => (props.speed ? 7 : 24))
const first = ref(0),
  size = ref(1)
const last = computed(() => first.value + size.value)
const slice = computed(() => points.value.slice(first.value, last.value))
const current = ref(-1)
const hovered = computed(() => points.value[current.value])
const format = (n: number) => n.toLocaleString(document.documentElement.lang)
const value = (n: number) => String(+n.toFixed(1))
const lastSpeed = computed(() => value(points.value.at(-1)?.speed || 0) + ' t/s')
const axisMax = computed(() =>
  Math.max(1, ...points.value.map((p) => (props.speed ? p.speed * 1.15 : p.total * 1.08))),
)
const ticks = computed(() => {
  const base = 10 ** Math.floor(Math.log10(axisMax.value / 3))
  const step = ([1, 2, 5, 10].find((v) => base * v >= axisMax.value / 4) || 10) * base
  return Array.from({ length: Math.floor(axisMax.value / step) }, (_, i) => (i + 1) * step)
})
const tickStep = computed(() => Math.max(1, Math.ceil(size.value / (props.speed ? 5 : 7))))
const barWidth = computed(() => Math.min(70, (3600 * size.value) / (props.speed ? 295 : 370)) + '%')
const tip = ref({ left: '0px', transform: '' })
const rangeText = computed(() => {
  const p = hovered.value
  if (!p) return ''
  return intervalLabel(p.minute, interval.value)
})
const ma = computed(() =>
  current.value >= 4
    ? points.value.slice(current.value - 4, current.value + 1).reduce((s, p) => s + p.speed, 0) / 5
    : null,
)
const stateText = computed(() =>
  props.loading
    ? '正在同步'
    : props.failed
      ? '分时数据暂不可用，请刷新后重试'
      : props.speed
        ? '暂无可计速请求：输出至少 200 Token，耗时至少 1 秒'
        : props.estimated
          ? '已建立估算基线，下一次刷新后显示分时数据'
          : '今日暂无 Token 消耗',
)

function range(start: number, width: number) {
  size.value = Math.max(1, Math.min(count.value, width))
  first.value = Math.max(0, Math.min(count.value - size.value, start))
  current.value = -1
}
function reset() {
  range(count.value - limit.value, limit.value)
}
watch([() => props.speed, () => model.value?.name, interval], reset, { immediate: true })
watch(count, (length, old) => {
  // 刷新时保留手动选择的历史区段，只有贴着末尾才跟随最新记录。
  if (old <= limit.value || length <= limit.value) reset()
  else range(last.value >= old ? length - size.value : first.value, size.value)
})
function begin(e: PointerEvent) {
  const el = e.currentTarget as HTMLElement
  const rect = el.getBoundingClientRect()
  const p = ((e.clientX - rect.left) / rect.width) * count.value
  const left = first.value,
    right = last.value
  const handle = Math.min(size.value * 0.34, (7 * count.value) / rect.width)
  const edge = Math.abs(p - left) <= handle ? 'left' : Math.abs(p - right) <= handle ? 'right' : ''
  const start = p < left || p > right ? Math.round(p - size.value / 2) : left
  if (!edge) range(start, size.value)
  el.setPointerCapture(e.pointerId)
  el.onpointermove = (move) => {
    const delta = Math.round(((move.clientX - e.clientX) * count.value) / rect.width)
    if (edge === 'left') {
      const next = Math.max(0, Math.min(right - 1, left + delta))
      range(next, right - next)
    } else if (edge === 'right') range(left, Math.min(count.value, right + delta) - left)
    else range(start + delta, right - left)
  }
  el.onlostpointercapture = () => {
    el.onpointermove = null
  }
}
function scroll(e: WheelEvent) {
  const dir = Math.sign(e.deltaY || e.deltaX)
  if (e.ctrlKey) {
    const width = Math.min(
      count.value,
      Math.max(1, size.value + dir * Math.max(1, Math.round(size.value / 5))),
    )
    range(last.value - width, width)
  } else range(first.value + dir * Math.ceil(size.value / 5), size.value)
}
function hover(e: PointerEvent, i: number) {
  current.value = first.value + i
  const rect = (e.currentTarget as HTMLElement).getBoundingClientRect()
  tip.value = {
    left: Math.max(6, Math.min(innerWidth - 242, rect.left + rect.width / 2 - 118)) + 'px',
    // 仪表盘顶部空间较少，按提示框自身高度上移时留出 6px，避免首行被裁掉。
    transform: `translateY(max(6px, ${rect.top - 5}px - 100%))`,
  }
}
// 移动提示框不会改变折线，只有可见序列、区间或数据变化才重建路径。
const lines = computed(() =>
  visible.value.map((key) => {
    let previousY = 0
    const d = slice.value
      .map((p, i) => {
        const x = ((i + 0.5) * 400) / size.value
        const y = 100 - (p[key] * 100) / axisMax.value
        const mid = (i * 400) / size.value
        const command = i ? `C${mid} ${previousY} ${mid} ${y} ` : 'M'
        previousY = y
        return command + x + ' ' + y
      })
      .join(' ')
    return { key, d }
  }),
)
</script>
<template>
  <div class="activity-plot" :class="{ speed }">
    <div class="legend row">
      <span :class="{ estimated }">{{ t(local ? '本机日志' : estimated ? '估算' : '平台明细') }}</span>
      <div
        v-if="speed"
        class="models row"
        @wheel.prevent="
          ($event.currentTarget as HTMLElement).scrollBy({ left: $event.deltaY || $event.deltaX })
        "
      >
        <button
          v-for="m in data.models"
          :key="m.name"
          :aria-pressed="m === model"
          @click="selected = m.name; emit('selectModel', m.name)"
          :title="m.name"
        >
          <i></i><span class="clip">{{ m.name }}</span>
        </button>
      </div>
      <template v-else>
        <button
          v-for="key in series"
          :key="key"
          :aria-pressed="enabled[key]"
          :class="key"
          @click="enabled[key] = !enabled[key]"
        >
          <i></i>{{ t(labels[key]) }}
        </button>
        <span
          v-if="data.total"
          class="push clip"
          :title="format(data.total) + ' Token · ' + t('缓存命中率') + ' ' + data.rate"
          >{{ tokens(data.total) }} · {{ t('命中') }} {{ data.rate }}</span
        >
      </template>
    </div>
    <div v-if="!count" class="empty-plot">{{ t(stateText) }}</div>
    <div v-else class="plot-body row">
      <div
        v-if="speed && model"
        class="speed-readout"
        :title="t('峰值') + ' ≈' + model.peak.toFixed(1) + ' t/s'"
      >
        <strong>{{ lastSpeed }}</strong
        ><span>{{ t('均速') }} ≈{{ model.avg.toFixed(1) }}</span>
      </div>
      <div class="graph">
        <div class="chart">
          <div v-if="!speed" class="y-axis">
            <span v-for="n in ticks" :key="n" :style="{ bottom: (n / axisMax) * 100 + '%' }">{{
              tokens(n)
            }}</span>
          </div>
          <div class="bars" @pointerleave="current = -1" @wheel.prevent="scroll">
            <template v-if="!speed">
              <i
                class="guide"
                v-for="n in ticks"
                :key="n"
                :style="{ bottom: (n / axisMax) * 100 + '%' }"
              ></i>
              <svg v-if="chartType === 'line'" viewBox="0 0 400 100" preserveAspectRatio="none">
                <path
                  v-for="{ key, d } in lines"
                  :key="key"
                  :class="key"
                  :d="d"
                  vector-effect="non-scaling-stroke"
                />
              </svg>
            </template>
            <div
              class="slot"
              v-for="(p, i) in slice"
              :key="p.minute"
              @pointermove="hover($event, i)"
              :data-minute="p.minute"
            >
              <i
                v-if="speed"
                class="speed-bar"
                :class="{ latest: first + i === count - 1 }"
                :style="{ height: (p.speed / axisMax) * 100 + '%', width: barWidth }"
              ></i>
              <template v-else-if="chartType === 'bar'">
                <i
                  v-for="key in visible"
                  :key="key"
                  class="stack"
                  :class="key"
                  :style="{ height: (p[key] / axisMax) * 100 + '%', width: barWidth }"
                ></i>
              </template>
              <template v-else
                ><i
                  v-for="k in visible"
                  :key="k"
                  class="mark"
                  :class="k"
                  :style="{ bottom: (p[k] / axisMax) * 100 + '%' }"
                ></i
              ></template>
              <span v-if="i % tickStep === 0" class="tick">{{ timeLabel(p.minute) }}</span>
            </div>
          </div>
        </div>
        <div
          class="navigator"
          v-if="count > limit"
          @pointerdown.left.prevent="begin"
          @wheel.prevent="scroll"
          @dblclick="reset"
          role="slider"
          tabindex="0"
          :aria-label="t('查看时段')"
          :aria-valuemin="1"
          :aria-valuemax="count - size + 1"
          :aria-valuenow="first + 1"
          @keydown.left.prevent="range(first - 1, size)"
          @keydown.right.prevent="range(first + 1, size)"
        >
          <i
            v-for="p in points"
            :key="p.minute"
            :style="{ height: ((speed ? p.speed : p.total) / axisMax) * 100 + '%' }"
          ></i>
          <div
            class="selection"
            :style="{ left: (first / count) * 100 + '%', width: (size / count) * 100 + '%' }"
          >
            <i></i><i></i>
          </div>
        </div>
      </div>
    </div>
    <Teleport to="body">
      <section v-if="hovered" class="usage-tip" :style="tip" role="tooltip">
        <div class="between">
          <b>{{ rangeText }}</b
          ><b v-if="!speed">{{ t('总计') }} {{ format(hovered.total) }}</b>
        </div>
        <template v-if="speed">
          <div class="between">
            <span class="clip">{{ model?.name }}</span
            ><b>≈{{ hovered.speed.toFixed(1) }} t/s</b>
          </div>
          <div class="between">
            {{ t('首字')
            }}<b>{{ hovered.first != null ? '≈' + (hovered.first / 1000).toFixed(2) + 's' : '--' }}</b>
          </div>
          <div v-if="ma != null" class="between">
            MA5<b>≈{{ ma.toFixed(1) }} t/s</b>
          </div>
        </template>
        <template v-else>
          <small class="clip">{{ [...hovered.models].join(' · ') }}</small>
          <div class="between" v-for="k in series" :key="k">
            <span :class="k"><i></i>{{ t(labels[k]) }}</span
            ><b>{{ format(hovered[k]) }}</b>
          </div>
          <div class="between">
            {{ t('缓存命中率') }}<b>{{ hitRate(hovered.read, hovered.miss) }}</b>
          </div>
          <div class="between" v-if="hovered.cost != null">
            {{ t('本时段消耗金额')
            }}<b>{{ currency === 'USD' ? '$' : '¥' }}{{ hovered.cost.toFixed(4) }}</b>
          </div>
        </template>
      </section>
    </Teleport>
  </div>
</template>
<style scoped>
.activity-plot {
  height: calc(100% - 28px);
  margin-top: 4px;
  display: flex;
  flex-direction: column;
  gap: 5px;
}
.legend {
  height: 20px;
  flex-shrink: 0;
  gap: 6px;
  white-space: nowrap;
}
.legend .estimated {
  font-size: 11px;
  background: var(--control);
  border: 1px solid var(--line);
  padding: 0 5px;
  border-radius: 4px;
}
.legend button {
  height: 20px;
  gap: 3px;
  font-size: 11px;
  padding: 0 2px;
  flex-shrink: 0;
  color: var(--sub);
}
.legend button i,
.usage-tip i {
  width: 7px;
  height: 7px;
  background: var(--accent);
  display: inline-block;
}
.usage-tip i {
  margin-right: 6px;
}
.models {
  flex: 1;
  overflow: auto;
  scrollbar-width: none;
  gap: 6px;
}
.models button {
  max-width: 170px;
}
.models button:first-child {
  margin-left: auto;
}
.models button:last-child {
  margin-right: auto;
}
.models button[aria-pressed='true'] {
  font-weight: 700;
  color: var(--value);
  background: var(--control);
}
.legend button[aria-pressed='false'] {
  color: var(--muted);
}
.legend button[aria-pressed='false'] i {
  background: var(--muted);
}
.empty-plot {
  flex: 1;
  display: grid;
  place-items: center;
  text-align: center;
}
.plot-body {
  flex: 1;
  min-height: 0;
  gap: 10px;
}
.speed-readout {
  display: flex;
  flex-direction: column;
  gap: 2px;
  white-space: nowrap;
  min-width: 88px;
}
.speed-readout strong {
  font-size: 20px;
  font-weight: 700;
  line-height: 26px;
}
.graph {
  flex: 1;
  min-width: 0;
  height: 100%;
  display: flex;
  flex-direction: column;
  gap: 3px;
}
.chart {
  display: flex;
  flex: 1;
  min-height: 0;
  padding-bottom: 17px;
}
.y-axis {
  position: relative;
  width: 40px;
  flex-shrink: 0;
  font-size: 10px;
}
.y-axis span {
  position: absolute;
  right: 4px;
  transform: translateY(50%);
  white-space: nowrap;
}
.bars {
  position: relative;
  flex: 1;
  min-width: 0;
  display: flex;
  border-bottom: 1px solid var(--track);
  font-size: 10px;
}
.activity-plot:not(.speed) .bars {
  border-left: 1px solid var(--track);
}
.guide {
  position: absolute;
  left: 0;
  right: 0;
  border-top: 1px solid var(--line);
  opacity: 0.65;
}
.slot {
  flex: 1;
  min-width: 0;
  position: relative;
  display: flex;
  align-items: center;
  justify-content: end;
  flex-direction: column;
}
.slot:hover {
  background: var(--control);
}
.slot .stack {
  background: var(--chart-color, var(--accent));
  flex-shrink: 0;
}
.slot .stack:first-of-type {
  border-radius: 2px 2px 0 0;
}
.speed-bar {
  background: var(--bar);
  border-radius: 4px;
}
.speed-bar.latest,
.slot:hover .slot .stack:first-of-type {
  border-radius: 2px 2px 0 0;
}
.speed-bar {
  background: var(--chart-color, var(--accent));
}
.tick {
  position: absolute;
  top: 100%;
  white-space: nowrap;
  line-height: 16px;
}
.bars svg {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  overflow: visible;
}
.bars path {
  stroke: var(--chart-color, var(--accent));
  stroke-width: 1.5;
  fill: none;
}
.mark {
  position: absolute;
  height: 4px;
  width: 4px;
  border-radius: 50%;
  background: var(--chart-color, var(--accent));
  transform: translateY(50%);
}
.stack.read,
.mark.read,
path.read,
.read i {
  opacity: 0.4;
}
.stack.miss,
.mark.miss,
path.miss,
.miss i {
  opacity: 0.7;
}
.navigator {
  height: 14px;
  position: relative;
  display: flex;
  align-items: flex-end;
  cursor: pointer;
  touch-action: none;
}
.navigator > i {
  background: var(--chart-color, var(--accent));
  opacity: 0.38;
  flex: 1;
}
.speed .navigator > i {
  margin: 0 1px;
}
.selection {
  position: absolute;
  top: 0;
  bottom: 0;
  display: flex;
  justify-content: space-between;
  cursor: grab;
  background: color-mix(in srgb, var(--accent) 12%, transparent);
  border-inline: 1px solid var(--accent);
}
.selection i {
  margin-inline: -2px;
  align-self: center;
  width: 4px;
  height: 8px;
  background: var(--accent);
  border-radius: 2px;
  cursor: ew-resize;
}
.usage-tip {
  position: fixed;
  top: 0;
  z-index: 15;
  pointer-events: none;
  display: grid;
  gap: 5px;
  grid-template-columns: minmax(0, 1fr);
  width: 236px;
  padding: 11px 14px;
  background: var(--popup);
  border-radius: 10px;
  border: 1px solid var(--line);
  box-shadow: 0 5px 20px var(--shadow);
}
</style>
