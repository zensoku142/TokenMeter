<script setup lang="ts">
import { computed } from 'vue'
import { brandMark } from '../presentation/marks'
import { modelBrand } from '../presentation/brandColors'
import { seriesColor } from './series'
import { useView } from './view'
const {prefs,velocity,word,compact,save,liveCount}=useView()
const sample=computed(()=>velocity.value?.sample)
const speed=computed(()=>prefs.value?.tokenRateMode==='speed')
const live=computed(()=>liveCount.value>0||!!sample.value&&!sample.value.idle)
const status=computed(()=>liveCount.value?word('fleet.activeAgents',{count:liveCount.value})
  :word(!sample.value?'velocity.noSample':live.value?'velocity.live':'velocity.idle'))
function value(row:{speed:number;burn:number},useSpeed=speed.value) {
  return useSpeed?String(Math.round(row.speed*10)/10):compact(row.burn)
}
const models=computed(()=>{
  const key=speed.value?'speed':'burn'
  const totals=new Map<string,{model:string;speed:number;burn:number}>()
  // 不同工具可同时使用同一型号。大窗按型号展示合计，排序跟随当前速率单位。
  for(const device of sample.value?.devices||[])for(const row of device.models){
    if(!row.model||row[key]<=0)continue
    const total=totals.get(row.model)
    if(total){
      total.speed+=row.speed
      total.burn+=row.burn
    }else totals.set(row.model,{...row})
  }
  return [...totals.values()].sort((a,b)=>b[key]-a[key]||a.model.localeCompare(b.model))
    .map(row=>({...row,mark:brandMark(modelBrand(row.model),'model')}))
})
const plot=computed(()=>{
  const latest=sample.value?.at
  if(!latest)return
  // 横轴按距最后一次采样的实际秒数布局，只有单个样本时不能画一段假历史。
  const values=(velocity.value?.history||[]).filter(x=>x.at<=latest&&x.at>=latest-60000)
  const mode=speed.value?'speed':'burn'
  const high=Math.max(Number.EPSILON,...values.map(item=>item[mode]))
  const coords=values.map(item=>({x:144-(latest-item.at)*.0024,y:58-48*item[mode]/high}))
  const end=coords.at(-1)
  if(!end)return
  const point=(x:number,y:number)=>x.toFixed(2)+','+y.toFixed(2)
  let line=coords.length>1?'M'+point(coords[0].x,coords[0].y):''
  for(let i=1;i<coords.length;i++){
    const previous=coords[i-1],next=coords[i]
    const tangent=(next.x-previous.x)*.14
    line+=' C'+point(previous.x+tangent,previous.y)+' '+point(next.x-tangent,next.y)+' '+point(next.x,next.y)
  }
  return {line,y:end.y.toFixed(2),area:line?line+' V59 H'+coords[0].x.toFixed(2)+' Z':''}
})
</script>
<template>
  <div id="dashVelocity" class="dash-glass-card dash-velocity">
    <div class="dash-velocity-head">
      <span class="dash-section-label">{{ word('velocity.title') }}</span>
      <span id="dashVelocityStatus" class="dash-velocity-status" :class="live?'is-live':'is-idle'">
        <span class="dash-velocity-dot" /><span id="dashVelocityStatusText">{{ status }}</span>
      </span>
    </div>
    <div class="dash-velocity-overview" :class="{'is-idle':!sample||sample.idle}">
      <div class="dash-velocity-metrics">
        <button id="dashVelocityFigure" class="dash-velocity-figure" @click="save({tokenRateMode:speed?'burn':'speed'},true)">
          <strong id="dashVelocityValue">{{ sample?value(sample):'—' }}</strong>
          <span id="dashVelocityUnit" class="dash-velocity-unit">{{ speed?'tok/s':'TPM' }}</span>
          <span class="dash-velocity-swap" aria-hidden="true">⇄</span>
        </button>
        <span id="dashVelocitySecondary" class="dash-velocity-secondary">{{ sample?'≈ '+value(sample,!speed)+(speed?' TPM':' tok/s'):'—' }}</span>
      </div>
      <div id="dashVelocitySpark" class="dash-velocity-spark">
        <svg class="dash-vel-svg" viewBox="-3 0 150 64" preserveAspectRatio="none" aria-hidden="true">
          <defs><linearGradient id="dashVelGrad" x1="0" x2="0" y1="0" y2="1">
            <stop offset="0%" stop-color="currentColor" stop-opacity=".85"/>
            <stop offset="100%" stop-color="currentColor" stop-opacity="0"/>
          </linearGradient></defs>
          <path d="M0 59H144" class="dash-velocity-baseline"/>
          <template v-if="plot">
            <path class="dash-velocity-area" :d="plot.area" fill="url(#dashVelGrad)" opacity=".24"/>
            <path class="dash-velocity-line" :d="plot.line" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" fill="none"/>
            <circle class="dash-velocity-endpoint-halo" cx="144" :cy="plot.y" r="5" opacity=".25" fill="currentColor"/>
            <circle class="dash-velocity-endpoint" cx="144" :cy="plot.y" r="2.3" fill="currentColor"/>
          </template>
        </svg>
      </div>
    </div>
    <div id="dashVelocityModels" class="dash-velocity-models">
      <div v-for="model in models" :key="model.model" class="dash-velocity-model" :data-model="model.model">
        <span v-if="model.mark" class="row-icon model-icon" v-bind="model.mark"></span>
        <span v-else class="dash-bd-swatch" :style="{background:seriesColor(model.model,'model')}" />
        <span class="dash-velocity-model-label"><span class="dash-velocity-model-name">{{ model.model }}</span></span>
        <span class="dash-velocity-model-val">{{ value(model) }} {{ speed?'tok/s':'TPM' }}</span>
      </div>
    </div>
  </div>
</template>
