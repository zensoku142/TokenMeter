import { computed, shallowRef, watch } from 'vue'
import { brands, clientColor, modelBrand } from '../presentation/brandColors'
import type { Rail } from '../presentation/flow'
import { topName, sessionExpiry, type SessionGroup } from './sessions'
import { useView, type Detail, type Session } from './view'

type Totals=Record<string,number>
export interface Station {
  key:string
  name:string
  value:number
  cost:number
  missing?:number
  detail:Detail
  icon?:string
  note?:string
  speed?:number
  meta?:string
  session?:SessionGroup
  clients?:Totals
  colors?:string[]
  active?:number
  stale?:boolean
  selected?:boolean
  connected?:boolean
}

function workspace(label:string) {
  const name=label.trim().normalize().toLowerCase().normalize()
  return name?'ws:'+name:''
}
function endpoint(s:SessionGroup){
  if(s.review)return 'session-group:codex-auto-review'
  return s.rows.length===1?s.key:'session-group:subagents:'+s.key
}
function running(row:Session,time:number){return !row.turnEnded&&!!sessionExpiry(row,time)}

export function visibleColor(color:string){
  if(!/^#[a-f\d]{6}$/i.test(color))return color
  const n=parseInt(color.slice(1),16)
  const rgb=[n>>16,n>>8&255,n&255]
  if(rgb[0]*.2126+rgb[1]*.7152+rgb[2]*.0722>=42)return color
  return 'rgb('+rgb.map(v=>Math.round(v*.38+127.1)).join(', ')+')'
}

// 项目用量条中每一段保留自己的颜色和份额，交界过渡不能盖掉很小的来源。
export function projectPaint(values:Totals,colors:Record<string,string>|undefined){
  const sorted=Object.entries(values).filter(([,v])=>v>0).sort((a,b)=>b[1]-a[1]||a[0].localeCompare(b[0]))
  const total=sorted.reduce((v,entry)=>v+entry[1],0)
  if(!total)return 'transparent'
  const paints=sorted.map(([id])=>clientColor(id,colors))
  if(sorted.length===1)return paints[0]
  let start=0
  const stops=sorted.map(([,n],index)=>{
    const width=100*n/total
    const blend=(neighbor:number)=>Math.min(1.5,width/2,50*(sorted[neighbor]?.[1]??0)/total)
    const a=start+blend(index-1),b=start+width-blend(index+1)
    start+=width
    return paints[index]+' '+a.toFixed(2)+'% '+b.toFixed(2)+'%'
  })
  return 'linear-gradient(90deg,'+stops.join(',')+')'
}

// 保留仍在工作的项目相位。新增活动只插入当前最长的空档，避免整列一起跳动。
export function staggered(previous:Map<string,number>,keys:string[]){
  const next=new Map<string,number>()
  const add:string[]=[]
  for(const key of keys.sort()){
    const old=previous.get(key)
    if(old==null)add.push(key)
    else next.set(key,old)
  }
  if(!next.size){
    add.forEach((key,i)=>next.set(key,i/Math.max(4,add.length)))
    return next
  }
  const slots=[...next.values()].sort((a,b)=>a-b)
  for(const key of add){
    let gap=0,at=0
    slots.forEach((x,i)=>{
      const span=(slots[i+1]??slots[0]+1)-x
      if(span>gap){gap=span;at=i}
    })
    const val=(slots[at]+gap/2)%1
    next.set(key,val)
    slots.splice(val<slots[at]?0:at+1,0,val)
  }
  return next
}

export function trace(routes:Rail[],node:Station) {
  const ids=new Set<string>([node.key])
  const paths=new Set<string>()
  const add=(r:Rail)=>{ids.add(r.from);ids.add(r.to);paths.add(r.id)}
  // 同一分组跨多个工作区时仅经过当前端点，不能借相邻分支扩散到其他会话。
  const direct=routes.filter(r=>r.from===node.key||r.to===node.key)
  direct.forEach(add)
  if(node.detail.kind==='machine'){
    for(const row of routes)if(row.hop===2&&ids.has(row.from))add(row)
  }else if(node.detail.kind==='session'||node.detail.kind==='model'){
    for(const row of routes)if(row.hop===1&&ids.has(row.to))add(row)
  }
  return {ids,paths}
}

export function useTopology(){
  const {current,device,devices,period,velocity,projects,sessions,prefs,clock,completeSessions,title,word,lang}=useView()
  const mode=computed(()=>prefs.value?.dashboardFlowMode==='stagger'?'stagger':'sync')
  const palette=computed(()=>prefs.value?.vendorColors as Record<string,string>|undefined)
  const color=(key:string)=>{
    return visibleColor(clientColor(key,palette.value))
  }
  const graph=computed(()=>{
    const p=current.value
    const detailed=!!(sessions.value.length||projects.value.length)
    const stations:Station[]=[],ends:Station[]=[]
    const hubs=new Map<string,Station>()
    const linkedWorkspaces=new Set<string>()
    const hosts=device.value?[device.value]:devices.value
    const local=hosts.find(h=>h.isLocal)
    const time=clock.value
    const first=new Map<string,Rail>()
    const second:Rail[]=[]
    const scope=hosts.slice(0,32)
    const active=sessions.value.filter(group=>group.active)
    let recentProject='',recentRank=-1
    for(const group of sessions.value)for(const row of group.rows){
      if(!row.projectLabel)continue
      const rank=(running(row,time)?time+1:0)+(Date.parse(row.lastUsedAt)||0)
      if(rank>=recentRank){recentRank=rank;recentProject=row.projectLabel}
    }
    for(const d of scope){
      const summary=d.periods[period.value]
      const speed=d.isLocal?velocity.value?.sample?.speed:0
      const recent=d.isLocal?recentProject:''
      const rate=speed?Math.round(speed)+' tok/s':''
      stations.push({key:d.deviceId,name:d.displayName,value:summary.totalTokens,cost:summary.costUsd,
        clients:summary.clients,missing:summary.unpricedTokens,active:d.isLocal?active.length:0,icon:d.deviceKind,
        stale:d.stale,selected:d===device.value,speed,note:rate||recent,meta:recent,detail:{kind:'machine',id:d.deviceId}})
    }
    const addSource=(id:string,hub:Station,tokens:number)=>{
      const key='d2h:'+id+'->'+hub.key
      if(first.has(key))return
      const palette=hub.colors
      first.set(key,{id:key,hop:1,from:id,to:hub.key,tokens,share:0,shift:0,active:!!hub.active,
        color:palette?.[0]||color(hub.icon||''),palette})
    }
    if(detailed){
      for(const project of projects.value){
        const key=workspace(project.label)
        if(!key)continue
        const other=hubs.get(key)
        if(other){
          other.value+=project.tokens
          other.cost+=project.costUsd
          other.missing=(other.missing||0)+project.unpricedTokens
          for(const [tool,n] of Object.entries(project.clients))other.clients![tool]=(other.clients![tool]||0)+n
          other.icon=topName(other.clients!)
        }else hubs.set(key,{key,name:project.label,icon:topName(project.clients),clients:{...project.clients},
          value:project.tokens,cost:project.costUsd,missing:project.unpricedTokens,
          meta:local?.displayName,detail:{kind:'workspace',id:project.label}})
      }
      for(const s of sessions.value){
        const counted=new Set<string>()
        for(const row of s.rows){
          const key=workspace(row.projectLabel)
          if(!key)continue
          linkedWorkspaces.add(key)
          let h=hubs.get(key)
          if(!h){
            // 跨日续聊可能只有活动标记，不能把昨天的账目转到今天。
            h={key,name:row.projectLabel,icon:row.client,clients:{[row.client]:0},value:0,cost:0,meta:local?.displayName,
              detail:{kind:'workspace',id:row.projectLabel}}
            hubs.set(key,h)
          }
          if(!s.active||!running(row,time))continue
          if(!counted.has(key))h.active=(h.active||0)+1
          counted.add(key)
          const c=color(row.client)
          h.colors??=[]
          if(!h.colors.includes(c))h.colors.push(c)
        }
      }
    }else if(p){
      for(const [id,n] of Object.entries(p.clients))hubs.set('tool:'+id,{key:'tool:'+id,name:brands[id]?.name||id,
        icon:id,value:n,cost:p.clientCosts[id],missing:p.clientUnpricedTokens?.[id],detail:{kind:'tool',id}})
    }
    const ranked=[...hubs.values()].sort((a,b)=>(b.active||0)-(a.active||0)||b.value-a.value)
    const middle=ranked.slice(0,32)
    const visible=new Map(middle.map(h=>[h.key,h]))
    middle.forEach(h=>h.colors?.sort())
    if(detailed){
      for(const s of sessions.value){
        if(ends.length>=40)break
        const key=endpoint(s)
        const totals=new Map<string,Rail>()
        let standalone=false
        for(const row of s.rows){
          const source=workspace(row.projectLabel)
          if(!source)standalone=true
          const h=visible.get(source)
          if(!h)continue
          const id='h2e:'+source+'->'+key
          const entry=totals.get(id)??{id,hop:2,from:source,to:key,tokens:0,share:0,active:false,shift:0,color:color(s.owner.client)}
          entry.tokens+=row.totalTokens
          entry.active ||= running(row,time)
          if(entry.active)entry.speed=1
          totals.set(id,entry)
        }
        if(!standalone&&!totals.size)continue
        second.push(...totals.values())
        ends.push({key,connected:!!totals.size,name:title(s),value:s.total,cost:s.cost,missing:s.unpriced,icon:s.owner.client,
          session:s,active:Number(s.active),note:s.owner.latestModel,meta:[local?.displayName,s.review?'':s.owner.projectLabel].filter(Boolean).join(' · '),
          detail:{kind:'session',id:s.key}})
      }
      // 项目汇总可能没有会话归属。首段按所有会话关联，不受末列 40 条的展示上限影响。
      if(local)for(const key of linkedWorkspaces){
        const hub=visible.get(key)
        if(hub)addSource(local.deviceId,hub,hub.value)
      }
    }else if(p){
      for(const d of scope)for(const h of middle){
        const n=d.periods[period.value].clients[h.detail.id]
        if(n)addSource(d.deviceId,h,n)
      }
      // 远端可能只给了两个独立排行。第二段必须有工具和模型的联合小计才能连线。
      for(const [id,n] of Object.entries(p.models).sort((a,b)=>b[1]-a[1]).slice(0,40)){
        const key='model:'+id
        const owners:Totals={}
        for(const h of middle){
          const used=p.clientModels?.[h.detail.id]?.[id]
          if(!used)continue
          owners[h.detail.id]=used
          second.push({id:'h2e:'+h.key+'->'+key,hop:2,from:h.key,to:key,tokens:used,share:used/(n||1),
            active:false,shift:0,color:color(h.detail.id)})
        }
        const client=topName(owners)||topName(p.clients)
        ends.push({key,name:id,connected:true,value:n,note:client,icon:modelBrand(id),cost:p.modelCosts[id],
          missing:p.modelUnpricedTokens?.[id],detail:{kind:'model',id}})
      }
    }
    const max=Math.max(1,...Array.from(first.values(),r=>r.tokens))
    for(const r of first.values())r.share=r.tokens/max
    const total=ends.reduce((sum,x)=>sum+x.value,0)
    if(detailed)for(const r of second)r.share=r.tokens/(total||1)
    const columns=[
      {kind:'device',list:'devices',label:'colDevices',rows:stations,count:stations.length},
      {kind:'hub',list:'hubs',label:detailed?'colWorkspaces':'colTools',rows:middle,count:middle.length},
      {kind:'endpoint',list:'endpoints',label:detailed?'colSessions':'colModels',rows:ends,
        count:detailed?(!completeSessions.value?'—':sessions.value.filter(s=>!s.review).length.toLocaleString(lang.value)):ends.length},
    ]
    return {columns,paths:[...first.values(),...second],active:ranked.filter(h=>h.active).map(h=>h.key),
      empty:!hubs.size&&!ends.length&&!p?.totalTokens,maximum:Math.max(1,...middle.map(h=>h.value))}
  })
  const offsets=shallowRef(new Map<string,number>())
  watch([graph,mode],([data,preset])=>{
    offsets.value=preset==='sync'?new Map():staggered(offsets.value,data.active)
  },{immediate:true})
  const paths=computed(()=>graph.value.paths.map(p=>{
    const offset=offsets.value.get(p.hop===1?p.to:p.from)
    return offset==null||!p.active?p:{...p,shift:-1-offset}
  }))
  const phases=computed(()=>{
    const byKey=new Map<string,number|null>()
    for(const r of paths.value){
      if(!r.active)continue
      for(const id of [r.from,r.to])byKey.set(id,byKey.has(id)&&byKey.get(id)!==r.shift?null:r.shift)
    }
    return byKey
  })
  return {graph,paths,mode,phases,color,word}
}
