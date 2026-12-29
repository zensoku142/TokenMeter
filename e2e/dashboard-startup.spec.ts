import {expect, test, type Page} from '@playwright/test'
import {monitorFixture} from './monitor-fixture'

test.use({viewport: {width: 1180, height: 760}})

// 人为阻塞统计返回，验证首帧不依赖扫描速度。只用合成数据，不访问用户日志。
function startupFixture(mode: string) {
  const w = window as any
  const ipc = w.__TAURI_INTERNALS__
  const invoke = ipc.invoke
  if (mode === 'late') w.sample.visible = false
  w.scans = []
  w.unblock = []
  ipc.invoke = async (command:string,args:any) => {
    const data = await invoke(command,args)
    if (command !== 'dashboard_snapshot') return data
    const index = w.scans.length
    w.scans.push(args)
    if (index === 0 && mode !== 'cold') {
      if (mode === 'failure') throw new Error('unavailable')
      data.revalidate = mode !== 'fresh'
      if (mode === 'fresh') data.verify_after_ms = 30000
      if (mode === 'summary' || mode === 'panel') {
        if (mode === 'panel') {
          data.revalidate = false
          data.verify_after_ms = 30000
        }
        data.summary_only = true
        data.titles = {}
        data.live = {}
        for (const row of data.groups) Object.assign(row,{project:'',session:'',model:'',at:0})
      }
      return data
    }
    return new Promise((resolve,reject)=>{
      w.unblock[index] = (increase?: number) => {
        if (increase == null) return reject(new Error('unavailable'))
        data.groups[0].input += increase
        resolve(data)
      }
    })
  }
}

async function boot(page:Page, mode: string) {
  await page.addInitScript({content:'('+monitorFixture.toString()+')();('+startupFixture.toString()+')('+JSON.stringify(mode)+')'})
  await page.goto('/#dashboard')
  await expect(page.locator('html')).toHaveClass(/meter-ready/)
  await expect.poll(()=>page.evaluate(()=>(window as any).calls.filter((c:any)=>c.command==='dashboard_ready').length)).toBe(1)
}
const scans = (page:Page) => page.evaluate(()=>(window as any).scans.map(({detailRange, ...args}: any) => args))
const resume = (page:Page,index:number,increase?:number) =>
  page.evaluate(([i,n])=>(window as any).unblock[i!](n),[index,increase])

test('dashboard opens with live quotas and interactive controls before a cold scan finishes',async({page},info)=>{
  await boot(page,'cold')
  await expect(page.locator('#meterProgress')).toContainText('正在读取本机用量')
  await expect(page.locator('#dashHeroTokens')).toHaveText('—')
  await expect(page.locator('#dashEmpty')).not.toBeVisible()
  await expect(page.locator('#dashQuotas')).toContainText('95%')
  await expect(page.locator('#meterFlowPending')).toBeVisible()
  await page.screenshot({path:info.outputPath('cold.png')})
  await page.locator('#dashSettingsTrigger').click()
  await expect(page.locator('#dashFollowPeriods')).toBeVisible()
  await page.keyboard.press('Escape')
  await page.locator('#periodSelect [data-period=yesterday]').click()
  await expect.poll(()=>scans(page)).toEqual([{force:false,preferCached:true}])
  await resume(page,0,15)
  await expect(page.locator('#dashHeroTokens')).toHaveText('62,423,891')
  await expect(page.locator('#meterProgress')).toBeHidden()
  await expect(page.locator('#meterFlowPending')).toBeHidden()
  await expect(page.locator('#dashWorkspace')).toHaveAttribute('aria-busy','false')
  await page.locator('#periodSelect [data-period=today]').click()
  await expect(page.locator('#dashHeroTokens')).toHaveText('108,649,579')
  expect(await scans(page)).toHaveLength(1)
})

test('dashboard can show a same-day numeric preview and replace it with full details',async({page},info)=>{
  await boot(page,'summary')
  const hero = page.locator('#dashHeroTokens')
  await expect(hero).toHaveText('108,649,564')
  await expect(page.locator('#meterProgress')).toContainText(/更新于 .*刷新中/)
  await expect(page.locator('#dashTopology')).toBeHidden()
  await expect(page.locator('#meterFlowPending')).toBeVisible()
  await page.screenshot({path:info.outputPath('summary.png')})
  await expect.poll(()=>scans(page)).toEqual([{force:false,preferCached:true},{force:true,preferCached:false}])
  await resume(page,1,777)
  await expect(hero).toHaveText('108,650,341')
  await expect(page.locator('#meterProgress')).toBeHidden()
  await expect(page.locator('#dashTopology')).toContainText('TokenSpider')
  await expect(page.locator('#dashTopology')).toBeVisible()
  await expect(page.locator('#meterFlowPending')).toBeHidden()
})

