<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, shallowRef, watch } from 'vue'
import { invoke } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'
import { Download, RefreshCw, Trash2 } from '@lucide/vue'
import { activeSessions, states, taskTitle } from '../taskDisplay'
import codexMark from '../../assets/providers/codex.svg'
import { t } from '../i18n'
import { clock, taskDuration } from '../metrics'
import { icon, notify, now, prefs, save } from '../state'
import type { Preferences, Task } from '../types'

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
type Platform = { id: string; name: string; local: boolean }
const platforms = shallowRef<Platform[]>([{ id: 'codex', name: 'Codex', local: false }])
const provider = ref('codex')
const isCodex = computed(() => provider.value === 'codex')
const local = computed(() => platforms.value.find((p) => p.id === provider.value)?.local)
const approvalSupported = computed(() => !['cursor', 'antigravity'].includes(provider.value))
const trust = ref<Trust>()
const busy = ref(false)
const interactive = ref(false)
const failure = ref('')
const off = { enabled: false, approval: false, completion: false }
const options = computed<NonNullable<Preferences['task_monitor']>['codex']>(() => {
  const monitor = prefs.value.task_monitor
  return (isCodex.value ? monitor?.codex : monitor?.sources?.[provider.value]) ?? off
})
const enabled = computed(() => trust.value === 'trusted' && options.value.enabled)
const switches = [
  ['enabled', '启用任务监控'],
  ['approval', '审批提醒'],
  ['completion', '完成通知'],
] as const
const tasks = shallowRef<Task[]>([])
const current = computed(() =>
  activeSessions(tasks.value).filter((task) => (task.provider || 'codex') === provider.value),
)
function elapsed(task: Task) {
  const end = Math.max(now.value / 1000, task.updated)
  return taskDuration(end - task.started)
}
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
  listen<Trust>('task_trust', ({ payload }) => {
    if (isCodex.value) void showTrust(payload)
  }).catch(notify),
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
watch(provider, () => {
  trust.value = undefined
  failure.value = ''
  tasks.value = []
  void reload()
})

