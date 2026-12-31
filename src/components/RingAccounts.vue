<script setup lang="ts">
import { computed, onBeforeUnmount, ref } from 'vue'
import { ChevronDown, ListOrdered, Plus, Upload } from '@lucide/vue'
import { t } from '../i18n'
import { accent, icon, name, platformEntries, prefs, providers, railItems, save, shortName, status, toggleExtra } from '../state'
import { tone } from '../metrics'
import type { Account } from '../types'
import { chooseLocalImage, colorPicker } from '../widget/bridge'
import Rings from './Rings.vue'
import RingIcon, { defaultRingIcon, ringBots } from './RingIcon.vue'
import RingLevel from './RingLevel.vue'

const emit = defineEmits<{ orderRings: [] }>()
const palette = ['#4095FF', '#AE80FF', '#FC72AE', '#FF9135', '#22C6C9']
const editingIcon = ref('')
const savingIcon = ref(false)
const iconError = ref('')
const iconChoices = ['logo', ...ringBots]
const iconTitle = (key: string) => key === 'logo' ? t('平台原图') : t(providers[key]) + ' · ' + t('Q 版')

function editIcon(id: string) {
  colorPicker.close()
  iconError.value = ''
  editingIcon.value = editingIcon.value === id ? '' : id
}

async function chooseIcon(account: Account, choice?: string) {
  if (savingIcon.value) return
  savingIcon.value = true
  iconError.value = ''
  try {
    if (choice === 'upload') {
      // 细环最大图标约 24px，保留三倍像素。只把重新编码的缩略图存入本机账户设置。
      const png = await chooseLocalImage(72)
      if (!png) return
      const bytes = new Uint8Array(await png.arrayBuffer())
      choice = 'data:image/png;base64,' + btoa(String.fromCharCode(...bytes))
    }
    const ring_icons = { ...prefs.value.ring_icons }
    if (choice) ring_icons[account.id] = choice
    else delete ring_icons[account.id]
    if (!await save({ ring_icons })) iconError.value = t('保存失败，请重试')
  } catch {
    iconError.value = t('图片无效或过大，请选择 12 MB 以内的 PNG、JPG 或 WebP。')
  } finally {
    savingIcon.value = false
  }
}
// 未连接平台只提供细环快捷入口，不参与用量和额度采集。
const shortcuts = computed(() => platformEntries.value.filter(a => !a.revision))
const rows = computed(() => railItems.value.filter(a => a.revision).map(a => {
  const reading = status(a)
  const windows = reading?.data?.windows ?? []
  const value = prefs.value.ring_colors?.[a.id]
  const hex = value?.startsWith('#') ? value.toUpperCase() : undefined
  return {
    a, windows, data: reading?.data,
    selectedIcon: prefs.value.ring_icons?.[a.id] ?? defaultRingIcon(a.provider, !!prefs.value.ring_auto_fold),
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
    <ListOrdered aria-hidden="true" /><span class="main-view-link-title">{{ t('额度条排序') }}</span>
  </button>
  <details v-if="shortcuts.length" class="settings-page-card">
    <summary class="main-view-link">{{ t('额度条快捷入口') }}</summary>
    <label v-for="a in shortcuts" :key="a.id" class="tm-ui-row settings-item">
      <img class="logo" :class="a.provider" :src="icon(a.provider)" alt="" />
      <span class="settings-item-text">{{ shortName(a) }}</span>
      <input type="checkbox" class="tm-ui-checkbox settings-switch" :aria-label="shortName(a) + ' ' + t('显示')"
        :checked="a.pinned" @change="toggle(a, $event)" />
    </label>
  </details>
  <section v-for="{ a, windows, data, stale, color, custom, pickerColor, selectedIcon } in rows" :key="a.id" class="settings-page-card">
    <div class="row">
      <div class="emblem">
        <Rings kind="rail" :windows="windows" :account-id="a.id" :provider="a.provider" :stale="stale" />
        <RingIcon :account="a" :choice="selectedIcon" />
      </div>
      <h2 class="clip" :title="name(a)">{{ name(a) }}</h2>
      <small v-if="a.name" class="clip">{{ t(providers[a.provider]) }}</small>
      <button type="button" class="link change-icon" :aria-label="name(a) + ' ' + t('更换图标')"
        :aria-expanded="editingIcon === a.id" :disabled="savingIcon" @click="editIcon(a.id)">
        {{ t('更换图标') }}<ChevronDown aria-hidden="true" />
      </button>
    </div>
    <div v-if="editingIcon === a.id" class="icon-picker" role="group" :aria-label="name(a) + ' ' + t('额度条图标')">
      <div class="icon-grid">
        <button v-for="key in iconChoices" :key="key" type="button" :title="iconTitle(key)"
          :aria-label="iconTitle(key)" :aria-pressed="selectedIcon === key" :disabled="savingIcon"
          @click="chooseIcon(a, key)">
          <RingIcon :account="a" :choice="key" />
        </button>
      </div>
      <div class="row">
        <button type="button" class="tm-ui-button" :disabled="savingIcon" @click="chooseIcon(a, 'upload')">
          <Upload aria-hidden="true" /> {{ t('上传图标') }}
        </button>
        <button type="button" class="link" :disabled="savingIcon || !prefs.ring_icons?.[a.id]"
          @click="chooseIcon(a)">{{ t('恢复默认值') }}</button>
      </div>
      <small v-if="iconError" class="notice" role="alert">{{ iconError }}</small>
      <small v-else>{{ t('仅保存在本机，支持 PNG、JPG、WebP。') }}</small>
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
    <RingLevel v-if="prefs.ring_auto_fold && prefs.ring_fold_quota && data?.balance != null && !data.unlimited && !windows.length"
      :key="data.currency" :account="a" :data="data" />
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
.emblem .logo { width:16px; height:16px; }
.emblem .rail-bot { width:21px; height:21px; }
.change-icon { flex:none; margin-left:auto; gap:3px; }
.change-icon[aria-expanded=true] svg { transform:rotate(180deg); }
.icon-picker { display:grid; gap:7px; padding-block:6px; }
.icon-grid { display:grid; grid-template-columns:repeat(8,minmax(0,1fr)); gap:4px; }
.icon-grid button { height:32px; padding:0; border-radius:8px; background:var(--control); }
.icon-grid button[aria-pressed=true] { background:var(--tint); box-shadow:inset 0 0 0 1.5px var(--accent); }
.icon-grid .logo { width:21px; height:21px; }
.icon-grid .rail-bot { width:26px; height:26px; }
.icon-picker .row { justify-content:space-between; gap:6px; }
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
