<script setup lang="ts">
import { computed, onActivated, onBeforeUnmount, onDeactivated, onMounted, ref, shallowRef, watch } from 'vue'
import { intervalLabel } from '../activity'
import { offsetDay } from '../overview'
import { useView } from './view'
import { shortDate } from './calendar'
import { candles, shortKey, type Candle, type Point } from './series'
import type { TrendView } from './trendState'
import ChartTip from './ChartTip.vue'

const props=defineProps<{state:TrendView}>()
const {mode,range,speed,day,axis,single,metric,points,focused,colors,keyTotals,selection,interval,today,setDay,formatSpeed}=props.state
const {money,compact,lang,word,reduced,tab}=useView()
const host=ref<HTMLElement>()
const width=ref(860)
const height=ref(290)
const chart=ref<SVGSVGElement>()
const digits=(n:number)=>Math.round(n*100)/100
const coordinate=(x:number,y:number)=>digits(x)+','+digits(y)
const isCandle=computed(()=>mode.value==='kline')
const grouped=computed(()=>isCandle.value?candles(points.value,width.value,speed.value):[])
const empty=computed(()=>!points.value.some(p=>p.complete))
const maximum=computed(()=>isCandle.value
  ?grouped.value.reduce((m,c)=>Math.max(m,c.values?.high.value||0),1)
  :points.value.reduce((m,b)=>Math.max(m,Object.values(b.parts).reduce((n,v)=>n+v,0)),1))
const draw=computed(()=>{
  const top=single.value?8:10
  const bottom=height.value-24
  const left=empty.value?18:56
  const right=width.value-(single.value?24:14)
  const span=range.value==='all'?30:Number(range.value)
  const count=empty.value?(span<=7?7:24):isCandle.value?grouped.value.length:points.value.length
  const step=(right-left)/Math.max(count,1)
  const w=step*(isCandle.value?.6:single.value?.8:.7)
  const every=Math.max(1,Math.ceil(count/9))
  const barHeight=bottom-top
  return {top,bottom,left,right,count,step,w,every,span,barHeight}
})
function amount(value:number) {
  return speed.value?formatSpeed(value):metric.value==='cost'?money(value):compact(value)
}
function tickLabel(n:number){
  return speed.value?n.toLocaleString(lang.value,{maximumFractionDigits:1}):metric.value==='cost'?money(n,true):compact(n)
}
// 堆叠顶端才有圆角，圆角半径不能超过短柱高度和半宽。
function cap(x:number,y:number,w:number,h:number){
  const r=Math.min(3,h,w/2)
  return ['M'+coordinate(x,y+h),'L'+coordinate(x,y+r),'Q'+coordinate(x,y),coordinate(x+r,y),
    'L'+coordinate(x+w-r,y),'Q'+coordinate(x+w,y),coordinate(x+w,y+r),'L'+coordinate(x+w,y+h),'Z'].join(' ')
}
const bars=computed(()=>{
  if(isCandle.value||empty.value)return []
  const {step,w,left,bottom,barHeight}=draw.value
  return points.value.map((pt,i)=>{
    const start=left+step*i
    const x=start+(step-w)/2
    let accumulated=0
    const keys=keyTotals.value.filter(([id])=>Object.hasOwn(pt.parts,id))
    const segments=keys.map(([id],j)=>{
      const v=pt.parts[id],h=v*barHeight/maximum.value
      accumulated+=h
      const y=bottom-accumulated
      return {id,v,x:digits(x),y:digits(y),w:digits(w),h:digits(h),
        path:j===keys.length-1&&h>0?cap(x,y,w,h):null}
    })
    const hit=digits(start)
    return {pt,segments,hit,span:digits(digits(left+(i+1)*step)-hit),center:digits(x+w/2)}
  })
})
const sticks=computed(()=>{
  if(empty.value)return []
  const {left,step,w,bottom,barHeight}=draw.value
  const y=(n:number)=>bottom-n*barHeight/maximum.value
  return grouped.value.map((c,i)=>{
    const x=left+i*step+(step-w)/2
    const center=digits(x+w/2)
    const bounds={c,x:digits(x),center,w:digits(w)}
    const s=c.values
    if(!s)return {...bounds,body:null}
    const start=y(s.open.value),end=y(s.close.value)
    const top=Math.min(start,end),height=Math.max(1,Math.abs(start-end))
    return {...bounds,body:{top:digits(top),height:digits(height),middle:digits(top+height/2),
      high:digits(y(s.high.value)),low:digits(y(s.low.value)),direction:s.close.value>=s.open.value?'candle-up':'candle-down'}}
  })
})
const grid=computed(()=>Array.from({length:5},(_,i)=>({
  y:digits(draw.value.bottom-i*draw.value.barHeight/4),text:tickLabel(maximum.value*i/4)
})))
// 没有数据时保留原版淡色轮廓，不能响应悬停或打开分时。
const ghosts=computed(()=>{
  if(!empty.value)return []
  const {step,span,barHeight,left,bottom,count,top}=draw.value
  const silhouette=[24,36,30,48,42,56,38,62,50,44,68,54,40,58,46,34,52,64,48,38,56,44,52,36]
  return Array.from({length:count},(_,i)=>{
    const high=silhouette[i]/100,low=Math.max(.08,high-.24)
    const center=left+(i+.5)*step
    const size=Math.max(6,step*(isCandle.value?.44:.58))
    const start=high-.05
    return {x:(center-size/2).toFixed(1),y:(bottom-barHeight*(isCandle.value?start:high)).toFixed(1),
      w:size.toFixed(1),height:Math.max(6,(isCandle.value?start-low-.06:high)*barHeight).toFixed(1),
      upper:(top+barHeight*(1-high)).toFixed(1),lower:(top+barHeight*(1-low)).toFixed(1),center:center.toFixed(1),
      label:shortKey(offsetDay(today.value,-Math.round((count-i-1)*(span-1)/(count-1))))}
  })
})

