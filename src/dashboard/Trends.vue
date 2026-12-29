<script setup lang="ts">
import { computed, defineAsyncComponent, nextTick, onDeactivated, ref } from 'vue'
import { offsetDay } from '../overview'
import { useView } from './view'
import { useTrends } from './trendState'
import { seriesName } from './series'
import Segment from './Segment.vue'
import TrendPlot from './TrendPlot.vue'
import Ledger from './Ledger.vue'

const ActivityChart=defineAsyncComponent(()=>import('../components/ActivityChart.vue'))
const state=useTrends()
const {mode,axis,metric,speed,single,day,today,range,interval,saved,all,history,selection,model,chosen,series,
  timed,message,note,colors,focused,legend,formatSpeed,setDay}=state
const {prefs,word,money,compact,lang}=useView()
const modes=['bars','kline','intraday'] as const
const metrics=['tokens','cost','speed'] as const
const axes=['client','model'] as const
const periods=['7','30','90','365','all']
const steps=[5,15,60]
const first=computed(()=>history.value[0]?.date||'')
const panel=ref<HTMLElement>()
const query=ref('')
const search=ref<HTMLInputElement>()
const filter=ref<HTMLElement>()
const expanded=ref(false)
const title=computed(()=>{
  const chosen=Array.from(selection.value)
  if(chosen.length===1)return seriesName(chosen[0],axis.value)
  if(chosen.length)return word('filter.selected',{count:chosen.length})
  return word(axis.value==='client'?'filter.allTools':'filter.allModels')
})
const choices=computed(()=>{
  if(!expanded.value)return []
  const available=new Set(selection.value)
  for(const row of all.value){
    for(const [key,entry] of Object.entries(row.series))if(entry.tokens||entry.cost)available.add(key)
  }
  const key=query.value.trim().toLocaleLowerCase(lang.value)
  return [...available].map(id=>({id,label:seriesName(id,axis.value)}))
    .filter(o=>o.label.toLocaleLowerCase(lang.value).includes(key)||o.id.toLowerCase().includes(key))
    .sort((a,b)=>a.label.localeCompare(b.label,lang.value)||a.id.localeCompare(b.id))
})
function toggle(e:Event){
  expanded.value=(e as ToggleEvent).newState==='open'
  if(!expanded.value)query.value=''
}
function check(id:string,e:Event){
  if((e.target as HTMLInputElement).checked)selection.value.add(id)
  else selection.value.delete(id)
}
function clear(){selection.value.clear();search.value?.focus()}
function customDate(e:Event){
  const field=e.target as HTMLInputElement
  if(field.value&&field.validity.valid)setDay(field.value)
  else field.value=day.value
}
async function showDate(date:string){
  setDay(date)
  await nextTick()
  panel.value?.scrollIntoView({block:'nearest'})
}
onDeactivated(()=>{if(filter.value?.matches(':popover-open'))filter.value.hidePopover()})
</script>

