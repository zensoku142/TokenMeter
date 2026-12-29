<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useView } from './view'
import common from '../widget/settingsLabels.json'
import { displayNames } from '../widget/providerNames'

const {prefs,word,save,saveError,api,lang,accounts,mac}=useView()
const panel=ref<HTMLElement>()
const visible=ref(false)
const ordering=ref(false)
const cfg=computed(()=>prefs.value as Record<string,unknown>||{})
const local=(key:string)=>common[key as keyof typeof common]?.[['zh-CN','en','zh-TW','ja','ko','es','pt-BR'].indexOf(lang.value)]||word(key)
const choices=['today','yesterday','week','last7','last30','month','allTime']
const switches=[
  ['dashShowVelocity','dashboardShowVelocity','velocity.title'],
  ['dashShowQuotas','dashboardShowQuotas','home.limits'],
  ['dashHighlightLowLimits','dashboardHighlightLowLimits','home.showLimitBars'],
]
type Setting={id:string;field:string;title:string;options:Record<string,string>}
const overview:Setting[]=[
  {id:'dashRibbonMode',field:'dashboardRibbonMode',title:'settings.ribbonMode',options:{tools:'settings.ribbonTools',tokens:'settings.ribbonTokens'}},
  {id:'dashFlowMode',field:'dashboardFlowMode',title:'settings.flowMode',options:{sync:'settings.flowModeSync',stagger:'settings.flowModeStagger',off:'appearance.motion.off'}},
]
const appearance:Setting[]=[
  {id:'meterTheme',field:'dashboardTheme',title:'appearance.themeTitle',options:{light:'appearance.preset.light',dark:'appearance.preset.dark',inherit:'settings.followPeriods'}},
  {id:'meterMotion',field:'reduceMotion',title:'appearance.group.motion',options:{system:'appearance.motion.system',off:'appearance.motion.on',on:'appearance.motion.off'}},
  {id:'meterDigits',field:'tokenNumberAnimation',title:'appearance.tokenNumberAnimation',options:{roll:'appearance.tokenNumberAnimation.roll',count:'appearance.tokenNumberAnimation.count'}},
  {id:'dashWindowBehavior',field:'dashboardWindowBehavior',title:'display.windowBehavior',options:{floating:'windowBehavior.floating',normal:'windowBehavior.normal',desktop:'windowBehavior.desktop'}},
  {id:'dashBackdrop',field:'dashboardBackdrop',title:'settings.backdrop',options:{inherit:'settings.edgeDock.macBackdropInherit',solid:'settings.backdropSolid',acrylic:'appearance.windowsBackdropAcrylic',frosted:'appearance.windowsBackdropFrosted',mica:'appearance.windowsBackdropMica','mica-alt':'appearance.windowsBackdropMicaAlt',accent:'appearance.windowsBackdropAccent'}},
]
const sections=[overview,appearance]
const ordered=computed(()=>{
  const list=[...new Set(accounts.value.map(a=>a.provider))]
  const order=(prefs.value?.dashboardQuotaProviderOrder||'').split(',')
  return [...new Set([...order.filter(p=>list.includes(p)),...list])]
})
const trigger=()=>document.getElementById('dashSettingsTrigger')!
function position() {
  if(!visible.value || !panel.value)return
  const b=trigger().getBoundingClientRect()
  panel.value.style.top=b.bottom+8+'px'
  panel.value.style.right=Math.max(10,innerWidth-b.right)+'px'
  panel.value.style.maxHeight=Math.max(0,innerHeight-b.bottom-18)+'px'
}
function close(restore=true) {
  if(!visible.value)return false
  panel.value?.hidePopover()
  if (restore) trigger().focus({preventScroll:true})
  visible.value=false
  return true
}
function toggle() {
  if(close())return
  visible.value=true
  ordering.value=false
  saveError.value=false
  position()
  panel.value!.showPopover()
  panel.value!.scrollTop=0
}
function outside(e: Event) {
  const target=e.target as HTMLElement
  if(visible.value && !panel.value?.contains(target) && !trigger().contains(target) && !target.closest('.select-control-popup'))close(false)
}
function change(event:Event,field:string) {
  // 主题选择也供原生层回写，由 createBridge 的单一 change 监听负责提交。
  if(field==='dashboardTheme')return
  const el=event.target as HTMLInputElement
  const checked=el.type==='checkbox'
  const value=checked?el.checked:el.value
  void save({[field]:value}).then(ok=>{
    if(!ok){
      if(checked) el.checked=!!cfg.value[field]
      else el.value=String(cfg.value[field]||'')
    }
  })
}
function choosePeriod(key:string) {
  const current=prefs.value?.dashboardVisiblePeriods||[]
  const next=choices.filter(k=>k===key?!current.includes(k):current.includes(k))
  if(next.length)void save({dashboardVisiblePeriods:next})
}
let drag=-1
async function reorder(index:number,to:number) {
  if(index===to || index<0 || to<0 || to>=ordered.value.length)return
  const next=ordered.value.slice()
  next.splice(to,0,next.splice(index,1)[0])
  if(await save({dashboardQuotaProviderOrder:next.join(',')})){
    await nextTick()
    panel.value?.querySelectorAll<HTMLButtonElement>('.preference-order-handle')[to]?.focus()
  }
}
function keyMove(index:number,e:KeyboardEvent) {
  const choices:Record<string,number>={Home:0,End:ordered.value.length-1,ArrowUp:index-1,ArrowDown:index+1}
  if(!Object.hasOwn(choices,e.key))return
  e.preventDefault()
  void reorder(index,choices[e.key])
}
watch(ordering,()=>{if(panel.value)panel.value.scrollTop=0})
onMounted(()=>{
  window.addEventListener('resize',position)
  document.addEventListener('pointerdown',outside)
})
onBeforeUnmount(()=>{
  window.removeEventListener('resize',position)
  document.removeEventListener('pointerdown',outside)
})
defineExpose({visible,close,toggle})
</script>