const hover=shallowRef<{index:number;x:number;y:number}>()
function move(e:MouseEvent){
  const index=(e.target as SVGElement).dataset.i
  hover.value=index===undefined?undefined:{index:Number(index),x:e.clientX,y:e.clientY}
}
const dateText=(key:string)=>shortDate(key,lang.value)
type TipRow={label:string;value:string;date?:string;color?:string}
function candleTip(c:Candle){
  const head=c.date===c.end?dateText(c.date):dateText(c.date)+' – '+dateText(c.end)
  const rows:TipRow[]=[]
  if(!c.values)return {head,rows,missing:true,foot:''}
  const title=word(speed.value?'trend.speed':'heatmap.'+metric.value)
  const fields=['open','close','high','low'] as const
  for(const field of fields){
    const s=c.values[field]
    const label=c.count===1?title:word((speed.value?'speedCandle.':'kline.')+field)
    const date=typeof s.key==='number'?intervalLabel(s.key,interval.value):shortKey(s.key)
    rows.push({label,date,value:amount(s.value)})
    if(c.count===1)break
  }
  return {head:c.count===1?head:head+' · '+title,rows,missing:false,foot:c.count<c.length?word('kline.recordedOnly'):''}
}
function barTip(pt:Point){
  const rows:TipRow[]=[]
  if(pt.interval||speed.value){
    const head=pt.interval?dateText(day.value)+' · '+pt.interval:dateText(pt.date)
    if(pt.complete)rows.push({label:word(speed.value?'trend.average':'heatmap.cost'),value:amount(pt.total)})
    return {head,rows,missing:false,foot:pt.complete?'':word(speed.value?'trend.noTiming':'noRecord')}
  }
  const total=Object.values(pt.parts).reduce((v,x)=>v+x,0)
  const head=shortKey(pt.date)+' · '+(pt.complete?amount(total):word('noRecord'))
  for(const [id] of keyTotals.value)if(Object.hasOwn(pt.parts,id)){
    rows.unshift({label:id,color:colors.value[id],value:amount(pt.parts[id])})
  }
  return {head,rows,missing:false,foot:''}
}
const tip=computed(()=>{
  if(!hover.value||empty.value)return
  const i=hover.value.index
  if(isCandle.value)return sticks.value[i]&&candleTip(sticks.value[i].c)
  return bars.value[i]&&barTip(bars.value[i].pt)
})
function inspect(c:Candle){if(speed.value&&c.count)setDay(c.date)}

