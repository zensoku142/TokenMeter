import { expect, test, type Page } from '@playwright/test'
import { dashboardUsage, panelUsage } from './usage-fixture'
import { monitorFixture } from './monitor-fixture'
import { decodeThemeCode, encodeThemeCode, mergeThemeColors } from '../src/presentation/palette'

test.use({ viewport: { width: 360, height: 650 } })
function widgetFixture() {
  const w = window as any
  const backend = w.__TAURI_INTERNALS__
  const run = backend.invoke
  const p = w.sample
  const seed = w.widgetSeed ?? {}
  if (seed.display && !localStorage.getItem('tokenmeter.widget')) {
    localStorage.setItem('tokenmeter.widget',JSON.stringify(seed.display))
  }
  if (seed.empty) p.accounts = []
  Object.assign(p, {
    widget_view: seed.view ?? 'limits', widget_window: 'normal', theme:'system', windows_backdrop:'accent',
    autostart:false, auto_collapse:false, updates:false, language:'zh-cn', sync_accent:false,
    light_accent:'#1F1E1C', dark_accent:'#ECEBE8', classic_accent:'#B7EAD4', palettes:{}, active:seed.empty ? '' : 'codex',
    floating:'light_ring', tray_reading:'icon', roots:{codex:'C:/example',claude:'C:/cli'}, disabled_clients:[], task_monitor:{}, extra_pins:[],
    opacity:70, classic_opacity:90, classic_transparency:12, transparent:false,
    interval:60,minute_interval:5,minute_chart:'bar',provider_order:['codex','antigravity'],
    multi:false,cc_switch:false,pricing:{enabled:false,periods:[],weekdays:[],holidays:''},pets:[],
  },seed.appearance,JSON.parse(sessionStorage.getItem('widget-prefs') ?? '{}'))
  const { options, accounts, ...panelPrefs }=p
  const now = Math.floor(Date.now()/1000)
  const quota = (title:string,remaining:number,minutes:number,reset:number) =>
    ({title,remaining,minutes,reset:now+reset,remaining_history:[]})
  // 两个平台的账单和额度不同。特意让 Gemini 的账户 ID 与平台名不同，避免误按平台查询。
  if (accounts.length) {
    accounts[0].data.windows=[quota('5h',95,300,9620), quota('7d',53,10080,356620)]
    accounts[1].data.plan='Antigravity Pro Quota'
    accounts[1].data.windows=[quota('Gemini · 7d',64,10080,273600)]
  }
  if (seed.connections==='platforms') {
    const paid = (provider:string) => ({...accounts[1],provider,
      data:{...accounts[1].data,plan:'',balance:25,windows:[]}})
    accounts.splice(1,1,paid('openai'),paid('deepseek'))
    panelPrefs.provider_order=['codex','openai','deepseek']
  }
  if (seed.connections==='profiles') {
    const team = structuredClone(accounts[0])
    team.alias='Codex Team'
    team.data.windows[0].remaining=37
    accounts.push(team)
    panelPrefs.multi=true
  }
  const config={prefs:panelPrefs,accounts:accounts.map((a:any)=>({
    id:a.alias?'codex-team':a.provider==='antigravity'?'gemini-fixture':a.provider,provider:a.provider,revision:'sample',
    name:a.alias,pinned:true,fields:{},profile:!!a.alias,legacy:false,
  }))}
  // 隐藏的积分账户只在原生配置内存在，不能用仪表盘快照推断签到资格。
  for (const [provider,state] of Object.entries(seed.credits ?? {})) {
    const pinned = state !== 'hidden'
    config.accounts.push({id:provider,provider,revision:'rev-'+provider,name:'',fields:{},profile:false,pinned,legacy:false})
    if (pinned) accounts.push({...accounts[0],provider,
      data:{...accounts[0].data,plan:'',currency:'credits',balance:865,windows:[]}})
  }
  const snapshots = Object.fromEntries(config.accounts.filter((a:any)=>a.pinned).map((account:any,i:number)=>{
    const data = structuredClone(accounts[i].data)
    // 真实 snapshots 保留 Spark，dashboard_state 只含供主界面展示的额度。
    if (account.provider==='codex') data.windows.push(quota('codex-spark · 5h',8,300,7200))
    return [account.id,{revision:account.revision,data,loading:false,error:'',history:[]}]
  }))
  // 主窗同时拿到 ID 与匿名键。故意在排序之前分配标记，不能按显示名或行号关联账单。
  const quotaAccounts = accounts.slice()
  quotaAccounts.forEach((a:any,i:number)=>{
    a.id=config.accounts[i].id
    a.key=(i+1).toString(16).padStart(64,'0')
  })
  const hiddenAccounts = new Set<string>(JSON.parse(sessionStorage.getItem('hidden-accounts') ?? '[]'))
  function syncAccounts() {
    config.accounts.forEach((a:any) => { if(hiddenAccounts.has(a.id)) a.pinned=false })
    p.accounts=quotaAccounts.filter((_:any,i:number)=>config.accounts[i].pinned)
  }
  if (hiddenAccounts.size) syncAccounts()
  const day = (offset:number) => {
    const date = new Date()
    date.setDate(date.getDate()+offset)
    return date.toLocaleDateString('sv-SE')
  }
  function billing(id:string) {
    const codex = id==='codex'
    if (!snapshots[id] || !w.snapshot.groups.length) throw 'NO_DATA'
    const week = [2000,1200,1500,5300,2700,1800,1500]
    const days = Object.fromEntries(Array.from({length:366},(_,i)=>{
      const tokens = (week[i-359] ?? (i%15)*9300) * (codex?1:id==='codex-team'?3:2)
      return [day(i-365),{[id==='gemini-fixture'?'gemini-pro':'alpha']:{
        tokens,read:Math.floor(tokens*.6),output:Math.floor(tokens*.2),calls:1,cost:0,duration:0,timed_output:0,
      }}]
    }))
    return {at:now,days,activity:{},minutes:{},archives:0,unit:'',stale:false,expires:now+19*86400,
      stats:{lifetime_tokens:codex?33545262272:43210000,peak_daily_tokens:3904345,current_streak_days:7}}
  }
  // 与小窗 IPC 契约一致，只传按日、来源汇总的用量和费用，不借用大窗的会话明细。
  const days = new Map()
  for (const row of w.snapshot.groups) {
    const key = row.day + ':' + row.provider
    const day = days.get(key)
    if (!day) days.set(key,{...row,project:'',session:'',model:'',at:0})
    else for (const field of ['input','read','write','output','unknown','priced_usd','unpriced_tokens']) day[field] += row[field]
  }
  Object.assign(w.snapshot,{groups:[...days.values()],titles:{},live:{},summary_only:true})
  backend.metadata={currentWindow:{label:'main'},currentWebview:{label:'main'}}
  let panelSize = {width:360,height:650}
  backend.invoke=async (command:string,args:any)=>{
    if (w.limitedHost && ['plugin:webview|set_webview_zoom','plugin:window|current_monitor'].includes(command))
      throw new Error('window option unavailable')
    switch(command) {
      case 'tasks_available':case 'rendered':return false
      case 'configuration':return structuredClone(config)
      case 'dashboard_state': {
        if (w.holdPanel) await new Promise<void>(resolve=>{w.releasePanel=()=>{w.holdPanel=false;resolve()}})
        const state=await run(command,args)
        const key=(a:any)=>config.accounts[quotaAccounts.findIndex((x:any)=>x.key===a.key)]
        const rank=(a:any)=>{
          const entry=key(a)
          const index=panelPrefs.provider_order.indexOf(entry.profile?'profile:'+entry.id:entry.provider)
          return index<0?Infinity:index
        }
        state.accounts=state.accounts.filter((a:any)=>panelPrefs.multi || !key(a).profile).sort((a:any,b:any)=>rank(a)-rank(b))
        return state
      }
      case 'checkin_status': {
        w.calls.push({command,args})
        const state = seed.credits[args.id]
        if (state==='failed') throw 'AUTH_EXPIRED'
        return state==='ready' ? null : {state}
      }
      case 'daily_checkin':
        w.calls.push({command,args})
        return {state:'claimed',credits:50}
      case 'snapshots':return structuredClone(snapshots)
      case 'notices':return {}
      case 'plugin:window|current_monitor':return {scaleFactor:1,position:{x:0,y:0},size:{width:1920,height:1080},workArea:{position:{x:0,y:0},size:seed.workArea ?? {width:1920,height:1024}}}
      case 'plugin:window|outer_position':return {x:24,y:56}
      case 'plugin:window|outer_size':return {...panelSize}
      case 'plugin:window|set_size':
        panelSize=args.value.toPhysical(1)
        return run(command,args)
      case 'account_options': {
        const account = config.accounts.find((a:any)=>a.id===args.id)
        account.pinned=args.pinned
        if(args.pinned) hiddenAccounts.delete(args.id)
        else hiddenAccounts.add(args.id)
        sessionStorage.setItem('hidden-accounts',JSON.stringify([...hiddenAccounts]))
        syncAccounts()
        w.send('configuration',structuredClone(config))
        return
      }
      case 'save_preferences':
        w.calls.push({command,args})
        Object.assign(panelPrefs,args.patch)
        Object.assign(p,args.patch)
        if (seed.appearance || args.patch.active) sessionStorage.setItem('widget-prefs',JSON.stringify(panelPrefs))
        w.send('configuration',structuredClone(config))
        if(args.patch.disabled_clients) w.send('dashboard-usage')
        return
      case 'plugin:webview|set_webview_zoom':w.calls.push({command,args});return
      case 'tray_reading':case 'localize_tray':return
      case 'apply_surface':
        w.calls.push({command,args})
        if (!args.glass) return args.backdrop.transparent ? 'transparent' : 'solid'
        if (w.material === 'basic') return 'basic'
        if (args.backdrop.style==='frosted') return w.material ?? 'glass'
        return args.backdrop.style==='acrylic' ? 'glass' : args.backdrop.style
      case 'save_background':
        w.background = Array.from(args)
        return
      case 'clear_background':w.background = null;return
      case 'plugin:event|emit_to':w.calls.push({command,args});return
      case 'check_update': {
        w.calls.push({command,args})
        if (w.updateOffline) throw '无法获取 GitHub 版本信息'
        if (w.pauseUpdate) await new Promise(resolve => { w.resumeUpdate = resolve })
        const checked = Date.now() - (w.cachedAge ?? 0)
        return {version:args.preview?'9.9.0-beta.1':'9.8.7',hash:w.updateHash ?? 'a'.repeat(64),notes:'Example release',size:8192,newer:w.newer ?? true,
          checked_at:checked,next_check_at:checked + 3600000}
      }
      case 'data_location':return {current:'C:/example'}
      case 'widget_sources':return {sources:[{id:'sessions',exists:true}]}
      case 'plugin:app|version':return '2.1.0'
      case 'pet_state':return {roles:[],version:'',active:false}
      case 'open_service_status':w.calls.push({command,args});return
      case 'service_status':
        w.calls.push({command,args})
        return { status:{ indicator:'none', description:'All Systems Operational' }, incidents:[], components:[] }
      case 'show_panel':w.calls.push({command,args});w.send('panel-shown');return
      case 'open_dashboard':case 'collapse_panel':case 'widget_watch':case 'refresh':w.calls.push({command,args});return
      case 'dashboard_snapshot': {
        const snapshot = await run(command,args)
        if (w.holdUsage) {
          if (args.preferCached && w.previewUsage) snapshot.revalidate = true
          else await new Promise(resolve => { w.finishUsage = () => { snapshot.groups[0].input += 120; resolve(true) } })
        }
        snapshot.groups = snapshot.groups.filter((row:any)=>!p.disabled_clients.includes(row.provider))
        return snapshot
      }
      case 'billing_history':
        w.calls.push({command,args})
        return billing(args.id)
      default:return run(command,args)
    }
  }
}
async function start(page: Page, seed: {view?: string; empty?: boolean; connections?:'platforms'|'profiles'; credits?:Record<string,string>; workArea?:{width:number;height:number}; display?: Record<string,unknown>; appearance?: Record<string,unknown>} = {}) {
  const errors:string[]=[]
  page.on('pageerror',e=>{errors.push(e.message);console.log(e.stack?.slice(0,610))})
  page.on('console',m=>{if ((m.type()==='error'||m.text().includes('failed'))&&!m.text().includes('Permissions policy')) {
    errors.push(m.text().slice(0,270))
    console.log(m.location().url, m.text().slice(0,270))
  }})
  await page.addInitScript({content:'('+monitorFixture.toString()+')();window.widgetSeed='+JSON.stringify(seed)+';('+widgetFixture.toString()+')()'})
  await page.goto('/')
  return errors
}

async function expectDashboardShortcut(page: Page) {
  const button = page.locator('#dashboardButton')
  await expect(button).toBeVisible()
  await expect(button).toHaveAccessibleName('仪表盘')
  await expect(page.locator('#viewSwitcherMenu,.view-switcher-disclosure,#serviceStatusPanel')).toHaveCount(0)
}

async function expectNoDetailCalls(page: Page) {
  expect(await page.evaluate(() => (window as any).calls
    .filter((c:any)=>['dashboard_session','save_subscriptions'].includes(c.command)))).toEqual([])
  expect(await page.evaluate(() => Object.getOwnPropertyNames(window)
    .filter(name=>name==='tokenMonitor'||name.startsWith('TokenMonitor')))).toEqual([])
  await expect(page.locator('#session-detail,#breakdown,#trendsPanel,#subscriptionsPanel,#subscriptionEditorHost,#trendCollectionInput,#modelAliasesAccountGroup,#resetClientDisplayOrderButton')).toHaveCount(0)
}

test('widget queues an early settings click until the localized preferences are available', async ({page})=>{
  await page.addInitScript(()=>{(window as any).holdPanel=true})
  const errors=await start(page)
  await page.waitForFunction(()=>!!(window as any).releasePanel)
  await page.locator('#settingsButton').click()
  await expect(page.locator('#settingsPanel')).toBeHidden()
  await page.evaluate(()=>(window as any).releasePanel())
  await page.locator('[data-settings-section=general]').click()
  await expect(page.locator('#settingsPageTitle')).toHaveText('常规')
  await expect(page.locator('#appUpdateInstalled')).toHaveText(/^v\d+\./)
  expect(errors).toEqual([])
})

test('widget works without Web Crypto, popovers, monitor details or zoom during a long first scan', async ({page})=>{
  await page.addInitScript(()=>{
    const w=window as any
    w.limitedHost=w.holdUsage=true
    w.material='basic'
    Object.defineProperty(crypto,'subtle',{value:undefined})
    for (const key of ['popover','showPopover','hidePopover','togglePopover']) Reflect.deleteProperty(HTMLElement.prototype,key)
  })
  const errors=await start(page,{appearance:{windows_build:'19045',reduce_motion:'on'}})
  await expect(page.locator('#meterUsageStatus')).toHaveText('正在读取本机用量…')
  await expect(page.locator('#totalTokens')).toHaveText('—')
  await expect(page.locator('#homeLimits')).toContainText('95%')
  await page.locator('#settingsButton').click()
  await page.locator('[data-settings-section=general]').click()
  await expect(page.locator('#settingsPageTitle')).toHaveText('常规')
  await expect(page.locator('#appUpdateInstalled')).toHaveText(/^v\d+\./)
  await page.locator('#settingsPageBack').click()
  await page.locator('#settingsButton').click()
  await page.evaluate(()=> (window as any).finishUsage())
  await expect(page.locator('#totalTokens')).toHaveText('108,649,684')
  await expect(page.locator('#meterUsageStatus')).toHaveCount(0)
  await expandAccount(page)
  expect(errors).toEqual([])
})

test('widget delivers a slow first scan before combining ongoing log changes',async({page})=>{
  await page.addInitScript(()=>{(window as any).holdUsage=true})
  const errors=await start(page,{appearance:{reduce_motion:'on'}})
  await page.waitForFunction(()=>!!(window as any).finishUsage)
  const count=()=>page.evaluate(()=>(window as any).calls.filter((x:any)=>x.command==='dashboard_snapshot').length)
  await page.evaluate(()=>{for(let i=0;i<6;i++) (window as any).send('dashboard-logs')})
  await page.waitForTimeout(1400)
  expect(await count()).toBe(1)
  await page.evaluate(()=>{const w=window as any;w.holdUsage=false;w.finishUsage()})
  await expect(page.locator('#totalTokens')).toHaveText('108,649,684')
  await expect.poll(count).toBe(2)
  await expect(page.locator('#totalTokens')).toHaveText('108,649,564')
  expect(errors).toEqual([])
})

test('widget replaces a same-day startup preview once and keeps live totals',async({page})=>{
  await page.addInitScript(()=>{const w=window as any;w.holdUsage=w.previewUsage=true})
  const errors=await start(page,{appearance:{reduce_motion:'on'}})
  await expect(page.locator('#meterUsageStatus')).toHaveText('缓存数据 · 刷新中')
  await expect(page.locator('#totalTokens')).toHaveText('108,649,564')
  await page.waitForFunction(()=>!!(window as any).finishUsage)
  await page.evaluate(()=>(window as any).finishUsage())
  await expect(page.locator('#totalTokens')).toHaveText('108,649,684')
  await expect(page.locator('#meterUsageStatus')).toHaveCount(0)
  expect(await page.evaluate(()=>(window as any).calls.filter((x:any)=>x.command==='dashboard_snapshot').map((x:any)=>x.args)))
    .toEqual([{force:false,preferCached:true},{force:false,preferCached:false}])
  expect(errors).toEqual([])
})

