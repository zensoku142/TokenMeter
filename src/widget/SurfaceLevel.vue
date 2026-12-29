<script setup lang="ts">
import { computed, ref, watch, onBeforeUnmount } from 'vue'
import { t } from '../i18n'
import { dark, material, prefs, save, surfaceLevel } from '../state'
import { surfaceAlpha } from '../appearance'

// 磨砂和普通玻璃各自保留参数。系统不支持磨砂时，改调背景透明度。
const basic = computed(() => material.value === 'basic')
const classicBasic = computed(() => prefs.value.theme === 'classic' && prefs.value.windows_backdrop !== 'frosted')
const defaultLevel = computed(() => basic.value ? (dark.value && !classicBasic.value ? 16 : 12) : 70)
const levelField = computed(() => basic.value
  ? (classicBasic.value ? 'classic_transparency' : dark.value ? 'dark_transparency' : 'light_transparency')
  : (dark.value ? 'dark_opacity' : 'light_opacity'))
const levelPreview = ref<number>()
const shownLevel = computed(() => levelPreview.value ?? surfaceLevel.value)
function clearLevelPreview() {
  levelPreview.value = undefined
  document.documentElement.style.removeProperty('--frosted-preview')
}
watch([levelField, () => prefs.value.windows_backdrop, () => prefs.value.glass], clearLevelPreview)
function previewLevel(event: Event) {
  const value = (event.target as HTMLInputElement).valueAsNumber
  levelPreview.value = value
  const alpha = surfaceAlpha(material.value, value, false, dark.value)
  document.documentElement.style.setProperty('--frosted-preview', String(alpha))
}
async function saveLevel(value: number) {
  const field = levelField.value
  await save({ [field]: value })
  if (levelField.value === field && shownLevel.value === value) clearLevelPreview()
}
onBeforeUnmount(clearLevelPreview)
</script>
<template>
  <div id="frostedControls" class="settings-item settings-slider-item">
    <span class="settings-item-text">
      <span class="slider-label">
        <label class="settings-item-title" for="frostedLevelInput">{{ t(basic ? '背景透明度' : '背景不透明度') }}</label>
        <button type="button" class="settings-reset-button" :hidden="shownLevel === defaultLevel"
          :aria-label="t('恢复默认值')" :title="t('恢复默认值')" @click="saveLevel(defaultLevel)"></button>
      </span>
      <span v-if="basic" class="settings-note settings-item-desc" role="status">{{ t('系统磨砂不可用，可调节背景透出的程度。') }}</span>
    </span>
    <input id="frostedLevelInput" type="range" :min="basic ? 0 : 70" :max="basic ? 25 : 100" step="1"
      :value="shownLevel" :aria-valuetext="shownLevel + '%'" @input="previewLevel"
      @change="saveLevel(($event.target as HTMLInputElement).valueAsNumber)" />
    <span class="slider-value" aria-hidden="true">{{ shownLevel }}%</span>
  </div>
</template>
