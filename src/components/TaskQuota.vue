<script setup lang="ts">
import { computed } from 'vue'
import { LayoutGrid } from '@lucide/vue'
import { t } from '../i18n'
import { money, quotaPercent, resetCountdown } from '../metrics'
import { active, current, now } from '../state'

const reading = computed(() => current.value?.data)
const quota = computed(() => reading.value?.windows[0])
</script>
<template>
  <button class="dock-overview chip" :title="t('用量总览')" :aria-label="t('用量总览')">
    <LayoutGrid />{{ t('总览') }}
    <template v-if="quota && active">
      <i :style="{ '--left': quota.remaining + '%' }"></i>{{ quotaPercent(quota.remaining) }}
      <template v-if="quota.reset && quota.reset > now / 1000">
        · {{ resetCountdown(quota.reset - now / 1000, true) }}
      </template>
    </template>
    <template v-else-if="reading?.balance != null">
      · {{ money(reading.balance, reading.currency) }}
    </template>
  </button>
</template>
<style scoped>
.dock-overview {
  gap: 5px;
  font-size: 12px;
  font-weight: 600;
  height: 27px;
}
.dock-overview i {
  width: 13px;
  height: 13px;
  border-radius: 50%;
  background: conic-gradient(var(--green) var(--left), var(--track) 0);
  mask: radial-gradient(circle, transparent 0 40%, #000 44%);
}
</style>
