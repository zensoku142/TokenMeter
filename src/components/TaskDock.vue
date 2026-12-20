<script setup lang="ts">
import { computed, nextTick, onMounted, ref, shallowRef, watch } from 'vue'
import { invoke } from '@tauri-apps/api/core'
import { emitTo, listen } from '@tauri-apps/api/event'
import { getCurrentWindow } from '@tauri-apps/api/window'
import { ChevronDown, ChevronUp, CircleCheck, Pin } from '@lucide/vue'
import { t } from '../i18n'
import { applySurface, message, notify, prefs, rendered } from '../state'
import { activeSessions, monitoredCount, states, taskTitle } from '../taskDisplay'
import type { Task } from '../types'
import TaskQuota from './TaskQuota.vue'
import TaskSessions from './TaskSessions.vue'

type Target = {
  mode: 'hover' | 'click' | 'leave' | 'approval' | 'completed'
  centerX: number
  id?: string
  platform?: string
}
const win = getCurrentWindow()
const viewport = ref<HTMLElement>()
const card = ref<HTMLElement>()
const open = ref(false)
const pinned = ref(false)
const loading = ref(false)
const failed = ref('')
const selected = ref<string>()
const completion = ref('')
let completionTimer = 0
const alertId = ref('')
const stamp = ref(Date.now())
const rows = shallowRef<Task[]>([])
const watching = computed(() => monitoredCount(prefs.value.task_monitor) > 0)
const isCodex = (row: Task) => !row.provider || row.provider === 'codex'
const tasks = computed(() => activeSessions(rows.value))
const requests = computed(() =>
  tasks.value.filter((row) => isCodex(row) && row.state === 'approval' && row.request),
)
const alert = computed(() => tasks.value.find((r) => r.id === alertId.value && r.state === 'approval'))
const pending = computed(() => tasks.value.filter((r) => r.state === 'approval').length)
const running = computed(() => tasks.value.length - pending.value)
let centerX = 0
let revision = 0
let request = 0
let timer = 0
let ticker = 0
let inside = false

