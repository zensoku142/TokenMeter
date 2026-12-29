<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import { useView } from './view'
import type { Calendar, Metric } from './calendar'
import DateTip from './DateTip.vue'

const props=defineProps<{data:Calendar;metric:Metric}>()
const {compact,money,word,drawer,reduced,shown,tab}=useView()
const host=ref<HTMLElement>()
const gradient=ref<SVGRadialGradientElement>()
const width=ref(0)
const measured=computed(()=>{
  const weeks=props.data.weeks
  const pitch=width.value?Math.max(11,Math.min(23,(width.value-4)/weeks)):15
  const size=round(pitch-3)
  const w=round(weeks*pitch-3),body=7*pitch-3
  const days=props.data.days.map(cell=>({...cell,x:round(cell.column*pitch),y:round(cell.row*pitch)}))
  return {days,w,h:round(body+16),size,pitch,labelY:round(body+12),body:round(body),lastX:days.at(-1)?.x||1}
})
function round(n:number){return Math.round(n*100)/100}
const avg=computed(()=>props.metric==='tokens'?compact(props.data.average):money(props.data.average,true))
const dates=computed(()=>props.data.days.filter(x=>x.data).map(d=>d.date))
const focus=ref('')
const tabStop=computed(()=>dates.value.includes(focus.value)?focus.value:dates.value.at(-1))
const hover=ref('')
const tip=computed(()=>props.data.days.find(d=>d.date===hover.value))
const pos=shallowRef<DOMRect>()
const enter=ref(false)
let timer:number|undefined
let frame=0
let light:{x:number;y:number}|undefined
let target={x:0,y:0}
function glow(x:number,y:number){
  gradient.value?.setAttribute('cx',String(Math.round(x*10)/10))
  gradient.value?.setAttribute('cy',String(Math.round(y*10)/10))
}
function follow(){
  frame=0
  if(!light)return
  const dx=target.x-light.x,dy=target.y-light.y
  if(Math.max(Math.abs(dx),Math.abs(dy))<.12)light={...target}
  else{
    light.x+=dx*.32
    light.y+=dy*.32
    frame=requestAnimationFrame(follow)
  }
  glow(light.x,light.y)
}
function leave(){
  cancelAnimationFrame(frame)
  frame=0
  hover.value=''
  pos.value=undefined
  light=undefined
  glow(-200,-200)
}
function move(e:PointerEvent){
  const canvas=e.currentTarget as SVGSVGElement
  const rect=canvas.getBoundingClientRect()
  target={x:(e.clientX-rect.left)*measured.value.w/rect.width,y:(e.clientY-rect.top)*measured.value.h/rect.height}
  if(!light)light={...target}
  if(!frame)follow()
  const cell=(e.target as Element).closest<SVGRectElement>('.heat[data-d]')
  hover.value=cell?.dataset.d||''
  pos.value=cell?.getBoundingClientRect()
}
function inspect(date:string){
  if(!dates.value.includes(date))return
  leave()
  drawer.value={kind:'day',id:date}
}
function focusOn(date:string,preventScroll=false){
  focus.value=date
  host.value?.querySelector<SVGRectElement>('[data-d="'+date+'"]')?.focus({preventScroll})
}
function navigate(e:KeyboardEvent){
  const date=(e.target as SVGRectElement).dataset.d
  if(!date||e.altKey||e.metaKey||e.ctrlKey||e.shiftKey)return
  if(e.key==='Enter'||e.key===' '){
    e.preventDefault()
    if(!e.repeat)inspect(date)
    return
  }
  const valid=dates.value
  const i=valid.indexOf(date)
  const indices:Record<string,number>={ArrowLeft:i-1,ArrowUp:i-1,ArrowRight:i+1,ArrowDown:i+1,Home:0,End:valid.length-1}
  if(!Object.hasOwn(indices,e.key))return
  e.preventDefault()
  const next=valid[indices[e.key]]
  if(next)focusOn(next)
}
watch(dates,async keys=>{
  const active=document.activeElement as SVGRectElement|null
  if(!active?.dataset?.d||!host.value?.contains(active)||keys.includes(active.dataset.d))return
  await nextTick()
  if(tabStop.value)focusOn(tabStop.value,true)
})
// 由日期格打开的抽屉关闭后返回原日期，避免其它抽屉关闭时再次触发节点悬浮提示。
watch(drawer,async (next,prior)=>{
  if(next || prior?.kind!=='day' || tab.value!=='activity')return
  await nextTick()
  if(dates.value.includes(prior.id))focusOn(prior.id,true)
})
watch([reduced,shown,tab,drawer],()=>{
  leave()
  if(reduced.value||!shown.value||tab.value!=='activity')enter.value=false
})
const resize=new ResizeObserver(()=>{if(host.value?.clientWidth)width.value=host.value.clientWidth;leave()})
onMounted(()=>{
  width.value=host.value!.clientWidth
  resize.observe(host.value!)
  if(!reduced.value){
    enter.value=true
    timer=window.setTimeout(()=>{enter.value=false},735)
  }
})
onBeforeUnmount(()=>{
  leave()
  clearTimeout(timer)
  resize.disconnect()
})
</script>

