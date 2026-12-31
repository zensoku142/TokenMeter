<script lang="ts">
import { computed, defineAsyncComponent, h, ref, watch } from 'vue'
import { icon, prefs } from '../state'
import type { Account } from '../types'
import type { RailActivity } from '../railGeometry'
import antigravityMark from '../../third_party/token-monitor/assets/icons/antigravity.svg'
import workbuddyMark from '../../third_party/token-monitor/assets/icons/workbuddy.svg'

// OpenAI 与 Codex 对应同一个角色，选择器中只列一次。
export const ringBots = ['codex', 'claude', 'cursor', 'antigravity', 'deepseek', 'workbuddy', 'qoder']
export function defaultRingIcon(provider: string, autoFold: boolean) {
  const key = provider === 'openai' ? 'codex' : provider
  return autoFold && ringBots.includes(key) ? key : 'logo'
}

// 细环单色标志需要透明轮廓。角色加载时也保留原图，避免先出现空环。
const railMarks: Record<string, string> = { antigravity: antigravityMark, workbuddy: workbuddyMark }
const RailBot = defineAsyncComponent({
  loader: () => import('./RailBot.vue'),
  delay: 0,
  loadingComponent: ({ provider }: { provider: string }) =>
    h('img', { src: railMarks[provider] || icon(provider), alt: '' }),
})
</script>

<script setup lang="ts">
const props = withDefaults(defineProps<{
  account: Account
  choice?: string
  autoFold?: boolean
  state?: RailActivity
  awake?: boolean
}>(), { awake: true })
const selection = computed(() => props.choice ?? prefs.value.ring_icons?.[props.account.id]
  ?? defaultRingIcon(props.account.provider, !!props.autoFold))
const bot = computed(() => ringBots.includes(selection.value) ? selection.value : undefined)
const broken = ref(false)
watch(selection, () => { broken.value = false })
const upload = computed(() => !broken.value && selection.value.startsWith('data:image/png;base64,') ? selection.value : '')
const original = computed(() => (props.state && railMarks[props.account.provider]) || icon(props.account.provider))
</script>

<template>
  <RailBot v-if="bot || (autoFold && state && state !== 'unknown')" class="logo" :class="state && account.provider"
    :provider="bot || account.provider" :picture="bot ? undefined : upload || original" :color="!!upload"
    :state="state || 'unknown'" :awake="awake" @invalid="broken = true" />
  <img v-else class="logo" :class="upload ? 'uploaded-icon' : account.provider" :src="upload || original"
    alt="" @error="broken = true" />
</template>

<style scoped>
.uploaded-icon { object-fit:contain; border-radius:22%; }
</style>
