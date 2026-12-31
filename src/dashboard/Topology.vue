<script setup lang="ts">
import { brandMark } from '../presentation/marks'
import { computed, nextTick, onActivated, onDeactivated, ref, shallowRef, watch } from 'vue'
import { useView } from './view'
import { useLines } from '../presentation/flow'
import { cycleMs, usePulses } from '../presentation/light'
import { brands } from '../presentation/brandColors'
import { trace, useTopology, projectPaint, type Station } from './topology'
import SessionMark from './SessionMark.vue'
import ContextMeter from './ContextMeter.vue'
import DeviceRate from './DeviceRate.vue'
import ChartTip from './ChartTip.vue'
import { contextValue } from './sessions'

const {prefs,tab,drawer,reduced,stats,deviceId,devices,period,groupHint,compact,money,clock}=useView()
const {graph,mode,paths,phases,color,word}=useTopology()
const root=ref<HTMLElement>()
const canvas=ref<HTMLCanvasElement>()
const {lines,viewBox,schedule}=useLines(root,paths,true)
const hovered=ref('')
const selected=computed(()=>graph.value.columns.flatMap(col=>col.rows).find(n=>n.key===hovered.value))
const focus=computed(()=>selected.value&&trace(paths.value,selected.value))
const marker=shallowRef<HTMLElement>()
const anchor=shallowRef<DOMRect>()
const motion=computed(()=>!reduced.value&&tab.value==='activity'&&prefs.value?.dashboardStageView==='flow'&&prefs.value?.dashboardFlowMode!=='off')
const night=computed(()=>prefs.value&&getComputedStyle(document.documentElement).colorScheme==='dark'||false)
usePulses(canvas,lines,motion,night,id=>!focus.value||focus.value.paths.has(id))

const sources=computed(()=>Object.entries(selected.value?.clients||{}).sort((a,b)=>b[1]-a[1]).slice(0,3))
const rails=computed(()=>lines.value.filter(l=>l.hop===1&&l.active))
const gradients=computed(()=>new Map(rails.value.map((r,i)=>[r.id,'dashTopoRail'+i])))
function accent(n:Station){
  return n.detail.kind==='machine'?'rgba(var(--overlay-rgb), .45)':n.colors?.[0]||color(n.icon||'')
}
function share(n:Station){
  // 设备条保留其在所有设备中的份额，单选对端不把它重新拉到 100%。
  return n.detail.kind==='machine'?n.value/(stats.value?.periods[period.value].totalTokens||1):Math.max(.04,n.value/graph.value.maximum)
}
function deviceBorder(n:Station){
  const list=new Set(paths.value.filter(e=>e.from===n.key&&e.active).flatMap(e=>e.palette||[e.color]))
  const tones=[...list].map(c=>'color-mix(in srgb,'+c+' 72%,var(--text))')
  return tones.length?'linear-gradient(transparent,'+tones.join(',')+',transparent)':''
}
function cost(n:Station){return n.missing&&!n.cost?'—':money(n.cost)}
const context=(n:Station)=>n.session&&contextValue(n.session.owner,prefs.value?.sessionContextMetric,clock.value)!=null
function tools(n:Station){return Object.keys(n.clients||{}).sort((a,b)=>n.clients![b]-n.clients![a])}
function paint(n:Station){
  if(n.detail.kind==='machine')return
  return n.clients?projectPaint(n.clients,prefs.value?.vendorColors as Record<string,string>|undefined):accent(n)
}
function style(n:Station){
  const base=accent(n)
  const paints=n.colors?.length&&n.colors.length>1?n.colors.map(c=>'color-mix(in srgb,'+c+' 54%,transparent)'):null
  return {'--node-color':base,'--delay':(phases.value.get(n.key)??0)*cycleMs+'ms',
    '--tints':paints?'linear-gradient(115deg,'+paints.join(',')+')':undefined}
}
function tipMeta(n:Station){
  if(n.detail.kind==='workspace'&&n.active)return [n.meta,word('fleet.activeAgents',{count:n.active})].filter(Boolean).join(' · ')
  return n.meta
}

