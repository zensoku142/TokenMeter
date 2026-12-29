<script setup lang="ts">
import { computed, ref } from 'vue'
import { useSettings } from './preferences'

const props = defineProps<{ field: 'glassOpacity' | 'glassBlur' | 'backgroundImageOpacity' | 'zoomFactor' }>()
const { options, patch, label } = useSettings()
const sliders = {
  glassOpacity: ['glass','glass',35],
  glassBlur: ['blur','depth',0],
  backgroundImageOpacity: ['backgroundImageOpacity','backgroundImageOpacity',28],
  zoomFactor: ['zoom','zoom',100],
} as const
const [name, text, initial] = sliders[props.field]
const zoom = props.field === 'zoomFactor'
const preview = ref<number>()
const value = computed(() => preview.value ?? Math.round(options.value![props.field] * (zoom ? 100 : 1)))
const reset = label('appearance.reset' + text[0].toUpperCase() + text.slice(1))
async function commit(next: number) {
  preview.value = next
  await patch({[props.field]:zoom ? next/100 : next})
  if (next === preview.value) preview.value = undefined
}
</script>
<template>
  <div class="settings-item settings-slider-item" :data-reset-setting="field">
    <span class="settings-item-text">
      <span class="slider-label">
        <label :for="name+'Input'" class="settings-item-title">{{ label('appearance.' + text) }}</label>
        <button v-show="value !== initial" type="button" class="settings-reset-button" :aria-label="reset" :title="reset" @click="commit(initial)" />
      </span>
    </span>
    <input :id="name+'Input'" type="range" :min="zoom?70:0" :max="zoom?160:100" :step="zoom?5:1" :value="value"
      @input="preview=($event.target as HTMLInputElement).valueAsNumber" @change="commit(($event.target as HTMLInputElement).valueAsNumber)" />
    <span class="slider-value" aria-hidden="true">{{ value }}</span>
  </div>
</template>
