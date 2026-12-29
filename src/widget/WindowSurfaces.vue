<script setup lang="ts">
import { computed, defineAsyncComponent, ref, watch } from 'vue'
import { Database, FolderOpen, ListChecks, PawPrint, Pin } from '@lucide/vue'
import { t } from '../i18n'
import { accounts, dark, local, material, prefs, save, surfaceLevel, tasksAvailable, useRailDock } from '../state'
import { surfaceAlpha } from '../appearance'
import RingSettings from '../components/RingSettings.vue'
import { readingOptions } from '../desktopReading'
import { railWidth, type Edge } from '../railGeometry'
import type { Preferences } from '../types'
import { manage, management, nativeDialog, pageTitles } from './management'
import { quotaPanel, sessions } from './bridge'

const Management = defineAsyncComponent(() => import('./Management.vue'))
const QuotaPanel = defineAsyncComponent(() => import('./QuotaPanel.vue'))
const Checkins = defineAsyncComponent(() => import('../components/Checkins.vue'))
const checkins = ref<InstanceType<typeof Checkins>>()
watch(() => quotaPanel.refresh, () => checkins.value?.sync())

// 沿用面板原有的分组卡片和子页入口，桌面功能按分组追加在同一滚动区。
const entryIcons = { system: Database, pets: PawPrint, tasks: ListChecks }
// 逐组生成带 key 的 Teleport。直接遍历静态对象会让 Vue 在更新时跳过菜单外层，热替换时无法卸载。
const sections = Object.entries({
  general: ['system'],
  window: tasksAvailable ? ['pets', 'tasks'] : ['pets'],
} satisfies Record<string, (keyof typeof entryIcons)[]>)

async function selectRoot(key: string) {
  const { open } = await import('@tauri-apps/plugin-dialog')
  const dir = await nativeDialog(() => open({ directory: true, multiple: false }))
  if (dir) await save({ roots: { ...prefs.value.roots, [key]: dir } })
}

const modes = { light_ring: '细环', ball: '悬浮球', hidden: '仅托盘' }
const positions: Record<Edge, string> = { right: '右侧', left: '左侧', top: '顶部', bottom: '底部', '': '自由悬浮' }
const { edge, dock: setEdge } = useRailDock()
const pinned = computed(() => prefs.value.widget_window === 'floating')
const keepOpen = computed(() => pinned.value || !prefs.value.auto_collapse)
const pinTitle = computed(() => pinned.value ? t('取消置顶后可调整')
  : keepOpen.value ? t('恢复自动收起') : t('保持打开'))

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

async function dock(event: Event) {
  const select = event.target as HTMLSelectElement
  if (!await setEdge(select.value as Edge)) select.value = edge.value
}

type Switch = 'updates' | 'ring_recent' | 'edge_hide' | 'counterclockwise' | 'auto_collapse'
async function toggle(event: Event, key: Switch | 'floating') {
  const input = event.target as HTMLInputElement
  // 细环和悬浮球共用一个窗口。关闭当前样式后，仍能从托盘打开主面板。
  const patch = key === 'floating'
    ? { floating: (input.checked ? input.value : 'hidden') as Preferences['floating'] }
    : { [key]: input.checked }
  if (!await save(patch)) input.checked = key === 'floating' ? prefs.value.floating === input.value : !!prefs.value[key]
}

