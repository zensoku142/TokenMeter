<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, onUpdated, ref } from 'vue'
import { useView } from './view'
import { homeLabel } from '../widget/labels'
const { records, device, compact, money, word, minutes, lang }=useView()
const unpriced=computed(()=>records.value?.summary.unpricedTokens||0)
const hint=computed(()=>homeLabel(lang.value,'unpriced').replace('{tokens}',unpriced.value.toLocaleString('en-US')))
const root=ref<HTMLElement>()
const measure=document.createElement('canvas').getContext('2d')!
function sizeCards() {
  const el=root.value
  if(!el?.clientWidth)return
  const total=el.clientWidth
  const equal=total/cards.value.length
  // 先给长项目和英文标签留足空间，只向有余量的列借宽；极窄时再按比例整体收缩。
  const columns=Array.from(el.children,cell=>{
    const spacing=parseFloat(getComputedStyle(cell).paddingInlineStart)
    let longest=0
    for(const label of cell.children){
      const s=getComputedStyle(label)
      measure.font=[s.fontWeight,s.fontSize,s.fontFamily].join(' ')
      longest=Math.max(longest,measure.measureText(label.textContent||'').width)
    }
    const width=longest+2*spacing+10
    return {desired:Math.max(equal,width),room:Math.max(0,equal-Math.max(92,width))}
  })
  const available=columns.reduce((sum,col)=>sum+col.room,0)
  const wanted=columns.reduce((sum,col)=>sum+col.desired,0)
  const borrow=available?Math.min(1,Math.max(0,wanted-total)/available):0
  const ratio=total/(wanted-available*borrow)
  let free=total
  el.style.gridTemplateColumns=columns.map(({desired,room},i)=>{
    const px=i===columns.length-1?free:Math.round((desired-room*borrow)*ratio*10)/10
    free-=px
    return px.toFixed(1)+'px'
  }).join(' ')
}
const observer=new ResizeObserver(sizeCards)
onMounted(()=>{
  observer.observe(root.value!)
  void document.fonts.ready.then(sizeCards)
})
onUpdated(sizeCards)
onBeforeUnmount(()=>observer.disconnect())
const cards=computed(()=>{
  const s=records.value?.summary
  // 选中同步设备后，历史卡取分日合计。未采集活动的本机摘要仍显示缺失。
  const fallback=device.value?.isLocal===false?0:null
  const messages=s?.messages??fallback
  return [
    ['totalTokens','stat.totalTokens',s?compact(s.totalTokens):'—'],
    ['totalCost','stat.totalCost',s&&(s.totalCost||!s.unpricedTokens)?money(s.totalCost,true):'—'],
    ['activeDays','trends.activeDays',s?.activeDays??'—'],
    ['currentStreak','trends.currentStreak',s?.currentStreak??'—'],
    ['activeTimeMs','trends.activeTime',minutes(s?.activeTimeMs??fallback)],
    ['peakDayTokens','trends.peakDay',s?compact(s.peakDayTokens):'—'],
    ['favoriteModel','stat.favoriteModel',s?.favoriteModel||'—'],
    ['messages','stat.messages',messages==null?'—':compact(messages)],
  ] as const
})
</script>
<template>
  <div id="dashCards" ref="root" class="dash-cards">
    <div v-for="[key,title,value] of cards" :key="key" class="dash-card" :data-stat="key">
      <div class="dash-card-v"><span class="dash-card-v-text">{{ value }}</span><span
        v-if="key==='totalCost'&&unpriced" class="usage-cost-info" tabindex="0" :aria-label="hint" :title="hint" /></div>
      <span class="dash-card-k">{{ word(title) }}</span>
    </div>
  </div>
</template>
