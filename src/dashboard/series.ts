import type { DayRecord } from './calendar'
import { brands } from '../presentation/brandColors'
import { visibleColor } from './topology'

export type Axis='client'|'model'
export type Mode='bars'|'kline'|'intraday'
export type Measure='tokens'|'cost'|'speed'
export type Reading={tokens:number;cost:number;unpricedTokens:number}
export type DayRow=Reading&{date:string;series:Record<string,Reading>}
export interface Point {
  date:string
  complete:boolean
  total:number
  parts:Record<string,number>
  samples?:{value:number;minute:number}[]
  interval?:string
}
export const shortKey=(day:string)=>day.includes('-')?Number(day.slice(5,7))+'/'+Number(day.slice(8,10)):day

// 按显示中的模型系列识别配色。未知型号仍从现有六种备用色中稳定选择。
const companies:[string,RegExp][]=[
  ['cursor',/^(cursor-)?auto$/],['ernie',/(^|\/)ernie($|[-_.:\s])/],
  ['claude',/sonnet|opus|haiku|claude|anthropic/],
  ['codex',/gpt|codex|openai|^o[134]($|-)|o[134]-(?:mini|pro|preview)/],
  ['gemini',/gemini|google|gemma/],['xai',/grok|xai/],['deepseek',/deepseek/],
  ['nvidia',/nvidia|nemotron/],['meta',/llama|meta|\bmuse-(spark|wonder|glimmer|image|voice)\b/],
  ['mistral',/mistral|codestral|mixtral/],['qwen',/qwen|qwq|qmodel|qvq/],
  ['kimi',/moonshot|kimi|k2d6-agent|(?:^|[^a-z0-9])k[23](?:$|[^a-z0-9])/],
  ['zai',/zhipu|z\.ai|\bzai\b|\bglm-|chatglm/],['cohere',/command-r|cohere/],
  ['xiaomi',/xiaomi|mimo/],['minimax',/minimax|\babab/],['doubao',/doubao|\bseed(?:$|-)/],
  ['stepfun',/stepfun|step-/],['hunyuan',/hunyuan|hy\d/],['devin',/devin|cognition|^swe[_-]/],
  ['thinkingmachines',/thinking[ -]?machines|inkling/],['opencode',/^big-pickle$/],
]
const fallback=['#6ab4f0','#5fbf8a','#a57df0','#d97bc4','#f0d66a','#f06a7b']
export function seriesColor(id:string,axis:Axis,overrides?:Record<string,string>){
  const name=id.toLowerCase()
  const key=axis==='client'?id:companies.find(([,test])=>test.test(name))?.[0]
  if(key)return visibleColor(overrides?.[key]||brands[key]?.color||brands.default.color)
  let n=0
  for(let i=0;i<name.length;i++)n=(Math.imul(n,31)+name.charCodeAt(i))|0
  return fallback[Math.abs(n)%fallback.length]
}
export const seriesName=(id:string,axis:Axis)=>axis==='model'?id:brands[id]?.name||id

const blank=():Reading=>({tokens:0,cost:0,unpricedTokens:0})
function accumulate(total:Reading,entry:Reading){
  total.tokens+=entry.tokens
  total.cost+=entry.cost
  total.unpricedTokens+=entry.unpricedTokens
}
export function historyRows(rows:DayRecord[],axis:Axis):DayRow[]{
  return rows.map(day=>{
    const series:Record<string,Reading>=Object.create(null)
    if(axis==='model')Object.assign(series,day.perModel)
    else for(const [name,item] of Object.entries(day.perClient)){
      // 老设备曾将同一工具按 CLI 名上报。图例、筛选和当日明细需使用同一别名。
      const id=name==='antigravity-cli'?'antigravity':name
      accumulate(series[id]??=blank(),item)
    }
    return {date:day.date,tokens:day.tokens,cost:day.cost,unpricedTokens:day.unpricedTokens,series}
  })
}
export function selectHistory(rows:DayRow[],selected:Set<string>):DayRow[]{
  if(!selected.size)return rows
  return rows.map(day=>{
    const next:DayRow={...blank(),date:day.date,series:Object.create(null)}
    for(const [key,item] of Object.entries(day.series)){
      if(!selected.has(key))continue
      next.series[key]=item
      accumulate(next,item)
    }
    return next
  })
}

export function dailyWindow(history:DayRow[],range:string,today:string){
  if(!history.length)return []
  const day=86400000
  const last=Math.max(Date.parse(today),Date.parse(history.at(-1)!.date))
  const first=range==='all'?Date.parse(history[0].date):last-(Number(range)-1)*day
  const byDay=new Map(history.map(row=>[row.date,row]))
  return Array.from({length:1+(last-first)/day},(_,i)=>{
    const date=new Date(first+day*i).toISOString().slice(0,10)
    return {date,data:byDay.get(date)}
  })
}
export function usagePoints(window:ReturnType<typeof dailyWindow>,metric:'tokens'|'cost'):Point[]{
  return window.map(({date,data})=>({
    date,complete:!!data,total:data?.[metric]??0,
    parts:Object.fromEntries(Object.entries(data?.series??{}).map(([k,v])=>[k,v[metric]]))
  }))
}
export function sums(points:Point[]){
  const byName=new Map<string,number>()
  for(const point of points)for(const [k,n] of Object.entries(point.parts))byName.set(k,(byName.get(k)||0)+n)
  return [...byName].sort(([a,x],[b,y])=>y-x||a.localeCompare(b))
}

type Sample={key:string|number;value:number}
export type Candle={date:string;end:string;length:number;count:number;values?:{open:Sample;close:Sample;high:Sample;low:Sample}}

// 从末日向前分组，保留最左边不足整组的日期。空日占据横轴，但不充当开盘或最低值。
export function candles(points:Point[],width:number,speed:boolean):Candle[]{
  const slots=Math.max(8,Math.round((width-70)/24))
  const size=speed?1:points.length<=10?2:Math.max(3,Math.round(points.length/slots))
  const result:Candle[]=[]
  for(let stop=points.length;stop>0;stop-=size){
    const start=Math.max(0,stop-size)
    const data:Sample[]=[]
    for(let i=start;i<stop;i++){
      const point=points[i]
      if(!point.complete)continue
      if(speed){
        for(const p of point.samples??[])data.push({key:p.minute,value:p.value})
      }else data.push({key:point.date,value:point.total})
    }
    const candle:Candle={date:points[start].date,end:points[stop-1].date,length:stop-start,count:data.length}
    if(data.length){
      const open=data[0]
      let high=open,low=open
      for(const s of data){
        if(s.value>high.value)high=s
        if(s.value<low.value)low=s
      }
      candle.values={open,close:data[data.length-1],high,low}
    }
    result.push(candle)
  }
  return result.reverse()
}