let wait:number|undefined,warm=0
function clear(){
  if(anchor.value)warm=performance.now()+500
  clearTimeout(wait)
  hovered.value=''
  marker.value=undefined
  anchor.value=undefined
}
// WebKit 滚动后会在静止指针下补发进入和移动事件。坐标真正变化后才开启新一行的提示。
let pointerX=NaN,pointerY=NaN
function hover(node:Station,e:PointerEvent){
  if(e.clientX===pointerX&&e.clientY===pointerY)return
  pointerX=e.clientX
  pointerY=e.clientY
  if(marker.value!==e.currentTarget)show(node,e)
}
function leave(e:PointerEvent){
  if(e.clientX!==pointerX||e.clientY!==pointerY)pointerX=pointerY=NaN
  clear()
}
function show(node:Station,e:Event){
  clear()
  hovered.value=node.key
  const el=e.currentTarget as HTMLElement
  marker.value=el
  if(!prefs.value?.dashboardShowFlowTooltips)return
  const reveal=()=>{if(marker.value===el&&el.isConnected)anchor.value=el.getBoundingClientRect()}
  if(performance.now()<warm||e.type==='focus'&&el.matches(':focus-visible'))reveal()
  else wait=window.setTimeout(reveal,350)
}
function open(node:Station){
  clear()
  if(node.detail.kind==='machine'&&devices.value.length>1){
    deviceId.value=deviceId.value===node.key?'all':node.key
  }else drawer.value=node.detail
}
watch([tab,drawer,()=>prefs.value?.dashboardShowFlowTooltips],clear)
watch(selected,n=>{
  if(!n)clear()
  else if(anchor.value&&marker.value)anchor.value=marker.value.getBoundingClientRect()
},{flush:'post'})

let follow=0
const moves=new Map<HTMLElement,Animation>()
function stopMotion(){
  cancelAnimationFrame(follow)
  for(const effect of moves.values())effect.cancel()
  moves.clear()
}
function alignPulses(){
  const panel=root.value
  if(!panel||!motion.value)return
  // 让重开和中途插入的节点与 Canvas 共用文档时间，避免两跳连接处出现停顿。
  for(const effect of panel.getAnimations({subtree:true}))if(effect instanceof CSSAnimation&&effect.animationName.startsWith('topo')&&effect.startTime!==0)effect.startTime=0
}
watch([motion,mode,tab],()=>{
  if(!motion.value)stopMotion()
  schedule()
  alignPulses()
},{flush:'post'})
watch(graph,async(_,before,discard)=>{
  if(!root.value||!motion.value)return
  const old=new Map<HTMLElement,number>()
  const nodes=()=>root.value!.querySelectorAll<HTMLElement>('[data-topo-id]')
  for(const el of nodes())old.set(el,el.getBoundingClientRect().top)
  stopMotion()
  let valid=true
  discard(()=>{valid=false})
  await nextTick()
  if(!valid||!root.value||!motion.value)return
  alignPulses()
  if(!before.columns.some(col=>col.rows.length))return
  for(const el of nodes()){
    const from=old.get(el)
    const dy=from==null?0:from-el.getBoundingClientRect().top
    if(from!=null&&!dy)continue
    const effect=el.animate(from==null?[{opacity:0},{opacity:1}]:[{transform:'translateY('+dy+'px)'},{transform:'none'}],
      {duration:from==null?180:320,easing:'cubic-bezier(.22,1,.36,1)'})
    moves.set(el,effect)
    effect.onfinish=()=>moves.delete(el)
  }
  const track=()=>{
    schedule()
    if(moves.size)follow=requestAnimationFrame(track)
  }
  if(moves.size)track()
})
function escape(e:KeyboardEvent){if(e.key==='Escape')clear()}
onActivated(()=>{
  window.addEventListener('keydown',escape)
  window.addEventListener('scroll',clear,true)
  window.addEventListener('resize',clear)
  schedule()
  alignPulses()
})
onDeactivated(()=>{
  clear()
  stopMotion()
  window.removeEventListener('keydown',escape)
  window.removeEventListener('scroll',clear,true)
  window.removeEventListener('resize',clear)
})
</script>

