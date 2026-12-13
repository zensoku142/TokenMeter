<script setup lang="ts">
import { prefs } from '../state'
import type { Quota } from '../types'
import { computed } from 'vue'
const props = defineProps<{ windows: Quota[] }>()
const pair = computed(() => {
  const primary = props.windows[0]
  if (!primary) return []
  // 两个不同模型的短周期不能画成主额度与周额度，尤其是 Gemini 与 Claude/GPT 同时显示时。
  if (primary.minutes !== 300 && !primary.title.endsWith('5h')) return [primary]
  const group = primary.title.replace(/5h$/, '')
  const weekly = props.windows
    .slice(1)
    .find((w) => w.title === group + '7d' && (!w.minutes || w.minutes === 10080))
  return weekly ? [primary, weekly] : [primary]
})
</script>
<template>
  <svg class="rings" viewBox="0 0 100 100" aria-hidden="true">
    <g v-for="(w, i) in pair" :key="i" fill="none" :stroke-width="i ? 4 : 6">
      <circle cx="50" cy="50" :r="i ? 38 : 46" class="track" />
      <circle
        cx="50"
        cy="50"
        :r="i ? 38 : 46"
        pathLength="100"
        stroke-linecap="round"
        :stroke="w.remaining <= prefs.threshold ? 'var(--warn)' : i ? 'var(--mint)' : 'var(--accent)'"
        :stroke-dasharray="w.remaining + ' 100'"
        :opacity="w.remaining ? 1 : 0"
        :transform="
          i && prefs.counterclockwise
            ? 'translate(100 0) scale(-1 1) rotate(-90 50 50)'
            : 'rotate(-90 50 50)'
        "
      />
    </g>
    <circle v-if="!windows.length" cx="50" cy="50" r="46" fill="none" stroke-width="5" class="track" />
  </svg>
</template>
