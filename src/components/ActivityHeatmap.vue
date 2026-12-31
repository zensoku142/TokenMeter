<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { ChevronLeft, ChevronRight, X } from '@lucide/vue'
import { languageTag, t } from '../i18n'
import {
  activityModes, calendarMonths, heatmapIntensity, offsetDay, overviewCells, scrollPlot, yearDays,
  type ActivityMode,
} from '../overview'
import { icon, local } from '../state'
import type { DashboardDay } from '../types'

const props = defineProps<{
  daily: Record<string, DashboardDay>
  range: { start: string; end: string }
  firstDay: string | null
}>()
const mode = ref<ActivityMode>('day')
const page = ref(0)
const end = computed(() => offsetDay(props.range.end, -365 * page.value))
const start = computed(() => offsetDay(end.value, -364))
const older = computed(() => !!props.firstDay && props.firstDay < start.value)
const days = computed(() => yearDays(end.value).map(day => {
  const outside = day.key < props.range.start
  const value = day.padding || outside ? undefined : props.daily[day.key]?.total
  return { ...day, outside, value }
}))
const months = computed(() => calendarMonths(days.value, languageTag.value))
const weekdays = computed(() => {
  const formatter = new Intl.DateTimeFormat(languageTag.value, { weekday: 'short' })
  return days.value.slice(0, 7).map(d => formatter.format(new Date(d.key + 'T12:00:00')))
})
const cells = computed(() => {
  // 「全部」可能跨多个年历页。累计从筛选的起点算，翻页不清零。
  let openingTotal = 0
  if (mode.value === 'total' && older.value) {
    for (const [date, row] of Object.entries(props.daily)) {
      if (date < start.value) openingTotal += row.total
    }
  }
  const values = overviewCells(days.value, mode.value, openingTotal)
  const maximum = Math.max(0, ...values.map(cell => cell.value ?? 0))
  const trailing = -days.value[days.value.length - 1].offset
  return days.value.map((d, i) => {
    const cell = values[i]
    // 最后一周的周柱按最后一个有效日对齐，避免低用量恰好落在隐藏的补位格。
    const bar = !d.padding && i >= values.length - 7 ? values[i + trailing] : cell
    const level = mode.value === 'day' ? heatmapIntensity(d.value ?? 0, maximum) : bar.intensity * 4
    return { ...d, level, period: cell.key, sum: cell.value }
  })
})
const exact = (value: number) => value.toLocaleString(languageTag.value)
const reading = (value?: number) => value == null ? t('暂无记录') : exact(value) + ' Token'
const plot = ref<HTMLElement>()
const fit = ref(false)
const tip = ref<{ left: string; top: string; above: boolean; index: number }>()
const hovered = computed(() => tip.value && cells.value[tip.value.index])
function inspect(index: number, event: Event) {
  if (drag?.moved || selected.value) return
  const rect = (event.currentTarget as HTMLElement).getBoundingClientRect()
  tip.value = {
    left: Math.max(6, Math.min(innerWidth - 228, rect.left + rect.width / 2 - 111)) + 'px',
    top: (rect.top >= 105 ? rect.top - 6 : rect.bottom + 6) + 'px',
    index, above: rect.top >= 105,
  }
}

