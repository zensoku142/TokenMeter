<script setup lang="ts">
import { computed, defineAsyncComponent, nextTick, ref, watch } from 'vue'
import { Database, ListChecks, PawPrint } from '@lucide/vue'
import { t } from '../i18n'
import { encodeThemeCode, palettes } from '../presentation/palette'
import { accounts, dark, prefs, tasksAvailable } from '../state'
import { quotaPanel } from './bridge'
import { manage } from './management'
import { useSettings, sections, type Section } from './preferences'
import { findSettings, type Group, type Result } from './settingsSearch'

const { label, options, settings } = useSettings()
const pages = {
  general: defineAsyncComponent(() => import('./General.vue')),
  main: defineAsyncComponent(() => import('./HomeOptions.vue')),
  window: defineAsyncComponent(() => import('./WindowSurfaces.vue')),
  appearance: defineAsyncComponent(() => import('./AppearanceOptions.vue')),
  tools: defineAsyncComponent(() => import('./Sources.vue')),
}
const page = defineModel<Section | undefined>()
const root = ref<HTMLElement>()
const back = ref<HTMLButtonElement>()
const search = ref<HTMLInputElement>()
const filter = ref('')
const query = computed(() => filter.value.trim())
const results = computed(() => findSettings(query.value, label))
const menu = [...sections, 'limits', 'sync'] as const
const names = {
  general:'sections.general', main:'sections.main', window:'sections.window', appearance:'appearance.title',
  tools:'本机用量', limits:'额度账户', sync:'多设备同步',
}
const hints = computed<Record<Group, string[]>>(() => ({
  general: ['语言', '开机自启', 'appUpdate.title', '数据存储'],
  main: ['home.limitDisplayMode', '统计范围', 'currency.label'],
  window: ['displayModes.edge', 'displayModes.bubble', 'displayModes.tray', '桌宠', ...(tasksAvailable ? ['任务监控'] : [])],
  appearance: ['主题', '背景', 'appearance.group.type', 'appearance.group.motion'],
  tools: ['collection.usageCollection', 'fullScan.title', ...(Object.keys(prefs.value.roots).length ? ['本机日志目录'] : [])],
  limits: ['添加账户', '多账户', '刷新与提醒', '定时签到'],
  sync: ['设备名称', 'Hub 地址', '同步密钥'],
}))
const summary = computed(() => {
  const o = options.value!
  const theme = o.macGlassFollowSystem ? (dark.value ? 'dark' : 'light') : o.themeBase
  const selected = Object.keys(o.vendorColors || {}).length
  const preset = palettes[theme === 'default' ? 'classic' : theme as 'dark'|'light']
  const name = label(!o.macGlassFollowSystem && encodeThemeCode(o.themeColors)!==encodeThemeCode(preset)
    ? 'appearance.custom' : 'appearance.preset.' + theme)
  return {
    general: 'v' + o.version,
    main: '',
    window: label('windowBehavior.' + o.windowBehavior),
    appearance: selected ? label('summary.appearance', {theme:name,vendors:selected}) : name,
    tools: label('tools.group.tracked', { count: o.clients.split(',').filter(Boolean).length }),
    limits: t('已连接 {count} 个').replace('{count}', String(accounts.value.length)),
    sync: t(quotaPanel.syncStatus),
  }
})
let savedScroll = 0
const destination = ref<Result>()
let origin: HTMLElement | null
function show(section: Group, result?: Result) {
  if (result?.target) return manage(result.target)
  if (section === 'limits' || section === 'sync') return manage(section === 'limits' ? 'platforms' : 'sync')
  savedScroll = root.value?.scrollTop ?? 0
  origin = document.activeElement as HTMLElement
  destination.value = result
  page.value = section
}
function searchKey(event: KeyboardEvent) {
  if (event.isComposing || !filter.value) return
  if (event.key === 'Escape') {
    event.preventDefault()
    filter.value = ''
    search.value?.focus()
  } else if (event.target === search.value && results.value.length && ['Enter', 'ArrowDown'].includes(event.key)) {
    event.preventDefault()
    const first = root.value?.querySelector<HTMLButtonElement>('.settings-result')
    first?.focus()
    if (event.key === 'Enter') first?.click()
  }
}
// 分包首次加载可能晚于翻页，等设置项挂载后再定位。只展开目录，不触发任何设置操作。
async function reveal() {
  await nextTick()
  const anchor = destination.value?.anchor
  if (!anchor || page.value !== destination.value?.group) return
  const target = root.value?.querySelector<HTMLElement>(anchor)
  if (target instanceof HTMLDetailsElement) target.open = true
  target?.scrollIntoView({ block:'center' })
}
watch(settings, async visible => {
  if (!visible) filter.value = ''
  else if (!page.value) {
    await nextTick()
    search.value?.focus({ preventScroll: true })
  }
})
watch(query, () => { if (root.value && !page.value) root.value.scrollTop = 0 })
watch(page, async current => {
  await nextTick()
  const panel = root.value
  if (!panel) return
  if (current) {
    panel.scrollTop = 0
    back.value?.focus({ preventScroll: true })
  } else if (settings.value) {
    panel.scrollTop = savedScroll
    destination.value = undefined
    origin?.focus({ preventScroll: true })
  }
})
</script>