test('dashboard immediately fills fresh panel totals without forcing a second log scan',async({page})=>{
  await page.addInitScript(() => {
    for (const key of ['popover','showPopover','hidePopover','togglePopover']) Reflect.deleteProperty(HTMLElement.prototype, key)
  })
  await boot(page,'panel')
  await expect(page.locator('#dashHeroTokens')).toHaveText('108,649,564')
  await expect(page.locator('#meterFlowPending')).toBeVisible()
  await expect.poll(()=>scans(page)).toEqual([{force:false,preferCached:true},{force:false,preferCached:false}])
  await resume(page,1,12)
  await expect(page.locator('#dashHeroTokens')).toHaveText('108,649,576')
  await expect(page.locator('#meterFlowPending')).toBeHidden()
  await expect(page.locator('#dashTopology')).toContainText('TokenSpider')
})

test('late native window activation still verifies cached usage and manual refresh takes precedence',async({page})=>{
  await boot(page,'late')
  const hero = page.locator('#dashHeroTokens')
  await expect(hero).toHaveText('108,649,564')
  await expect(page.locator('#meterProgress')).toContainText('刷新中')
  await page.waitForTimeout(70)
  expect(await scans(page)).toHaveLength(1)
  await page.evaluate(()=>{const w=window as any; w.sample.visible=true; w.send('dashboard-state')})
  await expect.poll(()=>scans(page)).toHaveLength(2)
  await page.locator('#refreshBtn').click()
  await expect.poll(()=>scans(page)).toHaveLength(3)
  await resume(page,2,2000)
  await expect(hero).toHaveText('108,651,564')
  await resume(page,1,400)
  await page.waitForTimeout(120)
  await expect(hero).toHaveText('108,651,564')
  await expect(page.locator('#meterProgress')).toBeHidden()
  await expect(page.locator('#meterError')).toBeHidden()
})

test('cached dashboard stays usable on failed verification and discards the error after retry',async({page})=>{
  await boot(page,'cached')
  const hero = page.locator('#dashHeroTokens')
  await expect(hero).toHaveText('108,649,564')
  await expect.poll(()=>scans(page)).toHaveLength(2)
  await resume(page,1)
  await expect(page.locator('#meterError')).toBeVisible()
  await expect(page.locator('#meterProgress')).toContainText('更新于')
  await expect(page.locator('#meterProgress')).not.toContainText('刷新中')
  await expect(page.locator('#dashWorkspace')).toHaveAttribute('aria-busy','false')
  await expect(hero).toHaveText('108,649,564')
  await page.locator('#refreshBtn').click()
  await expect.poll(()=>scans(page)).toHaveLength(3)
  await resume(page,2,100)
  await expect(hero).toHaveText('108,649,664')
  await expect(page.locator('#meterProgress')).toBeHidden()
  await expect(page.locator('#meterError')).toBeHidden()
})

test('failed first read reveals a retryable window instead of false zero usage',async({page})=>{
  await boot(page,'failure')
  await expect(page.locator('#meterError')).toBeVisible()
  await expect(page.locator('#dashHeroTokens')).toHaveText('—')
  await expect(page.locator('#dashWorkspace')).toHaveAttribute('aria-busy','false')
  await page.locator('#refreshBtn').click()
  await expect.poll(()=>scans(page)).toHaveLength(2)
  await resume(page,1,0)
  await expect(page.locator('#dashHeroTokens')).toHaveText('108,649,564')
  await expect(page.locator('#meterError')).toBeHidden()
})

