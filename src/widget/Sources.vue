<script setup lang="ts">
import { computed, ref } from 'vue'
import { FolderOpen } from '@lucide/vue'
import { t } from '../i18n'
import { prefs, local, save } from '../state'
import { formatCompactTokens, formatCurrencyFromUsd } from '../presentation/amounts'
import { homeLabel } from './labels'
import { useSettings } from './preferences'
import { nativeDialog } from './management'
import { showNote } from './bridge'

const { api, label, options, patch, stats } = useSettings()
const filter = ref('')
const open = ref('')
const scanning = ref(false)
const untracked = ref(false)
const names: Record<string, string> = { ...local, claude:'Claude' }
const order = ['claude','codex','opencode','antigravity','gemini','zcode','workbuddy','dsh']
const iconClass = (id: string) => 'row-icon-' + (id === 'dsh' ? 'deepseek' : id)
const clients = computed(() => options.value!.clients.split(',').filter(Boolean))
const query = computed(() => filter.value.toLocaleLowerCase().trim())
const split = computed(() => !query.value && groups.value[1].length > 0)
const groups = computed(() => {
  const entries = options.value!.nativeClients
    .filter(k => (names[k] + ' ' + k).toLocaleLowerCase().includes(query.value))
    .sort((a,b) => order.indexOf(a)-order.indexOf(b))
  return [entries.filter(k => clients.value.includes(k)), entries.filter(k => !clients.value.includes(k))]
})
type Source = { id: string; exists: boolean }
const details = ref<Record<string,Source[]>>({})
async function inspect(id: string) {
  if (open.value === id) {
    open.value = ''
    return
  }
  open.value = id
  try {
    const result = await api.value!.clientSources(id) as { sources:Source[] }
    details.value[id] = result.sources
  } catch { details.value[id] = [] }
}
async function toggle(id: string, e: Event) {
  const field = e.target as HTMLInputElement
  const value = field.checked
  const next = options.value!.nativeClients.filter(k => k === id ? value : clients.value.includes(k))
  // 原生保存范围后会推送 dashboard-usage，桥接层负责刷新一次。
  if (!await patch({ clients: next.join(',') })) field.checked = !value
}
async function scan() {
  if (scanning.value) return
  scanning.value = true
  try { await api.value!.scanFullUsage() }
  catch { showNote(label('fullScan.failed')) }
  finally { scanning.value = false }
}
function readings(id: string) {
  const o = options.value!
  return (['today','month','allTime'] as const).map(key => {
    const data = stats.value?.periods[key]
    return {
      title: homeLabel(o.locale, key),
      tokens: formatCompactTokens(data?.clients[id] || 0, o.compactTokenUnits, o.locale),
      cost: formatCurrencyFromUsd(data?.clientCosts[id] || 0, o.currency),
    }
  })
}
async function selectRoot(key: string) {
  const { open } = await import('@tauri-apps/plugin-dialog')
  const dir = await nativeDialog(() => open({ directory: true, multiple: false }))
  if (dir) await save({ roots: { ...prefs.value.roots, [key]: dir } })
}
</script>