async function changeChannel(event: Event) {
  const input = event.target as HTMLSelectElement
  if (!await save({ preview: input.value === 'preview' })) input.value = prefs.value.preview ? 'preview' : 'stable'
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
  <Teleport to="#totalPanel .label-row" v-if="quotaPanel.usageStatus">
    <span id="meterUsageStatus" role="status">{{ t(quotaPanel.usageStatus) }}</span>
  </Teleport>
  <Teleport to="#meterPinSlot">
    <button id="pinButton" type="button" class="icon-button" :class="{ active: keepOpen }"
      :title="pinTitle" :aria-label="pinTitle" :aria-pressed="keepOpen" :disabled="pinned"
      @click="save({ auto_collapse: !prefs.auto_collapse })">
      <Pin :size="15" :fill="keepOpen ? 'currentColor' : 'none'" aria-hidden="true" />
    </button>
  </Teleport>
  <Teleport to=".shell .app-title">
    <span class="meter-settings-title">{{ t('设置') }}</span>
  </Teleport>
  <Teleport v-if="tasksAvailable && !management" to=".shell .titlebar">
    <button type="button" class="meter-tasks" :class="{ attention: sessions.rows.some(row => row.state === 'approval') }"
      :title="t('当前任务')" :aria-label="t('任务')" @click="manage('sessions')">
      <ListChecks />{{ t('任务') }}<b v-if="sessions.rows.length">{{ sessions.rows.length }}</b>
    </button>
  </Teleport>
  <Teleport v-for="[section, pages] in sections" :key="section"
    :to="'#' + section + 'SettingsDetails .settings-section-details-inner'">
    <div class="settings-subgroup settings-page-card meter-management">
      <button v-for="target in pages" :key="target" type="button" class="main-view-link" :data-manage="target" @click="manage(target)">
        <component :is="entryIcons[target]" aria-hidden="true" />
        <span class="main-view-link-title">{{ t(pageTitles[target]) }}</span>
      </button>
    </div>
  </Teleport>
  <Teleport to="#toolsSettingsDetails .settings-section-details-inner">
    <details v-if="Object.keys(prefs.roots).length" class="settings-subgroup settings-page-card roots">
      <summary class="main-view-link">{{ t('本机日志目录') }}</summary>
      <div v-for="(dir, key) in prefs.roots" :key="key" class="settings-item">
        <span class="settings-item-text">{{ local[key] || key }}</span>
        <button class="tm-ui-button" :title="dir" @click="selectRoot(String(key))">
          <span>{{ dir }}</span><FolderOpen aria-hidden="true" />
        </button>
      </div>
    </details>
  </Teleport>
  <Teleport to=".settings-limits-group">
    <button class="settings-section-toggle meter-accounts" data-manage="platforms" @click="manage('platforms')">
      <span class="settings-section-heading">
        <span class="settings-section-icon settings-section-icon-limits" aria-hidden="true"></span>
        <span>{{ t(pageTitles.platforms) }}</span>
      </span>
      <span class="settings-section-meta">
        <span class="settings-section-summary">{{ t('已连接 {count} 个').replace('{count}', String(accounts.length)) }}</span>
        <span class="settings-section-disclosure" aria-hidden="true"></span>
      </span>
    </button>
  </Teleport>
  <Teleport to=".settings-sync-group">
    <button type="button" class="settings-section-toggle" data-manage="sync" @click="manage('sync')">
      <span class="settings-section-heading">
        <span class="settings-section-icon settings-section-icon-sync" aria-hidden="true"></span>
        <span>{{ t(pageTitles.sync) }}</span>
      </span>
      <span class="settings-section-meta">
        <span class="settings-section-summary">{{ t(quotaPanel.syncStatus) }}</span>
        <span class="settings-section-disclosure" aria-hidden="true"></span>
      </span>
    </button>
  </Teleport>
  <Management v-if="management" :target="management" />
  <Teleport v-if="!management && quotaPanel.visible && quotaPanel.target"
    :to="quotaPanel.target">
    <QuotaPanel :key="quotaPanel.accountId" />
  </Teleport>
  <Teleport v-if="!management && quotaPanel.visible" to="#homePanel">
    <Checkins ref="checkins" />
  </Teleport>
  <Teleport to="#generalSettingsDetails .app-update-settings">
    <!-- 自动检查只提示新版本，下载和安装仍需用户确认。 -->
    <label class="checkbox-label settings-item">
      <span class="settings-item-text">{{ t('自动检查更新（每小时）') }}</span>
      <input type="checkbox" class="settings-switch" :checked="prefs.updates" @change="toggle($event, 'updates')" />
    </label>
    <div class="settings-item">
      <label class="settings-item-text" for="meterUpdateChannel">{{ t('更新通道') }}</label>
      <select id="meterUpdateChannel" :value="prefs.preview ? 'preview' : 'stable'" @change="changeChannel">
        <option value="stable">{{ t('正式版') }}</option>
        <option value="preview">{{ t('体验版') }}</option>
      </select>
    </div>
  </Teleport>
  <Teleport to="#frostedControls">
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
  </Teleport>
  <Teleport to="#display-page-main .settings-window-group">
    <label class="checkbox-label settings-item" :class="{ 'is-disabled': pinned }">
      <span class="settings-item-text">
        <span class="settings-item-title">{{ t('主面板失去焦点时收起') }}</span>
        <span v-if="pinned" class="settings-item-desc">{{ t('取消置顶后可调整') }}</span>
      </span>
      <input type="checkbox" class="settings-switch" :aria-label="t('主面板失去焦点时收起')" :checked="prefs.auto_collapse"
        :disabled="pinned" @change="toggle($event, 'auto_collapse')" />
    </label>
  </Teleport>

  <Teleport v-for="ring in [true, false]" :key="String(ring)" :to="ring ? '#display-page-edgeDock' : '#display-page-floatingBubble'">
    <div class="display-settings-cards meter-surface" role="group" :aria-label="t(ring ? '细环' : '悬浮球')">
      <div class="settings-subgroup settings-page-card display-settings-hero">
        <div class="display-settings-hero-text">
          <strong class="display-settings-hero-title">{{ t(ring ? '细环' : '悬浮球') }}</strong>
          <p class="display-settings-hero-sub">{{ t('悬浮样式') }} · {{ t(modes[prefs.floating]) }}</p>
        </div>
        <label class="checkbox-label display-settings-hero-switch">
          <input :id="ring ? 'meterRingEnabled' : 'meterBallEnabled'" class="settings-switch" type="checkbox"
            :aria-label="t(ring ? '细环' : '悬浮球')" :value="ring ? 'light_ring' : 'ball'"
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
          <span class="settings-item-text settings-item-title">{{ t(ring ? '细环宽度' : '悬浮窗尺寸') }}</span>
          <input :id="ring ? 'meterRingWidth' : 'meterBallSize'" type="range" :aria-label="t(ring ? '细环宽度' : '悬浮窗尺寸')"
            :min="ring ? 40 : 72" :max="ring ? 120 : 124" :value="sizeValue(ring ? 'ring_width' : 'size')"
            @input="preview[ring ? 'ring_width' : 'size'] = ($event.target as HTMLInputElement).valueAsNumber"
            @change="resize($event, ring ? 'ring_width' : 'size')" />
          <span class="slider-value">{{ sizeValue(ring ? 'ring_width' : 'size') }}</span>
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
  </Teleport>

  <Teleport to="#display-page-tray">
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
  </Teleport>
</template>
