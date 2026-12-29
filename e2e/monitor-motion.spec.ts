import { expect, test, type Page } from '@playwright/test'
import { monitorFixture } from './monitor-fixture'

// 覆盖原生窗口先载入再显示、Windows 自己关闭动画的情况。检查中间帧和最终值。
test.use({ viewport: { width: 1180, height: 760 } })
const errors = new WeakMap<Page, string[]>()
test.beforeEach(async ({page}) => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  const failures: string[] = []
  errors.set(page, failures)
  page.on('pageerror', error => failures.push(error.message))
})
test.afterEach(async ({page}) => { expect(errors.get(page)).toEqual([]) })

async function open(page: Page, reduction: 'off' | 'system' = 'off', visible = true) {
  await page.addInitScript({content: '(' + monitorFixture.toString() + ')();' +
    'Object.assign(window.sample,' + JSON.stringify({reduce_motion: reduction, visible}) + ');'})
  await page.goto('/#dashboard')
  await expect(page.locator('html')).toHaveClass(/meter-ready/)
  expect(await page.evaluate(() => matchMedia('(prefers-reduced-motion: reduce)').matches)).toBe(true)
  await expect(page.locator('html')).toHaveAttribute('data-reduce-motion', reduction)
}

// 采样浏览器实际合成的样式，不能仅靠节点或 animation-name 存在判断动画在播放。
async function frames(page: Page, target: string, selector: string, property: string, duration = 850) {
  return page.evaluate(async ({target, selector, property, duration}) => {
    const values = new Set<string>()
    const start = performance.now()
    document.querySelector<HTMLElement>(target)!.click()
    while (performance.now() - start < duration) {
      await new Promise(requestAnimationFrame)
      // 数字滚动保留相同前缀，如 18,400,022,213 → 108,649,564 的首位 1 不会动。
      const nodes = document.querySelectorAll(selector)
      const el = nodes[selector.includes('token-number-glyph') ? nodes.length - 1 : 0]
      if (el) values.add(getComputedStyle(el).getPropertyValue(property))
    }
    return Array.from(values)
  },{target, selector, property, duration})
}

test('dashboard starts motion on first native reveal and leaves unchanged totals still', async ({page}) => {
  await open(page, 'off', false)
  const hero = page.locator('#dashHeroTokens')
  await expect(hero).toHaveText('108,649,564')
  await expect(hero.locator('.token-number-glyph')).toHaveCount(0)
  const samples = await page.evaluate(async () => {
    const w = window as any
    w.sample.visible = true
    w.send('dashboard-state')
    const values = new Set<string>()
    const start = performance.now()
    while (performance.now() - start < 880) {
      await new Promise(requestAnimationFrame)
      const incoming = document.querySelector('#dashHeroTokens .token-number-glyph')
      if (incoming) values.add(getComputedStyle(incoming).transform)
    }
    return values.size
  })
  expect(samples).toBeGreaterThan(2)
  await expect(hero.locator('.token-number-glyph')).toHaveCount(0)
  await expect(hero).toHaveText('108,649,564')
  await page.evaluate(() => (window as any).send('dashboard-state'))
  await page.waitForTimeout(150)
  await expect(hero.locator('.token-number-glyph')).toHaveCount(0)
  expect(await page.evaluate(() => (window as any).calls.filter((c:any) => c.command === 'dashboard_snapshot').length)).toBe(1)
})

