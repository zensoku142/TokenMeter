<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import { beginCount, beginRoll, capture, currentCountValue, duration } from '../presentation/numbers'
import { brands, clientColor } from '../presentation/brandColors'
import { useView } from './view'
import { cachePercent } from './sessions'
import { visibleColor } from './topology'
import ChartTip from './ChartTip.vue'

const {feedback,prefs,word,days,current,period,compact,money,minutes,shown,reduced,lang,tab,drawer}=useView()
const number=ref<HTMLElement>()
const value=computed(()=>current.value?.totalTokens)
const formatted=(n:number)=>Math.round(n).toLocaleString('en-US')
const approximation=computed(()=>value.value!=null&&value.value>=1000?'≈ '+compact(value.value):'')
const cost=computed(()=>{
  const p=current.value
  return p && (p.costUsd || !p.unpricedTokens) ? money(p.costUsd) : '—'
})
function sum(key:'messages'|'activeTimeMs') {
  let result:number|null=null
  for(const row of days.value) if(row[key]!=null) result=(result||0)+row[key]
  return result
}
const messages=computed(()=>sum('messages'))
const active=computed(()=>sum('activeTimeMs'))
const pieces=computed(()=>{
  const p=current.value
  if(!p || !p.totalTokens)return []
  const other=p.unclassifiedTokens
  const input=p.totalTokens-p.outputTokens-p.cacheReadTokens-p.cacheWriteTokens-other
  return [
    {kind:'cacheMiss',title:word('anatomy.input'),count:input,color:'#73bdf5'},
    {kind:'cacheRead',title:word('anatomy.cacheRead'),count:p.cacheReadTokens,color:'var(--success)'},
    {kind:'cacheWrite',title:word('anatomy.cacheWrite'),count:p.cacheWriteTokens,color:'#b394f4'},
    {kind:'output',title:word('tooltip.output'),count:p.outputTokens,color:'#f4a073'},
    {kind:'unclassified',title:word('tooltip.unclassified'),count:other,color:'var(--muted)'},
  ].filter(x=>x.count>0)
})
const segments=computed(()=>{
  const p=current.value
  if(!p||!p.totalTokens)return []
  if(prefs.value?.dashboardRibbonMode==='tokens')return pieces.value
  const custom=prefs.value?.vendorColors as Record<string,string>|undefined
  return Object.entries(p.clients).filter(([,n])=>n>0).sort((a,b)=>b[1]-a[1]).slice(0,8).map(([k,n])=>({
    kind:k,count:n,title:brands[k]?.name||k,color:visibleColor(clientColor(k,custom)),
  }))
})
const hint=shallowRef<{box:DOMRect;key?:string}>()
const exact=(n:number)=>n.toLocaleString(lang.value)
const ribbonText=(n:number)=>prefs.value?.dashboardRibbonMode==='tokens'?exact(n):compact(n)
const ribbonWeight=(n:number)=>prefs.value?.dashboardRibbonMode==='tokens'?n:Math.max(1,Math.round(n/(value.value||1)*1000))
const ribbonItem=computed(()=>segments.value.find(s=>s.kind===hint.value?.key))
function preview(e:Event,key?:string){
  if(segments.value.length)hint.value={box:(e.currentTarget as HTMLElement).getBoundingClientRect(),key}
}
function hide(){hint.value=undefined}
function escape(e:KeyboardEvent){if(e.key==='Escape')hide()}
watch([period,shown,tab,drawer],hide)
onMounted(()=>{
  window.addEventListener('keydown',escape)
  window.addEventListener('scroll',hide,true)
  window.addEventListener('resize',hide)
  window.addEventListener('blur',hide)
})
onBeforeUnmount(()=>{
  window.removeEventListener('keydown',escape)
  window.removeEventListener('scroll',hide,true)
  window.removeEventListener('resize',hide)
  window.removeEventListener('blur',hide)
})
const hit=computed(()=>{
  const p=current.value
  if(!p || !p.totalTokens)return ''
  const base=p.totalTokens-p.outputTokens-p.unclassifiedTokens
  return cachePercent(p.cacheReadTokens,base)
})
let running:(()=>void)|undefined
let timeout:number|undefined
let revealed=false
function stop(){
  clearTimeout(timeout)
  running?.()
  running=undefined
}
function fit(){
  const node=number.value
  if(!node || !node.parentElement?.offsetWidth)return
  node.style.removeProperty('font-size')
  const limit=node.parentElement.clientWidth
  if(node.scrollWidth>limit)node.style.fontSize=Math.floor(parseFloat(getComputedStyle(node).fontSize)*limit/node.scrollWidth)+'px'
}
const resize=new ResizeObserver(fit)
watch(number,el=>{if(el?.parentElement)resize.observe(el.parentElement)})
watch([value,shown,reduced,period],([target,visible,still,key],[before,wasVisible,,lastKey])=>{
  const node=number.value
  if(!node || target==null)return
  const prior=currentCountValue(node)??before??0
  const snapshot=capture(node)
  stop()
  node.textContent=formatted(target)
  fit()
  if(!visible)return
  const first=!revealed
  revealed=true
  // 后台首帧显示真值，第一次真正亮窗时补入场。普通恢复只播放差量。
  if(still || !first && (prior===target || !wasVisible && before===target))return
  const from=first?0:prior
  if(from===target)return
  const count=prefs.value?.tokenNumberAnimation==='count'
  running=count?beginCount(node,from,target,formatted,{milliseconds:1000})
    :beginRoll(node,formatted(from),formatted(target),from<target,fit,snapshot,{period:lastKey!==key})
  timeout=window.setTimeout(stop,count?1000:duration)
},{flush:'post'})
onBeforeUnmount(()=>{stop();resize.disconnect()})
</script>
<template>
  <div class="dash-glass-card dash-hero-main">
    <div class="dash-hero-eyebrow">
      <span class="dash-hero-scope">TOTAL TOKENS</span>
      <span id="meterProgress" role="status" :hidden="!feedback.label">{{ feedback.label }}</span>
    </div>
    <div class="dash-hero-reading">
      <div class="total-number-row dash-hero-figure-row">
        <span id="dashHeroTokens" ref="number" class="total-number dash-hero-tokens">—</span>
        <span id="dashHeroApprox" v-show="approximation" class="total-compact">{{ approximation }}</span>
      </div>
      <div class="dash-hero-sub-row"><div id="dashHeroCost" class="cost dash-hero-cost">{{ cost }}</div></div>
      <dl class="dash-hero-activity" :title="feedback.activity">
        <div>
          <dt class="dash-hero-metric-label dash-hero-metric-messages">{{ word('stat.messages') }}</dt>
          <dd id="dashHeroMessages" class="dash-hero-meta-v">{{ messages==null?'—':formatted(messages) }}</dd>
        </div>
        <div>
          <dt class="dash-hero-metric-label dash-hero-metric-time">{{ word('trends.activeTime') }}</dt>
          <dd id="dashHeroActiveTime" class="dash-hero-meta-v">{{ minutes(active) }}</dd>
        </div>
      </dl>
    </div>
    <div class="dash-hero-tracks">
      <div id="dashHeroRibbon" class="dash-ribbon" @pointerleave="hide">
        <span v-for="piece of segments" :key="piece.kind" class="dash-ribbon-seg" :style="{flexGrow:ribbonWeight(piece.count),backgroundColor:piece.color}"
          @pointermove="preview($event,piece.kind)"></span>
      </div>
      <div class="dash-hero-legend">
        <div id="dashHeroAnatomy" class="dash-anatomy" :tabindex="pieces.length?0:-1" :aria-label="word('anatomy.title')"
          :aria-description="pieces.map(p=>p.title+': '+exact(p.count)).join(' · ')" @pointerenter="preview($event)"
          @focus="preview($event)" @pointerleave="hide" @blur="hide">
          <span v-for="piece of pieces" :key="piece.kind" class="dash-anatomy-item">
            <span class="dash-anatomy-dot dash-token-swatch" :class="'kind-'+piece.kind" :style="{backgroundColor:piece.color}"></span>
            <span class="dash-anatomy-label">{{ piece.title }}</span><strong>{{ compact(piece.count) }}</strong>
          </span>
        </div>
        <div v-show="hit" id="dashHeroCacheItem" class="dash-hero-meta-item">
          <span class="dash-hero-metric-label dash-hero-metric-cache">{{ word('hero.cacheHit') }}</span>
          <strong id="dashHeroCache" class="dash-hero-meta-v">{{ hit }}</strong>
        </div>
      </div>
    </div>
    <ChartTip v-if="hint&&(ribbonItem||!hint.key)" :anchor="hint.box">
      <div v-if="ribbonItem" class="tt-row">
        <i class="tt-dot" :style="{background:ribbonItem.color}"></i>
        <span class="tt-name">{{ ribbonItem.title }}</span><span class="tt-val">{{ ribbonText(ribbonItem.count) }}</span>
      </div>
      <template v-else>
        <div class="tt-row" v-for="item in pieces" :key="item.kind">
          <span class="tt-name">{{ item.title }}</span><span class="tt-val">{{ exact(item.count) }}</span>
        </div>
      </template>
    </ChartTip>
  </div>
</template>
