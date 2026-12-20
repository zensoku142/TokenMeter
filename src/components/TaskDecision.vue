<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { invoke } from '@tauri-apps/api/core'
import { Check, Terminal } from '@lucide/vue'
import { t } from '../i18n'
import { notify } from '../state'

const props = defineProps<{ request: string; task: string; now: number }>()
type Prompt = {
  id: string
  task: string
  command: string
  directory: string
  reason: string
  expires: number
}
const prompt = ref<Prompt>()
const ready = ref(false)
const expired = ref(false)
const seconds = computed(() => Math.max(0, Math.ceil((prompt.value?.expires ?? 0) - props.now / 1000)))
let timer = 0
let active = true
onMounted(async () => {
  // 每次切换审批实例重新读取详情，并给刚出现的下一项留出防误触间隔。
  const current = await invoke<Prompt | null>('task_approvals', { id: props.request }).catch(() => null)
  if (!active) return
  if (current?.id !== props.request || current.task !== props.task) {
    expired.value = true
    return
  }
  prompt.value = current
  timer = window.setTimeout(() => {
    ready.value = true
  }, 650)
})
onBeforeUnmount(() => {
  active = false
  clearTimeout(timer)
  prompt.value = undefined
})

async function respond(choice: 'allow' | 'deny' | 'handoff') {
  if (!ready.value || !prompt.value || !seconds.value) return
  ready.value = false
  const id = prompt.value.id
  const task = prompt.value.task
  try {
    await invoke('decide_task', { id, choice })
    notify(choice === 'handoff' ? '已交回 Codex' : '已提交本次决定')
    if (choice === 'handoff') await invoke('open_task_thread', { id: task }).catch(notify)
  } catch (e) {
    expired.value = true
    notify(e)
  } finally {
    prompt.value = undefined
  }
}
</script>
<template>
  <div v-if="prompt && seconds" class="decision">
    <p v-if="prompt.reason">{{ prompt.reason }}</p>
    <div class="shell">
      <small><Terminal /> {{ prompt.directory }}</small>
      <code>{{ prompt.command }}</code>
    </div>
    <div class="actions row">
      <button class="link" :disabled="!ready" @click="respond('handoff')">
        {{ t('交给 Codex') }} · {{ seconds }}s
      </button>
      <button class="outline push" :disabled="!ready" @click="respond('deny')">{{ t('拒绝') }}</button>
      <button class="once" :disabled="!ready" @click="respond('allow')">
        <Check />{{ t('允许一次') }}
      </button>
    </div>
  </div>
  <p v-else-if="expired || prompt" class="notice">{{ t('审批请求已失效，请回到 Codex 查看') }}</p>
</template>
<style scoped>
.decision {
  margin: 5px 0 10px;
  overflow-wrap: anywhere;
  font-size: 13px;
}
.shell {
  margin: 9px 0;
  padding: 10px 12px;
  border-radius: 10px;
  background: var(--input);
  border: 1px solid var(--line);
  user-select: text;
}
.shell small {
  display: flex;
  align-items: baseline;
  gap: 6px;
  color: var(--muted);
}
.shell code {
  display: block;
  margin-top: 5px;
  white-space: pre-wrap;
  font:
    13px/1.5 Consolas,
    monospace;
}
.actions {
  flex-wrap: wrap;
}
.once {
  background: #ffc271;
  color: #302008;
  font-weight: 600;
}
.once:hover:not(:disabled) {
  background: #ffd399;
}
</style>
