<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, shallowRef, watch } from 'vue'
import { invoke } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'
import {
  CircleCheck,
  ClockAlert,
  Download,
  RefreshCw,
  ShieldQuestionMark,
  Timer,
  Trash2,
} from '@lucide/vue'
import codexMark from '../../assets/providers/codex.svg'
import { t } from '../i18n'
import { clock, taskDuration } from '../metrics'
import { notify, now, prefs, save } from '../state'
import type { Task } from '../types'

const trustLabels = {
  missing: '未安装',
  repair: '需要更新',
  checking: '正在检查',
  pending: '等待授权',
  trusted: '已授权',
  disabled: '已禁用',
  unavailable: '无法检查',
}
type Trust = keyof typeof trustLabels
const trust = ref<Trust>()
const busy = ref(false)
const failure = ref('')
const options = computed(
  () => prefs.value.task_monitor?.codex ?? { enabled: false, approval: false, completion: false },
)
const enabled = computed(() => trust.value === 'trusted' && options.value.enabled)
const switches = [
  ['enabled', '启用任务监控'],
  ['approval', '审批提醒'],
  ['completion', '完成通知'],
] as const
const states = {
  running: ['运行中', Timer],
  approval: ['已请求审批', ShieldQuestionMark],
  completed: ['已完成', CircleCheck],
  stale: ['状态未知', ClockAlert],
} as const
const tasks = shallowRef<Task[]>([])
function active(task: Task) {
  return task.state === 'running' || task.state === 'approval'
}
function elapsed(task: Task) {
  const end = active(task) ? Math.max(now.value / 1000, task.updated) : task.updated
  return taskDuration(end - task.started)
}
const groups = computed(() => [
  { title: '当前任务', rows: tasks.value.filter(active), empty: '暂无进行中的任务' },
  { title: '最近记录', rows: tasks.value.filter((task) => !active(task)), empty: '暂无历史记录' },
])
const positions = shallowRef<[string, number][]>([])
let trustRevision = 0
async function showTrust(state: Trust) {
  const revision = ++trustRevision
  trust.value = state
  failure.value = ''
  positions.value = []
  if (state !== 'pending' && state !== 'disabled') return
  try {
    // 同一授权状态下其他扩展也可能改变编号，只采纳本次检查的结果。
    const rows = await invoke<[string, number][]>('task_hook_positions')
    if (revision === trustRevision) positions.value = rows
  } catch (e) {
    if (revision === trustRevision) notify(e)
  }
}
const listening = Promise.all([
  listen<string>('task_error', ({ payload }) => notify(payload)).catch(notify),
  listen<Trust>('task_trust', ({ payload }) => void showTrust(payload)).catch(notify),
  listen<Task[]>('task_snapshot', ({ payload }) => {
    if (enabled.value) tasks.value = payload
  }).catch(notify),
])
onUnmounted(() => {
  trustRevision++
  void listening.then((stops) => stops.forEach((stop) => stop?.()))
})

async function readTasks() {
  const before = tasks.value
  try {
    const snapshot = await invoke<Task[]>('task_snapshot')
    // 查询期间可能已收到更新的完整列表，或监控已关闭。
    if (tasks.value === before) tasks.value = snapshot
  } catch (e) {
    if (tasks.value === before) failure.value = String(e)
  }
}
// 信任状态和自动启用后的配置可能先后到达，两者都满足才展示本机任务。
watch(enabled, (on) => {
  if (on) void readTasks()
  else tasks.value = []
})

