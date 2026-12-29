import type { Session, Period } from './view'
import { overviewDay } from '../overview'

export interface SessionGroup {
  key: string
  owner: Session
  rows: Session[]
  review: boolean
  active: boolean
  state: keyof typeof priority
  total: number
  cost: number
  unpriced: number
  last: number
}

const priority={running:0,waiting:1,ended:2,idle:3}
const lifetime=10*60*1000

// lastUsedAt 已合并日志时间和该时段内有效的活动时间，不再用较早的心跳覆盖它。
export function sessionExpiry(row:Session,now:number) {
  const at=Date.parse(row.lastUsedAt)
  return !row.archived&&at>0&&at<=now&&now-at<=lifetime ? at+lifetime+1 : 0
}
function stateOf(row:Session,now:number):SessionGroup['state'] {
  if(!sessionExpiry(row,now))return 'idle'
  if(row.turnEnded)return 'ended'
  return row.client==='codex'&&row.waitingForInput?'waiting':'running'
}

// 跨日恢复只能补充活动标记，上一天消耗的 Token 和费用保留在原统计日。
export function groupSessions(selected:Period, all:Period|undefined, today:boolean, now:number) {
  const rows=new Map(Object.entries(selected.sessions))
  if(today && all && selected!==all){
    const date=overviewDay(new Date(now))
    for(const [id,s] of Object.entries(all.sessions)){
      if(rows.has(id)||!s.lastActivityMs||s.lastActivityMs>now||s.turnEnded||!sessionExpiry(s,now))continue
      if(overviewDay(new Date(s.lastActivityMs))!==date)continue
      rows.set(id,{...s,models:{},totalTokens:0,inputTokens:0,outputTokens:0,cacheReadTokens:0,cacheWriteTokens:0,costUsd:0,unpricedTokens:0})
    }
  }
  const groups=new Map<string,SessionGroup>()
  for(const [key,row] of rows){
    const parent=row.parentSessionId && rows.get(row.client+':'+row.parentSessionId)
    const review=row.sessionKind==='background-review'
    const owner=parent||row
    const id=review?'review:'+row.client:parent?row.client+':'+parent.sessionId:key
    let group=groups.get(id)
    if(!group){
      group={key:id,owner,review,rows:[],active:false,state:stateOf(owner,now),total:0,cost:0,unpriced:0,last:0}
      groups.set(id,group)
    }
    group.rows.push(row)
    group.total+=row.totalTokens
    group.cost+=row.costUsd
    group.unpriced+=row.unpricedTokens
    group.last=Math.max(group.last,Date.parse(row.lastUsedAt)||0)
    const state=stateOf(row,now)
    // 子代理仍在执行时整组处于运行中。全部停止后沿用主会话的结束状态。
    if(state==='running'||state==='waiting'&&group.state!=='running')group.state=state
    group.active=priority[group.state]<priority.ended
  }
  return [...groups.values()].sort((a,b)=>priority[a.state]-priority[b.state]||b.last-a.last||b.total-a.total||a.owner.title.localeCompare(b.owner.title))
}

export function contextValue(row:Session,metric:unknown,now:number) {
  if(!row.contextWindow||!row.contextTokens||!sessionExpiry(row,now))return null
  // 先取整剩余量，已用量取补数，恰好半格时两边相加也等于 100。
  const remaining=Math.max(0,Math.round((1-row.contextTokens/row.contextWindow)*100))
  return metric==='remaining'?remaining:100-remaining
}
export function topName(counts:Record<string,number>) {
  let best=''
  for(const key of Object.keys(counts))if(!best || counts[key]>counts[best])best=key
  return best
}

// 临近 100% 保留小数；还有未命中时不能读作全部命中。
export function cachePercent(read:number,prompt:number) {
  if(prompt<=0)return ''
  const ratio=read/prompt*100
  if(ratio>=100)return '100%'
  if(ratio>=99.95)return '>99.9%'
  return (ratio>=99.5?ratio.toFixed(1):Math.round(ratio))+'%'
}

// 子代理和后台组可能跨多个模型，归因只加当前选中的部分。
export function attributed(group:SessionGroup,key:{axis:'client'|'model';id:string}){
  return group.rows.reduce((n,row)=>n+(key.axis==='client'
    ?row.client===key.id?row.totalTokens:0
    :row.models[key.id]||0),0)
}