<template>
  <section id="trendsPane" class="dash-pane">
    <div ref="panel" class="dash-glass-card dash-trends-open">
      <div class="dash-controls">
        <div class="dash-control-row">
          <Segment class="seg" data-control="mode">
            <button v-for="k in modes" :key="k" :data-mode="k" :aria-pressed="mode===k" class="seg-btn" :class="{active:mode===k}"
              @click="mode=k">{{ word('mode.'+k) }}</button>
          </Segment>
          <Segment class="seg" data-control="trendMetric">
            <button v-for="k in metrics" :key="k" :data-tmetric="k" :aria-pressed="metric===k" class="seg-btn" :class="{active:metric===k}"
              @click="metric=k">{{ word(k==='speed'?'trend.speed':'heatmap.'+k) }}</button>
          </Segment>
          <div class="dash-trend-series-controls">
            <Segment class="seg" data-control="stack">
              <button v-for="k in axes" :key="k" :data-stack="k" :aria-pressed="axis===k" class="seg-btn" :class="{active:axis===k}"
                @click="axis=k">{{ word('stack.'+k) }}</button>
            </Segment>
            <button id="dashTrendFilterTrigger" class="dash-trend-filter-trigger" aria-haspopup="dialog" :class="{'is-filtered':selection.size}"
              :aria-expanded="expanded" popovertarget="dashTrendFilter"><span>{{ title }}</span></button>
          </div>
          <div id="dashTrendFilter" ref="filter" class="settings-help-popover dash-trend-filter" popover="auto"
            role="dialog" :aria-label="word('filter.title')" @toggle="toggle">
            <input id="dashTrendFilterSearch" ref="search" type="search" v-model="query" autocomplete="off" autofocus
              :placeholder="word('filter.search')" :aria-label="word('filter.search')">
            <div id="dashTrendFilterOptions" class="dash-trend-filter-options">
              <label v-for="item in choices" :key="item.id" class="dash-trend-filter-option">
                <input type="checkbox" :data-trend-series="item.id" :checked="selection.has(item.id)" @change="check(item.id,$event)">
                <span>{{ item.label }}</span>
              </label>
              <div v-if="!choices.length" class="dash-quotas-empty">{{ word('settings.search.noMatches') }}</div>
            </div>
            <div class="dash-trend-filter-actions">
              <button id="dashTrendFilterClear" class="seg-btn" :disabled="!selection.size" @click="clear">{{ word('filter.clear') }}</button>
              <button class="seg-btn" popovertarget="dashTrendFilter" popovertargetaction="hide">{{ word('filter.done') }}</button>
            </div>
          </div>
          <Segment v-if="!single" class="seg dash-range-group" id="rangeSelect">
            <button class="range-btn seg-btn" v-for="k in periods" :key="k" :data-val="k" :aria-pressed="k===range" :class="{active:k===range}"
              @click="range=k">{{ word('range.'+k) }}</button>
          </Segment>
          <div v-if="single||speed&&mode==='kline'" id="dashIntradayControls" class="dash-intraday-controls">
            <div class="seg dash-day-picker" v-if="single">
              <button class="seg-btn" data-shift="-1" :disabled="!first||day<=first" :aria-label="word('trend.previous')" @click="setDay(offsetDay(day,-1))">‹</button>
              <input type="date" id="dashIntradayDate" :aria-label="word('ledger.date')" :value="day" :min="first" :max="today" @change="customDate">
              <button class="seg-btn" data-shift="1" :disabled="day>=today" :aria-label="word('trend.next')" @click="setDay(offsetDay(day,1))">›</button>
            </div>
            <Segment class="seg" data-control="interval">
              <button v-for="k in steps" :key="k" class="seg-btn" :class="{active:k===interval}" :data-interval="k"
                :aria-pressed="interval===k" @click="interval=k">{{ word('trend.'+k) }}</button>
              <button v-if="!steps.includes(saved)" class="seg-btn" id="dashCustomInterval" :class="{active:saved===interval}" :data-interval="saved"
                :aria-pressed="saved===interval" @click="interval=saved">{{ word('settings.summary.minutes',{minutes:saved}) }}</button>
            </Segment>
          </div>
        </div>
      </div>
      <div v-if="!message&&single&&metric!=='cost'&&series" class="dash-chart-wrap" id="dashIntradayPlot">
        <ActivityChart :key="day" :prepared="series" :speed="speed" :interval-minutes="interval" :model-name="chosen"
          :chart-style="prefs?.minuteChart==='line'?'line':'bar'" local :estimated="false" :loading="false" :failed="false" currency="USD"
          @select-model="chosen=$event"/>
      </div>
      <div v-else-if="message" class="dash-chart-wrap" id="dashChart"><div class="dash-trend-filter-empty" role="status">{{ message }}</div></div>
      <TrendPlot v-else :state="state"/>
      <div class="dash-legend" id="dashLegend">
        <div v-if="note" class="dash-trend-summary">{{ note }}</div>
        <div v-if="speed&&!single&&model&&!message" class="dash-trend-summary">
          <div class="dash-speed-models">
            <button v-for="m of timed" :key="m.name" :data-speed-model="m.name" class="seg-btn"
              :title="m.name" :aria-pressed="m.name===model.name" @click="chosen=m.name">{{ m.name }}</button>
          </div>
          <span>{{ word('trend.average') }} <strong>{{ formatSpeed(model.output*1000/model.ms) }}</strong></span>
          <span>{{ word('trend.timed') }}</span>
        </div>
        <button v-for="item of legend" :key="item.key" :data-legend-key="item.key" class="dash-legend-row" role="button"
          :class="{'is-solo':focused===item.key,'is-dimmed':focused&&focused!==item.key}" @click="focused=focused===item.key?'':item.key">
          <span class="dash-legend-name"><i class="dash-legend-swatch" :style="{background:colors[item.key]}"></i>{{ item.key }}</span>
          <span class="dash-legend-val">{{ metric==='cost'?money(item.n):compact(item.n) }}</span>
          <span class="dash-legend-pct">{{ item.share }}</span>
        </button>
      </div>
    </div>
    <Ledger :state="state" @open="showDate"/>
  </section>
</template>