test('widget daily summaries and the full dashboard agree for every period', async ({page}) => {
  await page.clock.setFixedTime(new Date('2026-12-26T08:00:00Z'))
  await page.addInitScript({content:'('+monitorFixture.toString()+')();if(!location.hash)('+widgetFixture.toString()+')()'})
  function usage(stats: Awaited<ReturnType<typeof panelUsage>>) {
    const totals = Object.fromEntries(Object.entries(stats.periods).map(([period, value]) => [
      period, [value.totalTokens, Math.round(value.costUsd*1e6), value.cacheReadTokens, value.cacheWriteTokens, value.outputTokens],
    ]))
    return {totals, sessions:Object.keys(stats.periods.allTime.sessions).length, preview: 'historyPreview' in stats}
  }
  await page.goto('/index.html#dashboard')
  // 分片首次打开大窗还要编译 Vue 模块。先确认挂载，再单独验证数字滚动后的最终文本。
  await expect(page.locator('html')).toHaveClass(/meter-ready/)
  await expect(page.locator('#dashHeroTokens')).toHaveText('108,649,564')
  const dashboard = usage((await dashboardUsage(page)).stats)
  expect(dashboard.preview).toBe(true)
  expect(dashboard.sessions).toBeGreaterThan(0)
  await page.goto('/')
  await showHome(page)
  await expect(page.locator('#totalTokens')).toHaveText('108,649,564')
  const panel = usage(await panelUsage(page))
  expect(Object.keys(panel.totals).sort()).toEqual(['allTime','last30','last7','month','today','week','year','yesterday'])
  expect(panel.totals).toEqual(dashboard.totals)
  expect(panel.sessions).toBe(0)
  expect(panel.preview).toBe(false)
  await expectNoDetailCalls(page)
})

test('多设备首页只把远端日汇总相加一次，账户额度和断开后的读数保留本机口径', async ({page}) => {
  const errors = await start(page)
  await showHome(page)
  await expect(page.locator('#totalTokens')).toHaveText('108,649,564')
  const connect = () => page.evaluate(() => {
    const w = window as any
    const row = { date: w.snapshot.groups[0].day, tokens: 1000, cost: 2,
      tokenComponentsAvailable: true, perClient: { codex: { tokens: 1000, cost: 2 } }, perModel: {} }
    w.snapshot.sync = { name: 'Win', error: '', peers: [{ deviceId: 'mac', hostname: 'MacBook',
      platform: 'darwin', updatedAt: new Date().toISOString(), daily: [row] }] }
    w.send('sync-usage')
  })
  await connect()
  await expect(page.locator('#meterUsageStatus')).toHaveText('全部设备')
  await expect(page.locator('#totalTokens')).toHaveText('108,650,564')
  await expect(page.locator('#cost')).toContainText('$57.97')
  await connect()
  await expandAccount(page)
  await expect(page.locator('#quotaContent .main-card > .hero strong')).toHaveText('95%')
  await showHome(page)
  await expect(page.locator('#totalTokens')).toHaveText('108,650,564')
  await page.evaluate(() => {
    const w = window as any
    delete w.snapshot.sync
    w.send('sync-usage')
  })
  await expect(page.locator('#totalTokens')).toHaveText('108,649,564')
  expect(errors).toEqual([])
})

test('widget displays the same local usage as the dashboard and upstream glass settings', async ({page},info)=>{
  const errors=await start(page)
  await page.waitForTimeout(1300)
  await expandAccount(page)
  await expect(page.locator('#quotaContent .main-card > .hero strong')).toHaveText('95%')
  await expect(page.locator('#quotaContent .main-card > .secondary .row b')).toHaveText('53%')
  await expect(page.locator('#totalTokens')).toBeVisible()
  await page.screenshot({path:info.outputPath('widget.png')})
  await showHome(page)
  await expect(page.locator('#totalTokens')).toContainText('108,649,564')
  await expect(page.locator('#cost')).toContainText('$55.97')
  await page.locator('#settingsButton').click()
  await page.locator('[data-settings-section="appearance"]').click()
  await expect(page.locator('#settingsPageTitle')).toHaveText('外观')
  await expect(page.locator(':is(#totalPanel, #homePanel, #viewSwitcher):visible')).toHaveCount(0)
  await page.screenshot({path:info.outputPath('appearance.png')})
  await expect(page.locator('#themePresetChips [data-preset-id=system]')).toHaveAttribute('aria-pressed','true')
  await expect(page.locator('#windowsBackdropInput')).toHaveValue('accent')
  await expect(page.locator('#glassInput')).toHaveValue('35')
  await expect(page.locator('#blurInput')).toHaveValue('0')
  await expect(page.locator('.shell')).toHaveCSS('background-color','rgba(255, 255, 255, 0.35)')
  expect(errors).toEqual([])
})

function accountButton(page:Page, provider:string) {
  return page.locator('#homeLimits .home-limit-account[data-provider='+provider+'] .home-limit-toggle')
}
async function expandAccount(page:Page, provider='codex') {
  const button=accountButton(page,provider).first()
  await expect(button).toBeVisible()
  if (await button.getAttribute('aria-expanded')!=='true') await button.click()
  await expect(button).toHaveAttribute('aria-expanded','true')
  await expect(page.locator('#quotaContent .widget-billing')).toBeVisible()
}
async function showHome(page: Page) {
  await expect(page.locator('#homePanel')).toBeVisible()
  const expanded=page.locator('.home-limit-toggle[aria-expanded=true]')
  if (await expanded.count()) await expanded.click()
  await expect(page.locator('#periodTabs')).toBeVisible()
  await expect(page.locator('#totalTokens')).toBeVisible()
  await expect(page.locator('#quotaPlatformTabs, #limitsPanel, #quotaContent')).toHaveCount(0)
}

async function expectCompactBilling(page: Page) {
  // 卡片和底栏都要留在小窗内。
  const selector = 'html,body,.shell,#homePanel,#quotaContent,#quotaContent .widget-billing,#quotaContent .card,#quotaContent .weekly,#quotaSpeed'
  expect(await page.locator(selector).evaluateAll(nodes=>nodes.filter(el=>el.scrollWidth>el.clientWidth+1)
    .map(el=>({name:el.id||el.className,extra:el.scrollWidth-el.clientWidth})))).toEqual([])
  await expect(page.locator('#viewSwitcher')).toBeInViewport({ratio:.99})
  await expect(page.locator('#settingsButton')).toBeInViewport({ratio:.99})
}

async function expectFullQuotaHeight(page:Page) {
  await expect(page.locator('#quotaContent .weekly')).toBeInViewport({ratio:.99})
  await expect(page.locator('#quotaContent .hero')).toBeInViewport({ratio:.99})
  await expect(page.locator('#quotaSpeed')).toBeInViewport({ratio:1})
}

test('widget expands a single account in Home and retains period controls',async({page},info)=>{
  await page.emulateMedia({colorScheme:'light'})
  const errors = await start(page)
  const codex=accountButton(page,'codex')
  const gemini=accountButton(page,'antigravity')
  const billing = page.locator('#quotaContent .widget-billing')
  const quota = billing.locator('.main-card > .hero strong,.main-card > .secondary .row b')
  const trend = billing.locator('.trend-values strong')
  await showHome(page)
  await expect(codex).toHaveAttribute('aria-expanded','false')
  await expect(gemini).toHaveAttribute('aria-expanded','false')
  await expect(codex).toContainText('95%')
  expect(await page.evaluate(()=>(window as any).calls.filter((c:any)=>c.command==='billing_history'))).toEqual([])
  await codex.press('Enter')
  await expect(codex).toHaveAttribute('aria-expanded','true')
  await expect(codex.locator('.home-limit-windows')).toHaveCount(0)
  await expect(page.locator('#quotaContent')).toHaveCount(1)
  expect(await page.evaluate(()=>[innerWidth,innerHeight])).toEqual([360,650])
  await expect(page.locator('#periodTabs')).toBeVisible()
  await expect(page.locator('.total-panel:visible')).toHaveCount(1)
  for(const section of ['.main-card','.trend']) await expect(billing.locator(section)).toBeInViewport({ratio:.99})
  await expect(page.locator('#quotaSpeed')).toBeInViewport({ratio:.99})
  await expect(quota).toHaveText(['95%','53%'])
  await expect(billing.locator('.main-card')).toContainText('已用 5%')
  await expect(billing.locator('.main-card .quota-reset')).toContainText(['重置','重置'])
  await expect(billing.locator('.weekly button')).toHaveCount(7)
  await expect(billing.locator('.activity,.year-scroll,.heatmap')).toHaveCount(0)
  await expect(billing.locator('.trend')).toContainText('近 7 天 Token 使用量')
  await expectCompactBilling(page)
  await page.screenshot({path:info.outputPath('quota-codex.png'),animations:'disabled'})
  await expect(trend).toHaveText('1.6万')
  const trendColor = () => trend.evaluate(el=>getComputedStyle(el).color)
  const light = await trendColor()
  await page.emulateMedia({colorScheme:'dark'})
  await expect.poll(trendColor).not.toBe(light)
  await expect(quota).toHaveText(['95%','53%'])
  await expectCompactBilling(page)
  await page.screenshot({path:info.outputPath('quota-dark.png'),animations:'disabled'})
  await page.emulateMedia({colorScheme:'light'})
  await expect.poll(trendColor).toBe(light)
  await gemini.click()
  await expect(gemini).toHaveAttribute('aria-expanded','true')
  await expect(codex).toHaveAttribute('aria-expanded','false')
  await expect(page.locator('#quotaContent')).toHaveCount(1)
  await expect(quota).toHaveText('64%')
  await expect(billing.locator('.main-card > .hero strong')).toHaveText('64%')
  await expect(billing.locator('.main-card > .secondary')).toHaveCount(0)
  await expect(trend).toHaveText('3.2万')
  await expect(billing.locator('.weekly button')).toHaveCount(7)
  await expect(billing.locator('.weekly button').last()).toHaveAttribute('aria-pressed','true')
  await expect(page.locator('#quotaSpeedValue')).toHaveText('— tok/s')
  await expect(billing.locator('.main-card .quota-periods,.main-card .quota-switch,.main-card .quota-detail')).toHaveCount(0)
  expect(await page.evaluate(()=>(window as any).sample.active)).toBe('codex')
  await expect.poll(()=>page.evaluate(()=>(window as any).calls.filter((c:any)=>c.command==='billing_history').at(-1)?.args.id))
    .toBe('gemini-fixture')
  await expectCompactBilling(page)
  await page.screenshot({path:info.outputPath('quota-gemini.png'),animations:'disabled'})
  await codex.press('Space')
  await expect(codex).toHaveAttribute('aria-expanded','true')
  await expect(quota).toHaveText(['95%','53%'])
  await expect(trend).toHaveText('1.6万')
  expect(await page.evaluate(()=>(window as any).calls.filter((c:any)=>c.command==='save_preferences'&&c.args.patch.active)
    .map((c:any)=>c.args.patch.active))).toEqual([])
  await page.setViewportSize({width:320,height:580})
  await expectCompactBilling(page)
  await page.screenshot({path:info.outputPath('quota-compact.png'),animations:'disabled'})
  await showHome(page)
  await expect(page.locator('#totalTokens')).toContainText('108,649,564')
  expect(errors).toEqual([])
})

test('widget keeps Codex, OpenAI API and DeepSeek icons and full labels visible at 360px',async({page},info)=>{
  const errors = await start(page,{connections:'platforms'})
  const rows=page.locator('#homeLimits .home-limit-account')
  await expect(rows).toHaveCount(3)
  await expect(page.locator('.app-title-mark:visible, .app-title-text:visible')).toHaveCount(0)
  await expect(page.locator('#liveDot, #liveDotInput, #tokenRateReveal')).toHaveCount(0)
  const actions = page.locator('.titlebar .window-actions')
  await expect(actions).toHaveCSS('opacity','1')
  const buttons = (await actions.boundingBox())!
  const row = (await page.locator('#periodTabs').boundingBox())!
  expect(buttons.y + buttons.height).toBeLessThanOrEqual(row.y)
  expect(buttons.x + buttons.width).toBeCloseTo(row.x + row.width,0)
  await page.locator('#minButton').hover()
  await expect(page.locator('#periodTabs')).toHaveCSS('pointer-events','auto')
  await page.mouse.move(5,5)
  for (const [provider,label] of [['codex','Codex'],['openai','OpenAI API'],['deepseek','DeepSeek']]) {
    const tab = accountButton(page,provider)
    await expect(tab.locator('.home-list-name')).toHaveText(label)
    await expect(tab).toBeInViewport({ratio:.99})
    await expect(tab.locator('.home-limit-account-head > :first-child')).toBeVisible()
  }
  expect(await rows.locator('.home-list-name').evaluateAll(labels=>labels.filter(el=>el.scrollWidth>el.clientWidth+1)
    .map(el=>el.textContent))).toEqual([])
  await expectCompactBilling(page)
  await page.screenshot({path:info.outputPath('quota-platforms.png'),animations:'disabled'})
  expect(errors).toEqual([])
})

const widgetWatch = (page:Page) => () => page.evaluate(()=>
  (window as any).calls.filter((c:any)=>c.command==='widget_watch').at(-1)?.args)

async function sendQuotaSample(page:Page) {
  await page.evaluate(()=>(window as any).rate(539500))
  await expect(page.locator('#quotaSpeedValue')).toHaveText(/^24(?:\.0+)? tok\/s$/)
}

test('widget switches quota and billing together across Codex profiles with the same revision',async({page})=>{
  const errors = await start(page,{connections:'profiles'})
  const tabs = accountButton(page,'codex')
  await expect(tabs).toHaveCount(2)
  await tabs.first().click()
  const quota = page.locator('#quotaContent .main-card').locator(':scope > .hero strong,:scope > .secondary .row b')
  const trend = page.locator('#quotaContent .trend-values strong')
  await expect(quota).toHaveText(['95%','53%'])
  await expect(trend).toHaveText('1.6万')
  const speed = page.locator('#quotaSpeedValue')
  await expect(speed).toHaveText('— tok/s')
  await sendQuotaSample(page)
  await tabs.last().click()
  await expect(tabs.last()).toHaveAttribute('aria-expanded','true')
  await expect(quota).toHaveText(['37%','53%'])
  await expect(trend).toHaveText('4.8万')
  await expect(speed).toHaveText('— tok/s')
  await page.evaluate(()=>(window as any).send('dashboard-rate',[{
    provider:'codex',model:'team',at:Date.now(),timedTokens:9000,
    timedOutputTokens:555,timedDurationMs:10000,recent:true,
  }]))
  await expect(speed).toHaveText('55.5 tok/s')
  expect(await page.evaluate(()=>(window as any).sample.active)).toEqual('codex')
  await tabs.first().click()
  await expect(quota).toHaveText(['95%','53%'])
  await expect(trend).toHaveText('1.6万')
  await expect(speed).toHaveText('24.0 tok/s')
  await expect(page.locator('#quotaSpeed')).toContainText('上次速度')
  expect(await page.evaluate(()=>(window as any).calls.filter((c:any)=>c.command==='billing_history')
    .map((c:any)=>c.args.id))).toEqual(['codex','codex-team','codex'])
  expect(errors).toEqual([])
})

test('额度详情按平台沿用隐藏的周期，切换账户不串到其他平台，恢复后仍排除 Spark', async ({page}) => {
  const errors = await start(page, {connections:'profiles', display:{
    limitProviderHiddenItems: {codex:['bad-key', ' [ "weekly", "7d", "", false ] ']},
  }})
  const quota = page.locator('#quotaContent .main-card').locator(':scope > .hero strong,:scope > .secondary .row b')
  const codex = accountButton(page, 'codex')
  await codex.first().click()
  await expect(quota).toHaveText(['95%'])
  await codex.last().click()
  await expect(quota).toHaveText(['37%'])
  await accountButton(page, 'antigravity').click()
  await expect(quota).toHaveText(['64%'])
  await page.evaluate(() => localStorage.setItem('tokenmeter.widget', JSON.stringify({limitProviderHiddenItems:{}})))
  await page.reload()
  await expandAccount(page)
  await expect(quota).toHaveText(['95%', '53%'])
  expect(errors).toEqual([])
})

