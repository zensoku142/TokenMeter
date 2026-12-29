import { channels } from '../presentation/palette'
import type { Calendar,Metric,Square } from './calendar'
import { fit,projectScene,topHeight,type Viewpoint } from './perspective'

type Point={x:number;y:number}
type Scene=ReturnType<typeof projectScene>
type Theme=ReturnType<typeof readColors>
type Hit={square:Square;tip:Point;faces:Path2D[]}
type Bar={
  square:Square
  x:number;z:number
  target:number;height:number;wait:number
  rgb:number[];to:number[]
  active:boolean
}
const white=[255,255,255]
const rgb=(raw:string)=>raw.trim().startsWith('#')?channels(raw.trim()):raw.match(/\d+(?:\.\d+)?/g)?.slice(0,3).map(Number)
const lighten=(c:number[],amount:number)=>c.map(v=>Math.round(v+(255-v)*amount))
const ink=(c:number[],alpha:number,mul=1)=>'rgba('+c.map(v=>Math.round(v*mul)).join(',')+','+alpha.toFixed(3)+')'
function readColors(){
  const root=getComputedStyle(document.documentElement)
  const read=(key:string)=>rgb(root.getPropertyValue('--'+key))
  const [r,g,b]=read('glass-rgb')||[18,21,28]
  const light=r*.299+g*.587+b*.114>140
  const neutral=light?[168,178,192]:[48,56,68]
  const shades=[neutral,...[1,2,3,4].map(i=>read('chart-heat-'+i+'-rgb')||neutral)]
  const tops=shades.map((c,i)=>read('chart-heat-bright-'+i+'-rgb')||lighten(c,.18))
  return {shades,tops,light,lines:read('line-rgb')||white,text:read('text')||white}
}

// 长度和色阶分开。年内最大值决定柱高，历史全量色阶与 2D 网格保持一致。
export function heights(data:Calendar,key:Metric,tools:boolean,entry:boolean,old?:Bar[]){
  const colors=readColors()
  const cache=new Map(old?.map(c=>[c.square.date,c]))
  const get=(s:Square)=>s.data?.[key]??0
  const high=data.days.reduce((best,s)=>get(s)>get(best)?s:best,data.days[0])
  const max=get(high)
  const columns=data.days.map(square=>{
    const value=get(square),level=square.level
    const active=value>0||level>0
    const target=active ? .52+(topHeight-.52)*(value/max)**.65 : .14
    const tool=tools&&level&&square.tool?rgb(square.tool.color):null
    const to=tool?lighten(tool,[0,0,0,.06,.16][level]):colors.shades[level]
    const previous=cache.get(square.date)
    // 原生状态和用量可能在同一帧内到达，按日期保留尚未开始生长的列的等待时间。
    return {square,x:square.column+(1-data.weeks)/2,z:square.row-3,active,target,to,
      height:entry ? .14 : previous?.height??target,
      wait:entry?square.column*220/data.weeks:previous?.wait??0,rgb:previous?.rgb??to}
  })
  return {columns,colors,tools,high,months:data.months}
}
export type Landscape=ReturnType<typeof heights>
export function grow(scene:Landscape,ms:number,immediate:boolean){
  let changing=false
  const k=.82**(ms/16.667)
  for(const col of scene.columns){
    if(!immediate&&col.wait>0){col.wait-=ms;changing=true;continue}
    col.wait=0
    const diff=col.height-col.target
    if(immediate||Math.abs(diff)<=.004)col.height=col.target
    else {col.height=col.target+diff*k;changing=true}
    if(col.rgb===col.to)continue
    if(immediate||col.rgb.reduce((sum,v,i)=>sum+Math.abs(v-col.to[i]),0)<=1.5)col.rgb=col.to
    else{col.rgb=col.to.map((v,i)=>v+k*(col.rgb[i]-v));changing=true}
  }
  return changing
}

function polygon(points:Point[],closed=true) {
  const path=new Path2D()
  points.forEach((p,i)=>i?path.lineTo(p.x,p.y):path.moveTo(p.x,p.y))
  if(closed)path.closePath()
  return path
}
type Surface=CanvasRenderingContext2D
function fill(ctx:Surface,face:Path2D,color:string|CanvasGradient) {
  ctx.fillStyle=color
  ctx.fill(face)
}
function outline(ctx:Surface,face:Path2D,color:string,width:number){
  ctx.strokeStyle=color
  ctx.lineWidth=width
  ctx.stroke(face)
}
function base(ctx:Surface,scene:Scene,theme:Theme,weeks:number,active?:Bar){
  const half=weeks/2
  const deck=polygon(scene.quad(0,0,half+.5,4))
  fill(ctx,deck,theme.light?'rgba(18,24,38,.028)':'rgba(255,255,255,.022)')
  outline(ctx,deck,ink(theme.lines,theme.light?.12:.09),.7)
  ctx.save()
  ctx.clip(deck)
  const ruler=new Path2D()
  for(let x=-half;x<=half;x+=4){
    const a=scene.toScreen(x,-3.5),b=scene.toScreen(x,3.5)
    ruler.moveTo(a.x,a.y)
    ruler.lineTo(b.x,b.y)
  }
  outline(ctx,ruler,ink(theme.lines,theme.light?.07:.045),.6)
  if(active){
    const light=ink(theme.shades[3],.12)
    fill(ctx,polygon(scene.quad(0,active.z,half,.42)),light)
    fill(ctx,polygon(scene.quad(active.x,0,.42,3.5)),light)
  }
  ctx.restore()
}