function toggle(row: Task) {
  selected.value = selected.value === row.id ? undefined : row.id
  alertId.value = ''
}
function lock(value: boolean) {
  pinned.value = value
  if (value) clearTimeout(timer)
  else if (!inside) leave()
  void emitTo('floating', 'dock-lock', value)
}
function hide() {
  // 主动关闭时立刻把仍在等待的请求交还原端，绝不把关闭解释成允许。
  for (const row of requests.value) {
    void invoke('decide_task', { id: row.request, choice: 'handoff' }).catch(() => {})
  }
  ++request
  ++revision
  clearTimeout(timer)
  clearInterval(ticker)
  clearTimeout(completionTimer)
  completion.value = ''
  inside = open.value = false
  lock(false)
  rows.value = []
  selected.value = undefined
  alertId.value = ''
  message.value = ''
  void win.hide()
}
function leave(delay = 600) {
  if (pinned.value || !open.value) return
  clearTimeout(timer)
  timer = window.setTimeout(() => {
    if (!inside && !pinned.value && !requests.value.length) hide()
  }, delay)
}
function leaveDock() {
  inside = false
  leave()
}
async function place() {
  const id = ++revision
  await nextTick()
  if (id !== revision || !open.value || !card.value) return
  const ok = await invoke<boolean>('place_details', {
    top: 0,
    centerX,
    height: card.value.scrollHeight,
  })
  if (id !== revision || !open.value) return
  if (!ok) return hide()
  await applySurface()
  if (id === revision && open.value) await win.show()
}
function focusApproval() {
  selected.value = alert.value?.id
  alertId.value = ''
  revealSelection()
}
function revealSelection() {
  void nextTick(() =>
    card.value?.querySelector('.session-row[aria-expanded=true]')?.scrollIntoView({ block: 'nearest' }),
  )
}
// 完成提示只来自实时通知，独立计时，既不保留旧标题也不挤掉正在执行的任务。
function showCompletion(platform?: string) {
  clearTimeout(completionTimer)
  completion.value = [platform, t('本轮任务已完成')].filter(Boolean).join(' · ')
  completionTimer = window.setTimeout(() => {
    completion.value = ''
    if (!inside && !pinned.value && !pending.value && !tasks.value.length) hide()
  }, 3500)
}
async function show(target: Target | null) {
  if (!target) return hide()
  const { mode } = target
  if (mode === 'leave') return leave()
  if (mode === 'completed') {
    if (!watching.value) return
    showCompletion(target.platform)
    if (open.value) return
  }
  if (open.value && (mode === 'hover' || mode === 'click')) {
    clearTimeout(timer)
    if (mode === 'click') lock(!pinned.value)
    return
  }
  // 多个审批相继到达时，保持当前操作位置并单独提示下一项。
  if (open.value && (pinned.value || inside || requests.value.some((r) => r.id === selected.value))) {
    if (mode === 'approval' && target.id !== selected.value) alertId.value = target.id || ''
    return
  }
  clearTimeout(timer)
  const id = ++request
  centerX = target.centerX
  open.value = true
  stamp.value = Date.now()
  clearInterval(ticker)
  ticker = window.setInterval(() => {
    stamp.value = Date.now()
  }, 1000)
  if (mode === 'click') lock(true)
  if (viewport.value) viewport.value.scrollTop = 0
  loading.value = watching.value
  failed.value = ''
  if (watching.value) {
    const before = rows.value
    try {
      const result = await invoke<Task[]>('task_snapshot')
      if (request !== id) return
      if (rows.value === before) rows.value = result
    } catch (e) {
      if (request !== id) return
      failed.value = String(e)
    }
  }
  if (request !== id) return
  loading.value = false
  const row = tasks.value.find((r) => r.id === target.id)
  const approval = tasks.value.find((r) => r.state === 'approval')
  if (mode === 'approval' && !approval) return hide()
  if (mode === 'approval') leave(10000)
  if (mode === 'completed' && !approval) leave(3500)
  selected.value = row?.state === 'approval' ? row.id : approval?.id
  await place()
}
watch(watching, (on) => {
  if (!on) {
    ++request
    clearTimeout(completionTimer)
    completion.value = ''
    rows.value = []
    loading.value = false
  }
})
watch(
  () => prefs.value.glass,
  () => {
    if (open.value) void place()
  },
)
watch(requests, (current, previous) => {
  const last = previous.find((row) => row.id === selected.value)
  if (current.length && last && !current.some((row) => row.request === last.request)) {
    // 主进程的快照可能先于按钮的异步返回到达，按请求标识推进队列。
    selected.value = current[0].id
    revealSelection()
  } else if (current.length && !selected.value && !inside && !pinned.value) {
    selected.value = current[0].id
  }
  if (previous.length && !current.length && !inside && !pinned.value) leave(1800)
})
onMounted(async () => {
  if (await rendered('.task-dock')) return
  await listen<Task[]>('task_snapshot', ({ payload }) => {
    if (!open.value || !watching.value) return
    rows.value = payload
    failed.value = ''
    if (!alert.value) alertId.value = ''
  })
  await listen<Target | null>('dock-target', ({ payload }) => void show(payload))
  // 卡片随内容增长，原生窗口负责在当前显示器工作区内限高。
  const observer = new ResizeObserver(() => {
    if (open.value) void place()
  })
  if (card.value) observer.observe(card.value)
  await emitTo('floating', 'dock-ready')
})
</script>
<template>
  <div ref="viewport" class="dock-scroll" @pointerenter="inside = true" @pointerleave="leaveDock">
    <section ref="card" class="frame task-dock" @keydown.esc="hide">
      <template v-if="open">
        <header class="row">
          <TaskQuota @click="invoke('show_panel', { page: 'summary' }).catch(notify)" />
          <small v-if="pending" class="notice">{{ pending }} {{ t('已请求审批') }}</small>
          <small v-if="running">{{ running }} {{ t('运行中') }}</small>
          <div class="space"></div>
          <button
            class="round"
            :aria-pressed="pinned"
            :title="t(pinned ? '取消固定' : '固定面板')"
            @click="lock(!pinned)"
          >
            <Pin :style="{ transform: pinned ? 'rotate(45deg)' : 'none' }" />
          </button>
          <button class="round" :title="t('收起')" @click="hide"><ChevronUp /></button>
        </header>
        <button v-if="alert" class="task-alert" @click="focusApproval">
          <component :is="states[alert.state][1]" />
          <span class="clip">{{ t(states[alert.state][0]) }} · {{ taskTitle(alert) }}</span>
          <ChevronDown />
        </button>
        <div v-if="!watching || failed" class="empty-dock">
          {{ t(failed || '监控已关') }}
          <button class="link" @click="invoke('show_panel', { page: 'tasks' }).catch(notify)">
            {{ t('任务监控') }}
          </button>
        </div>
        <div v-else-if="!tasks.length && !completion" class="empty-dock">
          {{ t(loading ? '正在同步' : '暂无进行中的任务') }}
        </div>
        <TaskSessions
          v-else
          :rows="tasks"
          :selected="selected"
          :stamp="stamp"
          interactive
          @toggle="toggle"
        />
        <div v-if="completion" role="status" class="task-completed row">
          <CircleCheck />{{ completion }}
        </div>
        <span v-if="message" class="toast" role="status">{{ message }}</span>
      </template>
    </section>
  </div>
</template>
<style scoped>
.dock-scroll {
  overflow-y: auto;
  max-height: 100%;
  border-radius: 8px;
}
.task-dock {
  height: auto;
  min-height: 1px;
  padding: 10px 12px 12px;
  gap: 8px;
  font-variant-numeric: tabular-nums;
  container-type: inline-size;
}
header {
  gap: 8px;
  flex-wrap: wrap;
}
header button {
  font-weight: 600;
  height: 28px;
  border-radius: 15px;
  font-size: 12px;
}
.task-alert {
  order: 1;
  color: var(--warn);
  background: var(--control);
  justify-content: flex-start;
  font-size: 12px;
}
.empty-dock {
  padding: 24px 8px;
  text-align: center;
  color: var(--muted);
}
.task-completed {
  padding: 6px;
  color: var(--green);
}
</style>