test('多账户可直接添加第二个 Codex，只有点连接才会启动 CC Switch', async ({page}, info) => {
  const errors = await start(page, {appearance:{theme:'dark', cc_switch:true}})
  await page.keyboard.press('Control+k')
  await page.getByRole('button',{name:'添加账户',exact:true}).click()
  await page.getByText('管理多账户').click()
  const panel = page.locator('.meter-page')
  await expect(panel.getByText('连接 CC Switch')).toHaveCount(0)
  await page.evaluate(() => {
    const w = window as any
    const invoke = w.__TAURI_INTERNALS__.invoke
    w.__TAURI_INTERNALS__.invoke = async (command:string,args:any) => {
      if (command === 'connect_cc' || command === 'save_connection') {
        w.calls.push({command,args})
        if (command === 'connect_cc') throw 'CC_SWITCH_NOT_CONFIGURED'
        return
      }
      return invoke(command,args)
    }
  })
  await panel.getByLabel('启用多账户').check()
  const connect = panel.getByRole('button',{name:'连接 CC Switch'})
  await expect(connect).toBeVisible()
  await page.screenshot({path:info.outputPath('multi.png'),animations:'disabled'})
  await panel.getByRole('button',{name:'添加另一个账户 · Codex'}).click()
  await expect(panel.getByLabel('显示名称')).toHaveValue('')
  await panel.getByLabel('Codex 主目录').fill('C:/example/other-codex')
  await panel.getByText('保存并连接').click()
  await expect(page.locator('#meter-title')).toHaveText('多账户')
  const calls = await page.evaluate(() => (window as any).calls.filter((c:any) =>
    ['connect_cc','save_connection'].includes(c.command)))
  expect(calls).toHaveLength(1)
  expect(calls[0]).toMatchObject({command:'save_connection',args:{provider:'codex',fields:{HOME:'C:/example/other-codex'}}})
  expect(calls[0].args.accountId).toBeUndefined()
  await connect.click()
  await expect(page.locator('#widgetNotice')).toContainText('未找到 CC Switch 托管账户')
  expect(errors).toEqual([])
})

test('主页保留新版平台排序，同平台按账户顺序显示，关闭多账户仍能编辑档案', async ({page}, info) => {
  const errors = await start(page, {connections:'profiles', display:{limitProviderOrder:'antigravity,codex'}})
  const tabs = page.locator('#homeLimits .home-limit-account')
  await expect(tabs).toHaveCount(3)
  await expect(tabs.first()).toHaveAttribute('data-provider','antigravity')
  await expect(tabs.last()).toContainText('37%')
  await page.keyboard.press('Control+k')
  await page.locator('[data-entry=codex-team] .grip').dragTo(page.locator('[data-entry=codex] .identity'))
  await expect(page.locator('.provider-entry .identity strong')).toHaveText(['Gemini','Codex Team','Codex'])
  await page.locator('[data-entry=codex-team]').getByText('编辑').click()
  await page.getByRole('button',{name:'删除连接'}).click()
  await expect(page.locator('.picker .confirm')).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.locator('.connection')).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.locator('.picker .provider-list')).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(accountButton(page,'codex').first()).toContainText('37%')
  await expect(accountButton(page,'codex').last()).toContainText('95%')
  await page.evaluate(() => (window as any).send('navigate','profile:codex-team'))
  const name = page.locator('.meter-page').getByLabel('显示名称')
  await expect(name).toHaveValue('Codex Team')
  await page.keyboard.press('Escape')
  await page.keyboard.press('Control+k')
  await page.getByRole('button',{name:'添加账户',exact:true}).click()
  await expect(page.locator('.picker [data-entry=codex],.picker [data-entry=codex-team]')).toHaveCount(1)
  await page.getByText('管理多账户').click()
  await expect(page.getByRole('button',{name:'添加另一个账户 · Codex'})).toHaveCount(1)
  const show = page.getByLabel('Codex Team 显示')
  await expect(show).toBeChecked()
  await page.screenshot({path:info.outputPath('profiles.png'),animations:'disabled'})
  await show.uncheck()
  await expect(show).not.toBeChecked()
  await show.check()
  await page.getByLabel('启用多账户').uncheck()
  await expect(page.locator('.meter-page')).toContainText('多账户已关闭')
  await expect(show).toHaveCount(0)
  await page.locator('.meter-page').getByText('编辑',{exact:true}).click()
  await expect(name).toHaveValue('Codex Team')
  await page.keyboard.press('Control+,')
  await page.locator('#settingsButton').click()
  await expect(tabs).toHaveCount(2)
  await expect(accountButton(page,'codex')).toContainText('95%')
  await expect(page).toHaveURL('/')
  expect(errors).toEqual([])
})

test('widget keeps the last valid speed after idle, expiry and reload until a new sample arrives',async({page},info)=>{
  await page.clock.install()
  const errors = await start(page)
  await expandAccount(page)
  const speed = page.locator('#quotaSpeed.quota-speed')
  const value = speed.locator('#quotaSpeedValue')
  const watching = widgetWatch(page)
  await expect(speed).toContainText('当前速度')
  await expect(value).toHaveText('— tok/s')
  await expect.poll(watching).toEqual({visible:true,velocity:true})
  await expect(page.locator('#liveTokenRate')).toBeHidden()
  await page.evaluate(()=>(window as any).rate(539500,9000))
  await expect(value).toHaveText('24.0 tok/s')
  await expect(speed).toContainText('上次速度')
  await expect(speed).not.toHaveClass(/live/)
  await page.evaluate(()=>{
    const w=window as any
    const point = {at:Date.now(),model:'alpha',timedTokens:25000,timedDurationMs:10000,recent:true}
    w.send('dashboard-rate',[
      {...point,provider:'claude',timedOutputTokens:960},
      {...point,provider:'codex',timedOutputTokens:240},
      {...point,provider:'codex',model:'beta',timedOutputTokens:360},
      {...point,provider:'codex',model:'idle',timedOutputTokens:550,recent:false},
    ])
  })
  await expect(value).toHaveText('30.0 tok/s')
  await expect(speed).toContainText('当前速度')
  await expect(speed).toHaveClass(/live/)
  await page.screenshot({path:info.outputPath('quota-speed.png'),animations:'disabled'})
  await page.clock.fastForward(8001)
  await expect(speed).toContainText('上次速度')
  await expect(speed).not.toHaveClass(/live/)
  await expect(value).toHaveText('30.0 tok/s')
  await page.clock.fastForward(180001)
  await expect(value).toHaveText('30.0 tok/s')
  await page.reload()
  await expandAccount(page)
  await expect(speed).toContainText('上次速度')
  await expect(value).toHaveText('30.0 tok/s')
  await sendQuotaSample(page)
  await expect(speed).toContainText('当前速度')
  await expandAccount(page,'antigravity')
  await expect.poll(watching).toEqual({visible:true,velocity:false})
  await expect(value).toHaveText('— tok/s')
  await page.evaluate(()=>(window as any).rate(539500))
  await expect(value).toHaveText('— tok/s')
  await expandAccount(page,'codex')
  await expect.poll(watching).toEqual({visible:true,velocity:true})
  await expect(value).toHaveText('24.0 tok/s')
  await expect(speed).toContainText('上次速度')
  expect(errors).toEqual([])
})

test('widget reads Gemini speed from its own source and keeps it on an empty batch',async({page})=>{
  const errors = await start(page,{appearance:{roots:{codex:'C:/example',antigravity:'C:/gemini'}}})
  const value = page.locator('#quotaSpeedValue')
  const watching = widgetWatch(page)
  await expandAccount(page,'antigravity')
  await expect(page.locator('#quotaContent .main-card > .hero strong')).toHaveText('64%')
  await expect.poll(watching).toEqual({visible:true,velocity:true})
  await page.evaluate(()=>(window as any).send('dashboard-rate',[{
    provider:'antigravity',model:'gemini-pro',at:Date.now(),timedTokens:8000,
    timedOutputTokens:125,timedDurationMs:2000,recent:true,
  }]))
  await expect(value).toHaveText('62.5 tok/s')
  await page.evaluate(()=>(window as any).rate(539500))
  await expect(value).toHaveText('62.5 tok/s')
  await page.evaluate(()=>(window as any).send('dashboard-rate',[]))
  await expect(page.locator('#quotaSpeed')).toContainText('上次速度')
  await expect(value).toHaveText('62.5 tok/s')
  expect(errors).toEqual([])
})

test('widget never restores a speed saved for a previous connection',async({page})=>{
  const errors = await start(page)
  await expandAccount(page)
  await expect.poll(widgetWatch(page)).toEqual({visible:true,velocity:true})
  await sendQuotaSample(page)
  await page.evaluate(async()=>{
    const w=window as any
    const cfg=await w.__TAURI_INTERNALS__.invoke('configuration')
    cfg.accounts[0].revision='new-connection'
    w.send('configuration',cfg)
    w.send('reading',['codex',{revision:'new-connection',data:structuredClone(w.sample.accounts[0].data),
      error:'',loading:false,history:[]}])
  })
  await expect(page.locator('#quotaSpeedValue')).toHaveText('— tok/s')
  await expect(page.locator('#quotaSpeed')).not.toHaveClass(/live/)
  await sendQuotaSample(page)
  expect(errors).toEqual([])
})

test('widget stops quota speed sampling while hidden or folded and ignores late samples',async({page})=>{
  const errors = await start(page)
  await expandAccount(page)
  const value = page.locator('#quotaSpeedValue')
  const watching = widgetWatch(page)
  await expect.poll(watching).toEqual({visible:true,velocity:true})
  await sendQuotaSample(page)
  await page.evaluate(()=>(window as any).send('panel-hidden'))
  await expect.poll(watching).toEqual({visible:false,velocity:false})
  await page.evaluate(()=>{
    const w=window as any
    w.send('dashboard-rate',[{provider:'codex',model:'late',at:Date.now(),timedTokens:500,timedOutputTokens:400,timedDurationMs:1000,recent:true}])
    w.send('panel-shown')
  })
  await expect.poll(watching).toEqual({visible:true,velocity:true})
  await expect(value).toHaveText('24.0 tok/s')
  await expect(page.locator('#quotaSpeed')).toContainText('上次速度')
  await sendQuotaSample(page)
  await showHome(page)
  await expect.poll(watching).toEqual({visible:true,velocity:false})
  await expect(page.locator('#quotaSpeed')).toBeHidden()
  await page.evaluate(()=>(window as any).rate(539500))
  await expandAccount(page)
  await expect.poll(watching).toEqual({visible:true,velocity:true})
  await expect(value).toHaveText('24.0 tok/s')
  await expect(page.locator('#quotaSpeed')).toContainText('上次速度')
  expect(errors).toEqual([])
})

test('widget clears quota speed when tracking is turned off and waits for a new sample after re-enabling',async({page})=>{
  const errors = await start(page)
  await expandAccount(page)
  const watching = widgetWatch(page)
  const setTracking = async(enabled:boolean)=>{
    await page.locator('#settingsButton').click()
    await page.locator('[data-settings-section=tools]').click()
    // 关闭后该来源移入单独折叠的「未追踪」分组。
    if (enabled) {
      const untracked = page.locator('#clientDisplayUntrackedGroupToggle')
      if (await untracked.getAttribute('aria-expanded')==='false') await untracked.click()
    }
    await page.locator('#toolTrackEnabled-codex').setChecked(enabled)
    await expect.poll(()=>page.evaluate(()=>(window as any).sample.disabled_clients)).toEqual(enabled?[]:['codex'])
    await page.locator('#settingsPageBack').click()
    await page.locator('#settingsButton').click()
    await expect.poll(watching).toEqual({visible:true,velocity:enabled})
    await expect(page.locator('#quotaSpeedValue')).toHaveText('— tok/s')
  }
  await expect.poll(watching).toEqual({visible:true,velocity:true})
  await sendQuotaSample(page)
  await setTracking(false)
  await page.evaluate(()=>(window as any).rate(539500))
  await expect(page.locator('#quotaSpeedValue')).toHaveText('— tok/s')
  await setTracking(true)
  await sendQuotaSample(page)
  expect(errors).toEqual([])
})

test('the last expanded account remains in view when its usage arrives late',async({page})=>{
  const errors=await start(page,{
    credits:{workbuddy:'already',trae:'ready',qoder:'unavailable'},
    display:{homeLimitProviderOrder:'workbuddy,trae,qoder,antigravity,codex'},
  })
  await page.locator('.home-limit-more').click()
  await expect(page.locator('#homeLimits .home-limit-account').last()).toHaveAttribute('data-provider','codex')
  await page.evaluate(()=>{
    const w = window as any
    const invoke = w.__TAURI_INTERNALS__.invoke
    w.__TAURI_INTERNALS__.invoke = async (command:string,args:any) => {
      if (command==='billing_history') await new Promise(resolve=>{ w.releaseUsage=resolve })
      return invoke(command,args)
    }
  })
  await expandAccount(page)
  await expect(page.locator('#quotaContent .trend')).toHaveAttribute('aria-busy','true')
  await page.evaluate(()=>(window as any).releaseUsage())
  await expectFullQuotaHeight(page)
  await expectCompactBilling(page)
  expect(errors).toEqual([])
})

test('widget previews and selects a daily bar without drilling into activity',async({page})=>{
  const errors = await start(page)
  await expandAccount(page)
  const panel = page.locator('#quotaContent .widget-billing')
  const bars = panel.locator('.weekly button')
  await expect(panel.locator('.trend-values strong')).toHaveText('1.6万')
  await expect(panel.locator('.trend-values')).toContainText('日均 0.23万')
  await expect(panel.locator('.trend-values')).toContainText('今日 0.15万')
  await expect(bars).toHaveCount(7)
  expect(await bars.evaluateAll(nodes=>nodes.map(node=>node.getAttribute('title')?.split('\n')[0].split(' · ').at(-1))))
    .toEqual(['0.2万','0.12万','0.15万','0.53万','0.27万','0.18万','0.15万'])
  await expect(bars.last()).toHaveAttribute('aria-pressed','true')
  await expect(bars.nth(3).locator('.peak')).toHaveText('0.53万')
  const dates = await bars.evaluateAll(nodes=>nodes.map(node=>node.getAttribute('title')!.slice(5,10).replace('-','/')))
  await expect(panel.locator('.range')).toHaveText(dates[0]+' – '+dates[6])
  await expect(bars.locator('small')).toHaveText(dates.map(date=>date.slice(-2)))
  expect((await panel.locator('.trend').boundingBox())!.height).toBeLessThan(160)
  expect((await bars.nth(3).locator('i').boundingBox())!.height).toBeLessThan(50)
  const limits = page.locator('#quotaContent')
  await expect(limits.locator('.activity,.heatmap,.year-scroll,.day-picker,.activity-plot,.speed-readout,input[type=date]')).toHaveCount(0)
  await expect(limits).not.toContainText(/Token 活动|年度|今日分时|12 个月/)
  await expect(limits.getByRole('button',{name:/^(年度|今日分时|速度)$/})).toHaveCount(0)
  const original = page.url()
  const daily=panel.locator('.trend-values b').last()
  await bars.nth(3).hover()
  await expect(daily).toHaveText('0.53万')
  await expect(panel.locator('.peak')).toBeHidden()
  await bars.nth(3).click()
  await bars.first().hover()
  await expect(daily).toHaveText('0.2万')
  await page.mouse.move(4,4)
  await expect(daily).toHaveText('0.53万')
  await page.keyboard.press('F5')
  await expect.poll(()=>page.evaluate(()=>(window as any).calls.some((c:any)=>
    c.command==='billing_history' && c.args.force))).toBe(true)
  await expect(bars.nth(3)).toHaveAttribute('aria-pressed','true')
  await expect(daily).toHaveText('0.53万')
  await bars.nth(3).click()
  await expect(bars.last()).toHaveAttribute('aria-pressed','true')
  await expect(panel.locator('.trend-values')).toContainText('今日 0.15万')
  await expect(panel.locator('.trend-values strong')).toHaveText('1.6万')
  await expect(page).toHaveURL(original)
  await expect(limits.locator('#quotaSpeed')).toBeVisible()
  await expect(accountButton(page,'codex')).toHaveAttribute('aria-expanded','true')
  await expect(page.locator('#viewSwitcher')).toBeVisible()
  expect(await page.evaluate(()=>(window as any).calls.filter((c:any)=>
    ['local_report','scan_usage','open_dashboard'].includes(c.command)))).toEqual([])
  expect(errors).toEqual([])
})

async function requestedWidgetSizes(page:Page) {
  return page.evaluate(()=>(window as any).calls
    .filter((c:any)=>c.command==='plugin:window|set_size' && c.args.label==='main')
    .map((c:any)=>{
      const {width,height} = c.args.value.toPhysical(1)
      return {width,height}
    })) as Promise<{width:number;height:number}[]>
}

test('widget keeps a fixed 360 by 650 window across quota periods, refresh, settings and home',async({page},info)=>{
  const errors = await start(page)
  await expandAccount(page)
  const panel = page.locator('#quotaContent .widget-billing')
  const speed = page.locator('#quotaSpeed')
  const checkSize = async(control = '#settingsButton')=>{
    // 记录整个过程，包括先缩小后又恢复原尺寸的跳动。
    expect(page.viewportSize()).toEqual({width:360,height:650})
    expect((await requestedWidgetSizes(page)).filter(size=>size.width!==360 || size.height!==650)).toEqual([])
    await expect(page.locator(control)).toBeInViewport({ratio:.99})
  }
  const checkQuota = async(count:number,total:string)=>{
    await expect(panel.locator('.main-card .progress')).toHaveCount(count)
    await expect(panel.locator('.trend-values strong')).toHaveText(total)
    for (const section of ['.main-card','.trend','.weekly']) await expect(panel.locator(section)).toBeInViewport({ratio:.99})
    await expect(speed).toBeInViewport({ratio:.99})
    await expectCompactBilling(page)
    await checkSize()
  }
  await checkQuota(2,'1.6万')
  await sendQuotaSample(page)
  const totalTop = (await page.locator('#totalTokens').boundingBox())!.y
  await page.screenshot({path:info.outputPath('quota-fixed.png'),animations:'disabled'})
  await expandAccount(page,'antigravity')
  await checkQuota(1,'3.2万')
  expect((await page.locator('#totalTokens').boundingBox())!.y).toBe(totalTop)
  await page.screenshot({path:info.outputPath('quota-fixed-single.png'),animations:'disabled'})
  await expandAccount(page,'codex')
  await checkQuota(2,'1.6万')
  await page.evaluate(()=>(window as any).send('refresh'))
  await expect.poll(()=>page.evaluate(()=>(window as any).calls.some((c:any)=>
    c.command==='billing_history' && c.args.id==='codex' && c.args.force))).toBe(true)
  await checkQuota(2,'1.6万')
  await page.locator('#settingsButton').click()
  await page.locator('[data-settings-section=appearance]').click()
  await expect(page.locator('#themePresetChips')).toBeVisible()
  await checkSize('#settingsPageBack')
  await page.locator('#settingsPageBack').click()
  await page.locator('#settingsButton').click()
  await checkQuota(2,'1.6万')
  await showHome(page)
  await expect(page.locator('#totalTokens')).toContainText('108,649,564')
  await expect(page.locator('#viewSwitcher')).toBeInViewport({ratio:.99})
  await checkSize()
  await expandAccount(page)
  await checkQuota(2,'1.6万')
  expect(errors).toEqual([])
})