test('大历史保留全部日汇总，补取选中周期的项目，连续切换时丢弃迟到的归属',async({page})=>{
  await page.clock.setFixedTime(new Date(2026, 11, 10, 12))
  function scopedFixture() {
    const host = window as any
    const ipc = host.__TAURI_INTERNALS__
    const invoke = ipc.invoke
    host.requests = []
    ipc.invoke = async (command: string, args: any) => {
      const data = await invoke(command, args)
      if (command !== 'dashboard_snapshot') return data
      const range = args.detailRange
      host.requests.push(args)
      data.snapshot_id = 7
      const prior = data.groups.find((g: any) => g.day === '2026-12-09')
      Object.assign(prior, { project:'Previous',session:'9'.repeat(64),at:Date.now()-86400000 })
      if (!range.start) return data
      data.detail_range = range
      for (const g of data.groups) {
        if (g.day < range.start || g.day > range.end) Object.assign(g, {project:'',session:'',at:0})
      }
      if (host.requests.length === 2)
        await new Promise(resolve => {host.resume = () => resolve(null)})
      return data
    }
  }
  await page.addInitScript({content:'('+monitorFixture.toString()+')();('+scopedFixture.toString()+')()'})
  await page.goto('/#dashboard')
  const period = (key:string) => page.locator('#periodSelect [data-period='+key+']')
  const hero = page.locator('#dashHeroTokens')
  const requests = () => page.evaluate(()=>(window as any).requests)
  await expect(hero).toHaveText('108,649,564')
  await expect(page.locator('#dashTopology')).toContainText('TokenSpider')
  expect(await requests()).toEqual([{force:false,preferCached:true,detailRange:{start:'2026-12-10',end:'2026-12-10'}}])
  await period('yesterday').click()
  await expect.poll(async()=> (await requests()).length).toBe(2)
  await expect(page.locator('#meterFlowPending')).toBeVisible()
  await period('last7').click()
  await page.evaluate(()=>(window as any).resume())
  await expect(page.locator('#meterFlowPending')).toBeHidden()
  await expect(page.locator('#dashTopology')).toContainText('Previous')
  await expect(page.locator('#dashTopology')).toContainText('TokenSpider')
  expect(await requests()).toHaveLength(3)
  expect((await requests())[2]).toEqual({force:false,preferCached:true,detailRange:{start:'2026-12-04',end:'2026-12-10'}})
  await period('yesterday').click()
  await expect(hero).toHaveText('62,423,891')
  await expect(page.locator('#dashTopology')).toContainText('Previous')
  await period('today').click()
  await expect(hero).toHaveText('108,649,564')
  expect(await requests()).toHaveLength(3)
  await period('allTime').click()
  await expect.poll(async()=> (await requests()).length).toBe(4)
  await expect(page.locator('#meterFlowPending')).toBeHidden()
  await period('month').click()
  await expect(page.locator('#dashTopology')).toContainText('Previous')
  expect(await requests()).toHaveLength(4)
})

test('a warm open makes one request and checks for missed log writes only once when the preview expires',async({page})=>{
  await page.emulateMedia({reducedMotion:'reduce'})
  await page.clock.install({time:new Date('2026-07-20T08:00:00Z')})
  await page.clock.pauseAt(new Date('2026-07-20T08:01:00Z'))
  await boot(page,'fresh')
  await expect(page.locator('#dashHeroTokens')).toHaveText('108,649,564')
  await expect(page.locator('#meterProgress')).toBeHidden()
  await page.clock.fastForward(29000)
  expect(await scans(page)).toEqual([{force:false,preferCached:true}])
  await page.clock.fastForward(1100)
  await expect.poll(()=>scans(page)).toHaveLength(2)
  await resume(page,1,500)
  await expect(page.locator('#dashHeroTokens')).toHaveText('108,650,064')
  await page.clock.fastForward(61000)
  expect(await scans(page)).toHaveLength(2)
})

test('Windows 显窗回执失败仍可读额度并重试，标题栏操作不穿透到控件',async({page})=>{
  await page.addInitScript({content:'('+monitorFixture.toString()+')();('+startupFixture.toString()+')("cold")'})
  await page.addInitScript(()=>document.addEventListener('readystatechange',()=>{
    if(document.readyState!=='interactive')return
    const w=window as any
    // 同一个 WebKit 会在 Mac 上回放不带 platform 字段的 Windows 快照。
    Object.defineProperty(navigator,'platform',{value:'MacIntel'})
    const invoke=w.__TAURI_INTERNALS__.invoke
    w.__TAURI_INTERNALS__.invoke=async(command:string,args:any)=>{
      const res=await invoke(command,args)
      if(command==='dashboard_ready')throw Error('fixture: reveal failed')
      return res
    }
  },{once:true}))
  await page.goto('/#dashboard')
  await expect(page.locator('#meterError')).toContainText('刷新失败')
  await expect(page.locator('#dashQuotas')).toContainText('95%')
  await expect.poll(()=>scans(page)).toHaveLength(1)
  const actions=()=>page.evaluate(()=>(window as any).calls.map((c:any)=>c.command).filter((k:string)=>k.startsWith('plugin:window|')))
  await page.locator('.dash-header').dispatchEvent('mousedown',{button:0,detail:1})
  await page.locator('.dash-header').dispatchEvent('mousedown',{button:0,detail:2})
  await page.locator('#dashSettingsTrigger').dispatchEvent('mousedown',{button:0,detail:1})
  await page.locator('#periodSelect button').first().dispatchEvent('mousedown',{button:0,detail:2})
  expect(await actions()).toEqual(['plugin:window|start_dragging','plugin:window|toggle_maximize'])
  await resume(page,0)
  await page.locator('#refreshBtn').click()
  await expect.poll(()=>scans(page)).toHaveLength(2)
  await resume(page,1,0)
  await expect(page.locator('#meterError')).toBeHidden()
  await expect(page.locator('#dashHeroTokens')).toHaveText('108,649,564')
  expect(await page.evaluate(()=>(window as any).calls.filter((x:any)=>x.command==='dashboard_ready').length)).toBe(1)
})