// null 表示跟随最新日期。铺满全年时没有可滚动范围，不能丢掉放大后的横向位置。
let anchor: number | null = null
let previousWidth = 0
let programmed: number | undefined
function restore() {
  const el = plot.value
  if (!el?.clientWidth) return
  previousWidth = Math.max(0, el.scrollWidth - el.clientWidth)
  const left = Math.min(anchor ?? previousWidth, previousWidth)
  if (Math.abs(left - el.scrollLeft) <= .5) return
  el.scrollLeft = left
  programmed = el.scrollLeft
}
function record() {
  tip.value = undefined
  const el = plot.value!
  const width = el.scrollWidth - el.clientWidth
  // 调宽窗口时浏览器可在 ResizeObserver 前自行截断 scrollLeft。
  const resized = width < previousWidth && anchor !== null && anchor >= width
  const manual = el.scrollLeft !== programmed
  previousWidth = width
  programmed = undefined
  if (width > 0 && manual && !resized) {
    anchor = width - el.scrollLeft <= 2 ? null : Math.max(0, el.scrollLeft)
  }
}
let drag: { x: number; left: number; moved: boolean; id: number } | undefined
function begin(event: PointerEvent) {
  const el = plot.value!
  if (event.button !== 0 || event.pointerType === 'touch' || el.scrollWidth <= el.clientWidth) return
  drag = { x: event.clientX, left: el.scrollLeft, moved: false, id: event.pointerId }
}
function move(event: PointerEvent) {
  if (!drag || drag.id !== event.pointerId || !event.buttons) return
  const delta = drag.x - event.clientX
  if (!drag.moved && Math.abs(delta) < 5) return
  const el = plot.value!
  // 越过拖动阈值再接管指针，普通点击仍交给日期按钮。
  if (!drag.moved) el.setPointerCapture(drag.id)
  drag.moved = true
  programmed = undefined
  tip.value = undefined
  el.scrollLeft = drag.left + delta
}
const observer = new ResizeObserver(restore)
onMounted(() => {
  observer.observe(plot.value!)
  restore()
})
onBeforeUnmount(() => observer.disconnect())
watch([page, fit, mode], () => {
  tip.value = undefined
  restore()
}, { flush: 'post' })

const selected = ref('')
const dialog = ref<HTMLDialogElement>()
const detail = computed(() => props.daily[selected.value])
const sources = computed(() => Object.entries(detail.value?.sources ?? {})
  .sort(([a, x], [b, y]) => y - x || a.localeCompare(b)))