<template>
  <div class="settings-subgroup settings-tools-subgroup">
    <div class="settings-list-search">
      <input id="clientDisplaySearchInput" v-model="filter" type="search" class="settings-list-search-input"
        :aria-label="label('tools.search')" :placeholder="label('tools.search')"
        @keydown.esc="filter && ($event.preventDefault(), filter = '')" />
    </div>
    <div id="clientDisplayList" class="tool-preference-list" :class="{ filtered:query }">
      <p v-if="split && groups[0].length" class="settings-list-group-label">{{ label('tools.group.tracked',{count:groups[0].length}) }}</p>
      <template v-for="(group, i) in groups" :key="i">
        <button v-if="i && split" id="clientDisplayUntrackedGroupToggle" class="settings-list-group-toggle"
          :aria-expanded="untracked" @click="untracked = !untracked">
          <span class="settings-list-group-label">{{ label('tools.group.untracked',{count:group.length}) }}</span>
          <span class="settings-list-group-icons">
            <template v-if="!untracked">
              <span v-for="id in group" :key="id" class="settings-list-group-icon"><span class="settings-list-icon" :class="iconClass(id)" /></span>
            </template>
          </span>
          <span class="settings-list-group-action">{{ label(untracked?'list.group.collapse':'list.group.showAll') }}</span>
          <span class="cursor-disclosure-icon"></span>
        </button>
        <div v-for="id in group" v-show="!i || untracked || query" :key="id" class="tool-preference-row has-health" :class="{'is-untracked':i}">
          <button :id="'toolHealthDisclosure-'+id" class="tool-preference-main" :aria-expanded="open===id"
            :aria-controls="'toolHealthPanel-'+id" @click="inspect(id)">
            <span class="tool-preference-chevron"><span class="cursor-disclosure-icon"></span></span>
            <span class="tool-preference-label">
              <span class="settings-list-icon" :class="iconClass(id)" aria-hidden="true"></span>
              <span class="tool-preference-name">{{ names[id] }}</span>
            </span>
          </button>
          <div class="tool-preference-actions">
            <template v-if="!i">
              <span v-if="stats?.periods.allTime.clients[id]" class="tool-status-tag tool-status-tag-ok" :aria-label="label('tools.status.hasData')" />
              <span v-else class="tool-waiting"><span class="tool-status-tag" />{{ label('tools.status.waiting') }}</span>
            </template>
            <label class="tool-preference-toggle">
              <input :id="'toolTrackEnabled-'+id" type="checkbox" class="settings-switch" :checked="!i"
                :aria-label="label('tools.trackClient',{name:names[id]})" @change="toggle(id, $event)" />
            </label>
          </div>
          <div v-if="open===id" :id="'toolHealthPanel-'+id" class="tool-health-inner">
            <div class="tool-health-group">
              <div class="tool-health-group-title">{{ label('tools.health.source') }}</div>
              <div class="tool-health-group-body">
                <span>{{ details[id]?.length ? label('tools.health.source.detected',{
                  checked:details[id].length,detected:details[id].filter(d => d.exists).length
                }) : label('tools.health.source.unknown') }}</span>
                <div class="tool-health-checks">
                  <span v-for="item in details[id]" :key="item.id" class="tool-health-check" :class="{found:item.exists}">{{ item.id }}</span>
                </div>
              </div>
            </div>
            <div class="tool-health-group">
              <div class="tool-health-group-title">{{ label('tools.health.sync') }}</div>
              <span>{{ label(i?'tools.health.sync.notTracked':'tools.health.sync.direct') }}</span>
            </div>
            <div class="tool-health-group">
              <div class="tool-health-group-title">{{ label('tools.health.usage') }}</div>
              <div class="tool-health-usage">
                <div v-for="period in readings(id)" :key="period.title" class="tool-health-usage-cell">
                  <span class="tool-health-usage-label">{{ period.title }}</span>
                  <strong class="tool-health-usage-value">{{ period.tokens }}</strong>
                  <span class="tool-health-usage-cost">{{ period.cost }}</span>
                </div>
              </div>
            </div>
          </div>
        </div>
      </template>
      <p v-if="!groups.some(g => g.length)" class="settings-note settings-list-empty">{{ label('settings.search.noMatches') }}</p>
    </div>
  </div>
  <div class="settings-subgroup usage-collection-settings settings-page-card">
    <div class="settings-group-header">{{ label('collection.usageCollection') }}</div>
    <div class="settings-item full-usage-scan-setting">
      <span class="settings-item-text">{{ label('fullScan.title') }}</span>
      <div class="settings-actions"><button id="fullUsageScanButton" :disabled="scanning" @click="scan">
        {{ label(scanning ? 'fullScan.running' : 'fullScan.start') }}</button></div>
      <span class="settings-note settings-item-desc" id="fullUsageScanDesc">{{ label('fullScan.desc') }}</span>
    </div>
  </div>
    <details v-if="Object.keys(prefs.roots).length" class="settings-subgroup settings-page-card roots">
      <summary class="main-view-link">{{ t('本机日志目录') }}</summary>
      <div v-for="(dir, key) in prefs.roots" :key="key" class="settings-item">
        <span class="settings-item-text">{{ local[key] || key }}</span>
        <button class="tm-ui-button" :title="dir" @click="selectRoot(String(key))">
          <span>{{ dir }}</span><FolderOpen aria-hidden="true" />
        </button>
      </div>
    </details>
</template>
