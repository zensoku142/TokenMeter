<script setup lang="ts">
import { prefs } from '../state'
import type { Quota } from '../types'
defineProps<{ windows: Quota[] }>()
</script>
<template>
  <svg class="rings" viewBox="0 0 100 100" aria-hidden="true">
    <g v-for="(w, i) in windows.slice(0, 2)" :key="i" fill="none" :stroke-width="i ? 4 : 6">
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
