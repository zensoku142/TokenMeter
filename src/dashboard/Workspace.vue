<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { t } from '../i18n'
import { provideDashboard, type Tab } from './view'
import Segment from './Segment.vue'
import DeviceMenu from './DeviceMenu.vue'
import Preferences from './Preferences.vue'
import Headline from './Headline.vue'
import Velocity from './Velocity.vue'
import Quotas from './Quotas.vue'
import Activity from './Activity.vue'
import HistoryStats from './HistoryStats.vue'
import Work from './Work.vue'
import Breakdown from './Breakdown.vue'
import Drawer from './Drawer.vue'
import Trends from './Trends.vue'

const {api,feedback,prefs,word,mac,keys,period,choose,tab,refreshing,refresh,shortcutError,drawer}=provideDashboard()
const menu=ref<InstanceType<typeof Preferences>>()
const deviceMenu=ref<InstanceType<typeof DeviceMenu>>()
const tabs:Tab[]=['activity','trends']
const velocity=computed(()=>!mac.value && prefs.value?.dashboardShowVelocity!==false)
const quotas=computed(()=>!mac.value && prefs.value?.dashboardShowQuotas!==false)
const scroll=ref<HTMLElement>()
const offsets={activity:0,trends:0}

function switchPane(key:Tab) {
  const viewport=scroll.value
  if(!viewport || key===tab.value) return
  offsets[tab.value]=viewport.scrollTop
  tab.value=key
  requestAnimationFrame(()=>{ if (tab.value===key) viewport.scrollTop=offsets[key] })
}
function shortcut(event:KeyboardEvent) {
  if(event.isComposing || event.defaultPrevented || document.querySelector('dialog[open]'))return
  if(event.key==='Escape'){
    if(document.querySelector('.select-control-popup:popover-open'))return
    if(menu.value?.close() || deviceMenu.value?.close())return
    drawer.value=undefined
  } else if (event.key==='F5' || ((event.ctrlKey || event.metaKey) && event.key.toLowerCase()==='r')) {
    event.preventDefault()
    void refresh(true)
  }
}
onMounted(()=>window.addEventListener('keydown',shortcut))
onBeforeUnmount(()=>window.removeEventListener('keydown',shortcut))
</script>
<template>
  <div id="dashShell" class="dash-shell">
    <header class="dash-header" @mousedown="api().dashboard.startDrag($event)">
      <div class="dash-header-brand">
        <span class="dash-brand-mark row-icon row-icon-token-monitor" role="img" aria-label="TokenMeter" />
        <DeviceMenu ref="deviceMenu" />
      </div>
      <div class="dash-header-center">
        <Segment id="periodSelect" class="seg dash-period-seg" :aria-label="word('periodRange.tabsTitle')">
          <button v-for="key of keys" :key="key" type="button" class="seg-btn" :class="{active:period===key}"
            :aria-pressed="period===key" :data-period="key" @click="choose(key)">{{ word('period.'+key) }}</button>
        </Segment>
        <Segment class="dash-tabs">
          <button v-for="key of tabs" :key="key" type="button" class="dash-tab" :id="key+'Tab'"
            :class="{active:tab===key}" :aria-pressed="tab===key" :data-tab="key" @click="switchPane(key)">{{ word('tab.'+key) }}</button>
        </Segment>
      </div>
      <div class="dash-header-actions">
        <button id="refreshBtn" class="icon-button refresh-button" :aria-label="word('refreshButton.label')"
          :aria-busy="refreshing" :disabled="refreshing" @click="refresh(true)"><span class="refresh-button-icon"></span></button>
        <button id="dashSettingsTrigger" class="icon-button settings-icon-button dash-settings-trigger" :aria-label="word('settings.title')"
          aria-controls="dashSettings" aria-haspopup="dialog" :aria-expanded="!!menu?.visible" @click="menu?.toggle()" />
        <!-- 弹层紧随触发按钮，Tab 从最后一项自然回到窗口控制区。 -->
        <Preferences ref="menu" />
        <button id="minBtn" class="icon-button" :aria-label="t('最小化')" @click="api().dashboard.minimize()">−</button>
        <button id="closeBtn" class="icon-button" :aria-label="t('关闭')" @click="api().dashboard.close()">×</button>
      </div>
    </header>
    <div id="meterError" role="alert" :hidden="!feedback.error">{{ feedback.error }}</div>
    <div id="dashShortcutSaveError" role="status" v-if="shortcutError">{{ word('settings.saveFailed') }}</div>
    <div id="dashWorkspace" class="dash-workspace" :aria-busy="feedback.busy">
      <main class="dash-stage" ref="scroll">
        <section id="activityPane" v-show="tab==='activity'" class="dash-pane">
          <section id="dashHero" class="dash-hero-band" :class="{single:!velocity}">
            <Headline />
            <Velocity v-if="velocity"/>
          </section>
          <div class="dash-visual-band" :class="{single:!quotas}">
            <Activity />
            <Quotas v-if="quotas"/>
          </div>
          <HistoryStats />
          <section class="dash-lower-band">
            <Work />
            <Breakdown />
          </section>
        </section>
        <KeepAlive><Trends v-if="tab==='trends'"/></KeepAlive>
      </main>
      <Drawer />
    </div>
  </div>
</template>
