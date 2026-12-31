<script setup lang="ts">
import { Palette } from '@lucide/vue'
import { t } from '../i18n'
import { prefs, save } from '../state'
import { pageTitles } from '../widget/management'

defineEmits<{ accounts: [] }>()

async function changeBar(event: Event) {
  const select = event.target as HTMLSelectElement
  if (!await save({ ring_segmented: select.value === 'ticks' }))
    select.value = prefs.value.ring_segmented === false ? 'continuous' : 'ticks'
}
async function followTheme(event: Event) {
  const input = event.target as HTMLInputElement
  if (!await save({ ring_follow_theme: input.checked })) input.checked = prefs.value.ring_follow_theme !== false
}
async function changeRingColor(event: Event) {
  const field = event.target as HTMLInputElement
  if (!/^#[0-9a-f]{6}$/i.test(field.value) || !await save({ ring_color: field.value.toUpperCase() }))
    field.value = prefs.value.ring_color
}
</script>

<template>
  <label class="settings-item">
    <span class="settings-item-text settings-item-title">{{ t('详情进度条') }}</span>
    <select :value="prefs.ring_segmented === false ? 'continuous' : 'ticks'"
      @change="changeBar">
      <option value="continuous">{{ t('连续') }}</option>
      <option value="ticks">{{ t('分段刻度') }}</option>
    </select>
  </label>
  <label class="checkbox-label settings-item">
    <span class="settings-item-text">{{ t('圆环颜色跟随主题') }}</span>
    <input type="checkbox" class="settings-switch" :checked="prefs.ring_follow_theme !== false"
      @change="followTheme" />
  </label>
  <div v-if="prefs.ring_follow_theme === false" class="settings-item ring-color">
    <label class="settings-item-text" for="meterRingColor">{{ t('圆环自定义颜色') }}</label>
    <input id="meterRingColor" type="text" maxlength="7" :value="prefs.ring_color" @change="changeRingColor" />
    <input type="color" :aria-label="t('选择颜色')" :value="prefs.ring_color" @change="changeRingColor" />
  </div>
  <button type="button" class="main-view-link" data-manage="rings" @click="$emit('accounts')">
    <Palette aria-hidden="true" /><span class="main-view-link-title">{{ t(pageTitles.rings) }}</span>
  </button>
</template>

<style scoped>
.ring-color input[type=text] { width: 76px; text-align: center; }
.ring-color input[type=color] { width: 30px; height: 26px; padding: 1px; cursor: pointer; }
</style>
