<script setup lang="ts">
import { brandMark } from '../presentation/marks'
import { computed,nextTick,onBeforeUnmount,onMounted,ref,shallowRef,watch } from 'vue'
import { brands, modelBrand } from '../presentation/brandColors'
import { t } from '../i18n'
import { useView } from './view'
import { attributed, cachePercent, contextValue } from './sessions'
import Segment from './Segment.vue'
import { shortDate } from './calendar'
import { seriesColor } from './series'

const {drawer,stats,devices,period,current,records,sessions,title,sessionName,groupHint,prefs,clock,lang,compact,money,word,api,canUseDetails}=useView()
const panel=ref<HTMLElement>()
const body=ref<HTMLElement>()
const stack=ref<'client'|'model'>('client')
const session=computed(()=>drawer.value?.kind==='session'?sessions.value.find(s=>s.key===drawer.value!.id):undefined)
const member=ref('')
let previousScroll=0
let previousMember=0
const single=computed(()=>{
  const group=session.value
  if(!group)return
  if(member.value)return group.rows.find(row=>row.sessionId===member.value)
  if(group.rows.length===1&&!group.review)return group.owner
})
const measured=shallowRef<{total:number;input:number;output:number;cacheRead:number;cacheWrite:number}>()
watch([single,period,()=>stats.value?.historyRevision],async ([row,selected],_,invalidate)=>{
  measured.value=undefined
  if(!row || !canUseDetails.value || row.sourceDevice && row.sourceDevice.deviceId!=='local')return
  // 抽屉关闭、换成员或新快照到达后，旧查询即使最后返回也不能重绘另一场会话。
  let valid=true
  invalidate(()=>{valid=false})
  try{
    const info=await api().getSessionDetail({client:row.client,sessionId:row.sessionId,period:selected})
    if(!valid || !info?.found)return
    const {total,input,output,cacheRead,cacheWrite}=info.exchanges[0].tokens
    // 缺失分量与零值含义不同，只有同一份完整明细才能整体替代先到的摘要。
    if(input!=null && cacheRead!=null && cacheWrite!=null && total>0)
      measured.value={total,input,output,cacheRead,cacheWrite}
  }catch{
    // 旧快照的记录可能已经被回收，这时仍保留摘要里已知的分量。
  }
})
async function inspectMember(id:string) {
  if(id){
    previousScroll=body.value?.scrollTop||0
    previousMember=members.value.findIndex(row=>row.sessionId===id)
  }
  member.value=id
  await nextTick()
  if(body.value)body.value.scrollTop=id?0:previousScroll
  if(!id)body.value?.querySelector<HTMLElement>('[data-drawer-member-idx="'+previousMember+'"]')?.focus({preventScroll:true})
}
const parts=computed(()=>{
  const target=drawer.value
  const p=current.value
  if(!target||!p)return
  const {kind,id}=target
  const group=session.value
  const machine=devices.value.find(x=>x.deviceId===id)
  const usage=machine?.periods[period.value]
  const workspace=p.projects[id]
  const day=records.value?.daily.find(x=>x.date===id)
  const rows=Object.values(p.sessions)
  const split=(values:Record<string,{tokens:number}>)=>Object.fromEntries(Object.entries(values).map(([k,v])=>[k,v.tokens]))
  const details={name:id,icon:'',sub:'',tokens:0,cost:0,read:0,write:0,output:0,other:0,missing:0,
    tools:{} as Record<string,number>,models:{} as Record<string,number>}
  if(kind==='day'&&target.day){
    const item=target.day
    const data=split(item.series)
    return {...details,name:shortDate(id,lang.value),sub:id,tokens:item.tokens,cost:item.cost,missing:item.unpricedTokens,
      tools:target.axis==='model'?{}:data,models:target.axis==='model'?data:{}}
  }
  if(kind==='machine'&&machine&&usage){
    return {...details,name:machine.displayName,sub:machine.platform==='darwin'?'macOS':machine.platform==='win32'?'Windows':machine.platform,
      tokens:usage.totalTokens,cost:usage.costUsd,read:usage.cacheReadTokens,write:usage.cacheWriteTokens,output:usage.outputTokens,
      other:usage.unclassifiedTokens,missing:usage.unpricedTokens||0,tools:usage.clients,models:usage.models}
  }
  if(kind==='day'&&day)return {...details,name:shortDate(id,lang.value),sub:id,tokens:day.tokens,cost:day.cost,read:day.cacheReadTokens,write:day.cacheWriteTokens,
    output:day.outputTokens,other:day.unclassifiedTokens,missing:day.unpricedTokens,tools:split(day.perClient),models:split(day.perModel)}
  if(kind==='tool'||kind==='model'){
    const tool=kind==='tool'
    const tools=tool?{[id]:p.clients[id]}:Object.fromEntries(Object.entries(p.clientModels||{}).flatMap(([k,v])=>v[id]?[[k,v[id]]]:[]))
    if(!Object.hasOwn(tool?p.clients:p.models,id))return
    return {...details,name:tool?brands[id]?.name||id:id,icon:tool?id:modelBrand(id),
      sub:word(tool?'stack.client':'stack.model'),tools,models:tool?p.clientModels?.[id]||{}:{[id]:p.models[id]},
      tokens:(tool?p.clients:p.models)[id],cost:(tool?p.clientCosts:p.modelCosts)[id]||0,
      read:(tool?p.clientCacheReads:p.modelCacheReads)[id]||0,write:(tool?p.clientCacheWrites:p.modelCacheWrites)[id]||0,
      output:(tool?p.clientOutputs:p.modelOutputs)[id]||0,other:(tool?p.clientUnclassifiedTokens:p.modelUnclassifiedTokens)[id]||0,
      missing:(tool?p.clientUnpricedTokens:p.modelUnpricedTokens)?.[id]||0}
  }
  if(kind==='session'&&single.value){
    const s=single.value
    return {...details,name:sessionName(s),icon:s.client,
      sub:[brands[s.client]?.name||s.client,s.projectLabel,devices.value[0]?.displayName].filter(Boolean).join(' · '),
      tokens:s.totalTokens,cost:s.costUsd,read:s.cacheReadTokens,write:s.cacheWriteTokens,output:s.outputTokens,missing:s.unpricedTokens}
  }else if(kind==='session'&&group){
    details.name=title(group)
    details.icon=group.owner.client
    details.sub=[group.review?'':brands[details.icon]?.name||details.icon,group.review?'':group.owner.projectLabel,
      groupHint(group),devices.value[0]?.displayName].filter(Boolean).join(' · ')
    details.tokens=group.total
    details.cost=group.cost
    details.missing=group.unpriced
  }else if(kind==='workspace'&&workspace){
    details.name=workspace.label
    details.sub=word('work.workspaces')
    details.tokens=workspace.tokens
    details.cost=workspace.costUsd
    details.missing=workspace.unpricedTokens
    details.tools=workspace.clients
    details.models=workspace.models
  }else return
  for(const r of group?.rows||rows.filter(r=>r.projectLabel===id)){
    details.read+=r.cacheReadTokens
    details.write+=r.cacheWriteTokens
    details.output+=r.outputTokens
  }
  return details
})
const breakdown=computed(()=>{
  const d=parts.value
  if(!d)return []
  const full=measured.value
  const input=full?.input??Math.max(0,d.tokens-d.read-d.write-d.output-d.other)
  return [{id:'anatomy.input',count:input,color:'#73bdf5'},{id:'anatomy.cacheRead',count:full?.cacheRead??d.read,color:'var(--success)'},
    {id:'anatomy.cacheWrite',count:full?.cacheWrite??d.write,color:'#b394f4'},
    {id:'tooltip.output',count:full?.output??d.output,color:'#f4a073'},
    {id:'tooltip.unclassified',count:full?0:d.other,color:'var(--muted)'}].filter(x=>x.count>0)
})
const price=computed(()=>{
  const p=parts.value
  if(!p||!p.cost&&p.missing)return ['—','']
  const text=money(p.cost)
  const digits=text.search(/[\d-]/)
  return [text.slice(digits),text.slice(0,digits).trim()]
})
const context=computed(()=>{
  const row=single.value||(session.value?.review?undefined:session.value?.owner)
  return row?contextValue(row,prefs.value?.sessionContextMetric,clock.value):null
})
const members=computed(()=>{
  const group=session.value
  if(!group)return []
  return group.review?group.rows:[group.owner,...group.rows.filter(row=>row!==group.owner)]
})
const latest=computed(()=>{
  const time=session.value?.last
  return time?new Date(time).toLocaleDateString(lang.value,{year:'numeric',month:'long',day:'numeric'}):''
})
const drawerIcon=computed(()=>{
  const item=drawer.value
  if(item?.kind==='machine'){
    const type=devices.value.find(d=>d.deviceId===item.id)?.deviceKind||'desktop'
    return {class:'device-kind-icon device-kind-'+type}
  }
  if(item?.kind==='workspace')return {class:'topo-folder'}
  const mark=brandMark(parts.value?.icon,item?.kind==='model'?'model':'tool')
  return mark && {...mark,class:['row-icon',mark.class]}
})
const attributedView=computed(()=>drawer.value?.kind==='tool'||drawer.value?.kind==='model')
const related=computed(()=>{
  const key=drawer.value
  if(!key||!attributedView.value)return []
  const axis=key.kind==='tool'?'client':'model'
  return sessions.value.map(group=>({group,tokens:attributed(group,{axis,id:key.id})}))
    .filter(entry=>entry.tokens>0).sort((a,b)=>b.tokens-a.tokens).slice(0,6)
})
const maxMember=computed(()=>Math.max(1,...members.value.map(row=>row.totalTokens)))
const rows=computed(()=>{
  const model=drawer.value?.kind==='tool'||drawer.value?.axis==='model'||(drawer.value?.kind==='workspace'&&stack.value==='model')
  const colors=prefs.value?.vendorColors as Record<string,string>|undefined
  const entries=Object.entries((model?parts.value?.models:parts.value?.tools)||{}).sort((a,b)=>b[1]-a[1])
  return (attributedView.value?entries.slice(0,8):entries).map(([key,n])=>{
    return {id:key,label:model?key:(brands[key]?.name||key),value:n,kind:model?'model' as const:'tool' as const,
      color:seriesColor(key,model?'model':'client',colors)}
  })
})
const machines=computed(()=>{
  const id=drawer.value?.id
  if(!id||drawer.value?.kind!=='workspace')return []
  return devices.value.flatMap(d=>{
    const p=d.periods[period.value].projects[id]
    return p?[{id:d.deviceId,name:d.displayName,icon:d.deviceKind,tokens:p.tokens}]:[]
  })
})
function percent(n:number,total=parts.value?.tokens||0){return (total?n*100/total:0).toFixed(1)+'%'}
function scale(n:number,total=parts.value?.tokens||0){return 'scaleX('+(total?n/total:0)+')'}
function time(stamp:string) {return stamp?new Date(stamp).toLocaleTimeString(lang.value,{hour:'2-digit',minute:'2-digit',hourCycle:'h23'}):'—'}
function close(){
  drawer.value=undefined
}
watch(drawer,async next=>{
  member.value=''
  const el=panel.value
  if(!el)return
  if(next){
    stack.value='client'
    await nextTick()
    if(drawer.value!==next)return
    if(!el.matches(':popover-open'))el.showPopover()
    body.value!.scrollTop=0
  }else{
    el.hidePopover()
  }
})
watch(()=>stats.value?.historyRevision,()=>{if(drawer.value&&!parts.value)close()})
function outside(e:PointerEvent){
  if(drawer.value&&!panel.value?.contains(e.target as Node))close()
}
onMounted(()=>document.addEventListener('pointerdown',outside))
onBeforeUnmount(()=>document.removeEventListener('pointerdown',outside))
</script>
<template>
  <Teleport to="body">
    <div v-if="drawer" class="dash-drawer-scrim" @click="close"></div>
    <aside ref="panel" id="dashDrawer" class="dash-drawer" role="dialog" aria-labelledby="dashDrawerTitle"
      aria-modal="false" :data-kind="drawer?.kind==='tool'?'client':drawer?.kind" popover="manual">
      <div class="dash-drawer-head">
        <div class="dash-drawer-identity">
          <span v-if="drawer?.kind!=='day'" id="dashDrawerIcon" class="dash-drawer-icon" v-bind="drawerIcon"></span>
          <div class="dash-drawer-titles"><h3 id="dashDrawerTitle">{{ parts?.name }}</h3><div id="dashDrawerSubtitle">{{ parts?.sub }}</div></div>
        </div>
        <button id="dashDrawerClose" autofocus class="icon-button" :aria-label="t('关闭')" @click="close">×</button>
      </div>
      <div id="dashDrawerBody" ref="body" class="dash-drawer-body">
        <template v-if="parts&&drawer?.kind==='day'">
          <div class="dash-drawer-grid">
            <div class="dash-drawer-stat">
              <span class="dash-drawer-stat-k">{{ word('hero.tokens') }}</span>
              <strong class="dash-drawer-stat-v">{{ compact(parts.tokens) }}</strong>
            </div>
            <div class="dash-drawer-stat">
              <span class="dash-drawer-stat-k">{{ word('hero.cost') }}</span>
              <strong class="dash-drawer-stat-v">{{ parts.missing&&!parts.cost?'—':money(parts.cost) }}</strong>
            </div>
          </div>
          <div v-if="rows.some(r=>r.value>0)">
            <h4 class="dash-drawer-section-title">{{ word('stack.'+(drawer.axis||'client')) }}</h4>
            <div class="dash-bd-row" v-for="entry of rows.filter(row=>row.value>0)" :key="entry.id">
              <span class="dash-bd-name"><i class="tt-dot" :style="{background:entry.color}"></i><span class="dash-bd-name-text">{{ entry.label }}</span></span>
              <span class="dash-bd-bar-bg"><span class="dash-bd-bar-fill" :style="{backgroundColor:entry.color,transform:scale(entry.value)}"/></span>
              <span class="dash-bd-val">{{ compact(entry.value) }}</span><span></span>
            </div>
          </div>
        </template>
        <template v-else-if="parts && drawer">
          <button v-if="member && session" data-drawer-back="true" class="dash-drawer-back" @click="inspectMember('')">← {{ title(session) }}</button>
          <div class="dash-usage-summary">
            <div class="dash-usage-totals">
              <!-- 沿用原版的两个静态图标，Token Monitor v0.111.0，MIT。 -->
              <div class="dash-usage-cell">
                <span><svg aria-hidden="true" width="14" height="14" viewBox="0 0 24 24">
                  <path d="m2 6 10-5 10 5-10 5zM2 11.5l10 5 10-5M2 17l10 5 10-5"/>
                </svg>Tokens</span><strong>{{ compact(parts.tokens) }}</strong>
              </div>
              <div class="dash-usage-cell">
                <span><svg aria-hidden="true" width="14" height="14" viewBox="0 0 24 24">
                  <ellipse cx="10" cy="6" rx="7.5" ry="3.5"/>
                  <path d="M2.5 6v5c0 1.8 3.5 3.5 7.5 3.5M2.5 11v5c0 2 3.5 3.5 7.5 3.5M17.5 6v2"/>
                  <circle cx="17" cy="16" r="5.5"/>
                </svg>{{ word('hero.cost') }}</span><strong><small>{{ price[1] }}</small>{{ price[0] }}</strong>
              </div>
            </div>
            <div v-if="context!=null || drawer.kind!=='session'" class="dash-usage-meta">
              <template v-if="context!=null">
                <span>{{ word('sessions.context') }} <strong>{{ context }}%</strong></span>
              </template>
              <template v-else-if="drawer.kind==='machine'">
                <span>{{ word('work.sessions') }} <strong>{{ sessions.length }}</strong></span>
                <span>{{ word('work.running') }} <strong>{{ sessions.filter(x=>x.active).length }}</strong></span>
              </template>
              <template v-else-if="drawer.kind!=='session'">
                <span>{{ word('breakdown.tokenShare') }} <strong>{{ percent(parts.tokens,current?.totalTokens) }}</strong></span>
                <span v-if="!parts.other&&parts.tokens>parts.output">{{ word('hero.cacheHit') }} <strong>{{ cachePercent(parts.read,parts.tokens-parts.output) }}</strong></span>
              </template>
            </div>
          </div>
          <section v-if="breakdown.length" class="dash-drawer-composition">
            <h4>{{ word('anatomy.title') }}</h4>
            <div class="dash-ribbon">
              <span v-for="piece in breakdown" :key="piece.id" class="dash-ribbon-seg" :style="{flexGrow:piece.count,backgroundColor:piece.color}" />
            </div>
            <div class="dash-component" v-for="piece in breakdown" :key="piece.id">
              <span><i :style="{backgroundColor:piece.color}"/>{{ word(piece.id) }}</span>
              <strong class="dash-bd-val">{{ compact(piece.count) }}</strong>
              <span class="dash-bd-pct">{{ percent(piece.count,measured?.total??parts.tokens) }}</span>
            </div>
          </section>
          <section v-if="session && !single" class="dash-drawer-related">
            <h4 class="dash-member-subtitle">{{ session.owner.latestModel }}<span>{{ latest }}</span></h4>
            <div class="dash-member-head"><span>{{ word('sessions.lastActivity') }}</span><span>Tokens</span><span>{{ word('hero.cost') }}</span></div>
            <template v-for="(r,i) of members" :key="r.client+':'+r.sessionId">
              <h4 v-if="!session.review && i===1" class="dash-member-group">{{ word('sessions.subagent') }} · {{ members.length-1 }}</h4>
              <button class="dash-drawer-member-row" :data-drawer-member-idx="i" @click="inspectMember(r.sessionId)">
                <span class="dash-member-info">
                  <span class="dash-drawer-member-title">{{ sessionName(r) }}</span>
                  <span v-if="session.review" class="dash-member-project">{{ r.projectLabel }}</span>
                  <span class="dash-member-activity">{{ time(r.lastUsedAt) }}
                    <span><i :style="{transform:scale(r.totalTokens,maxMember),background:seriesColor(r.client,'client')}"/></span>
                  </span>
                </span>
                <span>{{ compact(r.totalTokens) }}</span><span class="dash-drawer-member-cost">{{ r.unpricedTokens&&!r.costUsd?'—':money(r.costUsd) }}</span>
              </button>
            </template>
          </section>
          <template v-else-if="!session">
            <section v-if="rows.length" class="dash-drawer-related">
              <h4>{{ word(drawer.kind==='workspace'?'breakdown.title':drawer.kind==='tool'?'stack.model':'stack.client') }}
                <Segment v-if="drawer.kind==='workspace'" class="seg seg--sm">
                  <button class="seg-btn" data-workspace-axis="client" :aria-pressed="stack==='client'" :class="{active:stack==='client'}" @click="stack='client'">{{ word('stack.client') }}</button>
                  <button class="seg-btn" data-workspace-axis="model" :aria-pressed="stack==='model'" :class="{active:stack==='model'}" @click="stack='model'">{{ word('stack.model') }}</button>
                </Segment>
              </h4>
              <component v-for="entry of rows" :key="entry.id" :is="attributedView?'button':'div'" class="dash-bd-row"
                :data-related-id="attributedView?entry.id:undefined"
                :data-related-kind="attributedView?(entry.kind==='tool'?'client':'model'):undefined"
                @click="attributedView&&(drawer={kind:entry.kind,id:entry.id})">
                <span class="dash-bd-name"><i :style="{backgroundColor:entry.color}"/><span class="dash-bd-name-text">{{ entry.label }}</span></span>
                <span class="dash-bd-bar-bg"><span class="dash-bd-bar-fill" :style="{transform:scale(entry.value),backgroundColor:entry.color}"/></span>
                <span class="dash-bd-val">{{ compact(entry.value) }}</span><span class="dash-bd-pct">{{ percent(entry.value) }}</span>
              </component>
            </section>
            <section v-if="machines.length" class="dash-drawer-related">
              <h4>{{ word('work.devices') }}</h4>
              <div v-for="d of machines" :key="d.id" class="dash-bd-row">
                <span class="dash-bd-name"><span class="device-kind-icon" :class="'device-kind-'+d.icon"/><span class="dash-bd-name-text">{{ d.name }}</span></span>
                <span class="dash-bd-bar-bg"><span class="dash-bd-bar-fill" :style="{transform:scale(d.tokens),backgroundColor:'currentColor'}"/></span>
                <span class="dash-bd-val">{{ compact(d.tokens) }}</span><span class="dash-bd-pct">{{ percent(d.tokens) }}</span>
              </div>
            </section>
            <section v-if="related.length" class="dash-drawer-related">
              <h4>{{ word('breakdown.sessions') }}</h4>
              <button v-for="{group,tokens} of related" :key="group.key" class="drawer-split" :data-related-session="group.key"
                @click="drawer={kind:'session',id:group.key}">
                <span class="dash-bd-name-text">{{ title(group) }}</span><span class="dash-bd-val">{{ compact(tokens) }}</span>
              </button>
            </section>
          </template>
        </template>
      </div>
    </aside>
  </Teleport>
</template>
