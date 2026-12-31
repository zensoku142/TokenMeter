<script setup lang="ts">
import { computed, nextTick, onMounted, ref } from 'vue'
import { invoke } from '@tauri-apps/api/core'
import { CalendarDays, ChevronLeft, ChevronRight, Trash2 } from '@lucide/vue'
import { t, weekday } from '../i18n'
import { notify } from '../state'

const dates = ref<string[]>()
const failed = ref(false)
const start = ref('')
const end = ref('')
const picking = ref<'start' | 'end'>()
const month = ref('')
const confirming = ref(false)
const clearing = ref(false)
const calendar = ref<HTMLElement>()
const startButton = ref<HTMLButtonElement>()
const endButton = ref<HTMLButtonElement>()
const available = computed(() => new Set(dates.value))
const months = computed(() => [...new Set(dates.value?.map(day => day.slice(0, 7)))])
const index = computed(() => months.value.indexOf(month.value))
const selected = computed(() => {
  if (!available.value.has(start.value) || !available.value.has(end.value)) return 0
  return dates.value!.filter(day => day >= start.value && day <= end.value).length
})
const grid = computed(() => {
  // 只做日历运算，避免跨时区和夏令时改变数据库里的本地日期。
  const first = new Date(month.value + '-01T00:00:00Z')
  const offset = (first.getUTCDay() + 6) % 7
  first.setUTCMonth(first.getUTCMonth() + 1, 0)
  const days = Array.from({ length: first.getUTCDate() }, (_, i) => month.value + '-' + String(i + 1).padStart(2, '0'))
  return { offset, days }
})

async function load() {
  failed.value = false
  dates.value = undefined
  try {
    dates.value = await invoke<string[]>('clearable_history_days')
  } catch {
    failed.value = true
  }
}
onMounted(load)

function toggle(field: 'start' | 'end') {
  if (picking.value === field) return close()
  picking.value = field
  month.value = ((field === 'end' && end.value) || start.value).slice(0, 7) || months.value[months.value.length - 1]
  nextTick(() => calendar.value?.scrollIntoView({ block: 'nearest' }))
}
function close() {
  const target = picking.value === 'start' ? startButton : endButton
  picking.value = undefined
  target.value?.focus({ preventScroll: true })
}
function selectable(day: string) {
  return available.value.has(day) && (picking.value !== 'end' || day >= start.value)
}
function choose(day: string) {
  if (!selectable(day)) return
  if (picking.value === 'start') {
    start.value = day
    end.value = ''
    picking.value = 'end'
  } else {
    end.value = day
    close()
  }
}
async function clearHistory() {
  if (!confirming.value || !selected.value || clearing.value) return
  clearing.value = true
  try {
    await invoke('clear_history', { start: start.value, end: end.value })
    notify(t('已清除所选日期的用量记录'))
  } catch {
    notify(t('清除失败，请重试'))
  } finally {
    // 确认期间可发生后台刷新，重新读取真实可选日期，不在前端推断删除结果。
    start.value = end.value = ''
    clearing.value = confirming.value = false
    await load()
  }
}
</script>