test('dashboard and widget share motion preferences, number modes and save rollback', async ({page}) => {
  await open(page, 'system')
  const hero = page.locator('#dashHeroTokens')
  await expect(hero).toHaveText('108,649,564')
  const glyph = '#dashHeroTokens .token-number-glyph:not(.token-number-previous)'
  expect(await frames(page, '[data-period=yesterday]', glyph, 'transform', 290)).toHaveLength(0)
  await expect(hero).toHaveText('62,423,891')
  const settings = page.locator('#dashSettingsTrigger')
  await settings.click()
  await page.locator('#meterMotion-trigger').click()
  await page.getByRole('option', {name:'开启', exact:true}).click()
  await expect(page.locator('html')).toHaveAttribute('data-reduce-motion','off')
  await page.keyboard.press('Escape')
  expect((await frames(page, '[data-period=today]', glyph, 'transform')).length).toBeGreaterThan(2)
  await expect(hero).toHaveText('108,649,564')
  await settings.click()
  await page.locator('#meterDigits-trigger').click()
  await page.getByRole('option',{name:'数值递增'}).click()
  await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem('tokenmeter.widget') || '{}').tokenNumberAnimation)).toBe('count')
  await page.keyboard.press('Escape')
  const readings = await page.evaluate(async () => {
    const el = document.getElementById('dashHeroTokens')!
    document.querySelector<HTMLElement>('[data-period=allTime]')!.click()
    const distinct = new Set<string>()
    const start = performance.now()
    while (performance.now() - start < 720) {
      await new Promise(requestAnimationFrame)
      distinct.add(el.textContent!)
    }
    return Array.from(distinct)
  })
  expect(readings.length).toBeGreaterThan(2)
  expect(readings.every(value => /^[\d,]+$/.test(value))).toBeTruthy()
  await expect(hero).toHaveText('18,400,022,213')
  await settings.click()
  await page.evaluate(() => { (window as any).failSave = true })
  await page.locator('#meterMotion-trigger').click()
  await page.getByRole('option', {name:'关闭', exact:true}).click()
  await expect(page.locator('#dashSettingsError')).toBeVisible()
  await expect(page.locator('#meterMotion')).toHaveValue('off')
  await page.keyboard.press('Escape')
  await page.evaluate(() => {
    localStorage.setItem('tokenmeter.widget', JSON.stringify({tokenNumberAnimation:'roll'}))
    window.dispatchEvent(new StorageEvent('storage', {key:'tokenmeter.widget'}))
  })
  expect((await frames(page, '[data-period=today]', glyph, 'transform')).length).toBeGreaterThan(2)
  await expect(hero).toHaveText('108,649,564')
})

test('dashboard draws intermediate heatmap, trend bar and candlestick frames with application motion on', async ({page}) => {
  // WebView2 显示窗口和给窗口焦点是两个独立事件，桌面模式下可能始终没有焦点。
  await page.addInitScript(() => Object.defineProperty(document, 'hasFocus', {value: () => false}))
  await open(page)
  await expect(page.locator('#dashHeroTokens')).toHaveText('108,649,564')
  const heat = await frames(page, '[data-view="2d"]', '#dashHeatmap .heat-base-layer .heat', 'opacity', 980)
  expect(heat.length).toBeGreaterThan(2)
  expect(heat.some(value => +value > 0 && +value < 1)).toBeTruthy()
  await expect(page.locator('#dashHeatmap')).not.toHaveClass(/is-motion-pending/)
  await expect(page.locator('#dashHeatmap .heat-base-layer .heat').first()).toHaveCSS('opacity', '1')
  expect((await frames(page, '#trendsTab', '#dashChart .bar-stack', 'transform', 980)).length).toBeGreaterThan(3)
  expect((await frames(page, '[data-mode=kline]', '#dashChart .candle-body', 'transform')).length).toBeGreaterThan(3)
  await page.evaluate(() => {
    const w = window as any
    w.sample.reduce_motion = 'on'
    w.send('dashboard-state')
  })
  await expect(page.locator('html')).toHaveAttribute('data-reduce-motion','on')
  expect(await frames(page, '[data-mode=bars]', '#dashChart .bar-stack', 'transform',320)).toEqual(['none'])
})

test('dashboard keeps the last visible reading until restore and animates only the latest scan',async ({page}) => {
  await open(page)
  const hero = page.locator('#dashHeroTokens')
  await expect(hero).toHaveText('108,649,564')
  await page.evaluate(() => {
    const w = window as any
    w.sample.visible = false
    w.send('dashboard-state')
  })
  await expect(page.locator('html')).toHaveAttribute('data-suspended','')
  await page.evaluate(async () => {
    const w = window as any
    for (const n of [400,800]) {
      w.snapshot.groups[0].input += n
      w.send('dashboard-usage')
    }
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
  })
  await expect(hero).toHaveText('108,649,564')
  await page.evaluate(() => {
    const w = window as any
    w.sample.visible = true
    w.send('dashboard-state')
  })
  await page.waitForFunction(() => [...document.querySelectorAll('#dashHeroTokens .token-number-glyph')].some(glyph => {
    const value = getComputedStyle(glyph)
    return value.transform !== 'none' && +value.opacity > .05 && +value.opacity < .95
  }),undefined,{timeout:3500})
  await expect(hero).toHaveText('108,650,764')
  expect(await page.evaluate(() => (window as any).calls.filter((c:any) => c.command==='dashboard_snapshot').length)).toBe(2)
})