<template>
  <section ref="panel" id="dashSettings" class="settings-help-popover dash-settings" popover="manual" role="dialog"
    aria-labelledby="dashSettingsTitle" @beforetoggle="($event as ToggleEvent).newState==='closed' && (visible=false)">
    <div id="dashSettingsMain" v-show="!ordering">
      <h2 id="dashSettingsTitle">{{ word('settings.title') }}</h2>
      <div class="settings-panel dash-settings-fields">
        <section class="dash-settings-group">
          <h3 id="dashPeriodChoicesLabel" class="settings-group-header">{{ word('periodRange.tabsTitle') }}</h3>
          <label class="checkbox-label settings-item">
            <span class="settings-item-text">{{ word('settings.followPeriods') }}</span>
            <input type="checkbox" id="dashFollowPeriods" :checked="prefs?.dashboardFollowPeriodTabs" @change="change($event,'dashboardFollowPeriodTabs')">
          </label>
          <div id="dashPeriodChoices" class="period-tab-list">
            <button v-for="key of choices" :key="key" class="tab period-tab-chip" :value="key"
              :aria-pressed="prefs?.dashboardVisiblePeriods.includes(key)"
              :disabled="prefs?.dashboardFollowPeriodTabs || prefs?.dashboardVisiblePeriods.length===1 && prefs.dashboardVisiblePeriods[0]===key"
              @click="choosePeriod(key)">{{ word('period.'+key) }}</button>
          </div>
        </section>
        <section v-for="(section,i) in sections" :key="i" class="dash-settings-group">
          <h3 class="settings-group-header" :id="i?'dashAppearanceTitle':'dashOverviewSettingsTitle'">
            {{ i?local('appearance.title'):word('tab.activity') }}
          </h3>
          <template v-if="!i">
            <label v-for="[id,field,title] in switches" :key="field" class="checkbox-label settings-item">
              <span class="settings-item-text">{{ local(title) }}</span>
              <input :id="id" type="checkbox" :checked="!!cfg[field]" @change="change($event,field)">
            </label>
            <button id="dashQuotaOrderOpen" class="main-view-link" @click="ordering=true">{{ word('settings.quotaOrder') }}</button>
          </template>
          <div v-for="row of section" :key="row.id" class="settings-item">
            <label class="settings-item-text settings-item-title" :for="row.id">{{ local(row.title) }}</label>
            <select :id="row.id" :value="cfg[row.field]" @change="change($event,row.field)">
              <template v-for="(key,k) of row.options" :key="k">
                <option v-if="!mac || k!=='desktop'" :value="k">{{ local(key) }}</option>
              </template>
            </select>
          </div>
          <label v-if="!i" class="checkbox-label settings-item">
            <span class="settings-item-text">{{ word('settings.flowTooltips') }}</span>
            <input id="dashShowFlowTooltips" type="checkbox" :checked="prefs?.dashboardShowFlowTooltips"
              @change="change($event,'dashboardShowFlowTooltips')">
          </label>
        </section>
      </div>
      <button id="dashOpenAppSettings" class="seg-btn" @click="close();api().dashboard.openAppSettings()">{{ word('settings.openApp') }}</button>
      <button id="meterLocal" class="seg-btn"></button>
    </div>
    <div id="dashQuotaOrder" class="main-view-subpage" v-show="ordering">
      <button id="dashQuotaOrderBack" class="main-view-back" @click="ordering=false">{{ word('settings.title') }}</button>
      <h3 id="dashQuotaOrderTitle">{{ word('settings.quotaOrder') }}</h3>
      <div class="settings-note-row">
        <span>{{ word('settings.quotaOrderHint') }}</span>
        <button id="dashQuotaOrderReset" :disabled="!prefs?.dashboardQuotaProviderOrder" @click="save({dashboardQuotaProviderOrder:''})">↺</button>
      </div>
      <div id="dashQuotaOrderList">
        <div v-for="(key,i) in ordered" :key="key" class="home-limit-provider-row" @dragover.prevent @drop.prevent="reorder(drag,i)">
          <span class="tool-preference-name">{{ displayNames[key]||key }}</span>
          <button class="preference-order-handle" draggable="true" :aria-label="displayNames[key]||key"
            @dragstart="drag=i" @dragend="drag=-1" @keydown="keyMove(i,$event)"></button>
        </div>
      </div>
    </div>
    <p id="dashSettingsError" role="status" :class="{hidden:!saveError}">{{ word('settings.saveFailed') }}</p>
  </section>
</template>