test('widget omits unsupported speed and empty bars in a balance-only account',async({page},info)=>{
  const errors = await start(page,{connections:'platforms'})
  await expandAccount(page)
  const panel = page.locator('#quotaContent')
  const cards = panel.locator('.main-card,.trend,#quotaSpeed')
  await expect(panel.locator('.trend-values strong')).toHaveText('1.6万')
  await expect(cards).toHaveCount(3)
  await expandAccount(page,'openai')
  await expect(panel.locator('.main-card')).toContainText('API 余额')
  await expect(panel.locator('.balance-value')).toContainText('25')
  await expect(panel.locator('.trend')).toContainText('当前连接仅提供余额')
  await expect(panel.locator('.weekly button,.main-card .progress')).toHaveCount(0)
  await expect(panel.locator('#quotaSpeed')).toHaveCount(0)
  for (const section of await cards.all()) await expect(section).toBeInViewport({ratio:.99})
  await expectCompactBilling(page)
  expect((await requestedWidgetSizes(page)).filter(size=>size.width!==360 || size.height!==650)).toEqual([])
  await page.screenshot({path:info.outputPath('quota-fixed-api.png'),animations:'disabled'})
  expect(errors).toEqual([])
})

test('widget scrolls the home list on a smaller screen without moving its footer',async({page},info)=>{
  const workArea = {width:320,height:340}
  const errors = await start(page,{workArea})
  await expandAccount(page)
  await expect.poll(async()=>(await requestedWidgetSizes(page)).at(-1)).toEqual(workArea)
  await page.setViewportSize(workArea)
  const limits = page.locator('#homePanel')
  const speed = page.locator('#quotaSpeed')
  await expect(limits.locator('.trend-values strong')).toHaveText('1.6万')
  await expectCompactBilling(page)
  await expect.poll(()=>limits.evaluate(el=>el.scrollHeight-el.clientHeight)).toBeGreaterThan(0)
  await limits.hover()
  await page.mouse.wheel(0,300)
  await expect.poll(()=>limits.evaluate(el=>el.scrollTop)).toBeGreaterThan(0)
  // 速度下方还有其他账户，较矮的窗口一次滚动可能已越过该行。
  await speed.scrollIntoViewIfNeeded()
  await expect(speed).toBeInViewport({ratio:.99})
  await expectCompactBilling(page)
  await page.mouse.move(4,4)
  await expect(page.getByRole('tooltip')).toBeHidden()
  await page.screenshot({path:info.outputPath('quota-small-screen.png'),animations:'disabled'})
  expect((await requestedWidgetSizes(page)).filter(size=>size.width>workArea.width || size.height>workArea.height)).toEqual([])
  expect(errors).toEqual([])
})

test('widget keeps the weekly reading, countdown and thin meter aligned at the largest text size',async({page})=>{
  const errors = await start(page,{connections:'platforms',appearance:{text_size:'largest',forecast:true}})
  await expandAccount(page)
  const card = page.locator('#quotaContent .main-card')
  await expect(card.locator('.hero strong')).toHaveText('95%')
  await page.setViewportSize({width:320,height:580})
  expect(await page.locator('#homeLimits .home-list-name').evaluateAll(labels=>
    labels.every(el=>el.clientWidth>0 && el.scrollWidth<=el.clientWidth+1))).toBe(true)
  for (const [remaining,label] of [[57,'57%'],[100,'100%'],[99.99,'>99.9%'],[0.01,'<0.1%'],[0,'0%']] as const) {
    await page.evaluate(value=>{
      const w=window as any
      const data=structuredClone(w.sample.accounts[0].data)
      data.windows=[{...data.windows[1],remaining:value}]
      w.send('reading',['codex',{revision:'sample',data,error:'',loading:false,history:[],forecast_note:'sampling'}])
    },remaining)
    const meter = card.getByRole('meter',{name:'每周额度'})
    await expect(meter).toHaveAttribute('aria-valuenow',String(remaining))
    await expect(card.locator('.hero strong')).toHaveText(label)
    await expect(card.locator('.quota-name')).toHaveText('每周剩余额度')
    await expect(card.locator('.quota-reset')).toHaveText('距重置')
    await expect(card.locator('.countdown')).toHaveText('4天3小时')
    const track = (await meter.boundingBox())!
    expect(track.height).toBe(4)
    await expect.poll(()=>meter.locator('i').evaluate(el=>el.getBoundingClientRect().width)).toBeCloseTo(track.width*remaining/100,1)
    const text = (await card.locator('.hero strong').boundingBox())!
    const timer = (await card.locator('.countdown').boundingBox())!
    expect(text.x+text.width).toBeLessThan(timer.x)
    expect(text.x).toBeCloseTo(track.x,0)
    expect(timer.x+timer.width).toBeCloseTo(track.x+track.width,0)
    expect(await card.locator('.hero strong').evaluate(el=>el.scrollWidth-el.clientWidth)).toBeLessThanOrEqual(1)
  }
  await expectFullQuotaHeight(page)
  await expectCompactBilling(page)
  expect(errors).toEqual([])
})

test('widget removes only expired quota percentages and progress bars',async({page})=>{
  const errors = await start(page)
  await expandAccount(page)
  const card = page.locator('#quotaContent .main-card')
  const expire = (i:number) => page.evaluate(index=>{
    const w=window as any
    const data=w.sample.accounts[0].data
    // 按快照时刻回拨，避免刚打开时跨过刷新计时器的边界。
    data.windows[index].reset=data.at-60
    w.send('reading',['codex',{revision:'sample',data:structuredClone(data),error:'',loading:false,history:[]}])
  },i)
  const primary = card.locator(':scope > .hero')
  const weekly = card.locator(':scope > .secondary[data-window="7d"] .row')
  await expect(card).toHaveAttribute('data-window','5h')
  await expect(primary.locator('strong')).toHaveText('95%')
  await expire(0)
  await expect(card.locator(':scope > .main-line .quota-reset')).toHaveText('已过期')
  await expect(primary.locator('strong')).toHaveText('—')
  await expect(primary).not.toContainText(/已用|\d+%/)
  await expect(card.locator(':scope > .progress')).toHaveCount(0)
  await expect(weekly.locator('b')).toHaveText('53%')
  await expect(weekly.locator('.progress')).toBeVisible()
  await expire(1)
  await expect(weekly.locator('.quota-reset')).toHaveText('已过期')
  await expect(weekly.locator('b')).toHaveCount(0)
  await expect(card).not.toContainText(/已用|\d+%/)
  await expect(card.locator('.progress')).toHaveCount(0)
  expect(errors).toEqual([])
})

test('widget lists three quota windows together without a selector',async({page},info)=>{
  const errors = await start(page)
  await expandAccount(page)
  const card = page.locator('#quotaContent .main-card')
  await expect(card.locator(':scope > .hero strong')).toHaveText('95%')
  await expect(card.locator(':scope > .secondary .row b')).toHaveText('53%')
  await page.evaluate(()=>{
    const w=window as any
    const data=structuredClone(w.sample.accounts[0].data)
    data.windows.push({...data.windows[1],title:'Additional weekly',remaining:32})
    w.send('reading',['codex',{revision:'sample',data,error:'',loading:false,history:[]}])
  })
  await expect(card.locator('.quota-periods,.quota-switch,.quota-detail,select')).toHaveCount(0)
  await expect(card.locator(':scope > .hero strong')).toHaveText('95%')
  await expect(card.locator(':scope > .secondary .row b')).toHaveText(['53%','32%'])
  await expect(card.locator(':scope > .secondary[data-window="Additional weekly"] .row b')).toHaveText('32%')
  await expect(card.locator('.progress[role=meter]')).toHaveCount(3)
  await expect(card.locator('.quota-reset')).toHaveCount(3)
  await expectCompactBilling(page)
  await expectFullQuotaHeight(page)
  await page.screenshot({path:info.outputPath('quota-three-periods.png'),animations:'disabled'})
  expect(errors).toEqual([])
})

test('widget attaches personal token estimates only to their reported quota window',async({page},info)=>{
  const errors = await start(page,{appearance:{forecast:true}})
  await expandAccount(page)
  const card = page.locator('#quotaContent .main-card')
  const hint = card.locator('.quota-note .hint')
  const reading = (forecast_window:string,remaining_tokens:number,error='') => page.evaluate(status=>{
    const w=window as any
    w.send('reading',['codex',{revision:'sample',data:structuredClone(w.sample.accounts[0].data),
      loading:false,history:[],...status}])
  },{forecast_window,remaining_tokens,error})
  await expect(card.locator(':scope > .secondary[data-window="7d"]')).toBeVisible()
  await reading('7d',245000)
  await expect(hint).toHaveText('每周额度 · 约剩 24.5万 Token')
  await expectCompactBilling(page)
  await expectFullQuotaHeight(page)
  await page.screenshot({path:info.outputPath('quota-estimate.png'),animations:'disabled'})
  await reading('5h',600)
  await expect(hint).toHaveText('5 小时额度 · 约剩 600 Token')
  await expect(card).not.toContainText('24.5万 Token')
  await reading('5h',600,'NETWORK_ERROR')
  await expect(card).not.toContainText('600 Token')
  expect(errors).toEqual([])
})

async function selectFrosted(page: Page) {
  await page.locator('#settingsButton').click()
  await page.locator('[data-settings-section=appearance]').click()
  await page.locator('#windowsBackdropInput + .select-control-trigger').click()
  await page.getByRole('option',{name:'磨砂玻璃',exact:true}).click()
  await expect(page.locator('#windowsBackdropInput')).toHaveValue('frosted')
  await expect(page.locator(':root[data-frosted]')).toHaveCount(1)
  await expect(page.locator('#glassInput')).toBeHidden()
  await expect(page.locator('#blurInput')).toBeHidden()
  await expect(page.locator('#frostedLevelInput')).toBeVisible()
  await expect(page.locator('#frostedLevelInput')).toHaveAttribute('type','range')
  await expect.poll(()=>page.evaluate(()=>(window as any).calls.filter((c:any)=>c.command==='apply_surface').at(-1)?.args))
    .toMatchObject({glass:true,backdrop:{style:'frosted'}})
}

