<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { t } from '../i18n'
import { now, prefs, save } from '../state'
import { checkUpdates, update, updateStatus } from '../updates'
import { useSettings } from './preferences'
import UpdateNotes from './UpdateNotes.vue'

const { label, api, options, patch } = useSettings()
const languages = {
  auto:'auto', en:'english', 'zh-TW':'zhTW', 'zh-CN':'zhCN', ko:'korean', ja:'japanese', 'pt-BR':'portugueseBR', es:'spanish',
}
const language = computed(() => prefs.value.language === 'system' ? 'auto' : options.value!.locale)
const showNotes = ref(true)
watch(() => update.value?.hash, () => { showNotes.value = true })
const age = computed(() => {
  const checked = updateStatus.lastCheckedAt
  if (!checked) return ''
  const minutes = Math.max(0, Math.floor((Math.max(now.value, Date.now()) - checked) / 60000))
  const value = !minutes ? label('age.justNow') : minutes < 60 ? label('age.minutesAgo',{minutes})
    : minutes < 1440 ? label('age.hoursAgo',{hours: Math.floor(minutes/60)}) : label('age.daysAgo',{days: Math.floor(minutes/1440)})
  return label('appUpdate.lastChecked', { age: value })
})
const latest = computed(() => {
  if (updateStatus.checking) return label('appUpdate.checking')
  if (update.value?.newer) return label('appUpdate.availableShort',{version:update.value.version})
  if (updateStatus.lastError) return label('appUpdate.unavailable')
  return updateStatus.lastCheckedAt ? label('appUpdate.upToDateShort') : label('common.notChecked')
})
async function changeLanguage(event: Event) {
  const el = event.target as HTMLSelectElement
  if (!await patch({ language: el.value })) el.value = language.value
}
async function toggle(event: Event, key: 'autostart' | 'updates') {
  const el = event.target as HTMLInputElement
  if (!await save({ [key]: el.checked })) el.checked = prefs.value[key]
}
async function channel(event: Event) {
  const el = event.target as HTMLSelectElement
  if (!await save({ preview: el.value === 'preview' })) el.value = prefs.value.preview ? 'preview' : 'stable'
}
</script>

<template>
  <div class="settings-subgroup settings-page-card settings-general-preferences">
    <div class="settings-group-header"><span>{{ label('general.preferences') }}</span></div>
    <div class="settings-item">
      <span class="settings-item-text">
        <label for="languageInput" class="settings-item-title">{{ label('language.label') }}</label>
        <button v-if="language !== 'auto'" class="settings-reset-button" :aria-label="t('恢复默认值')" @click="patch({ language: 'auto' })" />
      </span>
      <select id="languageInput" :value="language" @change="changeLanguage">
        <option v-for="(key,id) in languages" :key="id" :value="id">{{ label('language.' + key) }}</option>
      </select>
    </div>
    <div id="startupGroup" class="checkbox-label settings-item">
      <span class="settings-item-text"><label for="startAtLoginInput" class="settings-item-title">{{ label('startup.startAtLogin') }}</label></span>
      <input id="startAtLoginInput" type="checkbox" :checked="prefs.autostart" @change="toggle($event,'autostart')"/>
      <span id="startupNote" class="settings-note settings-item-desc">{{ label('startup.launchAtSignIn') }}</span>
    </div>
  </div>
  <div class="settings-subgroup settings-page-card maintenance-section app-update-settings">
    <div class="settings-group-header maintenance-header">
      <span>{{ label('appUpdate.title') }}</span>
      <span>{{ label('appUpdate.source') }}</span>
    </div>
    <div class="settings-item app-update-version-row">
      <span class="settings-item-text">
        <span class="settings-item-heading app-update-version-heading">
          <strong id="appUpdateInstalled">v{{ options!.version }}</strong>
          <span id="appUpdateLatest" :class="{ available: update?.newer }">{{ latest }}</span>
        </span>
        <span id="appUpdateCheckedAt">{{ age }}</span>
      </span>
      <div class="settings-actions app-update-actions">
        <button id="appUpdateCheckButton" :disabled="updateStatus.checking" @click="checkUpdates(false)">{{ label('appUpdate.check') }}</button>
        <button v-show="update?.newer" id="appUpdateViewReleaseButton" @click="api?.downloadAppUpdate()">{{ label('appUpdate.download') }}</button>
      </div>
    </div>
    <div v-if="update?.newer && update.notes?.trim()" id="appUpdateNotes">
      <button id="appUpdateNotesToggle" :aria-expanded="showNotes" aria-controls="appUpdateNotesDetails" @click="showNotes=!showNotes">
        <span class="settings-section-disclosure"></span>
        <span id="appUpdateNotesTitle">{{ label('appUpdate.whatsNew',{version:update.version}) }}</span>
      </button>
      <div id="appUpdateNotesDetails" v-show="showNotes"><UpdateNotes /></div>
    </div>
    <p id="appUpdateMessage" role="status" :class="{error:updateStatus.lastError}">{{ updateStatus.lastError ? label('appUpdate.metadataError') : '' }}</p>
    <label class="checkbox-label settings-item">
      <span class="settings-item-text">{{ t('自动检查更新（每小时）') }}</span>
      <input type="checkbox" class="settings-switch" :checked="prefs.updates" @change="toggle($event,'updates')" />
    </label>
    <div class="settings-item">
      <label class="settings-item-text" for="meterUpdateChannel">{{ t('更新通道') }}</label>
      <select id="meterUpdateChannel" :value="prefs.preview ? 'preview' : 'stable'" @change="channel">
        <option value="stable">{{ t('正式版') }}</option>
        <option value="preview">{{ t('体验版') }}</option>
      </select>
    </div>
  </div>
</template>
