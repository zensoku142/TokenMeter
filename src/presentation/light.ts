import { onBeforeUnmount, ref, watch, type Ref } from 'vue'
import type { Line } from './flow'
import { channels } from './palette'

export const cycleMs=2900
type Color=[number,number,number]
const clamp=(v:number)=>Math.max(0,Math.min(1,v))
const blend=(a:Color,b:Color,f:number):Color=>[
  Math.round(a[0]*(1-f)+b[0]*f),Math.round(a[1]*(1-f)+b[1]*f),Math.round(a[2]*(1-f)+b[2]*f),
]

// 使用当前浏览器实际解析的描边色，支持自选色、CSS 变量和系统配色切换。
function pigment(value:string):Color {
  if(/^#[0-9a-f]{6}$/i.test(value))return channels(value) as Color
  const parts=value.match(/[\d.]+/g)
  return parts&&parts.length>=3 ? [Number(parts[0]),Number(parts[1]),Number(parts[2])] : [106,180,240]
}

// SVG 的展示坐标会舍入，光带则按真实端口走。用两端水平切向量的 Hermite 曲线
// 重建轨迹，48 段弧长与旧窗口一致，不依赖各 WebView 对 getPointAtLength 的细分。
function prepare(line:Line,path:SVGPathElement){
  const {start,end,reach}=line
  const points=[{x:start.x,y:start.y,s:0}]
  let length=0
  for(let i=1;i<=48;i++){
    const t=i/48
    const weight=t*t*(3-2*t)
    const x=start.x+(end.x-start.x)*weight+3*reach*t*(1-t)*(1-2*t)
    const y=start.y+(end.y-start.y)*weight
    const prev=points[i-1]
    length+=Math.hypot(x-prev.x,y-prev.y)
    points.push({x,y,s:length})
  }
  let segment=1
  function point(distance:number){
    while(segment<48&&points[segment].s<distance)segment++
    while(segment>1&&points[segment-1].s>distance)segment--
    const a=points[segment-1],b=points[segment]
    const ratio=clamp((distance-a.s)/(b.s-a.s||1))
    return {x:a.x+(b.x-a.x)*ratio,y:a.y+(b.y-a.y)*ratio}
  }
  const palette=line.palette?.length?line.palette.map(pigment):[pigment(line.color.startsWith('var(')?getComputedStyle(path).stroke:line.color)]
  function tint(u:number){
    if(palette.length===1)return palette[0]
    const index=clamp((.8-u)/.6)*(palette.length-1)
    const i=Math.floor(index)
    return blend(palette[i],palette[Math.min(i+1,palette.length-1)],index-i)
  }
  const speed=clamp((line.speed||0)/160)
  const boost=.3*speed*speed*(3-2*speed)
  const span=Math.max(54,length*.86)*(.85+boost)
  return {line,length,span,energy:.82+boost,point,tint,origin:line.shift+(line.hop===1?.16:.62)}
}
type Band=ReturnType<typeof prepare>

// 预计算两个 CSS 贝塞尔缓动的时间映射。第一段在 22% 周期到达终点，余下 3% 逐渐熄灭。
function easing(x1:number,y1:number,x2:number) {
  const axis=(u:number,a:number,b:number)=>((1-3*b+3*a)*u+3*b-6*a)*u*u+3*a*u
  const samples=new Float32Array(513)
  for(let i=1;i<samples.length;i++){
    let low=0,high=1
    for(let j=0;j<26;j++){
      const mid=(low+high)/2
      if(axis(mid,x1,x2)>i/512)high=mid
      else low=mid
    }
    samples[i]=axis((low+high)/2,y1,1)
  }
  return (x:number)=>{
    const value=512*clamp(x),i=Math.min(511,Math.floor(value))
    return samples[i]+(samples[i+1]-samples[i])*(value-i)
  }
}
const travel=easing(.32,.04,.22)
const fall=easing(0,0,.58)
const peak=Math.pow(.5,1/.88)
const snow:Color=[255,255,255],ink:Color=[0,0,0]

function drawPulse(ctx:CanvasRenderingContext2D,band:Band,age:number,dark:boolean){
  const {line,length,span,energy,point,tint}=band
  const crest=travel(age/.22)*length+fall((age-.22)/.03)*span*.23
  const start=crest-peak*span
  const lo=Math.max(0,start),hi=Math.min(start+span,length)
  if(hi-lo<.8)return
  const trail=new Path2D()
  const a=point(lo),b=point(hi)
  trail.moveTo(a.x,a.y)
  const segments=Math.max(4,Math.min(24,Math.ceil((hi-lo)/3)))
  for(let i=1;i<=segments;i++){
    const p=point(lo+(hi-lo)*i/segments)
    trail.lineTo(p.x,p.y)
  }
  // 一条折线由外向内绘制，四层共用同一组采样点，避免模糊滤镜裁掉边缘。
  const widths=[line.weight+7,line.weight+3.6,line.weight+1,Math.max(1.25,line.weight*.75)]
  const alpha=dark?[.06,.13,.5,.95]:[.04,.08,.36,.88]
  const fade=energy*Math.min(1,age/.025,(.25-age)/.03)
  const brushes=widths.map(()=>ctx.createLinearGradient(a.x,a.y,b.x,b.y))
  for(let j=0;j<=10;j++){
    const u=clamp((lo-start+(hi-lo)*j/10)/span)
    const light=Math.sin(Math.PI*Math.pow(u,.88))**1.65
    const base=tint(u)
    const core=blend(base,dark?snow:ink,light*(dark?.55:.3))
    brushes.forEach((gradient,k)=>{
      const rgb=k===3?core:base
      gradient.addColorStop(j/10,'rgba('+rgb.join(',')+','+clamp(light*alpha[k]*fade).toFixed(3)+')')
    })
  }
  brushes.forEach((brush,i)=>{
    ctx.strokeStyle=brush
    ctx.lineWidth=widths[i]
    ctx.stroke(trail)
  })
}

export function usePulses(canvas:Ref<HTMLCanvasElement|undefined>,lines:Ref<Line[]>,enabled:Ref<boolean>,
  dark:Ref<boolean>,related:(id:string)=>boolean) {
  const inView=ref(false)
  const visible=ref(!document.hidden)
  const visibility=()=>{visible.value=!document.hidden}
  document.addEventListener('visibilitychange',visibility)
  const observer=new IntersectionObserver(entries=>{inView.value=entries.some(e=>e.target===canvas.value&&e.isIntersecting)})
  watch(canvas,node=>{
    observer.disconnect()
    inView.value=false
    if(node)observer.observe(node)
  },{flush:'post'})
  // 切回前台时直接追上同一条时间轴，不补播后台的轨迹。
  function stop(){visible.value=false}
  window.addEventListener('pagehide',stop)
  onBeforeUnmount(()=>{
    observer.disconnect()
    window.removeEventListener('pagehide',stop)
    document.removeEventListener('visibilitychange',visibility)
  })
  watch([canvas,lines,enabled,dark,inView,visible],([node,routes,play,night,near,shown],_,dispose)=>{
    if(!node)return
    const ctx=node.getContext('2d')
    const host=node.parentElement
    if(!ctx||!host)return
    const size=node.getBoundingClientRect()
    const scale=Math.max(1,Math.min(devicePixelRatio,3))
    const w=Math.round(size.width*scale),h=Math.round(size.height*scale)
    if(node.width!==w)node.width=w
    if(node.height!==h)node.height=h
    if(!near||!shown||!w||!h||document.documentElement.hasAttribute('data-suspended'))return
    // 调整位图尺寸会清空坐标变换。可见时就完成校准，避免 3D 首次切换承担画布初始化开销。
    const pixelRatio=w/size.width
    ctx.setTransform(pixelRatio,0,0,pixelRatio,0,0)
    if(!play)return
    const paths=host.querySelectorAll<SVGPathElement>('.dash-topo-links path')
    const bands=routes.flatMap((line,i)=>line.active&&line.vis>.01&&paths[i]?[prepare(line,paths[i])]:[])
    if(!bands.length)return
    let frame=0,timer=0,lit=false
    ctx.lineCap=ctx.lineJoin='round'
    ctx.globalCompositeOperation=night?'lighter':'source-over'
    function clear(){
      if(lit)ctx!.clearRect(0,0,w/pixelRatio,h/pixelRatio)
      lit=false
    }
    const next=()=>{frame=requestAnimationFrame(paint)}
    function paint(){
      clear()
      const cycle=Number(document.timeline.currentTime??performance.now())/cycleMs
      let idle=1
      for(const band of bands){
        const elapsed=cycle-band.origin
        const age=elapsed-Math.floor(elapsed)
        if(age>=.25){idle=Math.min(idle,1-age);continue}
        ctx!.globalAlpha=band.line.vis*(related(band.line.id)?1:.12)
        drawPulse(ctx!,band,age,night)
        lit=true
      }
      if(lit||idle*cycleMs<24)next()
      else timer=window.setTimeout(next,idle*cycleMs-17)
    }
    next()
    dispose(()=>{
      clearTimeout(timer)
      cancelAnimationFrame(frame)
      clear()
      ctx.globalAlpha=1
      ctx.globalCompositeOperation='source-over'
    })
  },{flush:'post'})
}