async function reload(install?: boolean) {
  if (busy.value) return
  busy.value = true
  const revision = ++trustRevision
  try {
    await listening
    if (!isCodex.value) {
      const installed =
        local.value ||
        (install === undefined
          ? await invoke<boolean>('agent_installed', { provider: provider.value })
          : await invoke<boolean>('change_agent', { provider: provider.value, install }))
      const wasEnabled = enabled.value
      await showTrust(installed ? 'trusted' : 'missing')
      if (wasEnabled && enabled.value) await readTasks()
      return
    }
    const result =
      install === undefined
        ? await invoke<Trust>('task_extension')
        : await invoke<Trust>('change_task_extension', { install })
    interactive.value = result !== 'missing' && (await invoke<boolean>('task_interactive'))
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
async function setInteractive(event: Event) {
  const input = event.target as HTMLInputElement
  busy.value = true
  const revision = ++trustRevision
  try {
    const enabled = input.checked
    const state = await invoke<Trust>('set_task_interactive', { enabled })
    interactive.value = enabled
    if (revision === trustRevision) await showTrust(state)
  } catch (e) {
    input.checked = interactive.value
    notify(e)
  } finally {
    busy.value = false
  }
}
async function toggle(key: (typeof switches)[number][0], event: Event) {
  const input = event.target as HTMLInputElement
  busy.value = true
  const monitor: NonNullable<Preferences['task_monitor']> = prefs.value.task_monitor ?? { codex: off }
  const next = { ...options.value, [key]: input.checked }
  if (isCodex.value && key === 'enabled') next.auto_enable = false
  const ok = await save({
    task_monitor: isCodex.value
      ? { ...monitor, codex: next }
      : { ...monitor, sources: { ...monitor.sources, [provider.value]: next } },
  })
  busy.value = false
  if (!ok) input.checked = options.value[key]
  else if (key === 'enabled') failure.value = ''
}
onMounted(() => {
  void invoke<Platform[]>('task_platforms')
    .then((rows) => {
      platforms.value = [...platforms.value, ...rows]
    })
    .catch(notify)
  void reload()
})
defineExpose({ reload })
</script>
<template>
  <div class="settings-page">
    <section class="settings-page-card">
      <div class="row">
        <img class="logo" :class="provider" :src="isCodex ? codexMark : icon(provider)" alt="" />
        <select v-model="provider" :aria-label="t('任务平台')" :disabled="busy">
          <option v-for="p in platforms" :key="p.id" :value="p.id">
            {{ p.name
            }}{{
              (p.id === 'codex' ? prefs.task_monitor?.codex : prefs.task_monitor?.sources?.[p.id])
                ?.enabled
                ? ' · ✓'
                : ''
            }}
          </option>
        </select>
        <small v-if="trust" class="task-trust" :class="trust" aria-live="polite">
          {{ t(local ? '本机日志' : !isCodex && trust === 'trusted' ? '已安装' : trustLabels[trust]) }}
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
          v-if="trust && !local"
          class="tm-ui-button"
          :disabled="busy"
          @click="reload(trust === 'missing')"
        >
          <Download v-if="trust === 'missing'" /><Trash2 v-else />
          {{ t(trust === 'missing' ? '安装扩展' : '移除扩展') }}
        </button>
      </div>
      <small v-if="local" class="muted">{{
        t('桌面端与命令行共用本机会话，开启后自动读取，无需安装钩子。')
      }}</small>
      <div v-else-if="!isCodex" class="muted guidance">
        <small>{{ t('安装会合并此平台的用户钩子。按客户端提示授权，开启监控后新建会话。') }}</small>
        <small v-if="provider === 'workbuddy'">{{
          t('实验性支持，部分客户端版本可能不发送事件。')
        }}</small>
        <small v-if="!approvalSupported">{{ t('该平台未提供独立的审批事件。') }}</small>
      </div>
      <div v-else-if="trust && trust !== 'trusted'" class="muted guidance">
        <template v-if="trust === 'missing' || trust === 'repair'">
          <b v-if="trust === 'repair'">{{ t('检测到旧版、重复或不完整的 TokenMeter 钩子。') }}</b>
          <span>{{
            t(
              '安装或更新会合并 Codex 用户目录中的 hooks.json，仅清理与本扩展配置完全匹配的旧项和重复项。',
            )
          }}</span>
          <button v-if="trust === 'repair'" class="tm-ui-button push" :disabled="busy" @click="reload(true)">
            <RefreshCw />{{ t('更新钩子') }}
          </button>
        </template>
        <span v-else-if="trust === 'unavailable'">{{ t('请确认 Codex CLI 可用，然后点击刷新。') }}</span>
        <template v-else-if="trust === 'pending' || trust === 'disabled'">
          <span v-if="trust === 'pending'">
            {{
              t(
                '在 Codex 输入框旁点击 Review hooks（如有），或打开「设置 → Hooks」。也可在 CLI 输入 /hooks。',
              )
            }}
          </span>
          <span v-else>{{
            t('在 Codex「设置 → Hooks」或 CLI 的 /hooks 中重新启用核对过的 TokenMeter 钩子。')
          }}</span>
          <div v-if="positions.length" class="hook-positions">
            <div class="between"><b>TokenMeter</b>{{ t('用户钩子编号仅供参考') }}</div>
            <div v-for="[event, number] in positions" :key="event" class="row hook-position">
              <code>{{ event }}</code>
              <span class="space"></span>
              <b>{{ t('钩子 {number}').replace('{number}', String(number)) }}</b>
            </div>
          </div>
          <span>{{
            t('逐项展开核对命令，只信任指向当前 TokenMeter.exe 且带有 --codex-task-hook 的 4 项钩子。')
          }}</span>
        </template>
        <span v-if="trust === 'missing' || options.auto_enable">{{
          t('授权后自动开启任务监控。')
        }}</span>
      </div>
      <small v-if="failure" class="notice" role="alert">{{ t(failure) }}</small>
      <label v-for="[key, label] in switches" :key="key" class="tm-ui-row settings-item" :class="{ master: key === 'enabled' }">
        {{ t(label) }}
        <input
          type="checkbox"
          class="tm-ui-checkbox settings-switch"
          :aria-label="t(label)"
          :checked="options[key]"
          :disabled="
            busy ||
            (key === 'approval' && !approvalSupported) ||
            (key === 'enabled' ? trust !== 'trusted' && !options.enabled : !enabled)
          "
          @change="toggle(key, $event)"
        />
      </label>
      <template v-if="isCodex && (interactive || (options.enabled && options.approval))">
        <label class="tm-ui-row settings-item master">
          {{ t('在顶部额度条审批命令') }}
          <input
            type="checkbox"
            class="tm-ui-checkbox settings-switch"
            :checked="interactive"
            :disabled="busy || (!interactive && trust !== 'trusted')"
            @change="setInteractive"
          />
        </label>
        <small class="muted">{{
          t('仅手动审核时展示命令和目录。切换后需重新信任权限钩子，超时交回 Codex。')
        }}</small>
      </template>
      <small v-else-if="approvalSupported" class="muted">{{
        t(isCodex ? '请回到 Codex 查看并处理审批请求。' : '请在原客户端查看并处理审批请求。')
      }}</small>
    </section>
    <section v-if="enabled && !failure && current.length" class="settings-page-card">
      <div class="between">
        <h2>{{ t('当前任务') }}</h2>
        <small class="muted">{{ current.length }}</small>
      </div>
      <div v-for="task in current" :key="task.id" class="between task-row">
        <div class="space">
          <b class="clip" :title="taskTitle(task)">{{ taskTitle(task) }}</b>
          <small class="muted">
            <template v-if="task.title && task.project">{{ task.project }} · </template>
            {{ t('更新于') }} {{ clock(task.updated) }}
            <template v-if="task.started"> · {{ elapsed(task) }}</template>
          </small>
        </div>
        <span class="row" :class="task.state">
          <component :is="states[task.state][1]" />{{ t(states[task.state][0]) }}
        </span>
      </div>
    </section>
  </div>
</template>
<style scoped>
.settings-page select {
  min-width: 0;
  width: auto;
  font-weight: 600;
}
.task-trust {
  flex-shrink: 0;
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
  border-top: 1px solid var(--row-divider);
  padding-top: 6px;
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
  font-size: .6875rem;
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
</style>
