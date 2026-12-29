import { computed, ref, shallowRef, watch } from 'vue'
import { intervalLabel, timeLabel } from '../activity'
import { overviewDay } from '../overview'
import { projectActivity, type ActivityDays } from './activity'
import { useView } from './view'
import { dailyWindow, historyRows, selectHistory, seriesColor, sums, usagePoints, type Axis, type Measure, type Mode, type Point } from './series'

type WindowQuery={start:string;end:string;revision:string}
type Request=WindowQuery&{data?:ActivityDays;failed?:boolean}

// 日内曲线与跨日测速各留一份原始记录。窗口缩小时先截取日期，随后按指标筛选和分组。
function useRequests(query:()=>WindowQuery|undefined){
  const {api}=useView()
  const slots=new Map<string,Request>()
  const active=shallowRef<Request>()
  watch(query,async(q)=>{
    if(!q){active.value=undefined;return}
    const key=q.start===q.end?'day':'range'
    let record=slots.get(key)
    if(record&&record.revision!==q.revision)slots.clear()
    if(record?.revision===q.revision&&record.start<=q.start&&record.end>=q.end&&
      (!record.failed||record.start===q.start&&record.end===q.end)){
      active.value=record
      return
    }
    record={...q}
    slots.set(key,record)
    active.value=record
    // 旧响应只允许填回自己的缓存。同一份请求也可能在未返回时又被选中。
    try {record.data=await api().getDashboardIntraday(q.start,q.end)}
    catch {record.failed=true}
    if(active.value===record)active.value={...record}
  },{immediate:true})
  return active
}

export function useTrends(){
  const {api,records,stats,tab,devices,device,deviceId,prefs,lang,word,clock}=useView()
  const axis=ref<Axis>('client')
  const metric=ref<Measure>('tokens')
  const mode=ref<Mode>('bars')
  const range=ref('30')
  const focused=ref('')
  const chosen=ref('')
  const when=ref('')
  const saved=computed(()=>Number(prefs.value?.minuteInterval||5))
  const interval=ref(saved.value)
  watch(saved,n=>{interval.value=n})
  const filter={client:ref(new Set<string>()),model:ref(new Set<string>())}
  const selection=computed(()=>filter[axis.value].value)
  const all=computed(()=>historyRows(records.value?.daily||[],axis.value))
  const history=computed(()=>selectHistory(all.value,selection.value))
  const today=computed(()=>overviewDay(new Date(clock.value)))
  const day=computed(()=>when.value||today.value)
  const single=computed(()=>mode.value==='intraday')
  const speed=computed(()=>metric.value==='speed')
  const dates=computed(()=>dailyWindow(history.value,range.value,today.value))
  const inRange=computed(()=>single.value||range.value==='all'?history.value:history.value.filter(r=>r.date>=(dates.value[0]?.date||'')))
  const summary=computed(()=>single.value?history.value.find(r=>r.date===day.value):undefined)
  const start=computed(()=>single.value?day.value:dates.value[0]?.date)
  const end=computed(()=>single.value?day.value:dates.value.at(-1)?.date)
  const notice=computed(()=>{
    if(!single.value&&!speed.value)return ''
    if(single.value?!summary.value?.tokens:!start.value)return word('noRecord')
    if(devices.value.length>1&&!device.value?.isLocal)return api().localActivityHint()
    if(!records.value||document.documentElement.hasAttribute('data-summary-only'))return word('periodRange.loading')
    return ''
  })
  const request=useRequests(()=>{
    if(tab.value!=='trends'||notice.value||!stats.value||!(speed.value||single.value)||!start.value||!end.value)return
    return {start:start.value,end:end.value,revision:stats.value.historyRevision}
  })
  const activity=computed(()=>{
    const all=request.value?.data
    if(!all||!start.value||!end.value)return
    const rows=Object.fromEntries(Object.entries(all).filter(([key])=>key>=start.value!&&key<=end.value!))
    return projectActivity(rows,interval.value,axis.value,selection.value)
  })
  const series=computed(()=>activity.value?.days.get(day.value))
  const timed=computed(()=>activity.value?.models||[])
  const model=computed(()=>timed.value.find(m=>m.name===chosen.value)||timed.value[0])
  const byDay=computed(()=>{
    const out=new Map<string,NonNullable<typeof series.value>['models'][number]>()
    if(!speed.value||!model.value)return out
    for(const [date,values] of activity.value!.days){
      const hit=values.models.find(r=>r.name===model.value?.name)
      if(hit)out.set(date,hit)
    }
    return out
  })
  const points=computed<Point[]>(()=>{
    if(single.value){
      if(metric.value!=='cost')return []
      return (series.value?.points??[]).flatMap(p=>p.cost==null?[]:[{date:timeLabel(p.minute),complete:true,
        interval:intervalLabel(p.minute,interval.value),total:p.cost,parts:{cost:p.cost}}])
    }
    if(metric.value!=='speed')return usagePoints(dates.value,metric.value)
    return dates.value.map(({date})=>{
      const m=byDay.value.get(date)
      return {date,complete:!!m,total:m?.avg??0,parts:m?{speed:m.avg}:Object.create(null),
        samples:m?.points.map(p=>({minute:p.minute,value:p.speed}))}
    })
  })

  const empty=computed(()=>selection.value.size>0&&!inRange.value.some(r=>r.tokens||r.cost))
  const message=computed(()=>{
    if(notice.value)return notice.value
    if(single.value||speed.value){
      if(request.value?.failed)return word('trend.failed')
      if(!activity.value)return word('periodRange.loading')
      if(single.value){
        if(!series.value?.points.length)return word('trend.noDetails')
        if(metric.value==='cost'&&!points.value.length)return word('trend.unpriced')
      }else if(!model.value)return word('trend.noTiming')
    }
    return empty.value?word('filter.empty'):''
  })
  const note=computed(()=>{
    const data=series.value
    if(message.value||!single.value||!data)return ''
    if(data.total!==summary.value?.tokens||metric.value==='cost'&&points.value.length<data.points.length)return word('trend.partial')
    return speed.value&&data.models.length?word('trend.timed'):''
  })
  const keyTotals=computed(()=>sums(points.value))
  const legend=computed(()=>{
    if(message.value||mode.value!=='bars'||speed.value)return []
    const total=keyTotals.value.reduce((v,x)=>v+x[1],0)
    return keyTotals.value.filter(x=>x[1]>0).map(([key,n])=>({key,n,share:(100*n/total).toFixed(1)+'%'}))
  })
  const palette=computed(()=>prefs.value?.vendorColors as Record<string,string>|undefined)
  const colors=computed(()=>Object.fromEntries(keyTotals.value.map(([id])=>[
    id,single.value||speed.value?'var(--chart-color)':seriesColor(id,axis.value,palette.value)
  ])))
  const formatSpeed=(n?:number)=>n&&n>0?(n<.1?'<0.1':n.toLocaleString(lang.value,{maximumFractionDigits:1}))+' '+word('edgeDock.rate.speedUnit'):'—'
  function setDay(date:string){
    if(speed.value&&!single.value&&model.value)chosen.value=model.value.name
    when.value=date
    mode.value='intraday'
  }
  watch([mode,axis,()=>[...selection.value],deviceId,speed],()=>{focused.value=''})
  return {axis,metric,mode,range,focused,chosen,day,today,single,speed,interval,saved,selection,all,history,
    inRange,series,timed,model,byDay,points,keyTotals,colors,palette,empty,message,note,legend,formatSpeed,setDay}
}
export type TrendView=ReturnType<typeof useTrends>
