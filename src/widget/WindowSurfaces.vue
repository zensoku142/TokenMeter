<script setup lang="ts">
import { computed, ref } from 'vue'
import { t } from '../i18n'
import { prefs, save, useRailDock } from '../state'
import RingSettings from '../components/RingSettings.vue'
import { readingOptions } from '../desktopReading'
import { railWidth, type Edge } from '../railGeometry'
import type { Preferences } from '../types'
import { manage } from './management'
import { useSettings } from './preferences'

const { input, options, label, patch } = useSettings()
const tiles = [
  { id:'main', key:'main' }, { id:'edgeDock', key:'edge' },
  { id:'floatingBubble', key:'bubble' }, { id:'tray', key:'tray' },
]
const props = defineProps<{ initialTab?: string }>()
const current = ref(props.initialTab || 'main')
const positions: Record<Edge, string> = { right: '右侧', left: '左侧', top: '顶部', bottom: '底部', '': '自由悬浮' }
const { edge, dock: setEdge } = useRailDock()
const pinned = computed(() => prefs.value.widget_window === 'floating')
const marked = (id: string) => id === 'edgeDock' ? prefs.value.floating === 'light_ring'
  : id === 'floatingBubble' ? prefs.value.floating === 'ball' : !!prefs.value.tray_reading && prefs.value.tray_reading !== 'icon'
function move(event: KeyboardEvent) {
  const i = tiles.findIndex(c => c.id === current.value)
  const dest: Record<string, number> = { ArrowLeft:i-1, ArrowRight:i+1, Home:0, End:tiles.length-1 }
  if (!Object.hasOwn(dest, event.key)) return
  event.preventDefault()
  current.value = tiles[(dest[event.key] + tiles.length) % tiles.length].id
  document.getElementById('display-tab-' + current.value)?.focus()
}

async function dock(event: Event) {
  const select = event.target as HTMLSelectElement
  if (!await setEdge(select.value as Edge)) select.value = edge.value
}

type Switch = 'ring_recent' | 'ring_auto_fold' | 'ring_fold_quota' | 'edge_hide' | 'counterclockwise' | 'auto_collapse'
async function toggle(event: Event, key: Switch | 'floating') {
  const input = event.target as HTMLInputElement
  // 细环和悬浮球共用一个窗口。关闭当前样式后，仍能从托盘打开主面板。
  const patch = key === 'floating'
    ? { floating: (input.checked ? input.value : 'hidden') as Preferences['floating'] }
    : { [key]: input.checked }
  if (!await save(patch)) input.checked = key === 'floating' ? prefs.value.floating === input.value : !!prefs.value[key]
}

async function reading(event: Event, key: 'ball_reading' | 'tray_reading') {
  const select = event.target as HTMLSelectElement
  if (!await save({ [key]: select.value })) select.value = prefs.value[key] ?? (key === 'tray_reading' ? 'icon' : 'primary')
}

type Size = 'ring_width' | 'size'
const preview = ref<Partial<Record<Size, number>>>({})
// 原生 input 和 change 之间也可能发生一次 Vue 渲染，滑块必须保留正在拖动的值。
function sizeValue(key: Size) {
  return preview.value[key] ?? prefs.value[key] ?? (key === 'ring_width' ? railWidth : 88)
}
async function resize(event: Event, key: Size) {
  const input = event.target as HTMLInputElement
  const value = input.valueAsNumber
  await save({ [key]: value })
  if (preview.value[key] === value) delete preview.value[key]
}
</script>