<template>
  <div id="dashHeatmap" ref="host" class="dash-heatmap-wrap" @scroll="leave">
    <svg class="dash-heatmap" :class="{enter}" :width="measured.w" :height="measured.h" :viewBox="'0 0 '+measured.w+' '+measured.h"
      @pointermove="move" @pointerleave="leave" @keydown="navigate">
      <defs>
        <filter id="dashActivityHeatGlow" x="-80%" y="-80%" width="260%" height="260%" color-interpolation-filters="sRGB">
          <feDropShadow v-for="i in [1,2]" :key="i" dx="0" dy="0" :stdDeviation="2.1*i" flood-color="rgb(var(--chart-heat-2-rgb))" :flood-opacity="i===1?.95:.42"/>
        </filter>
        <radialGradient ref="gradient" id="dashActivitySpotlightGradient" gradientUnits="userSpaceOnUse" cx="-200" cy="-200" r="82">
          <stop offset="0" stop-color="white"/><stop offset=".35" stop-color="white" stop-opacity=".62"/><stop offset=".75" stop-color="white" stop-opacity="0"/>
        </radialGradient>
        <mask id="calendar-highlight"><rect :width="measured.w" :height="measured.body" fill="url(#dashActivitySpotlightGradient)"/></mask>
      </defs>
      <g class="heat-base-layer">
        <rect v-for="c of measured.days" :key="c.date" class="heat" :class="'lvl-'+c.level"
          :x="c.x" :y="c.y" :width="measured.size" :height="measured.size" rx="2.5"
          :data-d="c.date" :data-t="round(c.data?.tokens??0)" :data-cost="round(c.data?.cost??0)"
          :data-active="hover===c.date||undefined" :style="{animationDelay:(440*c.x/measured.lastX)+'ms'}"
          :role="c.data?'button':undefined" :tabindex="c.data?c.date===tabStop?0:-1:undefined" :aria-label="c.aria"
          @click="inspect(c.date)"/>
      </g>
      <g class="heat-bright-layer" mask="url(#calendar-highlight)" aria-hidden="true">
        <rect v-for="c of measured.days" :key="c.date" class="heat heat-bright" :class="'lvl-'+c.level"
          :x="c.x" :y="c.y" :width="measured.size" :height="measured.size" rx="2.5"/>
      </g>
      <text v-for="m of data.months" :key="m.column" class="heat-month" :x="round(m.column*measured.pitch)" :y="measured.labelY" text-anchor="start">{{ m.text }}</text>
    </svg>
  </div>
  <div id="dashHeatFooter" class="dash-heat-footer">
    <div id="dashHeatSummary" class="dash-heat-summary">
      <template v-if="data.active">{{ word('heatmap.activeSummary',{days:data.active}) }} · {{ word('heatmap.dailyAvg',{value:avg}) }}</template>
    </div>
    <div id="dashHeatLegend" class="dash-heat-legend">
      <span class="dash-heat-legend-label">{{ word('home.less') }}</span>
      <span v-for="level of [0,1,2,3,4]" :key="level" class="dash-heat-legend-swatch" :class="'lvl-'+level"></span>
      <span class="dash-heat-legend-label">{{ word('home.more') }}</span>
    </div>
  </div>
  <DateTip v-if="pos&&tip" :square="tip" :anchor="pos"/>
</template>
