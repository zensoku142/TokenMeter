export type Viewpoint = { yaw:number; pitch:number; zoom:number; x:number; y:number }
export type Viewport = { width:number; height:number }
export const initialCamera:Viewpoint={yaw:.26,pitch:.54,zoom:1,x:0,y:0}
export const topHeight=3.55
export const clamp=(n:number,low:number,high:number)=>Math.max(low,Math.min(high,n))
const angle=(a:number)=>Math.atan2(Math.sin(a),Math.cos(a))

export function orbit(camera:Viewpoint,dx:number,dy:number) {
  camera.yaw=angle(camera.yaw+dx)
  camera.pitch=clamp(camera.pitch+dy,.22,1.34)
}

export function frame(camera:Viewpoint,area:Viewport,dx=0,dy=0,zoom=0) {
  camera.zoom=clamp(camera.zoom+zoom,.65,2.35)
  const scale=Math.max(1,camera.zoom)
  // 放大后允许平移更远，缩小时收回超出新视口的偏移。
  const limit=(pixels:number,bound:number)=>Math.round(Math.min(bound*scale,pixels*(.42+.52*(scale-1))))
  const xLimit=limit(area.width,320),yLimit=limit(area.height,200)
  camera.x=clamp(camera.x+dx,-xLimit,xLimit)
  camera.y=clamp(camera.y+dy,-yLimit,yLimit)
}

export function approach(camera:Viewpoint,to:Viewpoint,dt:number) {
  const dx=to.x-camera.x,dy=to.y-camera.y
  const turn=angle(to.yaw-camera.yaw),tilt=to.pitch-camera.pitch,z=to.zoom-camera.zoom
  if(Math.max(Math.abs(dx),Math.abs(dy))<=.4&&Math.max(Math.abs(turn),Math.abs(tilt),Math.abs(z))<=.0012){
    Object.assign(camera,to)
    return false
  }
  const rate=1-.8**dt
  orbit(camera,turn*rate,tilt*rate)
  camera.zoom+=z*rate
  camera.x+=dx*rate
  camera.y+=dy*rate
  return true
}

// 周列沿 X，周内的日沿 Z，Y 为用量。绕离地面 1.2 格的中心旋转。
// 一帧只计算一次相机基向量，投影和遮挡排序共享同一深度。
function lens(camera:Viewpoint,weeks:number) {
  const a=Math.cos(camera.yaw),b=Math.sin(camera.yaw)
  const c=Math.cos(camera.pitch),d=Math.sin(camera.pitch)
  const distance=Math.max(96,2.2*weeks)
  return (x:number,z:number,h=0)=>{
    const y=h-1.2
    const depth=b*x+a*z
    const factor=distance/Math.max(8,distance-(depth*c+y*d))
    return {x:(a*x-b*z)*factor,y:(depth*d-y*c)*factor}
  }
}

// 只用默认视角定标，拖动时不自动缩放或重新居中。前沿多出的空间留给月份。
export function fit({width,height}:Viewport,weeks:number){
  const project=lens(initialCamera,weeks)
  const half=(weeks+1)/2
  const bounds:ReturnType<typeof project>[]=[]
  for(const x of [half,-half]){
    for(const z of [-4,4])bounds.push(project(x,z),project(x,z,topHeight))
    bounds.push(project(x,5.2))
  }
  const reach=(axis:'x'|'y')=>Math.max(...bounds.map(point=>Math.abs(point[axis])))
  const availableX=Math.max(20,width/2-Math.min(width*.04,20))
  const top=Math.min(14,height*.06)
  const availableY=Math.max(20,(height-top-Math.min(30,height*.11))/2)
  return {weeks,x:width/2,y:top+availableY,size:Math.min(availableX/reach('x'),availableY/reach('y'))}
}

export function projectScene(camera:Viewpoint,view:ReturnType<typeof fit>){
  const unit=lens(camera,view.weeks)
  const originX=view.x+camera.x,originY=view.y+camera.y
  const scale=view.size*camera.zoom
  const horizontal=Math.sin(camera.yaw)
  const vertical=Math.cos(camera.yaw)
  function toScreen(x:number,z:number,height=0){
    const p=unit(x,z,height)
    return {x:originX+p.x*scale,y:originY+p.y*scale}
  }
  function quad(x:number,z:number,halfX:number,halfZ:number,h=0) {
    return [toScreen(x-halfX,z-halfZ,h),toScreen(x+halfX,z-halfZ,h),toScreen(x+halfX,z+halfZ,h),toScreen(x-halfX,z+halfZ,h)]
  }
  // 所有柱底共面，中心深度的次序与俯仰角无关。
  return {toScreen,quad,depth:(x:number,z:number)=>x*horizontal+z*vertical,
    front:vertical>=0?[3,2]:[0,1],side:horizontal>=0?[1,2]:[0,3]}
}