<template>
  <div id="dashTopology" class="dash-topo-wrap">
    <div class="dash-topo-canvas" ref="root" :data-flow-mode="mode" :data-focus="focus?true:undefined"
      :class="{'is-still':!motion}" :style="{'--cycle':cycleMs+'ms'}">
      <svg class="dash-topo-links" :viewBox="viewBox" aria-hidden="true">
        <defs>
          <linearGradient v-for="r of rails" :id="gradients.get(r.id)" :key="r.id" gradientUnits="userSpaceOnUse"
            :x1="r.start.x.toFixed(1)" :x2="r.end.x.toFixed(1)" :y1="r.start.y.toFixed(1)" :y2="r.end.y.toFixed(1)">
            <stop offset="0" stop-color="rgb(var(--overlay-rgb))" stop-opacity=".6"/>
            <stop v-for="(c,i) in r.palette&&r.palette.length>1?r.palette.slice().reverse():[r.color,r.color]" :key="i"
              :offset=".28+i*.72/Math.max(1,(r.palette?.length||1)-1)" :stop-color="c"/>
          </linearGradient>
        </defs>
        <g v-for="r of lines" :key="r.id" class="topo-edge" :class="{'is-active':r.active,'is-offscreen':r.vis<=.01}"
          :data-related="focus?.paths.has(r.id)||undefined" :data-edge-id="r.id" :data-hop="r.hop" :data-tokens="r.tokens"
          :style="{'--visibility':r.vis>=.99?1:r.vis.toFixed(3)}">
          <path class="topo-edge-base" :d="r.d" :stroke="gradients.has(r.id)?'url(#'+gradients.get(r.id)+')':r.color"
            :stroke-width="r.weight.toFixed(2)"/>
        </g>
      </svg>
      <canvas class="dash-topo-beams" ref="canvas" aria-hidden="true"></canvas>
      <div v-for="col in graph.columns" :key="col.kind" class="dash-topo-col">
        <div class="dash-topo-col-head"><span>{{ word('topology.'+col.label) }}</span><span>{{ col.count }}</span></div>
        <div class="dash-topo-col-scroll" :data-topo-col="col.list">
          <div v-if="!col.rows.length&&graph.empty&&col.kind!=='device'" class="topo-node is-ghost" aria-hidden="true">
            <div class="topo-node-main">
              <span class="topo-node-ident"><i class="ghost-fill"/><i class="ghost-bar"/></span><i class="ghost-bar"/>
            </div>
            <div class="topo-node-sub"><i class="ghost-bar"/></div><span v-if="col.kind==='hub'" class="topo-node-bar"/>
          </div>
          <button v-for="n of col.rows" :key="n.key" class="topo-node" :style="style(n)"
            :class="['topo-node--'+col.kind,{'is-active':!!n.active,'is-selected':n.selected,'is-stale':n.stale,
              'is-split':phases.get(n.key)===null,'multi':n.colors&&n.colors.length>1}]"
            :data-topo-kind="col.kind" :data-topo-id="n.key" :data-key="col.kind+':'+n.key"
            :data-flow-phase="phases.get(n.key)??0" :data-related="focus?.ids.has(n.key)||undefined"
            @click="open(n)" @pointermove="hover(n,$event)" @pointerleave="leave" @focus="show(n,$event)" @blur="clear">
            <i v-if="col.kind==='hub'||n.connected" class="topo-port inlet" :data-port="(col.kind==='hub'?'hub-in:':'end:')+n.key"></i>
            <span class="topo-node-main">
              <span class="topo-node-ident">
                <SessionMark v-if="n.session" :row="n.session"/>
                <span v-else-if="col.kind==='device'" class="device-kind-icon" :class="'device-kind-'+n.icon"/>
                <span v-else-if="n.detail.kind==='workspace'" class="topo-folder"/>
                <span v-else class="row-icon" v-bind="brandMark(n.icon,n.detail.kind==='model'?'model':'tool')" :class="{'dash-session-brand':col.kind==='endpoint','model-icon':n.detail.kind==='model'}"/>
                <span class="topo-node-title">{{ n.name }}</span>
              </span>
              <span class="topo-node-val">{{ compact(n.value) }}</span>
            </span>
            <span class="topo-node-sub">
              <span v-if="n.detail.kind==='workspace'" class="topo-tools">
                <span v-for="id of tools(n).slice(0,3)" :key="id" class="row-icon" v-bind="brandMark(id)"/>
                <span v-if="tools(n).length>3">+{{ tools(n).length-3 }}</span>
              </span>
              <DeviceRate v-else-if="n.local" :project="n.meta"/>
              <span v-else class="topo-session-meta">
                <span class="topo-node-sub-text">{{ n.note }}</span><template v-if="n.session?.owner.reasoningEffort"> · <span class="dash-session-effort">{{ n.session.owner.reasoningEffort }}</span></template><span v-if="n.session&&!n.session.review&&groupHint(n.session)"> · {{ groupHint(n.session) }}</span>
              </span>
              <span v-if="col.kind==='device'">{{ n.active?word('fleet.activeAgents',{count:n.active}):'' }}</span>
              <span v-else-if="n.session?.review" class="topo-node-runs">{{ groupHint(n.session) }}</span>
              <ContextMeter v-else-if="n.session&&context(n)" :row="n.session.owner"/>
              <span v-else>{{ cost(n) }}</span>
            </span>
            <span v-if="col.kind!=='endpoint'" class="topo-node-bar">
              <i :style="{transform:'scaleX('+share(n).toFixed(3)+')',background:paint(n)}"/>
            </span>
            <template v-if="n.active">
              <span class="topo-rim" aria-hidden="true"></span>
              <span class="topo-shine" aria-hidden="true"></span>
              <span v-if="col.kind==='device'" class="topo-device-edge" :style="{background:deviceBorder(n)}"></span>
            </template>
            <i v-if="col.kind!=='endpoint'" class="topo-port outlet" :data-port="(col.kind==='hub'?'hub-out:':'dev:')+n.key"></i>
          </button>
        </div>
      </div>
    </div>
    <ChartTip v-if="anchor&&selected" :anchor="anchor">
      <div class="tt-flow">
        <div class="tt-head">{{ selected.name }}</div>
        <div v-if="tipMeta(selected)" class="tt-flow-meta">{{ tipMeta(selected) }}</div>
        <div class="tt-flow-amounts">
          <strong>{{ compact(selected.value) }} <small>{{ word('heatmap.tokens') }}</small></strong>
          <span>{{ cost(selected) }}</span>
        </div>
        <div v-if="selected.session||sources.length" class="tt-flow-detail">
          <template v-if="selected.session">
            <div class="tt-flow-session">
              <span>{{ [selected.note,selected.session.owner.reasoningEffort].filter(Boolean).join(' · ') }}</span>
              <span v-if="groupHint(selected.session)">{{ groupHint(selected.session) }}</span>
            </div>
            <ContextMeter v-if="!selected.session.review" :row="selected.session.owner" detail/>
          </template>
          <div v-for="[id,value] of sources" :key="id" class="tt-flow-source">
            <i :style="{backgroundColor:color(id)}"></i><span>{{ brands[id]?.name||id }}</span>
            <span>{{ compact(value) }}</span><span>{{ (100*value/(selected.value||1)).toFixed(1) }}%</span>
          </div>
        </div>
      </div>
    </ChartTip>
  </div>
</template>
