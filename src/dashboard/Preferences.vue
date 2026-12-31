<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { t } from '../i18n'
import { manualPeriods, useView } from './view'
import common from '../widget/settingsLabels.json'
import { displayNames } from '../widget/providerNames'

const {prefs,word,save,saveError,api,lang,keys,quotaProviders:ordered,mac}=useView()
const panel=ref<HTMLElement>()
const visible=ref(false)
const ordering=ref(false)
const cfg=computed(()=>prefs.value as Record<string,unknown>||{})
const local=(key:string)=>common[key as keyof typeof common]?.[['zh-CN','en','zh-TW','ja','ko','es','pt-BR'].indexOf(lang.value)]||word(key)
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
const trigger=()=>document.getElementById('dashSettingsTrigger')!
function position() {
  if(!visible.value || !panel.value)return
  const b=trigger().getBoundingClientRect()
  panel.value.style.top=b.bottom+8+'px'
  panel.value.style.right=Math.max(10,innerWidth-b.right)+'px'
  panel.value.style.maxHeight=Math.max(0,innerHeight-60)+'px'
}
function close(restore=true) {
  if(!visible.value)return false
  // 拖动时第一次 Esc 只撤销预览，下一次才关闭设置。
  if(restore && drag.value){
    // WebKit 鼠标按下按钮时可能移走焦点。取消排序后仍应能用键盘继续调整同一项。
    const {handle}=drag.value
    finish()
    handle.focus({preventScroll:true})
    return true
  }
  finish()
  ordering.value=false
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
  void nextTick(()=>{
    if(visible.value)panel.value?.querySelector<HTMLElement>('#dashFollowPeriods')?.focus({preventScroll:true})
  })
}
function outside(e: Event) {
  const target=e.target as HTMLElement
  if(visible.value && !panel.value?.contains(target) && !trigger().contains(target) && !target.closest('.select-control-popup'))close(false)
}
function change(event:Event,field:string) {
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
  const current=keys.value
  const next=current.includes(key)?current.filter(k=>k!==key):[...current,key]
  if(next.length)void save({dashboardVisiblePeriods:next})
}
// 抓住手柄后按实际行中心判断落点。松手前仅预览位移，取消、失去捕获或账户刷新都不写偏好。
const drag=ref<{
  pointer:number; handle:HTMLElement; from:number; to:number; start:number; middle:number[]
  offset:number; height:number; scroll:number; active:boolean
}>()
function begin(event:PointerEvent,from:number) {
  if(drag.value || event.button!==0 || !event.isPrimary || ordered.value.length<2)return
  const handle=event.currentTarget as HTMLElement
  const rows=panel.value!.querySelectorAll<HTMLElement>('.home-limit-provider-row')
  const middle=Array.from(rows,row=>{
    const r=row.getBoundingClientRect()
    return r.y+r.height/2
  })
  handle.setPointerCapture(event.pointerId)
  drag.value={pointer:event.pointerId,handle,from,to:from,start:event.clientY,middle,
    offset:0,height:rows[from].offsetHeight,scroll:panel.value!.scrollTop,active:false}
}
function move(event:PointerEvent) {
  const d=drag.value
  if(!d || d.pointer!==event.pointerId)return
  const dy=event.clientY-d.start
  if(!d.active && Math.abs(dy)<4)return
  d.active=true
  const pane=panel.value!
  const bounds=pane.getBoundingClientRect()
  // 短窗口允许拖到列表可见范围之外，不让浮起的行把可滚动高度无限撑大。
  if(bounds.height<d.middle.length*d.height) {
    if(event.clientY>bounds.bottom-16)pane.scrollTop+=8
    if(event.clientY<bounds.top+16)pane.scrollTop-=8
  }
  d.offset=dy+pane.scrollTop-d.scroll
  const y=d.middle[d.from]+d.offset
  d.to=d.from
  while(d.to>0 && y<=d.middle[d.to-1])d.to--
  while(d.to+1<d.middle.length && y>d.middle[d.to+1])d.to++
}
function rowShift(i:number) {
  const d=drag.value
  if(!d?.active)return
  const shift=i===d.from ? d.offset : i>d.from && i<=d.to ? -d.height : i<d.from && i>=d.to ? d.height : 0
  return {transform:'translateY('+shift+'px)'}
}
function finish(event?:PointerEvent) {
  const d=drag.value
  if(!d || event && d.pointer!==event.pointerId)return
  drag.value=undefined
  if(d.handle.hasPointerCapture(d.pointer))d.handle.releasePointerCapture(d.pointer)
  if(d.active && event?.type==='pointerup')void reorder(d.from,d.to)
}
watch(()=>ordered.value.join(','),()=>finish())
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
async function showOrder(open:boolean) {
  ordering.value=open
  // v-show 更新完成再聚焦，否则浏览器仍将目标当作隐藏按钮。
  await nextTick()
  if(!panel.value || !visible.value || open!==ordering.value)return
  panel.value.scrollTop=0
  panel.value.querySelector<HTMLElement>(open?'#dashQuotaOrderBack':'#dashQuotaOrderOpen')?.focus()
}
onMounted(()=>{
  window.addEventListener('resize',position)
  document.addEventListener('pointerdown',outside)
})
onBeforeUnmount(()=>{
  finish()
  window.removeEventListener('resize',position)
  document.removeEventListener('pointerdown',outside)
})
defineExpose({visible,close,toggle})
</script>

