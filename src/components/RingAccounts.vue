<script setup lang="ts">
import { computed, onBeforeUnmount } from 'vue'
import { ListOrdered, Plus } from '@lucide/vue'
import { t } from '../i18n'
import { accent, icon, name, platformEntries, prefs, providers, railItems, save, shortName, status, toggleExtra } from '../state'
import { tone } from '../metrics'
import type { Account } from '../types'
import { colorPicker } from '../widget/bridge'
import Rings from './Rings.vue'

const emit = defineEmits<{ orderRings: [] }>()
const palette = ['#4095FF', '#AE80FF', '#FC72AE', '#FF9135', '#22C6C9']
// 未连接平台只提供细环快捷入口，不参与用量和额度采集。
const shortcuts = computed(() => platformEntries.value.filter(a => !a.revision))
const rows = computed(() => railItems.value.filter(a => a.revision).map(a => {
  const reading = status(a)
  const windows = reading?.data?.windows ?? []
  const value = prefs.value.ring_colors?.[a.id]
  const hex = value?.startsWith('#') ? value.toUpperCase() : undefined
  return {
    a, windows,
    stale: !!(reading?.error || reading?.data?.warning || !reading?.data?.at || (windows[0] && tone(windows[0]) === 'stale')),
    color: hex ?? value,
    custom: hex && !palette.includes(hex) ? hex : undefined,
    pickerColor: (hex ?? (prefs.value.ring_follow_theme === false ? prefs.value.ring_color : accent.value)).toLowerCase(),
  }
}))
function saveColor(id: string, value?: string) {
  const ring_colors = { ...prefs.value.ring_colors }
  if (value) ring_colors[id] = value
  else delete ring_colors[id]
  return save({ ring_colors })
}
function setColor(id: string, value?: string) {
  // 预设和调色盘都写入整张账户配色表，按操作顺序保存。
  colorPicker.close()
  void colorPicker.enqueue(() => saveColor(id, value))
}
function pickColor(a: Account, event: MouseEvent) {
  colorPicker.open({
    button: event.currentTarget as HTMLButtonElement,
    name: name(a) + ' ' + t('圆环颜色'),
    // 拖动时调色盘会同步预览按钮颜色，松开后才保存。
    preview: () => {},
    async save(hex) {
      if (!await saveColor(a.id, hex.toUpperCase())) throw new Error(t('保存失败，请重试'))
    },
  }, event.detail === 0)
}
onBeforeUnmount(() => colorPicker.close())
async function toggle(account: Account, event: Event) {
  const input = event.target as HTMLInputElement
  const ok = await toggleExtra(account.provider, input.checked)
  if (!ok) input.checked = account.pinned
}
</script>

<template>
  <button class="main-view-link settings-page-card order-link" @click="emit('orderRings')">
    <ListOrdered aria-hidden="true" /><span class="main-view-link-title">{{ t('细环排序') }}</span>
  </button>
  <details v-if="shortcuts.length" class="settings-page-card">
    <summary class="main-view-link">{{ t('细环快捷入口') }}</summary>
    <label v-for="a in shortcuts" :key="a.id" class="tm-ui-row settings-item">
      <img class="logo" :class="a.provider" :src="icon(a.provider)" alt="" />
      <span class="settings-item-text">{{ shortName(a) }}</span>
      <input type="checkbox" class="tm-ui-checkbox settings-switch" :aria-label="shortName(a) + ' ' + t('显示')"
        :checked="a.pinned" @change="toggle(a, $event)" />
    </label>
  </details>
  <section v-for="{ a, windows, stale, color, custom, pickerColor } in rows" :key="a.id" class="settings-page-card">
    <div class="row">
      <div class="emblem">
        <Rings kind="rail" :windows="windows" :account-id="a.id" :provider="a.provider" :stale="stale" />
        <img class="logo" :class="a.provider" :src="icon(a.provider)" alt="" />
      </div>
      <h2 class="clip" :title="name(a)">{{ name(a) }}</h2>
      <small v-if="a.name" class="clip">{{ t(providers[a.provider]) }}</small>
    </div>
    <div class="row colors" role="group" :aria-label="name(a) + ' ' + t('圆环颜色')">
      <button :aria-pressed="!color" @click="setColor(a.id)">{{ t('默认') }}</button>
      <button
        v-if="windows.length || color === 'auto'"
        :aria-pressed="color === 'auto'"
        @click="setColor(a.id, 'auto')"
      >
        {{ t('按额度') }}
      </button>
      <button
        v-for="hex in palette"
        :key="hex"
        class="swatch"
        :style="{ '--swatch': hex }"
        :aria-pressed="color === hex"
        :aria-label="hex"
        @click="setColor(a.id, hex)"
      ></button>
      <button
        class="swatch custom"
        :data-color="pickerColor"
        :style="{ '--swatch': custom }"
        :aria-pressed="!!custom"
        :aria-label="t('圆环自定义颜色')"
        :title="custom ? t('圆环自定义颜色') + ' ' + custom : t('圆环自定义颜色')"
        aria-haspopup="dialog"
        aria-controls="appearanceColorPicker"
        aria-expanded="false"
        @click="pickColor(a, $event)"
      >
        <Plus aria-hidden="true" />
      </button>
    </div>
  </section>
</template>

<style scoped>
details .logo { width: 15px; height: 15px; }
.order-link { flex: none; min-height: 38px; margin: 0; }
.emblem {
  display: grid;
  width: 34px;
  flex-shrink: 0;
  place-items: center;
}
.emblem > * {
  grid-area: 1 / 1;
}
.rings {
  width: 34px;
  height: 34px;
}
.colors {
  gap: 2px;
}
.colors button {
  height: 26px;
  padding: 0 5px;
  border-radius: 7px;
  color: var(--muted);
}
.colors button:not(.swatch)[aria-pressed='true'] {
  color: var(--value);
  background: var(--selected);
  box-shadow: inset 0 0 0 1px var(--stroke);
}
.colors .swatch {
  width: 22px;
  padding: 0;
}
.swatch::before {
  content: '';
  width: 14px;
  height: 14px;
  background: var(--swatch);
  border-radius: 50%;
}
.swatch[aria-pressed='true']::before {
  outline: 1.5px solid var(--value);
  outline-offset: 2px;
}
.custom::before {
  background: var(--swatch, conic-gradient(#f43f5e, #f59e0b, #10b981, #06b6d4, #8b5cf6, #f43f5e));
}
.custom[aria-expanded='true']::before { background: var(--swatch-color); }
.custom .lucide {
  position: absolute;
  width: 11px;
  height: 11px;
  stroke: white;
  stroke-width: 3;
  filter: drop-shadow(0 1px 1px #0006);
}
.custom[aria-expanded='true'] .lucide,
.custom[aria-pressed='true']:not(:hover, :focus-visible) .lucide { display: none; }
</style>
