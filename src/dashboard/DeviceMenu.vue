<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useView } from './view'

const { stats,devices,deviceId,device,period,word,compact }=useView()
const button=ref<HTMLElement>()
const panel=ref<HTMLElement>()
const open=ref(false)
const kind=(id?:string)=>['laptop','phone','tablet','server'].includes(id||'')?id:'desktop'
const entries=computed(()=>{
  const rows=devices.value.map(d=>{
    const data=d.periods[period.value]
    const top=Object.values(data.projects).sort((a,b)=>b.tokens-a.tokens)[0]
    const system=d.platform==='darwin'?'macOS':d.platform==='win32'?'Windows':d.platform
    return { id:d.deviceId,name:d.displayName,kind:kind(d.deviceKind),tokens:data.totalTokens,
      sub:[d.isLocal?word('fleet.local'):system,top?.label].filter(Boolean).join(' · ') }
  })
  const total=stats.value?.periods[period.value].totalTokens||0
  const online=devices.value.filter(d=>!d.stale).length
  return [{id:'all',name:word('fleet.all'),kind:'desktop',tokens:total,
    sub:word('settings.sync.panel.onlineCount',{online,total:rows.length})},...rows]
})
function position() {
  if (!button.value || !panel.value) return
  const bounds=button.value.getBoundingClientRect()
  panel.value.style.left=Math.max(8, Math.round(bounds.left))+'px'
  panel.value.style.top=Math.round(bounds.bottom+6)+'px'
}
function close(restore=true) {
  if (!open.value) return false
  open.value=false
  panel.value?.hidePopover()
  if (restore) button.value?.focus({preventScroll:true})
  return true
}
function focus(move:number) {
  const items=panel.value!.querySelectorAll<HTMLButtonElement>('button')
  const active=Array.from(items).findIndex(item=>item===document.activeElement)
  items[active<0?Math.max(0,entries.value.findIndex(x=>x.id===deviceId.value)):(active+items.length+move)%items.length]?.focus()
}
function toggle(keyboard=false) {
  if (close()) return
  open.value=true
  position()
  panel.value!.showPopover()
  if (keyboard) void nextTick(()=>focus(0))
}
function outside(e:Event) {
  if(open.value && !panel.value?.contains(e.target as Node) && !button.value?.contains(e.target as Node))close(false)
}
function select(id:string) {
  deviceId.value=id
  close()
}
watch(devices,rows=>{if(rows.length<2)close(false)})
onMounted(()=>{
  window.addEventListener('resize',position)
  document.addEventListener('pointerdown',outside)
})
onBeforeUnmount(()=>{
  window.removeEventListener('resize',position)
  document.removeEventListener('pointerdown',outside)
  close(false)
})
defineExpose({close})
</script>
<template>
  <div v-show="devices.length>1" id="dashDeviceScope" class="dash-device-scope" :class="{'is-open':open}">
    <button id="dashDeviceTrigger" ref="button" class="dash-device-trigger" aria-haspopup="menu" :aria-expanded="open"
      @click="toggle($event.detail===0)" @keydown.down.prevent="toggle(true)">
      <span :class="'device-kind-icon device-kind-'+kind(device?.deviceKind)" />
      <span class="dash-device-trigger-label">{{ device?.displayName || word('fleet.all') }}</span>
      <span class="dash-device-trigger-chevron"></span>
    </button>
  </div>
  <Teleport to="body">
    <div id="dashDeviceMenu" ref="panel" class="dash-device-menu" role="menu" popover="manual"
      @keydown.down.prevent="focus(1)" @keydown.up.prevent="focus(-1)" @keydown.tab="close(false)">
      <template v-for="(item,i) of entries" :key="item.id">
        <div v-if="i===1" class="dash-device-menu-sep"></div>
        <button class="dash-device-menu-item" :class="{'is-all':!i,'is-selected':deviceId===item.id}" role="menuitemradio"
          :aria-checked="deviceId===item.id" :data-device="item.id" @click="select(item.id)">
          <span v-if="i" :class="'device-kind-icon device-kind-'+item.kind" />
          <span class="dash-device-menu-meta"><span class="dash-device-menu-name">{{ item.name }}</span>
            <span class="dash-device-menu-sub">{{ item.sub }}</span>
          </span>
          <span class="dash-device-menu-val">{{ compact(item.tokens) }}</span>
          <span class="dash-device-menu-share">{{ entries[0].tokens?Math.round(100*item.tokens/entries[0].tokens):0 }}%</span>
        </button>
      </template>
    </div>
  </Teleport>
</template>
