<script setup lang="ts">
import { computed, onActivated, onBeforeUnmount, onDeactivated, ref, shallowRef, watch } from 'vue'
import { useView } from './view'
import { type Calendar, type Metric, type Square, type Tool } from './calendar'
import { approach, clamp, fit, frame, initialCamera, orbit, type Viewpoint } from './perspective'
import { drawSky, grow, heights, type Landscape } from './skyline'
import Segment from './Segment.vue'
import DateTip from './DateTip.vue'

const props=defineProps<{data:Calendar;metric:Metric}>()
const {word,tab,drawer,shown,reduced}=useView()
const canvas=ref<HTMLCanvasElement>()
const tools=ref(false)
const interacted=ref(false)
const active=ref(false)
const hidden=ref(document.hidden)
const selected=shallowRef<{cell:Square;pos:{x:number;y:number;height:number}}>()
const available=computed(()=>active.value&&shown.value&&tab.value==='activity'&&!hidden.value)
const legend=computed(()=>{
  const counts=new Map<string,Tool&{days:number}>()
  if(tools.value)for(const {tool} of props.data.days)if(tool){
    const item=counts.get(tool.key)
    if(item)item.days++
    else counts.set(tool.key,{...tool,days:1})
  }
  return [...counts.values()].sort((a,b)=>b.days-a.days||a.label.localeCompare(b.label)).slice(0,5)
})
const camera={...initialCamera}
const area={width:0,height:0}
let target:Viewpoint|undefined
let turn=0,tilt=0,last=0,raf=0
let fitBox:ReturnType<typeof fit>
let scene:Landscape|undefined
let pick:ReturnType<typeof drawSky>|undefined
let gesture:{pan:boolean;startX:number;startY:number;x:number;y:number;stamp:number;id:number;moved:boolean}|undefined
const cursor=ref('grab')

function paint(){
  if(scene&&canvas.value&&available.value&&area.width){
    pick=drawSky(canvas.value,scene,camera,fitBox,selected.value?.cell.date||'')
  }
}
function request(){
  if(!raf&&available.value)raf=requestAnimationFrame(tick)
}
function tick(time:number){
  raf=0
  if(!scene||!available.value)return
  const ms=last?clamp(time-last,4,48):16
  const dt=ms/16.667
  last=time
  let moving=grow(scene,ms,reduced.value)
  if(target){
    if(!reduced.value&&approach(camera,target,dt))moving=true
    else {Object.assign(camera,target);target=undefined}
  }else if(!gesture&&!reduced.value){
    if(Math.max(Math.abs(turn),Math.abs(tilt))>.0005){
      orbit(camera,turn*dt,tilt*dt)
      turn*=.84**dt
      tilt*=.84**dt
      moving=true
    }
  }
  paint()
  if(moving)request()
  else last=0
}
function size(){
  const el=canvas.value
  if(!el?.clientWidth||!el.clientHeight)return
  area.width=el.clientWidth
  area.height=el.clientHeight
  fitBox=fit(area,props.data.weeks)
}
function update(enter=false){
  if(!available.value)return
  size()
  selected.value=undefined
  scene=heights(props.data,props.metric,tools.value,enter&&!reduced.value,scene?.columns)
  if(reduced.value){
    turn=tilt=0
    grow(scene,0,true)
    paint()
  }else request()
}
const observer=new ResizeObserver(()=>{
  if(available.value){size();paint()}
})
function stop(){
  cancelAnimationFrame(raf)
  raf=last=turn=tilt=0
  gesture=target=pick=undefined
  selected.value=undefined
  cursor.value='grab'
}
function visibility(){hidden.value=document.hidden}
watch([()=>props.data,tools,reduced],()=>update(),{flush:'post'})
watch(available,value=>{
  if(value)update(true)
  else stop()
},{flush:'post'})
watch(drawer,()=>clearHover())
onActivated(()=>{
  visibility()
  active.value=true
  observer.observe(canvas.value!)
  document.addEventListener('visibilitychange',visibility)
})
function pause(){
  active.value=false
  observer.disconnect()
  document.removeEventListener('visibilitychange',visibility)
  stop()
}
onDeactivated(pause)
onBeforeUnmount(pause)

