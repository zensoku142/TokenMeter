<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import { offsetDay } from '../overview'
import { seriesColor, seriesName, shortKey, type DayRow } from './series'
import type { TrendView } from './trendState'
import { useView } from './view'

const props=defineProps<{state:TrendView}>()
const emit=defineEmits<{open:[date:string]}>()
const {day,axis,range,single,speed,inRange,history,selection,palette,empty,byDay,formatSpeed}=props.state
const {word,drawer,money,compact,deviceId}=useView()
const el=ref<HTMLDivElement>()
const size=60
const page=ref(0)
const rows=computed(()=>empty.value?[]:inRange.value.slice().reverse())
const hasSpeed=computed(()=>speed.value&&!single.value)
const maxPage=computed(()=>Math.max(0,Math.ceil(rows.value.length/size)-1))
const begin=computed(()=>Math.min(page.value,maxPage.value)*size)
const focusDay=computed(()=>single.value?day.value:'')
const summary=computed(()=>rows.value.length?rows.value.length+'d':!selection.value.size&&!props.state.all.value.length?word('empty'):'')
watch([focusDay,range,axis,deviceId,()=>[...selection.value]],()=>{
  const index=focusDay.value?rows.value.findIndex(r=>r.date===focusDay.value):0
  page.value=Math.max(0,Math.floor(index/size))
  if(el.value)el.value.scrollTop=0
},{immediate:true})
async function jump(n:number){
  page.value=n
  await nextTick()
  if(!el.value)return
  el.value.scrollTop=0
  el.value.querySelector<HTMLElement>('[data-day]')?.focus()
}
function inspect(row:DayRow){drawer.value={kind:'day',id:row.date,axis:axis.value,day:row}}
const list=computed(()=>rows.value.slice(begin.value,begin.value+size).map((row,i)=>{
  const best=Object.entries(row.series).reduce((id,[name,v])=>v.tokens>(row.series[id]?.tokens||0)?name:id,'')
  const now=byDay.value.get(row.date)?.avg
  // Token 对比可以跨分页边界，速度只取当前范围请求，不能拿缺测日补零。
  const prior=history.value[history.value.length-begin.value-i-2]
  const before=hasSpeed.value?byDay.value.get(prior?.date)?.avg:prior?.tokens
  const value=hasSpeed.value?now:row.tokens
  const delta=prior&&before&&value!=null&&offsetDay(prior.date,1)===row.date?100*(value-before)/before:null
  return {row,tool:best?seriesName(best,axis.value):'',color:seriesColor(best,axis.value,palette.value),
    delta:delta==null?'—':(delta>0?'+':'')+Math.round(delta)+'%',trend:delta?delta>0?'is-up':'is-down':'',rate:formatSpeed(now)}
}))
</script>

<template>
  <section class="dash-glass-card dash-ledger-open">
    <div class="dash-section-head">
      <h2 class="dash-section-title">{{ word('ledger.title') }}</h2>
      <span id="dashLedgerMeta" class="dash-surface-sub">{{ summary }}</span>
    </div>
    <div class="dash-ledger" id="dashDailyLedger" ref="el" :class="{'has-speed':hasSpeed}">
      <div v-if="empty" class="dash-quotas-empty">{{ word('filter.empty') }}</div>
      <template v-else>
        <div class="dash-ledger-row is-head">
          <span>{{ word('ledger.date') }}</span><span>{{ word(axis==='client'?'ledger.topTool':'filter.topModel') }}</span>
          <span class="dash-ledger-num">{{ word('heatmap.tokens') }}</span>
          <span class="dash-ledger-num">{{ word('heatmap.cost') }}</span>
          <span v-if="hasSpeed" class="dash-ledger-num">{{ word('trend.average') }}</span>
          <span class="dash-ledger-num">{{ word(hasSpeed?'trend.delta':'ledger.delta') }}</span>
        </div>
        <div v-if="!list.length" class="dash-ghost-list dash-ghost-days" aria-hidden="true">
          <div v-for="n in 5" :key="n" class="dash-ledger-row is-ghost">
            <span><i class="ghost-bar"></i></span>
            <span class="dash-ledger-tool"><i class="tt-dot ghost-fill"></i><i class="ghost-bar"></i></span>
            <span v-for="j of hasSpeed?4:3" :key="j" class="dash-ledger-num"><i class="ghost-bar"></i></span>
          </div>
        </div>
        <div v-for="item in list" :key="item.row.date" class="dash-ledger-item" :class="{'is-current':item.row.date===focusDay}">
          <button type="button" role="button" class="dash-ledger-row" :data-day="item.row.date" @click="inspect(item.row)">
            <span>{{ shortKey(item.row.date) }}</span>
            <span class="dash-ledger-tool">
              <i class="tt-dot" v-if="item.tool" :style="{background:item.color}"></i>
              <span>{{ item.tool||'—' }}</span>
            </span>
            <span class="dash-ledger-num">{{ compact(item.row.tokens) }}</span>
            <span class="dash-ledger-num">{{ !item.row.cost&&item.row.unpricedTokens?'—':money(item.row.cost) }}</span>
            <span v-if="hasSpeed" class="dash-ledger-num">{{ item.rate }}</span>
            <span class="dash-ledger-delta" :class="item.trend">{{ item.delta }}</span>
          </button>
          <button class="dash-day-link" :data-intraday="item.row.date" :aria-label="item.row.date+' '+word('mode.intraday')"
            @click="emit('open',item.row.date)">{{ word('mode.intraday') }}</button>
        </div>
        <nav v-if="maxPage" class="dash-ledger-pages" :aria-label="word('ledger.title')">
          <button type="button" class="seg-btn" :data-ledger-page="page-1" :disabled="!page" @click="jump(page-1)">{{ word('sessions.pagePrevious') }}</button>
          <span>{{ word('sessions.pageRange',{start:begin+1,end:begin+list.length,total:rows.length}) }}</span>
          <button type="button" class="seg-btn" :data-ledger-page="page+1" :disabled="page>=maxPage" @click="jump(page+1)">{{ word('sessions.pageNext') }}</button>
        </nav>
      </template>
    </div>
  </section>
</template>