test('3D skyline grows across multiple real canvas frames before any pointer interaction',async ({page}) => {
  await open(page)
  await expect(page.locator('#dashHeroTokens')).toHaveText('108,649,564')
  const frames = await page.evaluate(async () => {
    document.querySelector<HTMLElement>('[data-view="3d"]')!.click()
    const canvas = document.createElement('canvas')
    canvas.width=96
    canvas.height=52
    const ctx = canvas.getContext('2d', {willReadFrequently:true})!
    const frames = new Set<string>()
    const start=performance.now()
    while (performance.now() - start < 1050) {
      await new Promise(requestAnimationFrame)
      const source = document.querySelector<HTMLCanvasElement>('#dashSkylineCanvasHost canvas')
      if (!source?.width || !source.height) continue
      ctx.clearRect(0,0,96,52)
      ctx.drawImage(source,0,0,96,52)
      frames.add(canvas.toDataURL())
    }
    return frames.size
  })
  expect(frames).toBeGreaterThan(3)
})

test('切图和重开不增加订阅，退出后释放原生监听与画布任务',async({page})=>{
  await page.addInitScript(()=>{
    const h=window as any
    h.paints=0
    const clear=CanvasRenderingContext2D.prototype.clearRect
    CanvasRenderingContext2D.prototype.clearRect=function(...args){
      if(this.canvas.matches('.dash-skyline-canvas,.dash-topo-beams'))h.paints++
      return clear.apply(this,args)
    }
  })
  await open(page)
  await expect(page.locator('#dashHeroTokens')).toHaveText('108,649,564')
  const count=(command:string)=>page.evaluate(command=>(window as any).calls.filter((x:any)=>x.command===command).length,command)
  const listeners=await count('plugin:event|listen')
  expect(listeners).toBeGreaterThan(0)
  for(let i=0;i<2;i++){
    await page.locator('[data-view="3d"]').click()
    await expect(page.locator('#dashSkylineCanvasHost canvas')).toBeVisible()
    await page.locator('[data-view="2d"]').click()
    await page.locator('[data-view=flow]').click()
    await page.locator('#trendsTab').click()
    await page.locator('#activityTab').click()
  }
  expect(await count('dashboard_snapshot')).toBe(1)
  expect(await count('plugin:event|listen')).toBe(listeners)
  await page.locator('[data-view="3d"]').click()
  await expect(page.locator('#dashSkylineCanvasHost canvas')).toBeVisible()
  await page.evaluate(()=>window.dispatchEvent(new Event('pagehide')))
  await expect.poll(()=>count('plugin:event|unlisten')).toBe(listeners)
  const paints=await page.evaluate(()=>(window as any).paints)
  await page.evaluate(()=>{
    const h=window as any
    h.send('dashboard-usage')
    h.send('dashboard-state')
    h.send('dashboard-logs')
  })
  await page.waitForTimeout(1300)
  expect(await count('dashboard_snapshot')).toBe(1)
  expect(await page.evaluate(()=>(window as any).paints)).toBe(paints)
})

test('大窗额度在消耗、重置、隐藏恢复和减少动效之间保留同一账户读数', async ({ page }) => {
  await open(page)
  const card=page.locator('#dashQuotas .home-limit-account').filter({hasText:'Codex'})
  const track=card.locator('.home-limit-track')
  const reading=card.locator('.home-list-value')
  await expect(reading).toHaveText('95%')
  const update=(remaining:number, visible=true, reset=false, reduced=false)=>page.evaluate(data=>{
    const h=window as any
    h.sample.visible=data.visible
    h.sample.reduce_motion=data.reduced?'on':'off'
    const limit=h.sample.accounts[0].data.windows[0]
    limit.remaining=data.remaining
    if(data.reset)limit.reset+=7*86400
    h.send('dashboard-state')
  },{remaining,visible,reset,reduced})
  const percent=()=>track.evaluate(el=>parseFloat(getComputedStyle(el).getPropertyValue('--home-limit-fill')))
  const timing=()=>track.evaluate(el=>el.getAnimations().map(a=>a.effect?.getTiming().duration))
  await expect.poll(percent).toBe(95)
  await update(41)
  await expect.poll(timing).toContain(500)
  const half=await track.evaluate(el=>{
    const motion=el.getAnimations().find(a=>a.effect?.getTiming().duration===500)!
    motion.pause()
    motion.currentTime=250
    const mid=parseFloat(getComputedStyle(el).getPropertyValue('--home-limit-fill'))
    motion.finish()
    return mid
  })
  expect(half).toBeCloseTo(43.3243, 2)
  await expect(reading).toHaveText('41%')
  await update(100,true,true)
  await expect.poll(timing).toContain(1313)
  await expect.poll(percent).toBe(100)
  await update(20,false)
  await expect(page.locator('html')).toHaveAttribute('data-suspended','')
  await expect(reading).toHaveText('100%')
  await update(39)
  await expect.poll(timing).toContain(500)
  await expect(reading).toHaveText('39%')
  await update(8,true,false,true)
  await expect(reading).toHaveText('8%')
  await expect.poll(percent).toBe(8)
  expect(await timing()).toEqual([])
})