async function reload(install?: boolean) {
  if (busy.value) return
  busy.value = true
  const revision = ++trustRevision
  try {
    await listening
    const result =
      install === undefined
        ? await invoke<Trust>('task_extension')
        : await invoke<Trust>('change_task_extension', { install })
    // 后台检测可能先于命令返回，不能用旧的「正在检查」覆盖已授权状态。
    if (revision !== trustRevision && install !== false) return
    const wasEnabled = enabled.value
    void showTrust(result)
    if (wasEnabled && enabled.value) await readTasks()
  } catch (e) {
    if (install === undefined) {
      if (revision !== trustRevision) return
      trust.value = undefined
      failure.value = String(e)
    } else notify(e)
  } finally {
    busy.value = false
  }
}
async function toggle(key: (typeof switches)[number][0], event: Event) {
  const input = event.target as HTMLInputElement
  busy.value = true
  const codex = { ...options.value, [key]: input.checked }
  if (key === 'enabled') codex.auto_enable = false
  const ok = await save({ task_monitor: { codex } })
  busy.value = false
  if (!ok) input.checked = options.value[key]
  else if (key === 'enabled') failure.value = ''
}
onMounted(() => reload())
defineExpose({ reload })
</script>
<template>
  <div class="settings-page">
    <section class="card">
      <div class="row">
        <img class="logo codex" :src="codexMark" alt="" />
        <h2>Codex</h2>
        <small v-if="trust" class="task-trust" :class="trust" aria-live="polite">
          {{ t(trustLabels[trust]) }}
        </small>
        <button
          class="round push"
          :title="t('刷新')"
          :aria-label="t('刷新')"
          :disabled="busy"
          @click="reload()"
        >
          <RefreshCw :class="{ spin: busy || trust === 'checking' }" />
        </button>
        <button
          v-if="trust"
          :class="trust === 'missing' ? 'action' : 'outline'"
          :disabled="busy"
          @click="reload(trust === 'missing')"
        >
          <Download v-if="trust === 'missing'" /><Trash2 v-else />
          {{ t(trust === 'missing' ? '安装扩展' : '移除扩展') }}
        </button>
      </div>
      <div v-if="trust && trust !== 'trusted'" class="muted guidance">
        <template v-if="trust === 'missing' || trust === 'repair'">
          <b v-if="trust === 'repair'">{{ t('检测到旧版、重复或不完整的 TokenMeter 钩子。') }}</b>
          <span>{{ t('安装或更新会合并 Codex 用户目录中的 hooks.json，仅清理与本扩展配置完全匹配的旧项和重复项。') }}</span>
          <button v-if="trust === 'repair'" class="action push" :disabled="busy" @click="reload(true)">
            <RefreshCw />{{ t('更新钩子') }}
          </button>
        </template>
        <span v-else-if="trust === 'unavailable'">{{ t('请确认 Codex CLI 可用，然后点击刷新。') }}</span>
        <template v-else-if="trust === 'pending' || trust === 'disabled'">
          <span v-if="trust === 'pending'">
            {{ t('在 Codex 输入框旁点击 Review hooks（如有），或打开「设置 → Hooks」。也可在 CLI 输入 /hooks。') }}
          </span>
          <span v-else>{{ t('在 Codex「设置 → Hooks」或 CLI 的 /hooks 中重新启用核对过的 TokenMeter 钩子。') }}</span>
          <div v-if="positions.length" class="hook-positions">
            <div class="between"><b>TokenMeter</b>{{ t('用户钩子编号仅供参考') }}</div>
            <div v-for="[event, number] in positions" :key="event" class="row hook-position">
              <code>{{ event }}</code>
              <span class="space"></span>
              <b>{{ t('钩子 {number}').replace('{number}', String(number)) }}</b>
            </div>
          </div>
          <span>{{ t('逐项展开核对命令，只信任指向当前 TokenMeter.exe 且带有 --codex-task-hook 的 4 项钩子。') }}</span>
        </template>
        <span v-if="trust === 'missing' || options.auto_enable">{{ t('授权后自动开启任务监控。') }}</span>
      </div>
      <small v-if="failure" class="notice" role="alert">{{ t(failure) }}</small>
      <label v-for="[key, label] in switches" :key="key" :class="{ master: key === 'enabled' }">
        {{ t(label) }}
        <input
          type="checkbox"
          class="switch"
          :aria-label="t(label)"
          :checked="options[key]"
          :disabled="busy || (key === 'enabled' ? trust !== 'trusted' && !options.enabled : !enabled)"
          @change="toggle(key, $event)"
        />
      </label>
      <small class="muted">{{ t('请回到 Codex 查看并处理审批请求。') }}</small>
    </section>
    <template v-if="enabled && !failure">
      <section v-for="group in groups" :key="group.title" class="card">
        <div class="between">
          <h2>{{ t(group.title) }}</h2>
          <small class="muted">{{ group.rows.length }}</small>
        </div>
        <small v-if="!group.rows.length" class="muted">{{ t(group.empty) }}</small>
        <div v-for="task in group.rows" :key="task.id" class="between task-row">
          <div class="space">
            <b class="clip" :title="task.project">{{ task.project || t('未知') }}</b>
            <small class="muted">
              {{ t('更新于') }} {{ clock(task.updated) }}
              <template v-if="task.started && task.state !== 'stale'"> · {{ elapsed(task) }}</template>
            </small>
          </div>
          <span class="row" :class="task.state">
            <component :is="states[task.state][1]" />{{ t(states[task.state][0]) }}
          </span>
        </div>
      </section>
    </template>
  </div>
</template>
<style scoped>
.task-trust {
  color: var(--muted);
}
.task-trust.trusted {
  color: var(--green);
}
.task-trust:is(.repair, .pending, .disabled, .unavailable) {
  color: var(--warn);
}
.guidance {
  display: grid;
  gap: 4px;
  line-height: 18px;
}
.hook-positions {
  padding: 8px 12px;
  margin: 3px 0;
  border-radius: 8px;
  background: var(--control);
}
.hook-position {
  margin-top: 4px;
  color: var(--text);
}
.hook-position .space {
  border-bottom: 1px dotted var(--stroke);
}
.hook-position b {
  color: var(--link);
}
.master,
.task-row {
  border-top: 1px solid var(--line);
  padding-top: 10px;
}
.master {
  font-weight: 600;
}
.task-row .space {
  min-width: 0;
}
.task-row b {
  display: block;
  margin-bottom: 3px;
  font-size: 13px;
}
.task-row span {
  flex-shrink: 0;
  gap: 5px;
  color: var(--muted);
}
.task-row .running {
  color: var(--link);
}
.task-row .approval {
  color: var(--warn);
}
.task-row .completed {
  color: var(--green);
}
</style>