// 每个级别按正面、侧面、顶面分别定义两端透明度。
const stops=[
  [.32,.14,.20,.08,.48,.30],
  [.56,.28,.38,.18,.78,.54],
  [.78,.44,.56,.30,.96,.80],
  [.90,.58,.68,.38,1,.92],
]
function wash(ctx:Surface,a:Point,b:Point,start:string,end:string) {
  const gradient=ctx.createLinearGradient(a.x,a.y,b.x,b.y)
  gradient.addColorStop(0,start)
  gradient.addColorStop(1,end)
  return gradient
}
function column(ctx:Surface,scene:Scene,chart:Landscape,bar:Bar,hover?:Bar):Hit {
  const {square,x,z,active}=bar
  const {colors:theme,high}=chart
  const selected=bar===hover
  const k=!hover||selected?1:active?.38:.32
  const h=bar.height+(selected?active?.24:.08:0)
  const cap=scene.quad(x,z,.39,.39,h),foot=scene.quad(x,z,.39,.39)
  const lid=polygon(cap)
  const tip=scene.toScreen(x,z,h)
  const walls=[scene.front,scene.side].map(([a,b])=>polygon([cap[a],cap[b],foot[b],foot[a]]))
  if(!active){
    const neutral=theme.light?[100,115,135]:white
    const alpha=theme.light?[.045,.028,.085,.08]:[.024,.015,.045,.06]
    walls.forEach((face,i)=>fill(ctx,face,ink(neutral,k*alpha[i])))
    fill(ctx,lid,ink(neutral,k*alpha[2]))
    outline(ctx,lid,ink(theme.lines,selected?.45:k*alpha[3]),selected?.9:.4)
    return {square,tip,faces:[lid]}
  }
  const level=Math.max(1,square.level),a=stops[level-1]
  const paint=bar.rgb.map(Math.round)
  walls.forEach((face,i)=>{
    const corner=(i?scene.side:scene.front)[0]
    fill(ctx,face,wash(ctx,cap[corner],foot[corner],ink(paint,k*a[i*2],i?.78:.94),ink(paint,k*a[2*i+1],i?.72:.88)))
  })
  let top=chart.tools?lighten(paint,.22):theme.tops[level]
  if(selected)top=lighten(top,.28)
  const opacity=(v:number)=>k*Math.min(1,selected?v+.1:v)
  fill(ctx,lid,wash(ctx,cap[0],cap[2],ink(top,opacity(a[4])),ink(paint,opacity(a[5]))))
  // 两面共用的棱角由相机象限决定，转到背面后仍沿可见边描高光。
  if(level>=3||selected||square===high){
    const joint=scene.front.find(i=>scene.side.includes(i))!
    const rim=polygon([cap[scene.front.find(i=>i!==joint)!],cap[joint],cap[scene.side.find(i=>i!==joint)!]],false)
    outline(ctx,rim,ink(white,selected?.92:(level===4||square===high?.72:.48)*k),selected?1.15:.65)
    if(selected)outline(ctx,lid,ink(theme.tops[4],.9),1)
  }
  tip.y=Math.min(...cap.map(p=>p.y))
  return {square,tip,faces:[lid,...walls]}
}

// 只保留最近一次提交到画布的面。事件读取同一批路径，转动期间也能命中屏幕上实际看到的柱。
export function drawSky(canvas:HTMLCanvasElement,chart:Landscape,camera:Viewpoint,view:ReturnType<typeof fit>,hovered:string){
  const ctx=canvas.getContext('2d')!
  const ratio=clampScale(devicePixelRatio)
  const width=canvas.clientWidth,height=canvas.clientHeight
  const w=Math.round(width*ratio),h=Math.round(height*ratio)
  if(canvas.width!==w)canvas.width=w
  if(canvas.height!==h)canvas.height=h
  ctx.setTransform(ratio,0,0,ratio,0,0)
  ctx.clearRect(0,0,width,height)
  const scene=projectScene(camera,view)
  const hover=chart.columns.find(col=>col.square.date===hovered)
  base(ctx,scene,chart.colors,view.weeks,hover)
  const ordered=chart.columns.slice().sort((a,b)=>scene.depth(a.x,a.z)-scene.depth(b.x,b.z))
  const targets=ordered.map(bar=>column(ctx,scene,chart,bar,hover))
  const z=scene.toScreen(0,4.85).y>=scene.toScreen(0,-4.85).y?5:-5
  const months=chart.months.map(m=>({...m,...scene.toScreen(m.column+1.5-view.weeks/2,z)})).sort((a,b)=>a.x-b.x)
  ctx.textAlign='center'
  ctx.textBaseline='middle'
  ctx.font='500 10px '+getComputedStyle(canvas).fontFamily
  let next=-Infinity
  for(const month of months){
    if(month.x<next)continue
    ctx.fillStyle=hovered.startsWith(month.key)?ink(chart.colors.text,.94):ink(chart.colors.lines,chart.colors.light?.56:.44)
    ctx.fillText(month.text,month.x,month.y)
    next=month.x+30
  }
  return (x:number,y:number)=>{
    const px=x*ratio,py=y*ratio
    for(let i=targets.length-1;i>=0;i--){
      const item=targets[i]
      if(item.faces.some(p=>ctx.isPointInPath(p,px,py)))return item
    }
  }
}

function clampScale(value:number){return Math.max(1,Math.min(value,2.5))}