const cursor = ref('')
const recorded = computed(() => days.value.filter(d => d.value != null).map(d => d.key))
const tabStop = computed(() => recorded.value.includes(cursor.value) ? cursor.value : recorded.value.at(-1))
function focusDay(key: string, preventScroll: boolean) {
  cursor.value = key
  plot.value?.querySelector<HTMLButtonElement>(`[data-d="${key}"]`)?.focus({ preventScroll })
}
// 记录列表保留数值为零的日期，跳过补位和完全没有读数的日子。
function navigate(event: KeyboardEvent) {
  const day = tabStop.value
  if (!day || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return
  const dates = recorded.value
  let target: string | undefined
  switch (event.key) {
    case 'Home': target = dates[0]; break
    case 'End': target = dates.at(-1); break
    case 'ArrowUp':
    case 'ArrowLeft': target = dates[dates.indexOf(day) - 1]; break
    case 'ArrowDown':
    case 'ArrowRight': target = dates[dates.indexOf(day) + 1]; break
    default: return
  }
  event.preventDefault()
  focusDay(target ?? day, false)
}
async function openDay(key: string) {
  if (!props.daily[key]) return
  tip.value = undefined
  selected.value = key
  await nextTick()
  dialog.value?.showModal()
}
function closeDay() {
  focusDay(selected.value, true)
  selected.value = ''
  tip.value = undefined
}
</script>

<template>
  <div class="activity-heatmap">
    <div class="between toolbar">
      <div class="row">
        <button v-if="older || page" :disabled="!older" :aria-label="t('前 365 天')" @click="page++"><ChevronLeft /></button>
        <span>{{ start }} – {{ end }}</span>
        <button v-if="older || page" :disabled="!page" :aria-label="t('后 365 天')" @click="page--"><ChevronRight /></button>
      </div>
      <div class="periods" role="group" :aria-label="t('热力图统计方式')">
        <button v-for="(label, key) in activityModes" :key="key" :aria-pressed="mode === key"
          @click="mode = key">{{ t(label) }}</button>
      </div>
    </div>
    <div class="heat-layout">
      <div class="weekday" aria-hidden="true">
        <span v-for="(day, i) in weekdays" :key="i">{{ i % 2 ? '' : day }}</span>
      </div>
      <div ref="plot" class="heat-scroll" :class="{ fit }" @scroll="record" @wheel="scrollPlot"
        @pointerdown="begin" @pointermove="move" @pointercancel="drag = undefined" @pointerup="drag = undefined"
        @pointerleave="tip = undefined" @keydown="navigate">
        <div class="heat-grid">
          <template v-for="(cell, index) in cells" :key="cell.key">
            <i v-if="cell.padding" class="padding" aria-hidden="true" />
            <button v-else type="button" class="heat" :data-d="cell.key" :data-t="cell.value"
              :class="cell.outside ? 'outside' : cell.sum == null ? 'missing' : cell.sum === 0 ? 'zero' : 'lvl-' + cell.level"
              :aria-label="cell.key + ' · ' + (cell.outside ? t('范围外') : reading(cell.value))"
              :aria-disabled="cell.value == null" :tabindex="cell.key === tabStop ? 0 : -1"
              @pointerenter="inspect(index, $event)" @pointerleave="tip = undefined"
              @focus="cursor = cell.key; inspect(index, $event)" @blur="tip = undefined"
              @click="openDay(cell.key)" />
          </template>
        </div>
        <div class="months" aria-hidden="true">
          <span v-for="m in months" :key="m.col" :style="{ gridColumn: m.col + ' / span 3' }">{{ m.text }}</span>
        </div>
      </div>
    </div>
    <div class="between heat-footer">
      <button class="link" :aria-pressed="fit" @click="fit = !fit">{{ t(fit ? '放大' : '查看全年') }}</button>
      <div class="heat-legend">
        <template v-if="range.start > start"><i class="outside" />{{ t('范围外') }}</template>
        <i class="missing" />{{ t('暂无记录') }} <i class="zero" />0
        <span>{{ t('少') }}</span><i v-for="n of 4" :key="n" :class="'lvl-' + n" />{{ t('多') }}
      </div>
    </div>
    <p v-if="!firstDay" class="no-records">{{ t('所选范围没有本机用量记录') }}</p>
    <div v-if="tip && hovered" class="heat-tip" role="tooltip" :style="{ left: tip.left, top: tip.top }"
      :class="{ above: tip.above }">
      <span>{{ hovered.key }}</span>
      <strong>{{ hovered.outside ? t('范围外') : reading(hovered.value) }}</strong>
      <template v-if="mode !== 'day' && !hovered.outside">
        <span>{{ hovered.period }}</span><b>{{ t(activityModes[mode]) }} · {{ reading(hovered.sum) }}</b>
      </template>
    </div>
    <dialog ref="dialog" class="day-detail" aria-labelledby="day-title" @close="closeDay"
      @click.self="dialog?.close()">
      <section v-if="detail">
        <div class="between">
          <h3 id="day-title">{{ selected }} · {{ t('当天来源') }}</h3>
          <button autofocus :title="t('清除筛选')" :aria-label="t('清除筛选')" @click="dialog?.close()"><X /></button>
        </div>
        <div class="day-total"><strong>{{ exact(detail.total) }} Token</strong>
          <span>{{ t('请求数') }} {{ exact(detail.calls) }}</span>
        </div>
        <div v-for="[id, value] in sources" :key="id" class="entry">
          <img :class="['logo', id]" :src="icon(id)" alt="" />
          <span>{{ local[id] || id }}</span><b>{{ exact(value) }} Token</b>
        </div>
        <button class="outline back" @click="dialog?.close()">{{ t('返回热力图') }}</button>
      </section>
    </dialog>
  </div>
</template>

<style scoped>
.activity-heatmap {
  min-width:0;
  --empty-day:color-mix(in srgb,var(--text) 8%,transparent);
  --day-color:var(--chart-color,var(--accent));
}
.toolbar, .heat-footer {
  font-size:var(--report-label);
  color:var(--muted);
  flex-wrap:wrap;
  gap:8px 12px;
}
.toolbar svg, .day-detail svg { block-size:14px; inline-size:14px; }
.toolbar button, .day-detail button { height:24px; padding-inline:6px; }
.heat-layout {
  margin-block:14px 8px;
  display:flex;
  gap:8px;
}
.heat-scroll {
  min-width:0;
  flex:1;
  overflow-x:auto;
  scrollbar-width:none;
  --year-width:792px;
  --day-gap:3px;
}
.heat-scroll.fit { --year-width:0; --day-gap:1.5px; }
/* 月份和日期共享 53 周列宽。星期列另为月份和间隙留出 22px。 */
.months, .heat-grid {
  min-inline-size:var(--year-width);
  display:grid;
  grid-template-columns:repeat(53,minmax(0,1fr));
  gap:var(--day-gap);
}
.fit :is(.heat-grid,.months) { inline-size:100%; }
.heat-grid, .weekday { grid-template-rows:repeat(7,1fr); }
.heat-grid { grid-auto-flow:column; aspect-ratio:53 / 7; }
.weekday { display:grid; row-gap:3px; padding-block-end:22px; }
.weekday span, .months {
  white-space:nowrap;
  font-size:var(--report-tiny);
  color:var(--muted);
  line-height:1;
}
.weekday span { align-self:center; text-align:right; }
.months { margin-block-start:8px; block-size:14px; }
.heat-grid .heat, .heat-legend i {
  display:block;
  padding:0;
  height:100%;
  min-inline-size:0;
  border-radius:2.5px;
  background:var(--cell,var(--empty-day));
}
.heat[aria-disabled=true] { cursor:default; }
.heat:is(:hover,:focus-visible) { outline:1.5px solid var(--text); outline-offset:-1px; }
.outside, .zero { --cell:transparent; }
.outside { box-shadow:inset 0 0 0 1px var(--line); }
.zero { box-shadow:inset 0 0 0 1.5px var(--muted); }
.lvl-1 { --share:18%; }
.lvl-2 { --share:45%; }
.lvl-3 { --share:80%; }
:is(.lvl-1,.lvl-2,.lvl-3) { --cell:color-mix(in srgb,var(--day-color) var(--share),var(--empty-day)); }
.lvl-4 { --cell:var(--day-color); }
.heat-footer button { padding:0; height:23px; }
.heat-legend { display:flex; align-items:center; gap:5px; font-size:var(--report-caption); }
.heat-legend i { width:11px; height:11px; }
.heat-legend :is(span,i.zero,i.missing) { margin-inline-start:5px; }
.heat-tip { width:222px; z-index:6; }
.heat-tip.above { transform:translateY(-100%); }
.heat-tip span, .no-records, .day-total span { color:var(--muted); }
.no-records { text-align:center; margin:8px 0 0; }
.day-detail {
  box-shadow:0 10px 32px var(--shadow);
  width:min(350px,calc(100vw - 32px));
  padding:0;
  border:1px solid var(--stroke);
  border-radius:var(--gap);
  color:var(--text);
  background:var(--popup);
}
.day-detail::backdrop { background:#080b1438; }
.day-detail section { padding:16px 18px; }
.day-detail h3 { margin:0; font-size:var(--report-title); }
.day-total {
  display:flex;
  align-items:baseline;
  flex-wrap:wrap;
  gap:10px;
  margin-block:12px;
}
.day-total strong { font-size:calc(19px * var(--ui-scale)); }
.entry {
  padding-block:10px;
  gap:7px;
  display:flex;
  align-items:center;
  border-block-start:1px solid var(--line);
}
.entry b { margin-inline-start:auto; }
.day-detail .back { display:inline-flex; width:100%; margin-top:12px; height:30px; }
@media (max-width:920px) {
  .fit .months span:nth-child(even) { visibility:hidden; }
  .fit .heat-grid { min-block-size:70px; }
}
</style>