<template>
  <div class="clear-history" @keydown.esc.stop="picking && close()">
    <div v-if="failed" class="row">
      <small>{{ t('可清除日期加载失败') }}</small>
      <button class="link" @click="load">{{ t('重试') }}</button>
    </div>
    <small v-else-if="!dates" role="status">{{ t('正在加载用量…') }}</small>
    <small v-else-if="!dates.length" role="status">{{ t('暂无历史记录') }}</small>
    <template v-else>
      <small>{{ t('仅可选择有记录的日期') }}</small>
      <div class="date-fields">
        <button ref="startButton" class="tm-ui-button" :aria-label="t('开始日期')" :aria-expanded="picking === 'start'"
          :disabled="confirming" @click="toggle('start')">
          <span>{{ t('开始日期') }}</span><b><CalendarDays />{{ start || t('选择日期') }}</b>
        </button>
        <button ref="endButton" class="tm-ui-button" :aria-label="t('结束日期')" :aria-expanded="picking === 'end'"
          :disabled="confirming || !start" @click="toggle('end')">
          <span>{{ t('结束日期') }}</span><b><CalendarDays />{{ end || t('选择日期') }}</b>
        </button>
      </div>
      <div v-if="picking" ref="calendar" class="history-calendar" role="group"
        :aria-label="t(picking === 'start' ? '开始日期' : '结束日期')">
        <div class="row months">
          <button class="tm-ui-button round" :aria-label="t('上一个有记录的月份')" :disabled="index <= 0"
            @click="month = months[index - 1]"><ChevronLeft /></button>
          <select v-model="month" :aria-label="t('有记录的月份')">
            <option v-for="key in months" :key="key" :value="key">{{ key }}</option>
          </select>
          <button class="tm-ui-button round" :aria-label="t('下一个有记录的月份')" :disabled="index >= months.length - 1"
            @click="month = months[index + 1]"><ChevronRight /></button>
        </div>
        <div class="history-days">
          <span v-for="i in 7" :key="i">{{ weekday(i - 1) }}</span>
          <button v-for="(day, i) in grid.days" :key="day" :style="i === 0 ? { gridColumnStart: grid.offset + 1 } : {}"
            :aria-label="day" :aria-pressed="day === start || day === end" :disabled="!selectable(day)"
            @click="choose(day)">{{ i + 1 }}</button>
        </div>
      </div>
    </template>
    <template v-if="confirming">
      <small>{{ t('将永久清除以上记录（含首尾两天），这些日期不会重新写入历史。') }}</small>
      <small>{{ t('只清除本机保存的记录，不影响原始日志、平台账单或 Hub 数据。') }}</small>
    </template>
    <div class="row end">
      <small v-if="dates?.length" aria-live="polite">{{ selected
        ? t('已选 {n} 天').replace('{n}', String(selected))
        : t('有记录 {n} 天').replace('{n}', String(dates.length)) }}</small>
      <template v-if="confirming">
        <button class="tm-ui-button" :disabled="clearing" @click="confirming = false">{{ t('取消') }}</button>
        <button class="primary danger" :disabled="clearing" @click="clearHistory">{{ t('确认清除') }}</button>
      </template>
      <button v-else class="tm-ui-button" :disabled="!selected" @click="picking = undefined; confirming = true">
        <Trash2 />{{ t('清除数据') }}
      </button>
    </div>
  </div>
</template>

<style scoped>
.clear-history { display: grid; gap: 7px; min-width: 0; }
.date-fields { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 6px; }
.date-fields button { flex-direction: column; align-items: flex-start; font-variant-numeric: tabular-nums; }
.date-fields span, .history-days span { color: var(--muted); }
.date-fields b { display: flex; align-items: center; gap: 5px; font-weight: 500; }
.date-fields button[aria-expanded=true] { border-color: var(--accent); background: rgba(var(--accent-rgb), .12); }
.history-calendar { border: 1px solid var(--line); border-radius: 9px; padding: 7px; }
.months { justify-content: space-between; }
.history-days { display: grid; grid-template-columns: repeat(7, minmax(0, 1fr)); gap: 3px; margin-top: 5px; }
.history-days span { text-align: center; font-size: .625rem; padding: 3px 0; }
.history-days button { border: 0; border-radius: 6px; min-width: 0; padding: 0; height: 26px; font-size: .75rem;
  font-variant-numeric: tabular-nums; color: var(--text); background: rgba(var(--accent-rgb), .15); }
.history-days button:disabled { color: var(--muted); background: transparent; opacity: .48; }
.history-days button:hover:enabled { background: rgba(var(--accent-rgb), .3); }
.history-days button[aria-pressed=true] { background: var(--accent); color: #fff; }
.end small { margin-right: auto; }
</style>
