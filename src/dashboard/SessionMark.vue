<script setup lang="ts">
import { brandMark } from '../presentation/marks'
import type { SessionGroup } from './sessions'
const {row}=defineProps<{row:SessionGroup}>()
</script>
<template>
  <span class="dash-session-lead">
    <span class="row-icon dash-session-brand" v-bind="brandMark(row.owner.client)" />
    <span class="home-session-state" :data-state="row.state" :class="row.state">
      <!-- 保持原状态图标轮廓，Token Monitor v0.111.0，MIT。 -->
      <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
        <circle class="session-ring" cx="12" cy="12" r="9" pathLength="100"/>
        <path class="session-done" d="m8.7 12.2 2.1 2.1 4.5-4.6" pathLength="1"/>
        <path class="session-pause" d="M8 5v14M16 5v14" pathLength="1" stroke-width="3"/>
        <circle class="session-rest" cx="12" cy="12" r="6" fill="currentColor" stroke="none"/>
      </svg>
    </span>
  </span>
</template>
