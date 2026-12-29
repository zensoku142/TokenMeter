<script setup lang="ts">
import { computed, defineAsyncComponent, nextTick, ref, watch } from 'vue'
import { Database, ListChecks, PawPrint } from '@lucide/vue'
import { t } from '../i18n'
import { encodeThemeCode, palettes } from '../presentation/palette'
import { accounts, dark, prefs, tasksAvailable } from '../state'
import { quotaPanel } from './bridge'
import { manage } from './management'
import { useSettings, sections, type Section } from './preferences'

const { label, options, settings } = useSettings()
const pages = {
  general: defineAsyncComponent(() => import('./General.vue')),
  main: defineAsyncComponent(() => import('./HomeOptions.vue')),
  window: defineAsyncComponent(() => import('./WindowSurfaces.vue')),
  appearance: defineAsyncComponent(() => import('./AppearanceOptions.vue')),
  tools: defineAsyncComponent(() => import('./Sources.vue')),
}
const page = defineModel<Section | undefined>()
// 收起时保留最后一帧的摘要，避免文字先于菜单淡出。
const opened = ref(settings.value)
watch(settings, value => { if (value) opened.value = true })
const root = ref<HTMLElement>()
const back = ref<HTMLButtonElement>()
const title = (id: Section) => id === 'tools' ? t('本机用量') : label(id === 'appearance' ? 'appearance.title' : 'sections.' + id)
const summary = computed(() => {
  const o = options.value!
  const modes = [prefs.value.autostart ? label('startup.startAtLogin') : '', prefs.value.updates ? label('summary.autoUpdate') : '']
  const theme = o.macGlassFollowSystem ? (dark.value ? 'dark' : 'light') : o.themeBase
  const selected = Object.keys(o.vendorColors || {}).length
  const preset = palettes[theme === 'default' ? 'classic' : theme as 'dark'|'light']
  const name = label(!o.macGlassFollowSystem && encodeThemeCode(o.themeColors)!==encodeThemeCode(preset)
    ? 'appearance.custom' : 'appearance.preset.' + theme)
  return {
    general: modes.filter(Boolean).join(' · ') || 'v' + o.version,
    main: '',
    window: label('windowBehavior.' + o.windowBehavior),
    appearance: selected ? label('summary.appearance', {theme:name,vendors:selected}) : name,
    tools: label('tools.group.tracked', { count: o.clients.split(',').filter(Boolean).length }),
  }
})
let savedScroll = 0
let activeSection: Section | undefined
function show(section: Section) {
  savedScroll = root.value?.scrollTop ?? 0
  activeSection = section
  page.value = section
}
function returnToMenu() {
  page.value = undefined
}
watch(page, async current => {
  await nextTick()
  const panel = root.value
  if (!panel) return
  if (current) {
    panel.scrollTop = 0
    back.value?.focus({ preventScroll: true })
  } else if (activeSection && settings.value) {
    panel.scrollTop = savedScroll
    panel.querySelector<HTMLButtonElement>('[data-settings-section="' + activeSection + '"]')?.focus({ preventScroll: true })
  }
})
</script>

<template>
  <Teleport to=".shell .titlebar">
    <div v-if="page" id="settingsPageHeading" class="settings-page-heading">
      <button ref="back" id="settingsPageBack" type="button" class="main-view-back" :aria-label="t('返回')" @click="returnToMenu" />
      <strong id="settingsPageTitle">{{ title(page) }}</strong>
    </div>
  </Teleport>
  <section ref="root" id="settingsPanel" class="settings-panel" :data-page="page" :inert="!settings" :aria-hidden="!settings">
    <div v-for="section in sections" :key="section" class="settings-group settings-collapsible-group"
      :class="['settings-' + section + (section === 'window' ? '-section' : '') + '-group',{expanded:page === section}]">
      <button type="button" class="settings-section-toggle" :data-settings-section="section"
        :aria-expanded="page === section" :aria-controls="section + 'SettingsDetails'" @click="show(section)">
        <span class="settings-section-heading">
          <span :class="'settings-section-icon settings-section-icon-' + section"></span>
          <span>{{ title(section) }}</span>
        </span>
        <span class="settings-section-meta">
          <span :id="section + 'SettingsSummary'" class="settings-section-summary">{{ opened ? summary[section] : '' }}</span>
          <span class="settings-section-disclosure"></span>
        </span>
      </button>
      <div :id="section + 'SettingsDetails'" class="settings-section-details">
        <div class="settings-section-details-inner">
          <component :is="pages[section]" v-if="page === section || section === 'general'" />
          <div v-if="section==='window' || section==='general'" class="settings-subgroup settings-page-card meter-management">
            <button v-if="section==='general'" type="button" class="main-view-link" data-manage="system" @click="manage('system')">
              <Database aria-hidden="true" /><span class="main-view-link-title">{{ t('系统与数据') }}</span>
            </button>
            <template v-else>
              <button class="main-view-link" data-manage="pets" @click="manage('pets')">
                <PawPrint aria-hidden="true" /><span class="main-view-link-title">{{ t('桌宠') }}</span>
              </button>
              <button v-if="tasksAvailable" class="main-view-link" data-manage="tasks" @click="manage('tasks')">
                <ListChecks aria-hidden="true" /><span class="main-view-link-title">{{ t('任务监控') }}</span>
              </button>
            </template>
          </div>
        </div>
      </div>
    </div>
    <div v-for="id in ['limits','sync']" :key="id" class="settings-group settings-collapsible-group" :class="'settings-' + id + '-group'">
      <button class="settings-section-toggle" :class="{ 'meter-accounts': id==='limits' }"
        :data-manage="id==='limits'?'platforms':'sync'" @click="manage(id==='limits'?'platforms':'sync')">
        <span class="settings-section-heading">
          <span :class="'settings-section-icon settings-section-icon-' + id"></span>
          <span>{{ t(id==='limits'?'额度账户':'多设备同步') }}</span>
        </span>
        <span class="settings-section-meta">
          <span class="settings-section-summary">{{ id==='limits'
            ? t('已连接 {count} 个').replace('{count}', String(accounts.length)) : t(quotaPanel.syncStatus) }}</span>
          <span class="settings-section-disclosure"></span>
        </span>
      </button>
    </div>
  </section>
</template>