const effects=new Set<Animation>()
function halt(){
  for(const effect of effects)effect.cancel()
  effects.clear()
}
function play(node:Element,keyframes:Keyframe[],duration:number,delay:number){
  const effect=node.animate(keyframes,{duration,delay,easing:'cubic-bezier(.22,1,.36,1)',fill:'backwards'})
  effects.add(effect)
  effect.onfinish=()=>effects.delete(effect)
}
function enterWicks(){
  chart.value?.querySelectorAll('.candle-stack').forEach((g,i)=>{
    const delay=10*Math.min(18,i)
    const body=g.querySelector('rect')
    if(body)play(body,[{transform:'scaleY(0)'},{transform:'scaleY(1)'}],560,delay)
    for(const line of g.querySelectorAll('line')){
      const length=line.getTotalLength()
      if(length>0)play(line,[{strokeDasharray:length+' '+length,strokeDashoffset:length},
        {strokeDasharray:length+' '+length,strokeDashoffset:0}],560,delay)
    }
  })
}
const previous=new Map<string,DOMRect>()
function enterBars(){
  chart.value?.querySelectorAll<SVGGElement>('.bar-stack').forEach((el,i)=>{
    if(!el.childElementCount)return
    const from=previous.get(el.dataset.motionKey!)
    const box=el.getBoundingClientRect()
    let first='scaleY(0)',anchor='center bottom'
    if(from&&box.width&&box.height){
      const x=from.left-box.left,y=from.top-box.top
      const sx=from.width/box.width,sy=from.height/box.height
      if(Math.abs(x)<.5&&Math.abs(y)<.5&&Math.abs(1-sx)<.01&&Math.abs(1-sy)<.01)return
      first='translate('+x+'px,'+y+'px) scale('+sx+','+sy+')'
      anchor='0 0'
    }
    play(el,[{transform:first,transformOrigin:anchor},{transform:'none',transformOrigin:anchor}],800,from?0:Math.min(i,18)*12)
  })
  previous.clear()
}
function animate(){
  if(reduced.value||tab.value!=='trends'||single.value||empty.value)return
  if(isCandle.value)enterWicks()
  else enterBars()
}
let animateUpdate=false
watch([points,range,mode,axis,()=>[...selection.value].sort().join('\u0000')],(next,prior)=>{
  hover.value=undefined
  previous.clear()
  const reset=next.slice(2).some((v,i)=>v!==prior[i+2])
  animateUpdate=!isCandle.value||next[1]!==prior[1]||next[2]!==prior[2]
  // 改变时间范围或指标时，从每个日期当前在屏幕上的位置继续。切换系列时重新入场。
  if(!reduced.value&&!reset&&!isCandle.value)chart.value?.querySelectorAll<SVGGElement>('.bar-stack').forEach(el=>{
    previous.set(el.dataset.motionKey!,el.getBoundingClientRect())
  })
  halt()
})
watch([bars,sticks],()=>{
  if(animateUpdate)animate()
  animateUpdate=false
},{flush:'post'})
function resize(){
  const el=host.value
  if(!el?.clientWidth)return
  const w=Math.max(320,el.clientWidth),h=Math.max(220,el.clientHeight)
  if(w===width.value&&h===height.value)return
  halt()
  hover.value=undefined
  width.value=w;height.value=h
}
const observer=new ResizeObserver(resize)
function close(){hover.value=undefined;halt()}
watch(reduced,disabled=>{if(disabled)close()})
let lastFrame=0
function start(){
  resize()
  observer.observe(host.value!)
  cancelAnimationFrame(lastFrame)
  lastFrame=requestAnimationFrame(animate)
}
function stop(){
  observer.disconnect()
  cancelAnimationFrame(lastFrame)
  close()
}
onMounted(start)
onActivated(start)
onBeforeUnmount(stop)
onDeactivated(stop)
</script>