<template>
  <div class="display-settings">
    <div class="display-settings-dock" role="tablist" :aria-label="label('displayModes.switch')" @keydown="move">
      <button v-for="tile in tiles" :key="tile.id" :id="'display-tab-' + tile.id" role="tab"
        class="display-settings-tile" :aria-selected="current===tile.id" :aria-controls="'display-page-'+tile.id"
        :tabindex="current===tile.id?0:-1" @click="current=tile.id">
        <span v-if="tile.id!=='main'" class="display-settings-tile-dot" :class="{ enabled: marked(tile.id) }"></span>
        <span class="display-settings-thumb" :class="'display-settings-thumb-'+tile.key"><i></i></span>
        <span class="display-settings-tile-label">{{ label('displayModes.'+tile.key) }}</span>
      </button>
    </div>
    <div class="display-settings-pages">
      <section v-show="current==='main'" id="display-page-main" class="display-settings-page" role="tabpanel">
        <div class="settings-subgroup settings-page-card display-settings-card">
          <div class="settings-group-header"><span>{{ label('displayModes.main') }}</span></div>
          <div class="settings-window-group">
            <div class="settings-item" data-reset-setting="windowBehavior">
              <span class="settings-item-text">
                <label for="windowBehaviorInput" class="settings-item-title">{{ label('display.windowBehavior') }}</label>
                <button v-if="options!.windowBehavior!=='normal'" class="settings-reset-button" :aria-label="t('恢复默认值')" @click="patch({windowBehavior:'normal'})" />
              </span>
              <select id="windowBehaviorInput" :value="options!.windowBehavior" @change="input($event, 'windowBehavior')">
                <option v-for="mode in ['floating','normal','desktop']" :key="mode" :value="mode">{{ label('windowBehavior.'+mode) }}</option>
              </select>
            </div>
            <label class="checkbox-label settings-item" :class="{ 'is-disabled': pinned }">
              <span class="settings-item-text">
                <span class="settings-item-title">{{ t('主面板失去焦点时收起') }}</span>
                <span v-if="pinned" class="settings-item-desc">{{ t('取消置顶后可调整') }}</span>
              </span>
              <input type="checkbox" class="settings-switch" :aria-label="t('主面板失去焦点时收起')" :checked="prefs.auto_collapse"
                :disabled="pinned" @change="toggle($event, 'auto_collapse')" />
            </label>
          </div>
        </div>
      </section>
      <section v-for="ring in [true,false]" :key="String(ring)" v-show="current===(ring?'edgeDock':'floatingBubble')"
        class="display-settings-page" :id="ring?'display-page-edgeDock':'display-page-floatingBubble'" role="tabpanel">
        <div class="display-settings-cards meter-surface" role="group" :aria-label="label(ring ? 'displayModes.edge' : 'displayModes.bubble')">
          <div class="settings-subgroup settings-page-card display-settings-hero">
            <div class="display-settings-hero-text">
              <strong class="display-settings-hero-title">{{ label(ring ? 'displayModes.edge' : 'displayModes.bubble') }}</strong>
              <p class="display-settings-hero-sub">{{ label(ring ? 'displayModes.edgeHint' : 'displayModes.bubbleHint') }}</p>
            </div>
            <label class="checkbox-label display-settings-hero-switch">
              <input :id="ring ? 'meterRingEnabled' : 'meterBallEnabled'" class="settings-switch" type="checkbox"
                :aria-label="label(ring ? 'displayModes.edge' : 'displayModes.bubble')" :value="ring ? 'light_ring' : 'ball'"
                :checked="prefs.floating === (ring ? 'light_ring' : 'ball')" @change="toggle($event, 'floating')" />
            </label>
          </div>
          <div class="settings-subgroup settings-page-card display-settings-card">
            <div v-if="ring" class="settings-item">
              <label class="settings-item-text settings-item-title" for="meterRailDock">{{ t('停靠位置') }}</label>
              <select id="meterRailDock" :value="edge" @change="dock">
                <option v-for="(name, key) in positions" :key="key" :value="key">{{ t(name) }}</option>
              </select>
            </div>
            <div v-else class="settings-item">
              <label class="settings-item-text settings-item-title" for="meterBallReading">{{ t('悬浮球读数') }}</label>
              <select id="meterBallReading" :value="prefs.ball_reading ?? 'primary'" @change="reading($event, 'ball_reading')">
                <option v-for="(name, key) in readingOptions" :key="key" :value="key">{{ t(name) }}</option>
              </select>
            </div>
            <label class="settings-item settings-slider-item">
              <span class="settings-item-text settings-item-title">{{ t(ring ? '额度条宽度' : '悬浮窗尺寸') }}</span>
              <input :id="ring ? 'meterRingWidth' : 'meterBallSize'" type="range" :aria-label="t(ring ? '额度条宽度' : '悬浮窗尺寸')"
                :min="ring ? 40 : 72" :max="ring ? 120 : 124" :value="sizeValue(ring ? 'ring_width' : 'size')"
                @input="preview[ring ? 'ring_width' : 'size'] = ($event.target as HTMLInputElement).valueAsNumber"
                @change="resize($event, ring ? 'ring_width' : 'size')" />
              <span class="slider-value">{{ sizeValue(ring ? 'ring_width' : 'size') }}</span>
            </label>
            <label v-if="ring" class="checkbox-label settings-item">
              <span class="settings-item-text settings-item-title">{{ label('display.ringAutoFold') }}</span>
              <input id="meterRingAutoFold" type="checkbox" class="settings-switch" :checked="prefs.ring_auto_fold"
                @change="toggle($event, 'ring_auto_fold')" />
              <span class="settings-item-desc">{{ label('display.ringAutoFoldHint') }}</span>
            </label>
            <label v-if="ring && prefs.ring_auto_fold" class="checkbox-label settings-item">
              <span class="settings-item-text">{{ label('display.ringFoldQuota') }}</span>
              <input id="meterRingFoldQuota" type="checkbox" class="settings-switch" :checked="prefs.ring_fold_quota"
                @change="toggle($event, 'ring_fold_quota')" />
            </label>
            <label class="checkbox-label settings-item">
              <span class="settings-item-text">{{ t(ring ? '显示近期会话' : '贴边自动隐藏') }}</span>
              <input :id="ring ? 'meterRingRecent' : 'meterEdgeHide'" type="checkbox" class="settings-switch"
                :checked="ring ? prefs.ring_recent : prefs.edge_hide" @change="toggle($event, ring ? 'ring_recent' : 'edge_hide')" />
            </label>
            <label class="checkbox-label settings-item">
              <span class="settings-item-text">{{ t('周额度环逆时针') }}</span>
              <input type="checkbox" class="settings-switch" :checked="prefs.counterclockwise" @change="toggle($event, 'counterclockwise')" />
            </label>
            <RingSettings v-if="ring" @accounts="manage('rings')" />
          </div>
        </div>
      </section>
      <section v-show="current==='tray'" class="display-settings-page" id="display-page-tray" role="tabpanel">
        <div class="settings-subgroup settings-page-card display-settings-card meter-surface">
          <div class="settings-item">
            <label class="settings-item-text settings-item-title" for="meterTrayReading">{{ t('托盘读数') }}</label>
            <select id="meterTrayReading" :value="prefs.tray_reading ?? 'icon'" @change="reading($event, 'tray_reading')">
              <option value="icon">{{ t('应用图标') }}</option>
              <option v-for="(name, key) in readingOptions" :key="key" :value="key">{{ t(name) }}</option>
            </select>
          </div>
          <p class="settings-note">{{ t('跟随当前账户。缺少对应读数时显示 --，悬停托盘图标查看单位。') }}</p>
        </div>
      </section>
    </div>
  </div>
</template>