<template>
  <Teleport to=".shell .titlebar">
    <div v-if="page" id="settingsPageHeading" class="settings-page-heading">
      <button ref="back" id="settingsPageBack" type="button" class="main-view-back" :aria-label="t('返回')" @click="page = undefined" />
      <strong id="settingsPageTitle">{{ label(names[page]) }}</strong>
    </div>
  </Teleport>
  <section ref="root" id="settingsPanel" class="settings-panel" :data-page="page" :inert="!settings" :aria-hidden="!settings">
    <div v-show="!page" class="settings-finder" @keydown="searchKey">
      <div class="settings-list-search">
        <input ref="search" id="settingsSearch" type="search" class="settings-list-search-input" v-model="filter"
          :aria-label="label('settings.search')" :placeholder="label('settings.search.hint')" />
      </div>
      <div v-if="query" class="settings-results">
        <button v-for="item in results" :key="item.name" type="button" class="settings-section-toggle settings-result"
          @click="show(item.group, item)">
          <span class="settings-section-heading">
            <span :class="'settings-section-icon settings-section-icon-' + item.group"></span>
            <span>{{ label(item.name) }}</span>
          </span>
          <span class="settings-section-meta">
            <span v-if="item.name !== names[item.group]" class="settings-section-summary">{{ label(names[item.group]) }}</span>
            <span class="settings-section-disclosure"></span>
          </span>
          <span v-if="item.hint" class="settings-hint">{{ label(item.hint) }}</span>
        </button>
        <p v-if="!results.length" class="settings-note settings-list-empty" role="status">{{ label('settings.search.noMatches') }}</p>
      </div>
    </div>
    <div v-for="section in menu" :key="section" v-show="!query || page" class="settings-group settings-collapsible-group"
      :class="['settings-' + section + (section === 'window' ? '-section' : '') + '-group',{expanded:page === section}]">
      <button type="button" class="settings-section-toggle" :class="{ 'meter-accounts': section==='limits' }"
        :data-settings-section="section in pages ? section : undefined"
        :data-manage="section==='limits' ? 'platforms' : section==='sync' ? 'sync' : undefined" @click="show(section)">
        <span class="settings-section-heading">
          <span :class="'settings-section-icon settings-section-icon-' + section"></span>
          <span>{{ label(names[section]) }}</span>
        </span>
        <span class="settings-section-meta">
          <span :id="section + 'SettingsSummary'" class="settings-section-summary">{{ summary[section] }}</span>
          <span class="settings-section-disclosure"></span>
        </span>
        <span class="settings-hint">{{ hints[section].map(key => label(key)).join(' · ') }}</span>
      </button>
      <div v-if="section !== 'limits' && section !== 'sync'" :id="section + 'SettingsDetails'" class="settings-section-details">
        <div class="settings-section-details-inner">
          <component :is="pages[section]" v-if="page === section || section === 'general'"
            v-bind="section === 'window' ? { initialTab: destination?.tab } : {}" @vue:mounted="reveal" />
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
  </section>
</template>
