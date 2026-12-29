<script setup lang="ts">
import { brandMark } from '../presentation/marks'
import { computed, ref } from 'vue'
import { brands, modelBrand } from '../presentation/brandColors'
import Segment from './Segment.vue'
import { useView } from './view'
import { seriesColor, type Axis } from './series'

const {current,sessions,completeSessions,word,compact,money,drawer,prefs,highlight}=useView()
function linked(axis:Axis,id:string){
  const source=highlight.value
  if(!source||source.axis===axis)return false
  const client=axis==='client'?id:source.id
  const model=axis==='model'?id:source.id
  return !!current.value?.clientModels?.[client]?.[model]
}
const sort=ref('tokens')
const mode=ref('both')
const labels={both:'all',client:'tools',model:'models'}
const groups=computed(()=>{
  const p=current.value
  if(!p)return []
  const cost=sort.value==='cost'
  const total=cost?p.costUsd:p.totalTokens
  const counts=new Map<string,number>()
  for(const s of sessions.value) if(!s.review)counts.set(s.owner.client,(counts.get(s.owner.client)||0)+1)
  const overrides=prefs.value?.vendorColors as Record<string,string>|undefined
  const data=(which:'client'|'model')=>{
    const tool=which==='client'
    const measures=tool?p.clients:p.models
    const prices=tool?p.clientCosts:p.modelCosts
    const rows=Object.keys(measures).map(id=>{
      const mark=tool?brandMark(id):brandMark(modelBrand(id),'model')
      const value=cost?(prices[id]||0):measures[id]
      const count=tool&&completeSessions.value?counts.get(id):0
      const share=total?100*value/total:0
      return {id,value,share,mark,color:seriesColor(id,which,overrides),
        label:tool?brands[id]?.name||id:id,
        detail:count?word(count===1?'tools.sessionMetaOne':'tools.sessionMeta',{count}):'',
        text:cost?money(value):compact(value)}
    }).sort((a,b)=>b.value-a.value||a.label.localeCompare(b.label))
    return {which,rows:mode.value==='both'?rows.slice(0,6):rows}
  }
  return [data('client'),data('model')].filter(group=>mode.value==='both'?group.rows.length||!p.totalTokens:mode.value===group.which)
})
</script>
<template>
  <section class="dash-glass-card dash-attribution-col">
    <div class="dash-section-head">
      <div class="dash-work-heading"><h2 class="dash-section-title">{{ word('breakdown.title') }}</h2>
        <span v-if="!current?.totalTokens" class="dash-surface-sub">{{ word('empty') }}</span>
      </div>
      <div class="dash-breakdown-controls">
        <Segment class="seg seg--sm" data-control="sort">
          <button v-for="id of ['tokens','cost']" :key="id" class="seg-btn" :class="{active:sort===id}"
            :data-sort="id" :aria-pressed="sort===id" @click="sort=id">{{ word('heatmap.'+id) }}</button>
        </Segment>
        <Segment class="seg seg--sm" data-control="breakdownMode">
          <button v-for="(name,id) of labels" :key="id" class="seg-btn" :class="{active:mode===id}"
            :data-bd="id" :aria-pressed="mode===id" @click="mode=id">{{ word('breakdown.'+name) }}</button>
        </Segment>
      </div>
    </div>
    <div id="dashBreakdown" class="dash-breakdown" :class="{'dash-ghost-list':!current?.totalTokens}">
      <div v-for="group of groups" :key="group.which" class="dash-breakdown-group">
        <div class="dash-breakdown-title">{{ word('stack.'+group.which) }}</div>
        <template v-if="!current?.totalTokens">
          <div class="dash-bd-row is-ghost" v-for="n of 3" :key="n" aria-hidden="true">
            <span class="dash-bd-name"><i class="ghost-fill"/><i class="ghost-bar"/></span>
            <span class="dash-bd-bar-bg"></span>
            <span class="dash-bd-val"><i class="ghost-bar"/></span><span class="dash-bd-pct"><i class="ghost-bar"/></span>
          </div>
        </template>
        <template v-else>
        <button v-for="row of group.rows" :key="row.id" class="dash-bd-row" :class="{'is-linked':linked(group.which,row.id)}"
          @pointerenter="highlight={axis:group.which,id:row.id}" @pointerleave="highlight=undefined"
          @focus="highlight={axis:group.which,id:row.id}" @blur="highlight=undefined"
          :data-bd-kind="group.which" :data-bd-id="row.id" @click="drawer={kind:group.which==='client'?'tool':'model',id:row.id}">
          <span class="dash-bd-name">
            <span v-if="row.mark" class="dash-bd-icon row-icon" :class="{'model-icon':group.which==='model'}" v-bind="row.mark" />
            <span v-else class="dash-bd-swatch" :style="{background:row.color}" />
            <span class="dash-bd-name-text">{{ row.label }}</span><span v-if="row.detail" class="dash-bd-name-meta">{{ row.detail }}</span>
          </span>
          <span class="dash-bd-bar-bg"><span class="dash-bd-bar-fill" :style="{transform:'scaleX('+row.share/100+')',background:row.color}" /></span>
          <span class="dash-bd-val">{{ row.text }}</span>
          <span class="dash-bd-pct">{{ row.share.toFixed(1) }}%</span>
        </button>
        </template>
      </div>
    </div>
  </section>
</template>
