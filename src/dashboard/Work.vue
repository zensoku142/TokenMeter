<script setup lang="ts">
import { brandMark } from '../presentation/marks'
import { computed, ref } from 'vue'
import { useView, type Session } from './view'
import { brands, clientColor } from '../presentation/brandColors'
import { projectPaint } from './topology'
import { attributed } from './sessions'
import Segment from './Segment.vue'
import SessionMark from './SessionMark.vue'
import ContextMeter from './ContextMeter.vue'

const {word,sessions,running,busyProjects,title,groupHint,device,deviceId,devices,period,projects,drawer,compact,money,current,prefs,stats,highlight}=useView()
const modes=['sessions','running','workspaces','devices'] as const
const mode=ref<typeof modes[number]>('sessions')
const heading=computed(()=>word('work.'+(mode.value==='running'?'sessions':mode.value)))
const visible=computed(()=>mode.value==='running'?running.value:sessions.value)
const hosts=computed(()=>devices.value.map(d=>{
  const usage=d.periods[period.value]
  const total=stats.value?.periods[period.value].totalTokens||0
  const platform=d.platform==='darwin'?'macOS':d.platform==='win32'?'Windows':d.platform
  const active=Object.values(usage.sessions).reduce<Session|undefined>((last,s)=>
    !last||s.lastUsedAt.localeCompare(last.lastUsedAt)>0?s:last,undefined)
  return {...d,note:active?.projectLabel||platform,share:total?usage.totalTokens/total:0}
}))
function switchDevice(id:string){
  if(devices.value.length>1&&id!==deviceId.value)deviceId.value=id
  else drawer.value={kind:'machine',id}
}
const summary=computed(()=>{
  if(!visible.value.length && mode.value==='running')return word('work.emptyRunning')
  if(!visible.value.length && mode.value==='sessions')return word('work.emptySessions')
  if(!projects.value.length && mode.value==='workspaces')return word('work.emptyWorkspaces')
  if(running.value.length)return word('fleet.activeAgents',{count:running.value.length})
  if(devices.value.length>1)return devices.value.filter(d=>!d.stale).length+'/'+devices.value.length
  return sessions.value.length||word('work.emptySessions')
})
// 总览是最近记录的摘要，上方计数仍来自完整分组。
const maximum=12
const percent=(n:number,total=current.value?.totalTokens||1)=>Math.round(n/Math.max(1,total)*100)+'%'
const providerColor=(id:string)=>clientColor(id,prefs.value?.vendorColors as Record<string,string>|undefined)
const paint=(totals:Record<string,number>)=>projectPaint(totals,prefs.value?.vendorColors as Record<string,string>|undefined)
function shares(clients:Record<string,number>) {
  return Object.entries(clients).sort((a,b)=>b[1]-a[1])
}
</script>
<template>
  <section class="dash-glass-card dash-work-col">
    <div class="dash-section-head">
      <div class="dash-work-heading">
        <h2 id="dashWorkTitle" class="dash-section-title">{{ heading }}</h2>
        <span id="dashWorkSummary" class="dash-surface-sub">{{ summary }}</span>
      </div>
      <Segment class="seg seg--sm" data-control="workMode">
        <button v-for="id in modes" :key="id" class="seg-btn" :class="{active:mode===id}" :data-work="id"
          :aria-pressed="mode===id" @click="mode=id">{{ word(id==='sessions'?'work.all':'work.'+id) }}</button>
      </Segment>
    </div>
    <div id="dashWorkPanel" class="dash-work-list">
      <div v-if="mode==='workspaces'?!projects.length:mode!=='devices'&&!visible.length" class="dash-ghost-list" aria-hidden="true">
        <div v-for="i in 4" :key="i" class="dash-session-row is-ghost">
          <span class="dash-session-brand ghost-fill"></span>
          <span class="dash-session-body"><i class="ghost-bar"/><i class="ghost-bar"/></span>
          <span class="dash-session-metrics"><i class="ghost-bar"/><i class="ghost-bar"/></span>
        </div>
      </div>
      <template v-else-if="mode==='sessions'||mode==='running'">
        <button v-for="s in visible.slice(0,maximum)" :key="s.key" class="dash-session-row" :data-session-key="s.key"
          :class="['state-'+s.state,{'is-linked':highlight&&attributed(s,highlight)>0}]" @click="drawer={kind:'session',id:s.key}">
          <SessionMark :row="s" />
          <span class="dash-session-body">
            <span class="dash-session-title"><span class="dash-session-title-text">{{ title(s) }}</span></span>
            <span class="dash-session-sub">
              <span class="dash-session-meta-text">
                <template v-if="devices.length>1 && !device">
                  <span class="dash-session-dev-icon device-kind-icon" :class="'device-kind-'+devices[0].deviceKind"></span>
                  <span>{{ devices[0].displayName }}</span><span class="dash-meta-dot">·</span>
                </template>
                <template v-if="!s.review && s.owner.projectLabel">
                  <span>{{ s.owner.projectLabel }}</span><span class="dash-meta-dot">·</span>
                </template>
                <span>{{ s.owner.latestModel }}</span>
                <template v-if="s.owner.reasoningEffort">
                  <span class="dash-meta-dot">·</span><span class="dash-session-effort">{{ s.owner.reasoningEffort }}</span>
                </template>
              </span>
              <span v-if="groupHint(s)" class="dash-session-badge">{{ groupHint(s) }}</span>
              <ContextMeter v-if="!s.review" :row="s.owner"/>
            </span>
          </span>
          <span class="dash-session-metrics">
            <strong class="dash-row-tokens">{{ compact(s.total) }}</strong>
            <span class="dash-row-cost">{{ s.unpriced&&!s.cost?'—':money(s.cost) }}</span>
          </span>
        </button>
      </template>
      <template v-else-if="mode==='workspaces'">
        <button v-for="p in projects.slice(0,maximum)" :key="p.label" class="dash-project-row" :data-ws-key="p.label.toLowerCase()" @click="drawer={kind:'workspace',id:p.label}">
          <span class="dash-project-body">
            <span class="dash-project-line">
              <span class="dash-session-title">
                <span class="dash-session-title-text">{{ p.label }}</span>
                <span v-if="busyProjects.has(p.label)" class="dash-live-chip">{{ word('fleet.activeAgents',{count:busyProjects.get(p.label)!}) }}</span>
              </span>
              <strong class="dash-row-tokens">{{ compact(p.tokens) }}</strong>
            </span>
            <span class="dash-project-line">
              <span class="dash-client-marks">
                <span v-for="[client,tokens] of shares(p.clients)" :key="client" class="dash-client-share"
                  :title="brands[client]?.name||client">
                  <i :style="{backgroundColor:providerColor(client)}"></i>
                  <span class="row-icon" v-bind="brandMark(client)" />
                  <span>{{ percent(tokens,p.tokens) }}</span>
                </span>
              </span>
              <span class="dash-row-cost">{{ p.unpricedTokens&&!p.costUsd?'—':money(p.costUsd) }}</span>
            </span>
            <span class="dash-project-bar">
              <span class="dash-project-bar-fill" :style="{width:'100%',transformOrigin:'left',transform:'scaleX('+(p.tokens/Math.max(1,projects[0].tokens)).toFixed(4)+')',background:paint(p.clients)}"/>
            </span>
          </span>
        </button>
      </template>
      <template v-else>
        <button v-for="item in hosts" :key="item.deviceId" class="dash-machine-row dash-device-row" :data-device-id="item.deviceId"
          :class="{'is-selected':item.deviceId===deviceId,'is-stale':item.stale}" @click="switchDevice(item.deviceId)">
          <span class="dash-session-lead">
            <span class="device-kind-icon" :class="'device-kind-'+item.deviceKind" />
            <span class="dash-session-live-ring" :class="{stale:item.stale,running:item.isLocal&&running.length}"></span>
          </span>
          <span class="dash-session-body">
            <span class="dash-session-title">
              <span class="dash-session-title-text">{{ item.displayName }}</span>
              <span v-if="item.isLocal" class="dash-session-badge">{{ word('fleet.local') }}</span>
            </span>
            <span class="dash-session-sub">{{ item.note }}</span>
            <span class="dash-project-bar"><span class="dash-project-bar-fill" :style="{width:Math.max(.02,item.share)*100+'%'}"></span></span>
          </span>
          <span class="dash-session-metrics">
            <strong class="dash-row-tokens">{{ compact(item.periods[period].totalTokens) }}</strong>
            <span class="dash-row-cost">{{ Math.round(item.share*100) }}%</span>
          </span>
        </button>
      </template>
    </div>
  </section>
</template>