test('旧 WebView 缺原生弹层时仍能选择外观、关闭详情和筛选趋势',async({page})=>{
  const errors:string[]=[]
  page.on('pageerror',e=>errors.push(e.message))
  await page.addInitScript(()=>{
    for(const name of ['popover','showPopover','hidePopover','togglePopover'])Reflect.deleteProperty(HTMLElement.prototype,name)
    for(const name of ['popoverTargetAction','popoverTargetElement'])Reflect.deleteProperty(HTMLButtonElement.prototype,name)
  })
  await page.addInitScript(monitorFixture)
  await page.emulateMedia({reducedMotion:'reduce'})
  await page.goto('/#dashboard')
  await expect(page.locator('#dashHeroTokens')).toHaveText('108,649,564')
  await page.locator('#dashSettingsTrigger').click()
  await page.locator('#meterTheme-trigger').click()
  await page.getByRole('option',{name:'深色',exact:true}).click()
  await expect(page.locator('#meterTheme')).toHaveValue('dark')
  await page.keyboard.press('Escape')
  await page.locator('.topo-node--endpoint').first().click()
  await expect(page.locator('#dashDrawer')).toBeVisible()
  await page.locator('#dashDrawerClose').click()
  await expect(page.locator('#dashDrawer')).not.toBeVisible()
  await page.locator('#trendsTab').click()
  await page.locator('#dashTrendFilterTrigger').click()
  await page.locator('[data-trend-series="codex"]').check()
  await page.keyboard.press('Escape')
  await expect(page.locator('#dashTrendFilter')).not.toBeVisible()
  await expect(page.locator('#dashLegend .dash-legend-row')).toHaveCount(1)
  expect(errors).toEqual([])
})

test('大窗初始模块失败只向 Windows 发送一次显窗回执', async ({page}) => {
  await page.addInitScript(monitorFixture)
  await page.addInitScript(() => {
    Object.defineProperty(navigator,'platform',{value:sessionStorage.getItem('platform') || 'MacIntel'})
    window.matchMedia = () => { throw Error('fixture: module initialization failed') }
  })
  for (const platform of ['MacIntel','Win32']) {
    if(platform==='MacIntel')await page.goto('/#dashboard')
    else await page.reload()
    await expect(page.locator('body')).toHaveText('仪表盘初始化失败，请重新打开。')
    const calls=await page.evaluate(()=>(window as any).calls.filter((c:any)=>c.command==='dashboard_ready'))
    expect(calls).toHaveLength(platform==='Win32'?1:0)
    await page.evaluate(()=>sessionStorage.setItem('platform','Win32'))
  }
})

test('Mac 首次状态读取失败后重试，不误调 Windows 的显示与材质命令',async({page})=>{
  const errors:string[]=[]
  page.on('pageerror',e=>errors.push(e.message))
  await page.addInitScript({content:'('+monitorFixture.toString()+')()'})
  await page.addInitScript(()=>document.addEventListener('readystatechange',()=>{
    if(document.readyState!=='interactive')return
    Object.defineProperty(navigator,'platform',{value:'MacIntel'})
    const host=window as any
    host.sample.platform='darwin'
    let first=true
    const invoke=host.__TAURI_INTERNALS__.invoke
    host.__TAURI_INTERNALS__.invoke=async(command:string,args:any)=>{
      const result=await invoke(command,args)
      if(command==='dashboard_state'&&first){first=false;throw Error('fixture: initial state unavailable')}
      return result
    }
  },{once:true}))
  await page.goto('/#dashboard')
  await expect(page.locator('html')).toHaveAttribute('data-mac-dashboard','')
  await expect(page.locator('#dashHeroTokens')).toHaveText('108,649,564')
  await expect(page.locator('#meterError')).toBeHidden()
  const commands:string[]=await page.evaluate(()=>(window as any).calls.map((c:any)=>c.command))
  expect(commands.filter(c=>c==='dashboard_state')).toHaveLength(2)
  expect(commands.filter(c=>c==='dashboard_snapshot')).toHaveLength(1)
  expect(commands.filter(c=>['dashboard_ready','dashboard_background','dashboard_open_settings'].includes(c))).toEqual([])
  expect(errors).toEqual([])
})
