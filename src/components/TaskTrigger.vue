<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import { invoke } from '@tauri-apps/api/core'
import { emitTo, listen } from '@tauri-apps/api/event'
import { Activity, ListChecks, ShieldQuestionMark } from '@lucide/vue'
import { t } from '../i18n'
import { prefs } from '../state'
import { monitoredCount } from '../taskDisplay'

const props = defineProps<{ visible: boolean }>()
const emit = defineEmits<{ opening: [] }>()
type Badge = { active: number; approvals: number }
type Mode = 'hover' | 'click' | 'approval' | 'completed'
const counts = ref<Badge>({ active: 0, approvals: 0 })
const watching = computed(() => monitoredCount(prefs.value.task_monitor) > 0)
const locked = ref(false)
let timer = 0
let prepared = false
let ready = false
let startup = 0
let pending: { mode: Mode; centerX: number; id?: string; platform?: string } | undefined
function deliver() {
  if (props.visible && ready && pending) {
    clearTimeout(startup)
    void emitTo('task-dock', 'dock-target', pending)
    pending = undefined
  }
}
async function open(mode: Mode, id?: string, platform?: string) {
  clearTimeout(timer)
  if (!props.visible) return
  // 初始化期间保留审批，不让同批的完成事件把它挤掉。
  if (pending?.mode === 'approval' && mode !== 'click') return
  emit('opening')
  pending = { mode, centerX: Math.min(innerWidth / 2, 225), id, platform }
  if (!prepared) {
    prepared = true
    startup = window.setTimeout(() => {
      if (ready) return
      prepared = false
      if (pending && (pending.mode === 'click' || pending.mode === 'approval'))
        void invoke('show_panel', { page: 'sessions' })
      pending = undefined
    }, 5000)
    try {
      await invoke('prepare_details', { tasks: true })
    } catch {
      clearTimeout(startup)
      prepared = false
      pending = undefined
      if (mode === 'click' || mode === 'approval') void invoke('show_panel', { page: 'sessions' })
    }
  }
  deliver()
}
function enter(event: PointerEvent) {
  if (event.buttons || locked.value) return
  emit('opening')
  clearTimeout(timer)
  timer = window.setTimeout(() => void open('hover'), 180)
}
function leave() {
  clearTimeout(timer)
  if (pending?.mode === 'hover') pending = undefined
  if (ready) void emitTo('task-dock', 'dock-target', { mode: 'leave' })
}
function dismiss(force = false) {
  if (!force && locked.value) return
  pending = undefined
  clearTimeout(timer)
  locked.value = false
  if (ready) void emitTo('task-dock', 'dock-target', null)
}
defineExpose({ locked, dismiss })
onMounted(async () => {
  await listen('dock-ready', () => {
    ready = true
    deliver()
  })
  await listen<boolean>('dock-lock', (e) => (locked.value = props.visible && e.payload))
  await listen<Badge>('task-badge', (e) => (counts.value = e.payload))
  await listen<['approval' | 'completed', string, string]>('task-alert', (e) => {
    void open(...e.payload)
  })
  watch(
    () => props.visible,
    async (top) => {
      if (!top) dismiss(true)
      const previous = counts.value
      const badge = await invoke<Badge>('task_rail', { top })
      if (badge && counts.value === previous) counts.value = badge
    },
    { immediate: true },
  )
  window.addEventListener('resize', () => dismiss(true))
})
</script>
<template>
  <div v-if="visible" class="task-slot">
    <button
      class="task-trigger"
      :class="{ attention: watching && counts.approvals, live: watching && counts.active }"
      :aria-label="t('任务与用量总览')"
      @pointerenter="enter"
      @pointerleave="leave"
      @click="open('click')"
    >
      <span>
        <ShieldQuestionMark v-if="watching && counts.approvals" />
        <Activity v-else-if="watching" />
        <ListChecks v-else />
        <i v-if="watching && counts.active">{{ counts.approvals || counts.active }}</i>
      </span>
      <b>{{ t('任务') }}</b>
    </button>
  </div>
</template>
<style scoped>
.task-slot {
  border-right: 1px solid var(--line);
  width: calc(var(--ring-width) - 4px);
  flex: none;
}
.task-trigger {
  padding: 0;
  width: 100%;
  height: 62px;
  flex-direction: column;
  gap: 4px;
  font-size: 12px;
}
.task-trigger span {
  position: relative;
  border-radius: 50%;
  width: min(36px, 96%);
  height: 36px;
  display: grid;
  place-items: center;
  background: var(--control);
}
.task-trigger svg {
  width: 20px;
  height: 20px;
}
.task-trigger i {
  position: absolute;
  top: -2px;
  right: -3px;
  padding: 0 3px;
  border-radius: 10px;
  background: var(--accent);
  color: #fff;
  min-width: 16px;
  font: 600 11px/16px 'Segoe UI';
}
.live {
  color: var(--link);
}
.attention {
  color: var(--warn);
}
.attention i {
  background: #ffbc57;
  color: #281901;
}
.attention span {
  background: color-mix(in srgb, var(--warn) 14%, var(--bg));
}
</style>
