import { brands } from '../presentation/brandColors'
import { visibleColor } from './topology'
import { topName } from './sessions'
import type { MonitorData } from './bridge'

export type DayRecord=MonitorData['history']['daily'][number]
export type Metric='tokens'|'cost'
export type Calendar=ReturnType<typeof calendar>
export type Square=Calendar['days'][number]
export type Tool={key:string;label:string;color:string}

const englishMonth=new Intl.DateTimeFormat('en-US',{timeZone:'UTC',month:'short'})
export const monthText=(key:string,lang:string)=>lang.startsWith('zh')?Number(key.slice(5,7))+'月':englishMonth.format(Date.parse(key.slice(0,7)+'-01'))
export function shortDate(date:string,lang:string){
  const day=Number(date.slice(8,10))
  const month=monthText(date,lang)
  return lang.startsWith('zh')?month+day+'日':month+' '+day
}
export function leadingTool(item:DayRecord,custom?:Record<string,string>):Tool|undefined{
  const key=topName(Object.fromEntries(Object.entries(item.perClient).map(([k,v])=>[k,v.tokens])))
  if(!key||!item.perClient[key].tokens)return
  return {key,label:brands[key]?.name||key,color:visibleColor(custom?.[key]||brands[key]?.color||'#141421')}
}

export function calendar(rows:DayRecord[],today:string,metric:Metric,lang:string,custom?:Record<string,string>){
  const end=Date.parse(today)
  const current=new Date(end)
  const start=Date.UTC(current.getUTCFullYear(),current.getUTCMonth()-11,1)
  // 账本的日期已按本地日切分。在日期键上用 UTC 计算网格，夏令时不会改变列、行。
  const step=86400000
  const first=start-new Date(start).getUTCDay()*step
  const count=Math.round((end-first)/step)+1
  const indexed=new Map(rows.map(row=>[row.date,row]))
  const formatter=new Intl.DateTimeFormat(lang,{dateStyle:'long',timeZone:'UTC'})
  let active=0,sum=0
  const months:{column:number;text:string;key:string}[]=[]
  const days=Array.from({length:count},(_,i)=>{
    const stamp=first+i*step
    const date=new Date(stamp).toISOString().slice(0,10)
    const column=Math.floor(i/7)
    const data=indexed.get(date)
    if(date.endsWith('-01'))months.push({column,text:monthText(date,lang),key:date.slice(0,7)})
    // 首周的上月记录可以查看，日均只包含本期实际活跃的天数。
    if(stamp>=start&&data&&(data.tokens||data.cost)){
      active++
      sum+=data[metric]
    }
    return {date,column,row:i%7,data,level:data?(metric==='cost'?data.costIntensity:data.tokenIntensity):0,
      tool:data?leadingTool(data,custom):undefined,
      aria:data?formatter.format(stamp):undefined}
  })
  return {days,months,weeks:Math.ceil(count/7),active,average:active?sum/active:0}
}