test('widget frosted glass keeps light and dark levels separate and restores the original appearance',async({page},info)=>{
  await page.emulateMedia({colorScheme:'light'})
  const palettes = {light:{bg:'#f9f1e3',text:'#38281f',muted:'#645248',chart:'#9b512d'}}
  const errors = await start(page,{appearance:{glass_strength:52,glass_depth:40}})
  const level = page.locator('#frostedLevelInput')
  const shell = page.locator('.shell')
  const alpha = () => page.evaluate(()=>parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--surface-alpha')))
  await expect(shell).toHaveCSS('background-color','rgba(255, 255, 255, 0.52)')
  await selectFrosted(page)
  await expect(page.locator('html')).toHaveAttribute('data-backdrop','glass')
  await expect(level).toHaveAttribute('min','70')
  await expect(level).toHaveAttribute('max','100')
  await expect(level).toHaveValue('70')
  await expect.poll(alpha).toBeCloseTo(163/255,4)
  await expect(page.locator('#windowsBackdropNote')).toBeHidden()
  await expect(shell).toHaveCSS('background-color',/^rgba\(252, 253, 255, 0\.6[34]/)
  await expect(shell).toHaveCSS('background-image',/153deg.*32%.*70%.*55%/)
  await expect(shell).toHaveCSS('box-shadow',/22px/)
  await expect.poll(()=>shell.evaluate(el=>getComputedStyle(el,'::after').opacity)).toBe('0.025')
  await expect(page.locator('.settings-appearance-material')).toHaveCSS('background-image',/145deg.*58%/)
  await expect(page.locator('.settings-appearance-material')).toHaveCSS('box-shadow',/2px 7px/)
  // 旧版染色只替换内置色。运行中改用自定义色板，磨砂与切回后的普通玻璃都应使用原值。
  await page.evaluate(palettes=>(window as any).__TAURI_INTERNALS__.invoke('save_preferences',{patch:{palettes}}),palettes)
  await expect(shell).toHaveCSS('background-color',/^rgba\(249, 241, 227, 0\.6[34]/)
  await level.press('End')
  await expect.poll(alpha).toBeCloseTo(214/255,4)
  await page.emulateMedia({colorScheme:'dark'})
  await expect(level).toHaveValue('70')
  await expect.poll(alpha).toBeCloseTo(143/255,4)
  await expect(shell).toHaveCSS('background-color',/^rgba\(5, 5, 11, 0\.56/)
  await level.press('ArrowRight')
  await expect.poll(alpha).toBeCloseTo((143+61/30)/255,4)
  await expect.poll(()=>page.evaluate(()=>(window as any).sample.dark_opacity)).toBe(71)
  await page.emulateMedia({colorScheme:'light'})
  await expect(level).toHaveValue('100')
  await page.screenshot({path:info.outputPath('frosted.png'),animations:'disabled'})
  await page.locator('#closeButton').click()
  await page.evaluate(()=>(window as any).send('panel-shown'))
  await expect.poll(alpha).toBeCloseTo(214/255,4)
  await page.reload()
  await expect(page.locator(':root[data-frosted]')).toHaveCount(1)
  await expect.poll(alpha).toBeCloseTo(214/255,4)
  await page.locator('#settingsButton').click()
  await page.locator('[data-settings-section=appearance]').click()
  await expect(level).toHaveValue('100')
  await page.locator('#windowsBackdropInput').selectOption('accent',{force:true})
  await expect(page.locator(':root[data-frosted]')).toHaveCount(0)
  await expect(level).toBeHidden()
  await expect(page.locator('#glassInput')).toBeVisible()
  await expect(page.locator('#blurInput')).toBeVisible()
  await expect(shell).toHaveCSS('background-color','rgba(249, 241, 227, 0.52)')
  expect(await page.evaluate(()=>(window as any).sample)).toMatchObject({
    palettes,windows_backdrop:'accent',glass_strength:52,glass_depth:40,
    light_opacity:100,dark_opacity:71,light_transparency:12,dark_transparency:16,
  })
  expect(errors).toEqual([])
})

test.describe('Win10 旧版 WebView2 布局', () => {
  test.use({deviceScaleFactor:1.25})
  test('缺少 :has 时标题栏、首页和各级设置仍相互独立',async({page},info)=>{
    await page.addInitScript(()=>{(window as any).material='basic'})
    const errors=await start(page,{appearance:{windows_build:'19045'}})
    await showHome(page)
    // 模拟旧内核丢弃含有未知选择器的整组规则，包括按需加载的管理页样式。
    const dropUnsupported = () => page.evaluate(()=>{
      for (const sheet of document.styleSheets) {
        for (let i=sheet.cssRules.length-1;i>=0;i--) {
          const rule = sheet.cssRules[i]
          if (rule instanceof CSSStyleRule && rule.selectorText.includes(':has(')) sheet.deleteRule(i)
        }
      }
    })
    await dropUnsupported()
    await expect(page.locator('.app-title-mark')).toBeHidden()
    const buttons = (await page.locator('.titlebar .window-actions').boundingBox())!
    expect((await page.locator('#periodTabs').boundingBox())!.y).toBeGreaterThanOrEqual(buttons.y + buttons.height)
    await page.locator('#settingsButton').click()
    await page.locator('[data-settings-section=general]').click()
    await expect(page.locator('#settingsPageBack')).toBeVisible()
    await expect(page.locator('#settingsPageTitle')).toHaveText('常规')
    await expect(page.locator('#totalPanel:visible,#homePanel:visible,.footer:visible,#automaticAppUpdatesRow:visible')).toHaveCount(0)
    await page.screenshot({path:info.outputPath('general-125.png'),animations:'disabled'})
    await page.locator('#generalSettingsDetails [data-manage=system]').click()
    await expect(page.locator('#meter-title')).toHaveText('系统与数据')
    await dropUnsupported()
    await expect(page.locator('#settingsPanel:visible,#settingsPageBack:visible,#totalPanel:visible,.footer:visible')).toHaveCount(0)
    await page.locator('.meter-heading .main-view-back').click()
    await page.locator('#settingsPageBack').click()
    await page.locator('#settingsButton').click()
    await expect(page.locator('#totalTokens')).toBeVisible()
    await expect(page.locator('.footer')).toBeVisible()
    expect(errors).toEqual([])
  })
})

test('widget falls back to a readable basic surface without rebuilding hidden settings or blurring menus',async({page})=>{
  await page.emulateMedia({colorScheme:'light'})
  await page.addInitScript(()=>{(window as any).material='basic'})
  const errors = await start(page,{appearance:{windows_build:'19045',glass_strength:35}})
  const shell = page.locator('.shell')
  await expect(shell).toHaveCSS('background-color','rgba(255, 255, 255, 0.88)')
  await page.locator('#settingsButton').click()
  await page.locator('[data-settings-section=general]').click()
  await expect(page.locator('#startAtLoginInput')).toBeVisible()
  await expect(page.locator('#clientDisplayList > *, #mainViewInspector > *, #themePresetChips > *')).toHaveCount(0)
  await page.locator('#settingsPageBack').click()
  await page.locator('[data-settings-section=appearance]').click()
  await expect(page.locator('#glassInput')).toBeHidden()
  await expect(page.locator('#blurInput')).toBeHidden()
  await expect(page.locator('#frostedControls [role=status]')).toContainText('系统磨砂不可用')
  await page.locator('#windowsBackdropInput + .select-control-trigger').click()
  await expect(page.getByRole('option',{name:'磨砂玻璃',exact:true})).toBeVisible()
  await expect(page.locator('.content-blur-source')).toHaveCount(0)
  await page.keyboard.press('Escape')
  await page.locator('#frostedLevelInput').press('Home')
  await expect(shell).toHaveCSS('background-color','rgb(255, 255, 255)')
  await page.emulateMedia({colorScheme:'dark'})
  await expect(page.locator('#frostedLevelInput')).toHaveValue('16')
  await page.locator('input[name=systemGlassOption][value=off]').locator('..').click()
  await expect(page.locator('html')).toHaveAttribute('data-backdrop','transparent')
  await expect(page.locator('#glassInput')).toHaveValue('35')
  expect(await page.evaluate(()=>(window as any).sample)).toMatchObject({
    light_transparency:0,dark_transparency:16,windows_backdrop:'accent',glass_strength:35,
  })
  expect(errors).toEqual([])
})

test('widget frosted glass uses separate fallback transparency and turns off with system glass',async({page})=>{
  await page.emulateMedia({colorScheme:'light'})
  const errors = await start(page,{appearance:{light_opacity:84,dark_opacity:92}})
  await page.evaluate(()=>{(window as any).material='basic'})
  await selectFrosted(page)
  const level = page.locator('#frostedLevelInput')
  const alpha = () => page.evaluate(()=>parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--surface-alpha')))
  await expect(page.locator('html')).toHaveAttribute('data-backdrop','basic')
  await expect(page.locator('#frostedControls [role=status]')).toContainText('系统磨砂不可用')
  await expect(page.locator('.shell')).toHaveCSS('background-image','none')
  await expect.poll(()=>page.locator('.shell').evaluate(el=>getComputedStyle(el,'::after').opacity)).toBe('0.04')
  await expect(level).toHaveAttribute('min','0')
  await expect(level).toHaveAttribute('max','25')
  await expect(level).toHaveValue('12')
  await level.press('End')
  await expect.poll(alpha).toBeCloseTo(.75)
  await page.emulateMedia({colorScheme:'dark'})
  await expect(level).toHaveValue('16')
  await level.press('Home')
  await expect.poll(alpha).toBeCloseTo(1)
  await expect.poll(()=>page.evaluate(()=>(window as any).sample.dark_transparency)).toBe(0)
  await page.locator('input[name=systemGlassOption][value=off]').locator('..').click()
  await expect(page.locator(':root[data-frosted]')).toHaveCount(0)
  await expect(level).toBeHidden()
  await page.evaluate(()=>{(window as any).material='glass'})
  await page.locator('input[name=systemGlassOption][value=system]').locator('..').click()
  await expect(level).toHaveValue('92')
  await expect.poll(alpha).toBeCloseTo((143+61*22/30)/255,4)
  expect(await page.evaluate(()=>(window as any).sample)).toMatchObject({
    windows_backdrop:'frosted',glass_strength:35,glass_depth:0,
    light_opacity:84,dark_opacity:92,light_transparency:25,dark_transparency:0,
  })
  expect(errors).toEqual([])
})

test('widget stays on the merged home, changes periods, launches the dashboard and opens native management',async({page},info)=>{
  const errors=await start(page)
  await showHome(page)
  await expect(page.locator('#totalTokens')).toContainText('108,649,564')
  await page.locator('#periodTabs [data-period=allTime]').click()
  await expect(page.locator('#totalTokens')).toContainText('18,400,022,213')
  await page.locator('#periodTabs [data-period=today]').click()
  await expectDashboardShortcut(page)
  await expect(page.locator('#homePanel .home-module')).toHaveCount(1)
  await expect(page.locator('#homePanel .home-module-limits')).toContainText('Codex')
  await page.screenshot({path:info.outputPath('home.png'),animations:'disabled'})
  const launches = () => page.evaluate(()=>(window as any).calls.filter((c:any)=>c.command==='open_dashboard').length)
  await page.locator('#dashboardButton').click()
  await expect.poll(launches).toBe(1)
  await page.locator('#dashboardButton').press('Enter')
  await expect.poll(launches).toBe(2)
  await expect(page.locator('#homePanel')).toBeVisible()
  await expectNoDetailCalls(page)
  await page.locator('#settingsButton').click()
  const shell = await page.locator('.shell').elementHandle()
  await page.locator('[data-manage=platforms]').click()
  await expect(page.locator('#meter-title')).toHaveText('额度账户')
  await expect(page.locator('.picker [data-entry=codex]')).toBeVisible()
  await expect(page).toHaveURL('/')
  await expect(page.locator('.frame,.chip-row,.panel-home')).toHaveCount(0)
  await page.screenshot({path:info.outputPath('connection.png')})
  await page.getByRole('button',{name:'返回',exact:true}).click()
  await expect(page.locator('#settingsPanel')).toBeVisible()
  await expect(page.locator('[data-manage=platforms]')).toBeFocused()
  expect(await shell!.evaluate(el=>el===document.querySelector('.shell'))).toBe(true)
  await page.locator('#settingsButton').click()
  await expect(page.locator('#homePanel')).toBeVisible()
  await showHome(page)
  await expect(page.locator('#totalTokens')).toContainText('108,649,564')
  expect(errors).toEqual([])
})

test('主题代码只包含配色，主面板使用的 TM1 和 TM2 编解码保留兼容性', () => {
  const legacy = 'TM1-112233-445566-AABBCC-778899'
  const code = 'TM2-112233-445566-AABBCC-778899-CC8844'
  for (const valid of [legacy, code]) {
    const result = decodeThemeCode(' ' + valid.toLowerCase() + ' ')
    expect(result.ok).toBe(true)
    if (!result.ok) throw new Error(result.reason)
    // TM1 没有图表字段，渲染时由主面板的调色板合并函数补默认值。
    expect(mergeThemeColors(result.colors).chart).toBe(valid === legacy ? '#73bdf5' : '#cc8844')
    expect(encodeThemeCode({ ...result.colors, account:'hidden', path:'hidden' })).toBe(valid)
  }
  const invalid = ['', 'TM1-x', 'TM3-B7EAD4-303438-EEF5FB-A3ADBB', code + '-FFFFFF', legacy + '-FFFFFF',
    'TM2-112233-445566-AABBCC-778899', 'TM2-112233-445566-AABBCC-778899-ZZZZZZ']
  for (const value of invalid) expect(decodeThemeCode(value).ok, value).toBe(false)
})

test('跟随系统时可以直接展开高级配色，主题码只改变当前配色', async ({page}) => {
  await page.emulateMedia({colorScheme:'light'})
  const errors = await start(page)
  await expect(accountButton(page,'codex')).toBeVisible()
  await page.locator('#settingsButton').click()
  await page.locator('[data-settings-section=appearance]').click()
  await page.locator('#themeAdvancedToggle').click()
  const field = page.locator('#themeCodeInput')
  const dark = await page.evaluate(() => (window as any).sample.dark_accent)
  for (const code of ['TM1-112233-445566-AABBCC-778899','TM2-112233-445566-AABBCC-778899-CC8844']) {
    await field.fill(' ' + code.toLowerCase() + ' ')
    await field.press('Enter')
    await expect(field).toHaveValue(code)
    await expect.poll(() => page.evaluate(() => (window as any).sample)).toMatchObject({
      theme:'system', light_accent:'#112233', dark_accent:dark,
      palettes:{light:{chart:code.startsWith('TM1')?'#73bdf5':'#cc8844'}},
    })
  }
  await page.emulateMedia({colorScheme:'dark'})
  await expect(field).not.toHaveValue(/112233/)
  await page.emulateMedia({colorScheme:'light'})
  await expect(field).toHaveValue('TM2-112233-445566-AABBCC-778899-CC8844')
  expect(errors).toEqual([])
})

test('widget themes and sliders save through native preferences',async({page},info)=>{
  const errors=await start(page)
  await showHome(page)
  await expect(page.locator('#totalTokens')).toContainText('108,649,564')
  await page.locator('#settingsButton').click()
  await page.locator('[data-settings-section=appearance]').click()
  const chip=(id:string)=>page.locator('#themePresetChips [data-preset-id="'+id+'"]')
  await chip('dark').click()
  await expect(chip('dark')).toHaveAttribute('aria-pressed','true')
  await expect(page.locator('.shell')).toHaveCSS('background-color','rgba(18, 18, 18, 0.35)')
  const nativeCalls = () => page.evaluate(()=>(window as any).calls.filter((c:any)=>
    ['plugin:webview|set_webview_zoom','apply_surface'].includes(c.command)).length)
  const before = await nativeCalls()
  await expect(page.locator('#themeColorGrid > *,#vendorColorList > *')).toHaveCount(0)
  for (const [id, field, initial] of [['glassInput', 'glass_strength', 35], ['blurInput', 'glass_depth', 0]] as const) {
    const slider = page.locator('#' + id)
    const reset = slider.locator('..').locator('.settings-reset-button')
    await expect(reset).toBeHidden()
    for (const [key, value] of [['ArrowRight', initial + 1], ['End', 100], ['ArrowLeft', 99], ['Home', 0], ['ArrowRight', 1]] as const) {
      await slider.press(key)
      await expect(slider).toBeFocused()
      await expect(slider).toHaveCSS('outline-style','none')
      await expect(reset).toBeVisible({ visible: value !== initial })
      await expect(slider).toHaveValue(String(value))
      await expect.poll(() => page.evaluate(name => (window as any).sample[name], field)).toBe(value)
    }
    await reset.click()
    await expect(reset).toBeHidden()
    await expect(slider).toHaveValue(String(initial))
    await expect.poll(() => page.evaluate(name => (window as any).sample[name], field)).toBe(initial)
    await slider.press('ArrowRight')
    await expect.poll(() => page.evaluate(name => (window as any).sample[name], field)).toBe(initial + 1)
  }
  await expect(page.locator('#glassOpacityRow .slider-label')).toHaveCSS('column-gap','6px')
  await page.locator('#glassInput').fill('36')
  await expect.poll(() => page.evaluate(() => (window as any).sample.glass_strength)).toBe(36)
  expect(await nativeCalls()).toBe(before)
  await page.locator('#themeVendorToggle').click()
  await expect(page.locator('#vendorColorList .color-picker-swatch').first()).toBeVisible()
  await page.locator('#themeVendorToggle').click()
  await page.locator('#zoomInput').press('ArrowRight')
  await expect.poll(nativeCalls).toBeGreaterThan(before)
  await page.screenshot({path:info.outputPath('dark.png')})
  await chip('system').click()
  await expect(chip('system')).toHaveAttribute('aria-pressed','true')
  await page.locator('#minButton').click()
  await page.evaluate(()=>(window as any).send('tauri://focus'))
  await page.locator('#closeButton').click()
  const commands = await page.evaluate(()=>(window as any).calls.map((c:any)=>c.command))
  expect(commands.filter((command:string)=>command==='collapse_panel')).toHaveLength(2)
  expect(commands).not.toContain('plugin:window|minimize')
  expect(errors).toEqual([])
})


test('widget shows both quota periods together without details and saves the visible providers', async ({page},info) => {
  const errors = await start(page,{display:{limitsHistoryOpenMode:'hover'}})
  await expandAccount(page)
  const codex = page.locator('#quotaContent .main-card')
  const short = codex.locator(':scope > .hero')
  const weekly = codex.locator(':scope > .secondary[data-window="7d"] .row')
  const heading = codex.locator(':scope > .main-line')
  const progress = codex.locator(':scope > .progress[role=meter]')
  await expect(codex).toHaveAttribute('data-window','5h')
  await expect(codex.locator('.quota-periods,.quota-switch,.quota-detail,select,.quota-plan')).toHaveCount(0)
  await expect(codex).not.toContainText('spark')
  await expect(codex).not.toContainText('Pro 100')
  await expect(heading.locator('.quota-name')).toHaveText('5 小时剩余额度')
  await expect(heading.locator('.quota-reset')).toContainText('重置')
  await expect(short.locator('strong')).toHaveText('95%')
  await expect(codex.locator('.used')).toHaveText('已用 5%')
  await expect(progress).toHaveAttribute('aria-valuenow','95')
  await expect(progress).toBeVisible()
  await expect(weekly).toContainText('每周额度')
  await expect(weekly.locator('b')).toHaveText('53%')
  await expect(weekly.locator('.quota-reset')).toHaveText(/\d+.*重置/)
  await expect(weekly.getByRole('meter',{name:'每周额度'})).toHaveAttribute('aria-valuenow','53')
  await expect(short).toBeInViewport({ratio:.99})
  await expect(weekly).toBeInViewport({ratio:.99})
  await expect(weekly.locator('.progress')).toBeVisible()
  const centers = await weekly.evaluate(el=>Array.from(el.children,child=>{
    const rect = child.getBoundingClientRect()
    return rect.top + rect.height/2
  }))
  expect(Math.max(...centers)-Math.min(...centers)).toBeLessThan(3)
  await page.screenshot({path:info.outputPath('quota-periods.png'),animations:'disabled'})
  await expect(codex.locator('[data-limit-history]')).toHaveCount(0)
  await progress.hover()
  await page.waitForTimeout(400)
  await progress.click()
  await expect(page.locator('dialog.details.widget-billing,#widgetQuotaHistory:popover-open')).toHaveCount(0)
  expect(await page.evaluate(()=>(window as any).calls.filter((c:any)=>c.command==='codex_quota_history'))).toEqual([])
  await page.locator('#settingsButton').click()
  await page.locator('[data-settings-section=main]').click()
  await expect(page.locator('#limitsHistoryOpenModeInput')).toHaveCount(0)
  const items = page.locator('#mainViewInspector .quota-items')
  await items.locator('summary').click()
  await expect(items.locator('.limit-provider-usage-items')).toHaveCount(2)
  await expect(items.locator('input[type=password]')).toHaveCount(0)
  const period = items.locator('input[data-item-id]').first()
  await period.uncheck()
  await expect(period).not.toBeChecked()
  await period.check()
  await expect(period).toBeChecked()
  await page.locator('#showLimitUsedUsed').locator('..').click()
  await expect(page.locator('#showLimitUsedUsed')).toBeChecked()
  await page.locator('#settingsPageBack').click()
  await page.locator('#settingsPanel [data-manage=platforms]').click()
  await page.getByRole('checkbox',{name:'Gemini 显示'}).uncheck()
  await page.keyboard.press('Escape')
  await page.locator('#settingsButton').click()
  await expect(page.locator('#homeLimits .home-list-name')).toHaveText(['Codex'])
  await expect(codex.locator('.used')).toHaveText('已用 5%')
  await expect(weekly.locator('b')).toHaveText('53%')
  await page.reload()
  await expandAccount(page)
  await expect(page.locator('#homeLimits .home-list-name')).toHaveText(['Codex'])
  await expect(codex.locator('.used')).toHaveText('已用 5%')
  await expect(weekly.locator('b')).toHaveText('53%')
  await showHome(page)
  await expect(page.locator('#homePanel .home-limit-account')).toHaveCount(1)
  await expect(page.locator('#homePanel .home-limit-account')).toContainText('5%')
  expect(errors).toEqual([])
})

test('widget home hides check-ins without visible credit accounts and retains platform management',async({page},info)=>{
  const errors=await start(page,{view:'home',connections:'platforms',credits:{workbuddy:'hidden'},
    appearance:{extra_pins:['trae'],auto_checkin:true}})
  const card=page.locator('#homePanel .checkins')
  await expect(page.locator('#homePanel .home-module-limits')).toContainText('Codex')
  await page.keyboard.press('F5')
  await expect(card).toHaveCount(0)
  expect(await page.evaluate(()=>(window as any).calls.filter((c:any)=>c.command.includes('checkin')))).toEqual([])
  await page.screenshot({path:info.outputPath('home-no-checkins.png'),animations:'disabled'})
  await page.keyboard.press('Control+k')
  await page.getByPlaceholder('搜索平台或账户').fill('签到')
  await expect(page.locator('.identity strong')).toHaveText(['WorkBuddy'])
  await expect(page.getByRole('checkbox',{name:'WorkBuddy 显示'})).not.toBeChecked()
  await page.locator('[data-entry=workbuddy]').getByRole('button',{name:'编辑'}).click()
  await expect(page.locator('.connection .source')).toContainText('WorkBuddy')
  await expect(page.getByRole('checkbox',{name:'显示并自动刷新'})).toHaveCount(0)
  await page.getByRole('button',{name:'返回',exact:true}).click()
  await page.getByRole('button',{name:'添加账户',exact:true}).click()
  await page.getByPlaceholder('搜索 AI 平台').fill('签到')
  await expect(page.locator('.provider-entry.add .main-view-link-title')).toHaveText(['TRAE CN','Qoder CN'])
  await page.locator('[data-entry=add-trae]').click()
  await expect(page.locator('.connection .source')).toContainText('TRAE CN')
  await expect(page.getByRole('button',{name:'浏览器授权…'})).toBeVisible()
  await page.keyboard.press('Escape')
  await page.locator('[data-entry=add-qoder]').click()
  await expect(page.getByText('打开 Qoder 令牌设置')).toBeVisible()
  await page.keyboard.press('Escape')
  await page.keyboard.press('Escape')
  await page.keyboard.press('Escape')
  await expect(page.locator('#homePanel')).toBeVisible()
  await expect(card).toHaveCount(0)
  expect(errors).toEqual([])
})

test('widget home only lists configured visible credit accounts and removes the last hidden one',async({page},info)=>{
  const errors=await start(page,{view:'home',credits:{workbuddy:'hidden',trae:'ready'}})
  const card=page.locator('#homePanel .checkins')
  await expect(card.locator('.checkin strong')).toHaveText(['TRAE CN'])
  await expect(card.getByRole('button',{name:'一键签到'})).toBeEnabled()
  await expect(card.getByRole('switch',{name:'定时签到'})).not.toBeChecked()
  await page.screenshot({path:info.outputPath('home-one-checkin.png'),animations:'disabled'})
  await page.evaluate(async()=>{
    const w=window as any
    const config=await w.__TAURI_INTERNALS__.invoke('configuration')
    config.accounts.find((a:any)=>a.provider==='trae').pinned=false
    w.send('configuration',config)
  })
  await expect(card).toHaveCount(0)
  expect(await page.evaluate(()=>(window as any).calls.filter((c:any)=>c.command.includes('checkin'))
    .map((c:any)=>[c.command,c.args.id]))).toEqual([['checkin_status','trae']])
  expect(errors).toEqual([])
})

test('额度账户直接管理多账户和定时签到，与首页共用计划且不触发领取', async ({page}, info) => {
  const errors = await start(page, {credits:{workbuddy:'ready'}})
  await page.keyboard.press('Control+,')
  const search = page.locator('#settingsSearch')
  await search.fill('签到')
  await search.press('Enter')
  const accounts = page.locator('.meter-page')
  await accounts.getByRole('button',{name:'管理多账户'}).click()
  await expect(accounts).toHaveAttribute('data-page','multi')
  await page.keyboard.press('Escape')
  await expect(accounts).toHaveAttribute('data-page','platforms')
  await accounts.getByRole('button',{name:/10:05/}).click()
  await accounts.getByLabel('签到时间',{exact:true}).fill('11:20')
  await accounts.getByRole('switch',{name:'定时签到'}).check()
  await page.screenshot({path:info.outputPath('schedule.png'),animations:'disabled'})
  await page.keyboard.press('Escape')
  await expect(search).toHaveValue('签到')
  await page.locator('#settingsButton').click()
  await expect(page.locator('#homePanel .checkin-schedule')).toContainText('11:20')
  await expect(page.getByRole('switch',{name:'定时签到'})).toBeChecked()
  expect(await page.evaluate(()=>(window as any).calls.filter((c:any)=>c.command==='daily_checkin'))).toEqual([])
  await page.locator('#settingsButton').click()
  await expect(search).toHaveValue('')
  expect(errors).toEqual([])
})

test('widget home checks in only eligible accounts and saves the Beijing schedule',async({page},info)=>{
  const errors=await start(page,{credits:{workbuddy:'already',trae:'ready',qoder:'unavailable'}})
  const calls=(command:string)=>page.evaluate(name=>(window as any).calls.filter((c:any)=>c.command===name).map((c:any)=>c.args),command)
  await expect(page.locator('#homeLimits .home-limit-account')).toHaveCount(3)
  await page.locator('.home-limit-more').click()
  await expect(page.locator('#homeLimits .home-limit-account')).toHaveCount(5)
  await expect(accountButton(page,'qoder')).toBeVisible()
  await page.locator('.home-limit-more').click()
  await expect(page.locator('#homeLimits .home-limit-account')).toHaveCount(3)
  await showHome(page)
  const card=page.locator('#homePanel .checkins')
  const all=card.getByRole('button',{name:'一键签到'})
  await expect(card.locator('[data-id=workbuddy]')).toContainText('已签到')
  await expect(card.locator('[data-id=qoder]')).toContainText('暂无可领')
  await expect(all).toBeEnabled()
  expect(await calls('daily_checkin')).toEqual([])
  // 主页和原面板的基础样式不同，不能让重置规则吃掉按钮内边距。
  const actions=await card.locator('.all,.checkin > button,.checkin > [role=status]').evaluateAll(nodes=>nodes.map(node=>{
    const rect=node.getBoundingClientRect()
    return {left:rect.left,width:rect.width,padding:node.tagName==='BUTTON' ? parseFloat(getComputedStyle(node).paddingLeft) : null}
  }))
  expect(actions).toHaveLength(4)
  expect(new Set(actions.map(a=>a.left)).size).toBe(1)
  expect(actions.every(a=>a.width>=80 && (a.padding===null || a.padding>=8))).toBe(true)
  await page.screenshot({path:info.outputPath('home-checkins.png'),animations:'disabled'})
  await all.click()
  await expect(card.locator('[data-id=trae]')).toContainText('+50 积分')
  await expect(all).toBeDisabled()
  await card.getByRole('button',{name:/10:05/}).click()
  await card.getByLabel('签到时间',{exact:true}).fill('09:30')
  expect(await card.locator('.segments button').evaluateAll(nodes=>nodes.every(n=>n.clientHeight>=24))).toBe(true)
  await card.getByRole('button',{name:'周日'}).click()
  await card.getByRole('switch',{name:'定时签到'}).check()
  await expect(card).toContainText('北京时间 10:00')
  const patches = (await calls('save_preferences')).map((a:any)=>a.patch)
  expect(patches).toEqual(expect.arrayContaining([{auto_checkin:true},{checkin_time:'09:30'},{checkin_weekdays:[6]}]))
  await page.screenshot({path:info.outputPath('home-schedule.png'),animations:'disabled'})
  await page.keyboard.press('F5')
  await expect.poll(async()=>(await calls('checkin_status')).filter((a:any)=>a.id==='qoder').length).toBeGreaterThan(1)
  await expect(card.getByLabel('签到时间',{exact:true})).toHaveValue('09:30')
  await expect(card.getByRole('switch',{name:'定时签到'})).toBeChecked()
  await page.evaluate(()=>(window as any).send('panel-hidden'))
  await expect(card).toHaveCount(0)
  await page.evaluate(()=>(window as any).send('panel-shown'))
  await expect(card.getByRole('switch',{name:'定时签到'})).toBeChecked()
  await expect(card.getByRole('button',{name:/09:30/})).toContainText('周日')
  await expect(card.locator('[data-id=trae]')).toContainText('+50 积分')
  expect(await calls('daily_checkin')).toEqual([{id:'trae',revision:'rev-trae'}])
  expect(errors).toEqual([])
})

test('widget home submits multiple ready accounts once and skips failed status checks',async({page},info)=>{
  await page.setViewportSize({width:320,height:600})
  const errors=await start(page,{view:'home',appearance:{theme:'dark',text_size:'large'},
    credits:{workbuddy:'ready',trae:'failed',qoder:'ready'}})
  const card=page.locator('#homePanel .checkins')
  const all=card.getByRole('button',{name:'一键签到'})
  await expect(card.locator('[data-id=trae]')).toContainText('登录已过期')
  await expect(card.locator('[data-id=trae] button')).toHaveText('重查状态')
  await expect(all).toBeEnabled()
  await card.scrollIntoViewIfNeeded()
  await page.screenshot({path:info.outputPath('home-checkins-dark.png'),animations:'disabled'})
  expect(await card.evaluate(el=>el.scrollWidth-el.clientWidth)).toBe(0)
  await all.click()
  await expect(card.getByText('已签到',{exact:true})).toHaveCount(2)
  await expect(all).toBeDisabled()
  await expandAccount(page)
  await expect(card).toHaveCount(1)
  await showHome(page)
  await expect(card.getByText('已签到',{exact:true})).toHaveCount(2)
  expect(await page.evaluate(()=>(window as any).calls.filter((c:any)=>c.command==='daily_checkin').map((c:any)=>c.args.id)))
    .toEqual(['workbuddy','qoder'])
  expect(errors).toEqual([])
})

test('widget keeps local summary and opens the requested account on Home',async({page},info)=>{
  const errors = await start(page)
  await showHome(page)
  const home = page.locator('#homePanel')
  await expect(home.locator('.home-module')).toHaveCount(1)
  await expectDashboardShortcut(page)
  await expandAccount(page)
  await expectFullQuotaHeight(page)
  await page.screenshot({path:info.outputPath('quota-from-home.png'),animations:'disabled'})
  await page.evaluate(()=>(window as any).send('navigate','summary'))
  await expect(home.locator('#quotaContent')).toHaveCount(0)
  await page.evaluate(()=>(window as any).send('navigate','overview'))
  await expect(home.locator('.hero strong')).toHaveText('95%')

  await page.locator('#settingsButton').click()
  await expect(page.locator('[data-settings-section=subscriptions]')).toHaveCount(0)
  await page.locator('[data-settings-section=main]').click()
  await expect(page.locator('#viewDisplayList,#hiddenViewList,.main-view-nav,#serviceProviderList,#resetViewDisplayOrderButton')).toHaveCount(0)
  await expect(page.locator('#mainViewInspector .home-module-preference-row')).toHaveCount(0)
  await expect(page.locator('#mainViewInspector .home-limit-providers-link')).toBeVisible()
  await page.screenshot({path:info.outputPath('home-settings.png')})
  await expectNoDetailCalls(page)
  expect(errors).toEqual([])
})

test('widget recovers a retired saved view without dropping the selected period',async({page})=>{
  const removed = 'tool,model,project,session,device,trends,subscriptions'
  const dashboard = {sessionTitlesEnabled:false,sessionContextMetric:'remaining',deviceIconOverrides:{local:{local:'laptop'}}}
  const errors = await start(page,{view:'project',display:{
    ...dashboard,
    lastViewState:{period:'allTime',breakdown:'subscriptions'},
    viewDisplayOrder:removed+',home,limits,status',hiddenViews:'status,session',
    homeModuleOrder:removed+',limits',hiddenHomeModules:'limits',
    hiddenClients:'codex',pinnedClients:'claude',
  }})
  await expect(page.locator('#homePanel')).toBeVisible()
  await expect(page.locator('#totalTokens')).toBeVisible()
  const saved = await page.evaluate(()=>JSON.parse(localStorage.getItem('tokenmeter.widget')!))
  expect(saved).toMatchObject({lastViewState:{period:'allTime',breakdown:'home'}})
  for (const key of ['viewDisplayOrder','hiddenViews','homeModuleOrder','hiddenHomeModules','hiddenClients','pinnedClients']) expect(saved).not.toHaveProperty(key)
  await expectDashboardShortcut(page)
  await expect(page.locator('#homePanel .home-module-limits')).toContainText('Codex')
  await expect(page.locator('#totalTokens')).toContainText('18,400,022,213')
  // 小窗与大窗共用显示偏好，切换视图时不能清掉大窗仍在使用的会话和设备选项。
  await expect.poll(()=>page.evaluate(()=>JSON.parse(localStorage.getItem('tokenmeter.widget')!)))
    .toMatchObject({...dashboard,lastViewState:{period:'allTime',breakdown:'home'}})
  await page.reload()
  await expect(page.locator('#homePanel')).toBeVisible()
  await expect(page.locator('#totalTokens')).toContainText('18,400,022,213')
  await expectNoDetailCalls(page)
  expect(errors).toEqual([])
})

test('widget can recover when all quota providers and legacy views were hidden',async({page})=>{
  const errors = await start(page,{view:'device',display:{
    hiddenLimitProviders:['codex','antigravity'],hiddenViews:'home,limits,status',
    viewDisplayOrder:'session,trends,device,subscriptions,tool,model,project',
  }})
  await expect(page.locator('#homePanel')).toBeVisible()
  await expectDashboardShortcut(page)
  expect(await page.evaluate(()=>(window as any).calls.some((c:any)=>c.command==='service_status'))).toBe(false)
  await page.locator('#settingsButton').click()
  await page.locator('#settingsPanel [data-manage=platforms]').click()
  const codex = page.getByRole('checkbox',{name:'Codex 显示'})
  await expect(codex).not.toBeChecked()
  await codex.check()
  await expect(codex).toBeChecked()
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('tokenmeter.widget')!).hiddenLimitProviders)).toEqual(['antigravity'])
  await page.keyboard.press('Escape')
  await page.locator('#settingsButton').click()
  await expect(page.locator('#homePanel .home-module-limits')).toContainText('Codex')
  await expectNoDetailCalls(page)
  expect(errors).toEqual([])
})

test('widget with no account falls back to home and keeps connection management and dashboard available',async({page},info)=>{
  const errors = await start(page,{empty:true,view:'session',display:{
    lastViewState:{period:'today',breakdown:'limits'},hiddenViews:'home,status',
  }})
  const connect = page.locator('#homePanel [data-manage=connections]')
  await expect(connect).toBeVisible()
  await expect(page.locator('#totalTokens')).toContainText('108,649,564')
  await expectDashboardShortcut(page)
  await page.locator('#dashboardButton').click()
  expect(await page.evaluate(()=>(window as any).calls.filter((c:any)=>c.command==='open_dashboard').length)).toBe(1)
  await expectNoDetailCalls(page)
  await page.screenshot({path:info.outputPath('home-empty.png'),animations:'disabled'})
  await connect.click()
  await expect(page.locator('#meter-title')).toHaveText('额度账户')
  await expect(page.getByRole('button',{name:'添加账户'})).toBeVisible()
  await expect(page.locator('.picker .provider-entry')).toHaveCount(0)
  await expect(page).toHaveURL('/')
  await page.getByRole('button',{name:'返回',exact:true}).click()
  await expect(connect).toBeVisible()
  expect(errors).toEqual([])
})

test('widget restores account limits after reconnecting without local usage sources',async({page})=>{
  const errors = await start(page)
  await showHome(page)
  const total = page.locator('#totalTokens')
  await expect(total).toHaveText('108,649,564')
  const account = await page.evaluate(async () => {
    const w = window as any
    const config = await w.__TAURI_INTERNALS__.invoke('configuration')
    const account = {view:w.sample.accounts[0],saved:config.accounts[0]}
    w.sample.accounts = []
    Object.assign(w.snapshot,{groups:[],activity:{}})
    w.send('configuration',{accounts:[],prefs:{...config.prefs,active:'',roots:{}}})
    w.send('dashboard-usage')
    return account
  })
  await expect(total).toHaveText('0')
  const connect = page.locator('#homePanel [data-manage=connections]')
  await expect(connect).toBeVisible()
  await page.evaluate(async ({view,saved}) => {
    const w = window as any
    const {prefs} = await w.__TAURI_INTERNALS__.invoke('configuration')
    w.sample.accounts = [view]
    w.send('configuration',{accounts:[saved],prefs:{...prefs,active:saved.id,roots:{}}})
    w.send('reading',[saved.id,{revision:saved.revision,data:view.data}])
  },account)
  await expect(connect).toBeHidden()
  await expect(page.locator('#homePanel .home-module-limits')).toContainText('Codex')
  await expectDashboardShortcut(page)
  await expandAccount(page)
  await expect(page.locator('#homeLimits .home-list-name')).toHaveText(['Codex'])
  await expect(page.locator('#quotaContent .main-card > .hero strong')).toHaveText('95%')
  await expect(page.locator('#quotaContent .main-card > .secondary .row b')).toHaveText('53%')
  await showHome(page)
  await expect(total).toHaveText('0')
  await expectNoDetailCalls(page)
  expect(errors).toEqual([])
})

test('widget reacts to real rate samples and keeps collection scoped to visible windows', async ({page}) => {
  const errors = await start(page)
  await showHome(page)
  const watching = widgetWatch(page)
  await expect(page.locator('#totalTokens')).toContainText('108,649,564')
  await expect.poll(watching).toEqual({visible:true, velocity:false})
  await page.locator('#settingsButton').click()
  await page.locator('[data-settings-section=appearance]').click()
  await page.locator('#showLiveTokenRateInput').check()
  await expect.poll(watching).toEqual({visible:true,velocity:true})
  await page.locator('#settingsPageBack').click()
  await page.locator('#settingsButton').click()
  // 与原版一致，鼠标停留在齿轮上时会暂时把底栏空间让给快捷按钮。
  await page.mouse.move(10,50)
  await page.evaluate(()=>(window as any).rate(539500))
  const reading = page.locator('#liveTokenRate')
  await expect(reading).toHaveAttribute('aria-label', /323.7万 TPM.*24 tok\/s/)
  await reading.click()
  await expect(reading).toHaveAttribute('data-mode','speed')
  await expect(page.locator('#liveTokenRateValue')).toContainText('24')
  await page.locator('#settingsButton').click()
  await page.locator('#minButton').click()
  await expect.poll(watching).toEqual({visible:false,velocity:false})
  await page.evaluate(()=>(window as any).send('panel-shown'))
  await expect.poll(watching).toEqual({visible:true,velocity:true})
  await page.locator('#closeButton').click()
  await expect.poll(watching).toEqual({visible:false,velocity:false})
  expect(errors).toEqual([])
})

test('widget retires saved status views and their settings while keeping the selected period', async ({page}) => {
  const errors = await start(page,{view:'status',display:{
    lastViewState:{period:'month',breakdown:'status'},viewDisplayOrder:'status,limits,home',hiddenViews:'home',
    serviceProviderDisplayOrder:'openai,claude',hiddenServiceProviders:'openai',serviceStatusRefreshMs:5000,
  }})
  await expect(page.locator('#homePanel')).toBeVisible()
  await expectDashboardShortcut(page)
  await expect(page.locator('#periodTabs [data-period=month]')).toHaveClass(/active/)
  await page.locator('#settingsButton').click()
  await page.locator('[data-settings-section=main]').click()
  await expect(page.locator('#mainViewInspector .home-limit-providers-link')).toBeVisible()
  await expect(page.locator('#settingsPanel')).not.toContainText('服务状态')
  await expect(page.locator('#settingsPanel [data-view],#serviceProviderList,#viewDisplayList,#hiddenViewList')).toHaveCount(0)
  await page.locator('#settingsPageBack').click()
  await page.locator('#settingsButton').click()
  await page.keyboard.press('F5')
  await expandAccount(page)
  const saved = await page.evaluate(()=>JSON.parse(localStorage.getItem('tokenmeter.widget')!))
  expect(saved.lastViewState).toEqual({period:'month',breakdown:'home'})
  for (const key of ['viewDisplayOrder','hiddenViews','serviceProviderDisplayOrder','hiddenServiceProviders','serviceStatusRefreshMs'])
    expect(saved).not.toHaveProperty(key)
  expect(await page.evaluate(()=>(window as any).calls.filter((c:any)=>c.command.includes('service_status')))).toEqual([])
  expect(errors).toEqual([])
})

test('自动更新按上次成功时间补查，关闭后只允许手动检查', async ({page}) => {
  await page.clock.install()
  await page.addInitScript(() => { Object.assign(window,{cachedAge:55*60000,newer:false}) })
  const errors = await start(page,{appearance:{updates:true,preview:false}})
  const checks = () => page.evaluate(() => (window as any).calls.filter((c:any)=>c.command==='check_update').map((c:any)=>c.args.auto))
  await expect.poll(checks).toEqual([true])
  await expect(page.locator('#appUpdatePill')).toBeHidden()
  await page.locator('#settingsButton').click()
  await page.locator('[data-settings-section=general]').click()
  await expect(page.locator('#appUpdateCheckedAt')).toBeVisible()
  await expect(page.locator('#appUpdateCheckedAt')).toContainText('55')
  await expect(page.locator('#appUpdateLatest')).toContainText('已是最新')
  await page.locator('#settingsPageBack').click()
  await page.evaluate(() => { Object.assign(window,{cachedAge:0,newer:true}) })
  await page.clock.fastForward(4*60000)
  expect(await checks()).toEqual([true])
  await page.clock.fastForward(60001)
  await expect(page.locator('#appUpdatePillAction')).toBeVisible()
  expect(await checks()).toEqual([true,true])
  await page.locator('[data-settings-section=general]').click()
  await page.getByLabel('自动检查更新（每小时）').uncheck()
  await page.clock.fastForward(3600001)
  expect(await checks()).toEqual([true,true])
  await page.locator('#appUpdateCheckButton').click()
  await expect.poll(checks).toEqual([true,true,false])
  expect(errors).toEqual([])
})

test('自动检查失败后重试，联网时补查并尊重已跳过的安装包', async ({page}) => {
  await page.clock.install()
  await page.addInitScript(() => { (window as any).updateOffline = true })
  const errors = await start(page,{appearance:{updates:true,skipped:'a'.repeat(64)}})
  const count = () => page.evaluate(() => (window as any).calls.filter((c:any)=>c.command==='check_update').length)
  await expect(page.locator('#appUpdateMessage')).toHaveClass(/error/)
  expect(await count()).toBe(1)
  await page.clock.fastForward(5*60000+1)
  await expect.poll(count).toBe(2)
  await page.evaluate(() => {
    ;(window as any).updateOffline = false
    window.dispatchEvent(new Event('online'))
  })
  await expect.poll(count).toBe(3)
  await expect(page.locator('#appUpdateMessage')).toHaveText('')
  await expect(page.locator('#appUpdatePill')).toBeHidden()
  await page.clock.fastForward(5*60000+1)
  expect(await count()).toBe(3)
  expect(errors).toEqual([])
})

test('更新通道切换后不采用旧请求，同版本新包需重新确认', async ({page}) => {
  await page.clock.install()
  await page.addInitScript(() => { (window as any).pauseUpdate = true })
  const errors = await start(page,{appearance:{updates:true,preview:false}})
  await page.locator('#settingsButton').click()
  await page.locator('[data-settings-section=general]').click()
  await expect(page.locator('#appUpdateCheckButton')).toBeDisabled()
  await page.locator('#meterUpdateChannel').selectOption('preview',{force:true})
  await expect(page.locator('#meterUpdateChannel')).toHaveValue('preview')
  await page.evaluate(() => {
    const w = window as any
    w.pauseUpdate = false
    w.resumeUpdate()
  })
  await expect(page.locator('#appUpdateLatest')).toContainText('9.9.0-beta.1')
  await page.locator('#appUpdateViewReleaseButton').click()
  await page.getByRole('button',{name:'下载并安装',exact:true}).click()
  await expect(page.getByRole('button',{name:'确认退出并安装'})).toBeVisible()
  await page.evaluate(() => { (window as any).updateHash = 'b'.repeat(64) })
  await page.clock.fastForward(3600001)
  await expect(page.getByRole('button',{name:'下载并安装',exact:true})).toBeVisible()
  expect(errors).toEqual([])
})

test('widget only shows the download reminder when an update is available',async({page},info) => {
  const errors = await start(page)
  await showHome(page)
  await expect(page.locator('#totalTokens')).toContainText('108,649,564')
  await expect(page.locator('#appUpdatePill')).toBeHidden()
  await page.locator('#settingsButton').click()
  await page.locator('[data-settings-section=general]').click()
  await page.locator('#appUpdateCheckButton').click()
  await expect(page.locator('#appUpdateLatest')).toContainText('9.8.7')
  await expect(page.locator('#appUpdateViewReleaseButton')).toBeVisible()
  await expect(page.locator('#appUpdatePillAction')).toBeHidden()
  await page.locator('#settingsPageBack').click()
  await expect(page.locator('#appUpdatePillAction')).toBeVisible()
  await page.screenshot({path:info.outputPath('update.png')})
  const scroll = await page.locator('#settingsPanel').evaluate(el => el.scrollTop)
  await page.locator('#appUpdatePillAction').click()
  await expect(page).toHaveURL('/')
  await expect(page.locator('.meter-page .section-tabs .selected')).toHaveText('更新与关于')
  await expect(page.getByText(/发现 v9\.8\.7/)).toBeVisible()
  await page.getByRole('button',{name:'下载并安装',exact:true}).click()
  await expect(page.getByRole('button',{name:'确认退出并安装'})).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.locator('#settingsPanel')).toBeVisible()
  await expect.poll(()=>page.locator('#settingsPanel').evaluate(el=>el.scrollTop)).toBe(scroll)
  expect(errors).toEqual([])
})

test('widget keeps collection and source health without per-tool visibility, pinning or sorting',async({page},info) => {
  const errors = await start(page)
  await showHome(page)
  const controls = page.locator('#toolsSettingsDetails')
  const scanCount = () => page.evaluate(()=>(window as any).calls.filter((c:any)=>c.command==='dashboard_snapshot'&&c.args.force).length)
  await expect(page.locator('#totalTokens')).toContainText('108,649,564')
  await page.locator('#settingsButton').click()
  await page.locator('[data-settings-section=tools]').click()
  await expect(controls.locator('.tool-preference-row')).toHaveCount(2)
  const tracking = controls.locator('#toolTrackEnabled-codex')
  await expect(controls.locator('.tool-preference-row :is([id^=toolVisibility-],[id^=toolPin-],.preference-order-handle):visible')).toHaveCount(0)
  await expect(tracking).toBeChecked()
  expect(await page.evaluate(()=>(window as any).sample.disabled_clients)).toEqual([])
  await expect(page.locator('#totalTokens')).toContainText('108,649,564')
  await controls.locator('#toolHealthDisclosure-codex').click()
  await expect(controls.locator('#toolHealthPanel-codex')).toContainText('sessions')
  await expect(page.locator('#toolsSettingsSummary')).toContainText('2')
  await expect(page.locator('#toolsSettingsSummary')).not.toContainText(/显示|置顶/)
  await expect(controls.locator('#toolHealthPanel-codex')).toContainText('1.09亿')
  await page.waitForTimeout(340)
  await page.screenshot({path:info.outputPath('collection.png')})
  await controls.locator('#clientDisplaySearchInput').fill('Codex')
  const prior = await scanCount()
  await tracking.uncheck()
  await expect.poll(()=>page.evaluate(()=>(window as any).sample.disabled_clients)).toEqual(['codex'])
  await expect(page.locator('#totalTokens')).toHaveText('0')
  expect(await scanCount()).toBe(prior+1)
  expect(await page.evaluate(()=>(window as any).sample.roots.codex)).toBe('C:/example')
  await tracking.check()
  await expect(page.locator('#totalTokens')).toContainText('108,649,564')
  expect(await scanCount()).toBe(prior+2)
  const before = await scanCount()
  await controls.locator('#fullUsageScanButton').click()
  await expect.poll(scanCount).toBeGreaterThan(before)
  expect(errors).toEqual([])
})

test('自动汇率清除本币覆盖值，手动汇率的显示精度不改变保存精度',async({page})=>{
  const errors=await start(page)
  await expect(page.locator('#cost')).toHaveText('$55.97')
  await page.locator('#settingsButton').click()
  await page.locator('[data-settings-section=main]').click()
  const saved=()=>page.evaluate(()=>JSON.parse(localStorage.getItem('tokenmeter.widget')!))
  await page.locator('#currencyInput').selectOption('JPY',{force:true})
  await expect(page.locator('#cost')).toHaveText('JP¥8,843')
  await page.locator('#currencyRateModeManual').locator('..').click()
  const rate=page.locator('#currencyRateOverrideInput')
  await expect(rate).toHaveValue('1')
  await rate.fill('157.6723')
  await rate.press('Tab')
  await expect(rate).toHaveValue('157.67')
  await expect.poll(saved).toMatchObject({currency:'JPY',currencyRates:{JPY:157.6723}})
  await expect(page.locator('#cost')).toHaveText('JP¥8,825')
  await page.reload()
  await expect(page.locator('#cost')).toHaveText('JP¥8,825')
  await page.locator('#settingsButton').click()
  await page.locator('[data-settings-section=main]').click()
  await page.locator('#currencyRateModeAuto').locator('..').click()
  await expect(page.locator('#cost')).toHaveText('JP¥8,843')
  expect((await saved()).currencyRates).toEqual({})
  await page.locator('#periodMonthModeInput').selectOption('week',{force:true})
  await page.locator('#availablePeriodTabs button').first().click()
  await expect.poll(saved).toMatchObject({periodTabOrder:['today','week','allTime','yesterday']})
  await page.locator('#shownPeriodTabs button').first().click()
  await expect.poll(saved).toMatchObject({lastViewState:{period:'week'},periodTabOrder:['week','allTime','yesterday']})
  expect(errors).toEqual([])
})

test('退出后不再响应延迟的托盘、采集和刷新事件',async({page})=>{
  const errors=await start(page)
  await expect(page.locator('#cost')).toHaveText('$55.97')
  const reads=()=>page.evaluate(()=>(window as any).calls.filter((x:any)=>
    ['refresh','dashboard_snapshot','save_preferences','widget_watch'].includes(x.command)).map((x:any)=>x.command))
  await page.evaluate(()=>window.dispatchEvent(new Event('pagehide')))
  await expect.poll(widgetWatch(page)).toEqual({visible:false,velocity:false})
  const before=await reads()
  const prevented=await page.evaluate(()=>{
    for(const event of ['panel-shown','dashboard-usage','refresh','dashboard-logs']) (window as any).send(event)
    return ['F5',',','k'].map(key=>!window.dispatchEvent(new KeyboardEvent('keydown',{key,ctrlKey:key!=='F5',cancelable:true})))
  })
  expect(prevented).toEqual([false,false,false])
  expect(await reads()).toEqual(before)
  expect(errors).toEqual([])
})

test('只隐藏选中的平台余额，恢复后不改变账户或另一个平台', async({page})=>{
  const errors=await start(page,{connections:'platforms'})
  const row=(name:string)=>page.locator('#homeLimits [data-provider="'+name+'"]')
  await expect(row('openai')).toBeVisible()
  await expect(row('deepseek')).toBeVisible()
  await page.locator('#settingsButton').click()
  await page.locator('[data-settings-section=main]').click()
  await page.locator('.quota-items summary').click()
  const balances=page.locator('.quota-items [data-item-id=credits]')
  await expect(balances).toHaveCount(2)
  await balances.first().uncheck()
  await expect(row('openai')).toHaveCount(0)
  await expect(row('deepseek')).toHaveCount(1)
  await page.reload()
  await expect(row('deepseek')).toBeVisible()
  await expect(row('openai')).toHaveCount(0)
  await page.locator('#settingsButton').click()
  await page.locator('[data-settings-section=main]').click()
  await page.locator('.quota-items summary').click()
  await expect(balances.first()).not.toBeChecked()
  await balances.first().check()
  await expect(row('openai')).toHaveCount(1)
  expect(await page.evaluate(()=>(window as any).calls.filter((c:any)=>c.command==='save_preferences'))).toEqual([])
  expect(errors).toEqual([])
})

test('保存失败回退输入，另一窗口更新偏好后不重复扫描',async({page})=>{
  const errors=await start(page)
  await expect(page.locator('#cost')).toHaveText('$55.97')
  await page.locator('#settingsButton').click()
  await page.locator('[data-settings-section=appearance]').click()
  await page.evaluate(()=>{
    const api=(window as any).__TAURI_INTERNALS__
    const invoke=api.invoke
    api.invoke=(command:string,args:any)=>command==='save_preferences' && args.patch.text_size
      ? Promise.reject('save failed') : invoke(command,args)
  })
  const size=page.locator('#textSizeInput')
  await size.selectOption('largest',{force:true})
  await expect(size).toHaveValue('standard')
  await expect(page.locator('#widgetNotice')).toBeVisible()
  await page.evaluate(()=>{
    const key='tokenmeter.widget'
    const next=JSON.stringify({...JSON.parse(localStorage.getItem(key)!),currency:'JPY',showCompactTotalTokens:true})
    localStorage.setItem(key,next)
    window.dispatchEvent(new StorageEvent('storage',{key,newValue:next}))
  })
  await page.keyboard.press('Escape')
  await page.keyboard.press('Escape')
  await expect(page.locator('#cost')).toHaveText('JP¥8,843')
  await expect(page.locator('#totalTokensCompact')).toContainText('1.09亿')
  expect(await page.evaluate(()=>(window as any).calls.filter((c:any)=>c.command==='dashboard_snapshot').length)).toBe(1)
  expect(errors).toEqual([])
})

test('更新预览可用键盘忽略指定安装包且不会启动下载',async({page})=>{
  const errors=await start(page)
  await page.locator('#settingsButton').click()
  await page.locator('[data-settings-section=general]').click()
  await page.locator('#appUpdateCheckButton').click()
  await expect(page.locator('#appUpdateNotesDetails')).toContainText('Example release')
  await page.locator('#settingsPageBack').click()
  const button=page.locator('#appUpdatePillAction')
  await button.hover()
  await expect(page.locator('#appUpdatePopover')).toBeVisible()
  await button.focus()
  await page.keyboard.press('Tab')
  await expect(page.locator('#appUpdatePopoverDismiss')).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(button).toBeHidden()
  expect(await page.evaluate(()=>(window as any).sample.skipped)).toBe('a'.repeat(64))
  expect(await page.evaluate(()=>(window as any).calls.filter((c:any)=>/download|install/.test(c.command)))).toEqual([])
  expect(errors).toEqual([])
})

test('widget switches between side rings and a floating ball, and changes tray readings',async({page},info) => {
  const errors = await start(page)
  await showHome(page)
  const pref = (key:string) => page.evaluate(key=>(window as any).sample[key],key)
  await expect(page.locator('#totalTokens')).toContainText('108,649,564')
  await page.locator('#settingsButton').click()
  await page.locator('[data-settings-section=window]').click()
  await page.locator('#display-tab-edgeDock').click()
  await expect(page.locator('#meterRingEnabled')).toBeChecked()
  await expect(page.locator('#edgeDockInput')).toBeHidden()
  await page.locator('#meterRailDock-trigger').click()
  await page.getByRole('option',{name:'顶部'}).click()
  await expect.poll(()=>page.evaluate(()=>(window as any).calls
    .find((c:any)=>c.command==='plugin:event|emit_to' && c.args.event==='rail-dock')?.args.payload)).toBe('top')
  await expect(page.locator('#meterRingWidth')).toHaveValue('64')
  await page.locator('#meterRingWidth').press('ArrowRight')
  await expect.poll(()=>pref('ring_width')).toBe(65)
  const autoFold = page.locator('#meterRingAutoFold')
  const compactQuota = page.locator('#meterRingFoldQuota')
  await expect(autoFold).not.toBeChecked()
  await expect(compactQuota).toBeHidden()
  await autoFold.check()
  await expect.poll(()=>pref('ring_auto_fold')).toBe(true)
  await expect(compactQuota).not.toBeChecked()
  await compactQuota.check()
  await expect.poll(()=>pref('ring_fold_quota')).toBe(true)
  await page.locator('#meterRingRecent').check()
  await expect.poll(()=>pref('ring_recent')).toBe(true)
  await page.screenshot({path:info.outputPath('rings.png')})
  await page.locator('#display-tab-floatingBubble').click()
  await expect(autoFold).toBeHidden()
  await page.locator('#meterBallEnabled').check()
  await expect.poll(()=>pref('floating')).toBe('ball')
  await expect(page.locator('#meterRingEnabled')).not.toBeChecked()
  await page.locator('#meterBallReading-trigger').click()
  await page.getByRole('option',{name:'每周额度'}).click()
  await expect.poll(()=>pref('ball_reading')).toBe('weekly')
  await page.locator('#meterBallSize').press('ArrowRight')
  await expect.poll(()=>pref('size')).toBe(89)
  await page.locator('#meterBallEnabled').uncheck()
  await expect.poll(()=>pref('floating')).toBe('hidden')
  await page.locator('#display-tab-tray').click()
  await page.locator('#meterTrayReading-trigger').click()
  await page.getByRole('option',{name:'每周额度'}).click()
  await expect.poll(()=>pref('tray_reading')).toBe('weekly')
  await page.screenshot({path:info.outputPath('tray.png')})
  expect(errors).toEqual([])
})

test('widget background picker applies a local PNG, saves opacity and restores the glass', async ({page}) => {
  const errors = await start(page)
  await showHome(page)
  await expect(page.locator('#totalTokens')).toContainText('108,649,564')
  await page.locator('#settingsButton').click()
  await page.locator('[data-settings-section=appearance]').click()
  const file = page.waitForEvent('filechooser')
  await page.locator('#chooseBackgroundImageButton').click()
  await (await file).setFiles('assets/pet/vpet-preview.png')
  await expect(page.locator('.shell')).toHaveClass(/has-custom-background/)
  expect(await page.evaluate(()=>(window as any).background.slice(0,8))).toEqual([137,80,78,71,13,10,26,10])
  await page.locator('#backgroundImageOpacityInput').press('ArrowRight')
  await expect.poll(()=>page.evaluate(()=>(window as any).sample.background_opacity)).toBe(29)
  await page.locator('#clearBackgroundImageButton').click()
  await expect(page.locator('.shell')).not.toHaveClass(/has-custom-background/)
  await expect(page.locator('#windowsBackdropInput')).toHaveValue('accent')
  await expect(page.locator('#backgroundImageOpacityInput')).toBeHidden()
  expect(errors).toEqual([])
})

test('widget reuses the live snapshot, reprices on change and discards a delayed old scan', async ({page}) => {
  await page.clock.install()
  const errors = await start(page)
  await showHome(page)
  const cost = page.locator('#cost')
  await expect(cost).toContainText('$55.97')
  const scans = () => page.evaluate(()=>(window as any).calls.filter((c:any)=>c.command==='dashboard_snapshot').length)
  const before = await scans()
  // 跨过一次真实的 15 秒轮询，命中缓存时不应再向原生层读快照。
  await page.clock.fastForward(15100)
  expect(await scans()).toBe(before)
  await page.evaluate(() => {
    const w = window as any
    w.snapshot.groups[0].priced_usd += 10
    w.send('prices-changed')
  })
  await expect(cost).toContainText('$65.97')
  expect(await scans()).toBe(before+1)
  await page.evaluate(() => {
    const w = window as any
    const backend=w.__TAURI_INTERNALS__
    const invoke=backend.invoke
    let first=true
    backend.invoke=async (name:string,args:unknown)=>{
      if (name!=='dashboard_snapshot'||!first) return invoke(name,args)
      first=false
      const res=await invoke(name,args)
      await new Promise<void>(resolve=>{ w.releaseOldScan=resolve })
      return res
    }
    w.send('dashboard-usage')
  })
  await page.waitForFunction(()=>!!(window as any).releaseOldScan)
  await page.evaluate(() => {
    const w = window as any
    w.snapshot.groups[0].priced_usd+=2
    w.send('dashboard-usage')
  })
  await expect(cost).toContainText('$67.97')
  await page.evaluate(async () => {
    ;(window as any).releaseOldScan()
    await new Promise(requestAnimationFrame)
  })
  await page.clock.fastForward(15100)
  await expect(cost).toContainText('$67.97')
  expect(await scans()).toBe(before+3)
  expect(errors).toEqual([])
})

test('widget defers tray-hidden changes until the visible digit roll and quota transition', async ({page}) => {
  await page.emulateMedia({reducedMotion:'no-preference'})
  const errors = await start(page)
  await showHome(page)
  const total = page.locator('#totalTokens')
  const quota = page.locator('#homePanel .home-limit-account').filter({hasText:'Codex'})
  await expect(total).toHaveText('108,649,564')
  await expect(quota).toContainText('95%')
  const requests = () => page.evaluate(() => {
    const calls = (window as any).calls
    return ['dashboard_state','apply_surface'].map(command => calls.filter((c:any) => c.command === command).length)
  })
  const [reads, surfaces] = await requests()
  // 隐藏 HWND 时 WebView2 仍可能报告 document.hidden=false，模拟宿主事件即可。
  await page.evaluate(async () => {
    const w = window as any
    w.send('panel-hidden')
    w.sample.visible = false
    const data = w.sample.accounts[0].data
    data.windows[0].remaining = 41
    data.at += 60
    w.snapshot.groups[0].input += 1200
    for (let i = 0; i < 4; i++) {
      w.send('reading',['codex',{revision:'sample',data}])
      await Promise.resolve()
    }
    w.send('dashboard-usage')
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
  })
  await expect(total).toHaveText('108,649,564')
  await expect(quota).toContainText('95%')
  expect(await requests()).toEqual([reads,surfaces])
  await page.evaluate(() => {
    const w = window as any
    w.sample.visible = true
    w.send('panel-shown')
    w.send('tauri://focus')
  })
  // 检查真实中间帧，捕捉动画刚启动就被下次渲染覆盖的问题。
  await page.waitForFunction(() => {
    const meter = document.querySelector('#homePanel .home-limit-track[data-limit-fill="41"]')
    if (!meter) return false
    const fill = parseFloat(getComputedStyle(meter).getPropertyValue('--home-limit-fill'))
    return fill > 41 && fill < 95 && [...document.querySelectorAll('#totalTokens .token-number-glyph')].some(node => {
      const style = getComputedStyle(node)
      return Number(style.opacity) > 0 && Number(style.opacity) < 1 && new DOMMatrix(style.transform).f !== 0
    })
  }, undefined, {timeout:2500})
  await expect(total).toHaveText('108,650,764')
  await expect(quota).toContainText('41%')
  expect(await requests()).toEqual([reads+1,surfaces])
  expect(errors).toEqual([])
})

test('widget honors system motion, count up and explicit reduce motion', async ({page}) => {
  await page.emulateMedia({reducedMotion:'reduce'})
  const errors = await start(page)
  await showHome(page)
  const total = page.locator('#totalTokens')
  await expect(total).toHaveText('108,649,564')
  await page.locator('#settingsButton').click()
  await page.locator('[data-settings-section=appearance]').click()
  const motion = (value:string) => page.locator('input[name=reduceMotionOption][value='+value+']')
  await expect(motion('system')).toBeChecked()
  await page.locator('[data-reset-setting=reduceMotion] .settings-reset-button').click()
  await expect(motion('off')).toBeChecked()
  await expect.poll(()=>page.evaluate(()=>(window as any).sample.reduce_motion)).toBe('off')
  await page.locator('#tokenNumberAnimationInput').selectOption('count',{force:true})
  await expect.poll(()=>page.evaluate(()=>JSON.parse(localStorage.getItem('tokenmeter.widget')||'{}').tokenNumberAnimation)).toBe('count')
  await page.locator('#settingsPageBack').click()
  await page.locator('#settingsButton').click()
  await page.locator('#periodTabs [data-period=allTime]').click()
  await page.waitForFunction(() => {
    const n = Number(document.querySelector('#totalTokens')!.textContent!.replaceAll(',',''))
    return n > 108649564 && n < 18400022213 && !document.querySelector('#totalTokens .token-number-glyph')
  }, undefined, {timeout:2500})
  await expect(total).toHaveText('18,400,022,213')
  await page.emulateMedia({reducedMotion:'no-preference'})
  await page.locator('#settingsButton').click()
  await page.locator('[data-settings-section=appearance]').click()
  await motion('on').evaluate((el:HTMLInputElement)=>el.click())
  await expect.poll(()=>page.evaluate(()=>(window as any).sample.reduce_motion)).toBe('on')
  await page.locator('#settingsPageBack').click()
  await page.locator('#settingsButton').click()
  const settled = await page.evaluate(() => {
    document.querySelector<HTMLButtonElement>('#periodTabs [data-period=today]')!.click()
    return document.querySelector('#totalTokens')!.textContent
  })
  expect(settled).toBe('108,649,564')
  expect(errors).toEqual([])
})

test('失焦、最小化和关闭统一收起，固定时仍可用窗口按钮恢复原悬浮样式', async ({page}) => {
  const errors = await start(page, {appearance:{auto_collapse:true}})
  await expect(page.locator('#homePanel')).toBeVisible()
  const collapses = () => page.evaluate(()=>(window as any).calls.filter((c:any)=>c.command==='collapse_panel').length)
  const send = (event:string)=>page.evaluate(event=>(window as any).send(event),event)
  const prefs = (patch:object)=>page.evaluate(patch=>(window as any).__TAURI_INTERNALS__.invoke('save_preferences',{patch}),patch)
  const pin = page.locator('#pinButton')
  await expect(pin).toHaveAttribute('title','保持打开')
  await pin.click()
  await expect(pin).toHaveAttribute('aria-pressed','true')
  await expect(pin).toHaveAttribute('title','恢复自动收起')
  expect(await page.evaluate(()=>(window as any).sample)).toMatchObject({widget_window:'normal',auto_collapse:false})
  await send('tauri://blur')
  await page.evaluate(()=>new Promise(requestAnimationFrame))
  expect(await collapses()).toBe(0)
  await pin.click()
  await expect(pin).toHaveAttribute('aria-pressed','false')
  for (const [index,view] of ['home','settings','platforms'].entries()) {
    if (view==='settings') await page.keyboard.press('Control+,')
    if (view==='platforms') await page.keyboard.press('Control+k')
    await expect(page.locator(view==='home'?'#homePanel':view==='settings'?'#settingsPanel':'.picker.inline')).toBeVisible()
    await send('tauri://blur')
    await expect.poll(collapses).toBe(index+1)
    await send('panel-hidden')
    await send('panel-shown')
    await expect.poll(widgetWatch(page)).toMatchObject({visible:true})
  }
  await prefs({widget_window:'floating'})
  await expect(pin).toBeDisabled()
  await expect(pin).toHaveAttribute('aria-pressed','true')
  await send('tauri://blur')
  await page.evaluate(()=>new Promise(requestAnimationFrame))
  expect(await collapses()).toBe(3)
  await page.locator('#minButton').click()
  await expect.poll(collapses).toBe(4)
  await send('panel-shown')
  await prefs({widget_window:'normal',auto_collapse:false})
  await send('tauri://blur')
  await page.evaluate(()=>new Promise(requestAnimationFrame))
  expect(await collapses()).toBe(4)
  await page.locator('#closeButton').click()
  await expect.poll(collapses).toBe(5)
  expect(await page.evaluate(()=>(window as any).sample.floating)).toBe('light_ring')
  expect(errors).toEqual([])
})

test('原生目录选择器拿到焦点时不误收起，选完后恢复正常失焦行为', async ({page}) => {
  const errors = await start(page, {appearance:{auto_collapse:true}})
  await showHome(page)
  await page.evaluate(()=>{
    const w=window as any
    const ipc=w.__TAURI_INTERNALS__
    const original=ipc.invoke
    ipc.invoke=(cmd:string,args:any)=>cmd==='plugin:dialog|open'
      ? new Promise(done=>{w.finishDirectory=done}) : original(cmd,args)
    w.send('navigate','settings')
  })
  await page.locator('[data-settings-section=tools]').click()
  await page.locator('.roots summary').click()
  await page.locator('.roots button').first().click()
  await page.waitForFunction(()=>typeof (window as any).finishDirectory==='function')
  const closes = () => page.evaluate(()=>(window as any).calls.filter((c:any)=>c.command==='collapse_panel').length)
  await page.evaluate(()=>(window as any).send('tauri://blur'))
  await page.evaluate(()=>new Promise(requestAnimationFrame))
  expect(await closes()).toBe(0)
  await page.evaluate(()=>{
    const w=window as any
    w.send('tauri://focus')
    w.finishDirectory('D:/usage-example')
  })
  await expect(page.locator('.roots button').first()).toHaveAttribute('title','D:/usage-example')
  await page.evaluate(()=>(window as any).send('tauri://blur'))
  await expect.poll(closes).toBe(1)
  expect(errors).toEqual([])
})

test('widget ignores late blur on return and resumes once after a native minimize', async ({page}) => {
  const errors = await start(page)
  await showHome(page)
  await expect(page.locator('#totalTokens')).toHaveText('108,649,564')
  const result = await page.evaluate(async () => {
    const w = window as any
    const backend = w.__TAURI_INTERNALS__
    const invoke = backend.invoke
    await invoke('save_preferences',{patch:{auto_collapse:true}})
    let resolve!: (minimized:boolean) => void
    backend.invoke = (cmd:string,args:any) => cmd === 'plugin:window|is_minimized'
      ? new Promise<boolean>(done=>{resolve=done}) : invoke(cmd,args)
    const frame = () => new Promise(done=>requestAnimationFrame(done))
    const closes = () => w.calls.filter((c:any)=>c.command==='collapse_panel').length
    const watching = () => w.calls.filter((c:any)=>c.command==='widget_watch').at(-1)?.args.visible
    w.send('tauri://blur')
    w.send('tauri://focus')
    resolve(false)
    await frame()
    const afterFocus = closes()
    w.send('tauri://blur')
    resolve(true)
    await frame()
    const minimized = watching()
    w.send('tauri://focus')
    await frame()
    const restored = watching()
    w.send('tauri://blur')
    document.getElementById('closeButton')!.click()
    w.send('panel-hidden')
    resolve(false)
    await frame()
    return {afterFocus,minimized,restored,closes:closes()}
  })
  expect(result).toEqual({afterFocus:0,minimized:false,restored:true,closes:2})
  expect(errors).toEqual([])
})

test('小窗时段菜单键盘循环，选择后恢复焦点并记住七天范围', async ({page}) => {
  const errors = await start(page, {appearance:{reduce_motion:'on'}})
  await expect(page.locator('#totalTokens')).toHaveText('108,649,564')
  const middle = page.locator('#monthPeriodTab')
  const menu = page.locator('#monthPeriodMenu')
  await middle.press('ArrowDown')
  await expect(menu.locator('[data-fixed-period=month]')).toBeFocused()
  await page.keyboard.press('ArrowUp')
  await expect(menu.locator('[data-fixed-period=last30]')).toBeFocused()
  await page.keyboard.press('ArrowUp')
  await page.keyboard.press('Enter')
  await expect(middle).toBeFocused()
  await expect(middle).toHaveText('7D')
  await expect(page.locator('#totalTokens')).toHaveText('1,481,347,929')
  await page.reload()
  await expect(middle).toHaveText('7D')
  await expect(middle).toHaveAttribute('aria-pressed', 'true')
  await middle.press('Enter')
  await expect(menu).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(middle).toBeFocused()
  await expect(menu).toBeHidden()
  expect(errors).toEqual([])
})

test('小窗刷新按钮只触发一次账户刷新和一次强制扫描', async ({page}) => {
  const errors = await start(page, {appearance:{reduce_motion:'on'}})
  await expect(page.locator('#totalTokens')).toHaveText('108,649,564')
  await page.evaluate(() => {
    const w = window as any
    w.calls.length = 0
    w.holdUsage = true
  })
  await page.locator('#settingsButton').hover()
  const button = page.locator('#refreshButton')
  await button.click()
  await expect(button).toHaveAttribute('aria-busy', 'true')
  await expect(button).toBeDisabled()
  await page.evaluate(() => (window as any).finishUsage())
  await expect(page.locator('#totalTokens')).toHaveText('108,649,684')
  const commands = await page.evaluate(() => (window as any).calls.filter((x: any) =>
    x.command === 'refresh' || x.command === 'dashboard_snapshot'))
  expect(commands.map((x: any) => x.command)).toEqual(['refresh', 'dashboard_snapshot'])
  expect(commands[1].args.force).toBe(true)
  expect(errors).toEqual([])
})
