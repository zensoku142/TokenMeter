<script setup lang="ts">
import { computed } from 'vue'
import { useView } from './view'

// 速率变化只更新本机副标题，避免重新遍历所有会话并测量流向图节点。
defineProps<{project?:string}>()
const {velocity}=useView()
const speed=computed(()=>velocity.value?.sample?.speed)
</script>
<template>
  <span v-if="speed" class="topo-node-sub-text"><span class="topo-live-rate">{{ Math.round(speed) }} tok/s</span></span>
  <span v-else class="topo-session-meta"><span class="topo-node-sub-text">{{ project }}</span></span>
</template>
