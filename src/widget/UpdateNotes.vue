<script setup lang="ts">
import { computed } from 'vue'
import { t } from '../i18n'
import { update } from '../updates'

const items = computed(() => update.value?.notes.split(/\r?\n/).map(s => s.trim()).filter(Boolean) || [])
</script>
<template>
  <div v-if="items.length" class="app-update-release">
    <section>
      <div class="app-update-note-title">{{ t('应用更新') }}</div>
      <ul><li v-for="(item,i) in items" :key="i">{{ item }}</li></ul>
    </section>
  </div>
</template>