function clearHover(){
  if(!selected.value)return
  selected.value=undefined
  paint()
}
function hover(e:PointerEvent){
  if(gesture||!canvas.value||drawer.value)return
  const box=canvas.value.getBoundingClientRect()
  const hit=pick?.(e.clientX-box.left,e.clientY-box.top)
  if(!hit)return clearHover()
  const changed=selected.value?.cell!==hit.square
  selected.value={cell:hit.square,pos:{x:box.left+hit.tip.x,y:box.top+hit.tip.y-2,height:10}}
  if(changed)paint()
  return hit.square
}
function down(e:PointerEvent){
  if(gesture||![0,1,2].includes(e.button))return
  const pan=e.button!==0||e.shiftKey
  if(pan)e.preventDefault()
  gesture={id:e.pointerId,pan,x:e.clientX,y:e.clientY,startX:e.clientX,startY:e.clientY,stamp:e.timeStamp,moved:false}
  canvas.value!.setPointerCapture(e.pointerId)
  target=undefined
  cursor.value=pan?'move':'grabbing'
  turn=tilt=0
  clearHover()
}
function move(e:PointerEvent){
  if(!gesture){hover(e);return}
  if(e.pointerId!==gesture.id)return
  const dx=e.clientX-gesture.x,dy=e.clientY-gesture.y
  gesture.x=e.clientX
  gesture.y=e.clientY
  gesture.stamp=e.timeStamp
  if(Math.hypot(e.clientX-gesture.startX,e.clientY-gesture.startY)>=4){
    gesture.moved=true
    interacted.value=true
  }
  if(gesture.pan)frame(camera,area,dx,dy)
  else{
    orbit(camera,-dx*.0055,dy*.0048)
    if(!reduced.value){turn=-dx*.0055*.42;tilt=dy*.0048*.38}
  }
  request()
}
function up(e:PointerEvent){
  if(!gesture||e.pointerId!==gesture.id)return
  const end=gesture
  gesture=undefined
  cursor.value='grab'
  const el=canvas.value!
  if(el.hasPointerCapture(e.pointerId))el.releasePointerCapture(e.pointerId)
  if(e.timeStamp-end.stamp>55)turn=tilt=0
  if(!end.pan&&!end.moved&&e.type==='pointerup'){
    const square=hover(e)
    if(square?.data)drawer.value={kind:'day',id:square.date}
  }else request()
}
function adjust(next:Viewpoint,smooth=false){
  interacted.value=true
  selected.value=undefined
  turn=tilt=0
  target=smooth&&!reduced.value?next:undefined
  if(!target)Object.assign(camera,next)
  request()
}
function reset(){adjust({...initialCamera},true)}
function wheel(e:WheelEvent){
  const view={...target||camera}
  if(e.ctrlKey||e.metaKey){
    const gain=e.ctrlKey&&!e.metaKey?.01:.0038
    frame(view,area,0,0,clamp(-e.deltaY*gain,-.18,.18))
  }else{
    const delta=e.deltaMode===1?16:e.deltaMode===2?120:1
    const zoomed=view.zoom>1.02
    const shift=e.shiftKey&&!e.deltaX
    // 默认倍率下纵向滚轮留给仪表盘。水平滚动或 Shift 明确表示要移动视角。
    if(!zoomed&&!e.shiftKey&&Math.abs(e.deltaX)<=Math.abs(e.deltaY))return
    frame(view,area,-delta*(shift?e.deltaY:e.deltaX),zoomed&&!shift?-delta*e.deltaY:0)
  }
  e.preventDefault()
  adjust(view)
}
function key(e:KeyboardEvent){
  if(gesture||e.ctrlKey||e.metaKey||e.altKey)return
  const dx=e.key==='ArrowLeft'?-18:e.key==='ArrowRight'?18:0
  const dy=e.key==='ArrowUp'?-18:e.key==='ArrowDown'?18:0
  if(!dx&&!dy&&!['=','+','-','0'].includes(e.key))return
  e.preventDefault()
  if(e.key==='0')return reset()
  const view={...target||camera}
  if(!dx&&!dy){
    frame(view,area,0,0,e.key==='-'?-.15:.15)
    adjust(view,true)
  }else{
    if(e.shiftKey)frame(view,area,dx,dy)
    else orbit(view,-dx*.0055,dy*.0048)
    adjust(view)
  }
}
</script>

<template>
  <div id="dashSkylineStage" class="dash-skyline-stage">
    <span id="dashSkylineKeyboardHint" hidden>{{ word('skyline.keyboard') }}</span>
    <div id="dashSkylineCanvasHost" class="dash-skyline-canvas-host" :style="{cursor}">
      <canvas ref="canvas" class="dash-skyline-canvas" tabindex="0" aria-labelledby="dashStageTitle" aria-describedby="dashSkylineKeyboardHint"
        @pointerdown="down" @pointermove="move" @pointerup="up" @pointercancel="up"
        @pointerleave="!gesture&&clearHover()" @dblclick="reset" @keydown="key" @wheel="wheel"
        @contextmenu.prevent @auxclick.middle.prevent @mousedown.middle.prevent></canvas>
    </div>
    <div id="dashSkylineToolLegend" v-show="legend.length" class="dash-skyline-tool-legend">
      <span v-for="item of legend" :key="item.key" class="dash-skyline-tool-item"><i :style="{background:item.color}"/>{{ item.label }}</span>
    </div>
    <div id="dashSkylineHint" class="dash-skyline-hint" :class="{'is-dismissed':interacted}">{{ word('skyline.hint') }}</div>
    <div id="dashSkylineHud" class="dash-skyline-hud">
      <Segment class="seg seg--sm seg--xs" data-control="skylineColor">
        <button v-for="id of ['heat','tool']" :key="id" class="seg-btn" :class="{active:tools===(id==='tool')}" :data-color="id"
          :aria-pressed="tools===(id==='tool')" @click="tools=id==='tool'">{{ word(id==='heat'?'skyline.colorHeat':'skyline.colorTool') }}</button>
      </Segment>
      <button type="button" id="skylineReset" :aria-label="word('skyline.reset')" @click="reset">↺</button>
    </div>
    <DateTip v-if="selected" :square="selected.cell" :anchor="selected.pos"/>
  </div>
</template>
