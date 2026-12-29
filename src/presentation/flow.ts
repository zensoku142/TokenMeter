import { onBeforeUnmount, onMounted, shallowRef, watch, type Ref } from 'vue'

export type Rail = {
  id:string
  from:string
  to:string
  hop:1|2
  tokens:number
  share:number
  active:boolean
  color:string
  palette?:string[]
  shift:number
  speed?:number
  grouped?:boolean
}

interface Pin { x:number; y:number; visible:number }
export type Line = Rail & {
  d:string
  start:Pin
  end:Pin
  weight:number
  vis:number
  reach:number
}

// 原生大窗用整数 viewBox 和十分之一像素坐标。本机分析沿用没有 viewBox 的 CSS 像素坐标。
export function useLines(host:Ref<HTMLElement|undefined>, routes:Ref<Rail[]>, dashboard:boolean) {
  const lines=shallowRef<Line[]>([])
  const viewBox=shallowRef<string>()
  let frame=0
  function place(){
    const root=host.value
    if(!root)return
    const area=root.getBoundingClientRect()
    if(!area.width||!area.height)return
    if(dashboard)viewBox.value=`0 0 ${Math.round(area.width)} ${Math.round(area.height)}`
    const pins=new Map<string,Pin>()
    for(const group of root.querySelectorAll<HTMLElement>('.dash-topo-col-scroll')){
      const box=group.getBoundingClientRect()
      if(dashboard){
        const more=group.scrollHeight-group.clientHeight
        group.classList.toggle('has-top-fade',group.scrollTop>3)
        group.classList.toggle('has-bottom-fade',more-group.scrollTop>3)
      }
      for(const port of group.querySelectorAll<HTMLElement>('[data-port]')){
        const r=port.getBoundingClientRect()
        const center=r.y+r.height/2
        const inset=Math.min(center-box.top,box.bottom-center)
        // 分析页在端口中心滚出列时截断，大窗两端还留出渐隐区。
        const visible=!dashboard&&inset<0?0:Math.max(0,Math.min(1,(16+inset)/30))
        pins.set(port.dataset.port!,{x:r.x-area.x+r.width/2,y:center-area.y,visible})
      }
    }
    const point=(x:number,y:number)=>dashboard?x.toFixed(1)+','+y.toFixed(1):x+','+y
    lines.value=routes.value.flatMap(edge=>{
      const first=edge.hop===1
      const a=pins.get((first?'dev:':'hub-out:')+edge.from)
      const b=pins.get((first?'hub-in:':'end:')+edge.to)
      if(!a||!b)return []
      const reach=Math.max(24,.48*(b.x-a.x))
      const d='M'+point(a.x,a.y)+' C'+[point(a.x+reach,a.y),point(b.x-reach,b.y),point(b.x,b.y)].join(' ')
      const vis=Math.min(a.visible,b.visible)
      return [{...edge,start:a,end:b,d,reach,weight:1.15+.85*Math.min(1,Math.max(0,edge.share)),vis}]
    })
  }
  function schedule(){
    if(!frame)frame=requestAnimationFrame(()=>{frame=0;place()})
  }
  const observer=new ResizeObserver(schedule)
  onMounted(()=>{
    const el=host.value!
    observer.observe(el)
    // 跨过单栏断点时，列间距可能在容器宽度稳定后的下一帧才更新。
    // 只观察外框会把上一帧的间距留在 SVG 中。
    for(const column of el.querySelectorAll('.dash-topo-col'))observer.observe(column)
    el.addEventListener('scroll',schedule,true)
    window.addEventListener('resize',schedule)
    place()
    void document.fonts.ready.then(()=>{if(host.value)schedule()})
  })
  watch(routes,place,{flush:'post'})
  onBeforeUnmount(()=>{
    cancelAnimationFrame(frame)
    observer.disconnect()
    host.value?.removeEventListener('scroll',schedule,true)
    window.removeEventListener('resize',schedule)
  })
  return {lines,place,schedule,viewBox}
}