<template>
  <section ref="panel" id="dashSettings" class="settings-help-popover dash-settings" popover="manual" role="dialog"
    :aria-labelledby="ordering?'dashQuotaOrderTitle':'dashSettingsTitle'" @mousedown.stop @beforetoggle="($event as ToggleEvent).newState==='closed' && (visible=false)">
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
            <button v-for="key of manualPeriods" :key="key" class="tab period-tab-chip" :value="key"
              :aria-pressed="keys.includes(key)"
              :disabled="prefs?.dashboardFollowPeriodTabs || keys.length===1 && keys[0]===key"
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
            <button id="dashQuotaOrderOpen" class="main-view-link" @click="showOrder(true)">{{ word('settings.quotaOrder') }}</button>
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
      <button id="meterLocal" class="seg-btn" @click="close();api().dashboard.openLocal()">{{ t(mac?'采集与同步':'本机明细与导出') }}</button>
    </div>
    <div id="dashQuotaOrder" class="main-view-subpage" aria-labelledby="dashQuotaOrderTitle" v-show="ordering">
      <button id="dashQuotaOrderBack" class="main-view-back" @click="showOrder(false)">{{ word('settings.title') }}</button>
      <h2 id="dashQuotaOrderTitle">{{ word('settings.quotaOrder') }}</h2>
      <div class="settings-note-row">
        <span>{{ word('settings.quotaOrderHint') }}</span>
        <button id="dashQuotaOrderReset" aria-label="Reset order" :disabled="!prefs?.dashboardQuotaProviderOrder" @click="save({dashboardQuotaProviderOrder:''})">↺</button>
      </div>
      <div id="dashQuotaOrderList" :class="{reordering:drag?.active}"
        @pointermove="move" @pointercancel="finish" @lostpointercapture="finish" @pointerup="finish">
        <div v-for="(key,i) in ordered" :key="key" class="home-limit-provider-row"
          :class="{dragging:drag?.active && i===drag.from}" :style="rowShift(i)">
          <span class="tool-preference-name">{{ displayNames[key]||key }}</span>
          <button class="preference-order-handle" :disabled="ordered.length<2" aria-keyshortcuts="ArrowUp ArrowDown Home End"
            :aria-label="word('settings.reorderProvider',{name:displayNames[key]||key})"
            @pointerdown="begin($event,i)" @keydown="keyMove(i,$event)"></button>
        </div>
      </div>
    </div>
    <p id="dashSettingsError" role="status" :class="{hidden:!saveError}">{{ word('settings.saveFailed') }}</p>
  </section>
</template>