<template>
  <div id="dashChart" ref="host" class="dash-chart-wrap" @mousemove="move" @mouseleave="hover=undefined">
    <svg ref="chart" class="dash-chart" :class="{'dash-trend-ghost-chart':empty}" :viewBox="'0 0 '+width+' '+height"
      width="100%" height="100%" :aria-hidden="empty||undefined">
      <template v-for="(t,i) of grid" :key="i">
        <line v-if="!empty||i" class="grid-line" :x1="draw.left" :x2="draw.right" :y1="t.y" :y2="t.y"/>
        <text v-if="!empty" class="axis-label y-axis" :x="draw.left-8" :y="digits(t.y+3)" text-anchor="end">{{ t.text }}</text>
      </template>
      <line v-if="!isCandle||empty" class="axis-base" :x1="draw.left" :x2="draw.right" :y1="draw.bottom" :y2="draw.bottom"/>
      <template v-if="empty">
        <template v-for="(sample,i) of ghosts" :key="i">
          <line v-if="isCandle" class="dash-trend-ghost-wick" :x1="sample.center" :x2="sample.center" :y1="sample.upper" :y2="sample.lower"/>
          <rect :class="isCandle?'dash-trend-ghost-body':'dash-trend-ghost-bar'" :x="sample.x" :y="sample.y" :width="sample.w" :height="sample.height" :rx="isCandle?2:3"/>
          <text v-if="i%draw.every===0" class="axis-label" :x="sample.center" :y="height-4" text-anchor="middle">{{ sample.label }}</text>
        </template>
      </template>
      <template v-else-if="isCandle">
        <template v-for="(s,i) of sticks" :key="s.c.date">
          <g class="candle-stack" :data-motion-key="s.c.date">
            <template v-if="s.body">
              <line class="candle-wick candle-wick-high" :class="s.body.direction"
                :x1="s.center" :x2="s.center" :y1="s.body.middle" :y2="s.body.high"/>
              <line class="candle-wick candle-wick-low" :class="s.body.direction"
                :x1="s.center" :x2="s.center" :y1="s.body.middle" :y2="s.body.low"/>
              <rect class="candle-body" :class="s.body.direction" :x="s.x" :y="s.body.top" :width="s.w" :height="s.body.height" rx="1"/>
            </template>
          </g>
          <rect class="bar-hover" :data-i="i" :x="s.x" :y="draw.top" :width="s.w" :height="draw.barHeight" @click="inspect(s.c)"/>
          <text v-if="i%draw.every===0" class="axis-label" :x="s.center" :y="height-4" text-anchor="middle">{{ shortKey(s.c.date) }}</text>
        </template>
      </template>
      <template v-else>
        <template v-for="(bar,i) in bars" :key="bar.pt.date">
          <g class="bar-stack" :data-motion-key="bar.pt.date">
            <template v-for="s of bar.segments" :key="s.id">
              <path v-if="s.path" :d="s.path" class="bar-seg" :fill="colors[s.id]" :class="{'is-dimmed':focused&&colors[s.id]!==colors[focused]}"/>
              <rect v-else class="bar-seg" :x="s.x" :y="s.y" :width="s.w" :height="s.h" :fill="colors[s.id]"
                :class="{'is-dimmed':focused&&colors[s.id]!==colors[focused]}"/>
            </template>
          </g>
          <rect class="bar-hover" :data-i="i" :x="bar.hit" :width="bar.span" :y="draw.top" :height="draw.barHeight"/>
          <text v-if="i%draw.every===0" class="axis-label" :x="bar.center" :y="height-4" text-anchor="middle">{{ shortKey(bar.pt.date) }}</text>
        </template>
      </template>
    </svg>
    <ChartTip v-if="tip&&hover" :anchor="hover">
      <div class="tt-head">{{ tip.head }}</div>
      <div class="tt-row" v-if="tip.missing"><span class="tt-name">{{ word(speed?'trend.noTiming':'noRecord') }}</span></div>
      <div class="tt-kline" v-else-if="isCandle">
        <template v-for="r in tip.rows" :key="r.label">
          <span class="tt-name">{{ r.label }}</span><span class="tt-date">{{ r.date }}</span><span class="tt-val">{{ r.value }}</span>
        </template>
      </div>
      <template v-else>
        <div v-for="r of tip.rows" :key="r.label" class="tt-row">
          <i v-if="r.color" class="tt-dot" :style="{background:r.color}"></i>
          <span class="tt-name">{{ r.label }}</span><span class="tt-val">{{ r.value }}</span>
        </div>
      </template>
      <div class="tt-sub" v-if="tip.foot">{{ tip.foot }}</div>
    </ChartTip>
  </div>
</template>
