import { dashboardUsage } from './usage-fixture'
import { expect, test, type Page, type TestInfo } from '@playwright/test'
import { writeFile } from 'node:fs/promises'
import { monitorFixture } from './monitor-fixture'

test.use({ viewport: { width: 1180, height: 760 }, timezoneId: 'Asia/Shanghai' })

const failures = new WeakMap<Page, string[]>()
test.beforeEach(async ({ page }) => {
  const errors: string[] = []
  failures.set(page, errors)
  page.on('pageerror', e => errors.push(e.message))
  page.on('console', msg => { if (msg.type() === 'error') errors.push(msg.text()) })
})
test.afterEach(async ({ page }) => { expect(failures.get(page)).toEqual([]) })

function flowFixture(extra: boolean, disabled: boolean) {
  const host = window as any
  const { groups, live, titles } = host.snapshot
  const now = Date.now()
  // 第一场重新开始，但最后一次计费在一小时前；另一场正在等待用户输入。
  groups[0].at = now - 3600000
  Object.assign(live[groups[0].session], { turnEnded: false, lastActivityMs: now - 3000 })
  Object.assign(live[groups[2].session], { turnEnded: false, waitingForInput: true })
  if (extra) {
    host.sample.options.flow_mode = 'stagger'
    for (let i = 0; i < 10; i++) {
      const session = String(i).padStart(64, 'a')
      groups.push({ ...groups[2], session, at: now - 45000 - i * 1000, project: 'Project ' + i })
      live[session] = { turnEnded: false }
      titles[session] = 'Session ' + i
    }
  }
  host.sample.reduce_motion = 'off'
  host.sample.options.flow_animation = !disabled
  host.sample.visible = false
  const invoke = host.__TAURI_INTERNALS__.invoke
  host.__TAURI_INTERNALS__.invoke = async (cmd: string, args: unknown) => {
    if (cmd === 'dashboard_ready') {
      // 原生大窗先隐藏加载，首次展示时 WebView2 可能没有 document.visibilitychange。
      setTimeout(() => {
        host.sample.visible = true
        host.send('dashboard-state')
      }, 150)
    }
    return invoke(cmd, args)
  }
}

async function open(page: Page, extra = false, disabled = false) {
  await page.clock.setFixedTime(new Date('2026-12-26T04:00:00Z'))
  await page.addInitScript({ content: '(' + monitorFixture.toString() + ')();(' + flowFixture.toString() + ')(' + extra + ',' + disabled + ')' })
  await page.goto('/#dashboard')
  await expect(page.locator('.dash-topo-beams')).toBeAttached()
  await expect(page.locator('html')).not.toHaveAttribute('data-suspended', '')
}

// 检查实际画布透明度和光束位置。只查 is-active 会漏掉画布暂停、未绘制或停在一帧。
async function pulses(page: Page, info: TestInfo, label: string) {
  const waves = await page.locator('canvas.dash-topo-beams').evaluate(async node => {
    const canvas = node as HTMLCanvasElement
    const ctx = canvas.getContext('2d')!
    const start = performance.now()
    const hops = [0, 1].map(() => ({ left: canvas.width, right: 0, lit: 0, frame: '' }))
    do {
      await new Promise(resolve => requestAnimationFrame(resolve))
      const pixels = ctx.getImageData(0, 0, canvas.width, canvas.height).data
      const spans = [{ sum: 0, x: 0 }, { sum: 0, x: 0 }]
      for (let i = 3; i < pixels.length; i += 4) {
        if (pixels[i] < 20) continue
        const x = (i - 3) / 4 % canvas.width
        const span = spans[Number(x > canvas.width / 2)]
        span.x += x * pixels[i]
        span.sum += pixels[i]
      }
      spans.forEach(({ sum, x }, i) => {
        if (sum < 300) return
        const hop = hops[i]
        if (++hop.lit === 3) hop.frame = canvas.toDataURL().split(',')[1]
        hop.left = Math.min(hop.left, x / sum)
        hop.right = Math.max(hop.right, x / sum)
      })
    } while (performance.now() - start < 3200)
    return hops
  })
  for (const [i, wave] of waves.entries()) {
    expect(wave.lit).toBeGreaterThan(2)
    expect(wave.right - wave.left).toBeGreaterThan(6)
    await writeFile(info.outputPath(label + '-hop-' + (i + 1) + '.png'), Buffer.from(wave.frame, 'base64'))
  }
}

function idle(page: Page) {
  return page.locator('canvas.dash-topo-beams').evaluate(node => {
    const c = node as HTMLCanvasElement
    return c.getContext('2d')!.getImageData(0, 0, c.width, c.height).data.every(v => !v)
  })
}

test('推送速率时只改本机文字，重放、空批次和乱序不重新测量项目节点', async ({ page }) => {
  await open(page, true)
  await expect(page.locator('.topo-node--hub.is-active').first()).toBeVisible()
  const result = await page.evaluate(async () => {
    const host = window as any
    const machine = document.querySelector('.topo-node--device')!
    const hubs = [...document.querySelectorAll<HTMLElement>('.topo-node--hub')]
    const project = () => machine.querySelector('.topo-node-sub-text')?.textContent
    const initial = project()
    const titles: (string | null | undefined)[] = []
    let reads = 0
    // 只统计项目节点的位置读取，画布自己的定时绘制不属于布局变化。
    for (const el of hubs) {
      const rect = el.getBoundingClientRect.bind(el)
      el.getBoundingClientRect = () => { reads++; return rect() }
    }
    const now = Date.now()
    for (const [age, output] of [[2000,120],[2000,300],[3000,500],[1000,230],[0,0],[0,190]]) {
      host.send('dashboard-rate', output ? [{ provider: 'codex', model: 'gpt-5.4', at: now-age,
        timedTokens: 1000, timedOutputTokens: output, timedDurationMs: 10000, recent: true }] : [])
      await new Promise(requestAnimationFrame)
      titles.push(project())
    }
    return { initial, titles, reads }
  })
  expect(result.initial).toBeTruthy()
  expect(result.titles).toEqual(['12 tok/s','12 tok/s','12 tok/s','23 tok/s',result.initial,'19 tok/s'])
  expect(result.reads).toBe(0)
})

test('active and waiting sessions animate both hops and stop when completed', async ({ page }, info) => {
  await open(page)
  await expect(page.locator('#dashHeroTokens')).toHaveText('108,649,564')
  await expect(page.locator('.topo-edge.is-active')).toHaveCount(4)
  await expect(page.locator('.topo-node--endpoint.is-active')).toHaveCount(2)
  await pulses(page, info, 'running')
  await page.waitForFunction(() => {
    const phase = Number(document.timeline.currentTime) % 2900 / 2900
    return phase > .655 && phase < .69
  })
  await page.screenshot({ path: info.outputPath('in-flight.png') })
  await page.evaluate(() => {
    const h = window as any
    for (const session of Object.values(h.snapshot.live)) Object.assign(session as object, { turnEnded: true })
    h.rate(5000)
    h.send('dashboard-usage')
  })
  await expect(page.locator('.topo-edge.is-active')).toHaveCount(0)
  await expect.poll(() => idle(page)).toBe(true)
  await expect(page.locator('#dashHeroTokens')).toHaveText('108,649,564')
})

function runningSweeps(page: Page) {
  return page.locator('#dashTopology').evaluate(node =>
    node.getAnimations({ subtree: true }).filter(a => a instanceof CSSAnimation && a.animationName.startsWith('topo') && a.playState === 'running').length)
}

test('native suspension pauses an already mounted flow without a visibilitychange', async ({ page }, info) => {
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  await open(page)
  await expect.poll(() => runningSweeps(page)).toBeGreaterThan(0)
  await page.evaluate(() => {
    const h = window as any
    h.sample.visible = false
    h.send('dashboard-state')
  })
  await expect(page.locator('html')).toHaveAttribute('data-suspended', '')
  await expect.poll(() => runningSweeps(page)).toBe(0)
  await expect.poll(() => idle(page)).toBe(true)
  await page.evaluate(() => {
    const h = window as any
    h.sample.visible = true
    h.send('dashboard-state')
  })
  await expect.poll(() => runningSweeps(page)).toBeGreaterThan(0)
  await pulses(page, info, 'native-restored')
})

test('an older disabled flow can be turned on from the dashboard animation menu', async ({ page }, info) => {
  await open(page, false, true)
  await expect(page.locator('html')).toHaveAttribute('data-still-flow', '')
  await expect(page.locator('.topo-edge.is-active')).toHaveCount(4)
  await expect.poll(() => runningSweeps(page)).toBe(0)
  await page.locator('#dashSettingsTrigger').click()
  const mode = page.locator('#dashFlowMode')
  await expect(mode).toHaveValue('off')
  const choose = async (value: string) => {
    const label = await mode.locator('option[value="' + value + '"]').innerText()
    await page.locator('#dashFlowMode-trigger').click()
    await page.getByRole('option', { name: label, exact: true }).click()
    await expect(mode).toHaveValue(value)
  }
  await choose('sync')
  await expect(page.locator('html')).not.toHaveAttribute('data-still-flow', '')
  await expect.poll(() => runningSweeps(page)).toBeGreaterThan(0)
  await choose('off')
  await expect.poll(() => runningSweeps(page)).toBe(0)
  await choose('stagger')
  await page.keyboard.press('Escape')
  await expect(page.locator('.dash-topo-canvas')).toHaveAttribute('data-flow-mode', 'stagger')
  await pulses(page, info, 'reenabled')
})

test('staggered flow updates rails on scroll and keeps the hover path scoped', async ({ page }, info) => {
  await open(page, true)
  const stage = page.locator('.dash-topo-canvas')
  await expect(stage).toHaveAttribute('data-flow-mode', 'stagger')
  const endpoints = page.locator('.topo-node--endpoint.is-active')
  await expect(endpoints.first()).toBeVisible()
  expect(await endpoints.evaluateAll(nodes => new Set(nodes.map(n => n.getAttribute('data-flow-phase'))).size)).toBeGreaterThan(1)
  await endpoints.first().evaluate(el => el.addEventListener('pointermove', event => {
    const { clientX, clientY } = event as PointerEvent
    ;(window as any).flowPointer = { clientX, clientY }
  }))
  await endpoints.first().hover()
  await expect(stage).toHaveAttribute('data-focus', 'true')
  await expect(page.locator('.topo-edge[data-related=true]')).toHaveCount(2)
  await expect(page.locator('#dashTooltip')).toBeVisible()
  const scroll = page.locator('[data-topo-col=endpoints]')
  const first = page.locator('.topo-edge[data-edge-id^="h2e:"].is-active').first()
  await scroll.evaluate(el => { el.scrollTop = el.scrollHeight })
  await expect(first).toHaveClass(/is-offscreen/)
  await expect(page.locator('#dashTooltip')).not.toBeVisible()
  // WebKit 可能在滚动之后补发同坐标的进入、移动事件。静止时不能把提示切换到另一条会话。
  const pointer = await page.evaluate(() => (window as any).flowPointer)
  expect(pointer).toBeTruthy()
  for (const type of ['pointerenter', 'pointermove']) await endpoints.last().dispatchEvent(type, pointer)
  await expect(stage).not.toHaveAttribute('data-focus', 'true')
  await endpoints.last().hover()
  await expect(page.locator('#dashTooltip')).toBeVisible()
  await page.mouse.move(4, 4)
  await expect(stage).not.toHaveAttribute('data-focus', 'true')
  await scroll.evaluate(el => { el.scrollTop = 0 })
  await expect(first).not.toHaveClass(/is-offscreen/)
  await pulses(page, info, 'scroll')
})

test('system reduced motion, explicit motion, native hide and restore', async ({ page }, info) => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await open(page)
  const toggle = (motion: string, visible: boolean) => page.evaluate(({ motion, visible }) => {
    const h = window as any
    h.sample.reduce_motion = motion
    h.sample.visible = visible
    h.send('dashboard-state')
  }, { motion, visible })
  await toggle('system', true)
  await expect(page.locator('html')).toHaveAttribute('data-reduce-motion', 'system')
  await expect.poll(() => runningSweeps(page)).toBe(0)
  await expect.poll(() => idle(page)).toBe(true)
  await toggle('off', true)
  await expect.poll(() => runningSweeps(page)).toBeGreaterThan(0)
  await pulses(page, info, 'explicit-motion')
  await toggle('off', false)
  await expect(page.locator('html')).toHaveAttribute('data-suspended', '')
  await expect.poll(() => runningSweeps(page)).toBe(0)
  await expect.poll(() => idle(page)).toBe(true)
  await toggle('off', true)
  await expect.poll(() => runningSweeps(page)).toBeGreaterThan(0)
  await pulses(page, info, 'restored')
})

test('resuming across midnight never moves historical charges or revives invalid activity', async ({ page }) => {
  await open(page)
  await page.evaluate(() => {
    const h = window as any
    const { groups, live } = h.snapshot
    groups[0].day = '2026-12-25'
    groups[0].at = Date.now() - 86400000
    groups[2].at = Date.now() - 1800000
    live[groups[2].session].lastActivityMs = Date.now() + 60000
    Object.assign(live[groups[1].session], { turnEnded: false, archived: true, lastActivityMs: Date.now() })
    h.send('dashboard-usage')
  })
  await expect(page.locator('#dashHeroTokens')).toHaveText('5,804,000')
  await expect(page.locator('.topo-node--endpoint.is-active')).toHaveCount(1)
  const { stats: { periods } } = await dashboardUsage(page)
  const key = await page.evaluate(() => 'codex:' + (window as any).snapshot.groups[0].session)
  const detail = [periods.today.sessions[key] ?? null, Date.parse(periods.yesterday.sessions[key].lastUsedAt),
    Date.parse(periods.month.sessions[key].lastUsedAt), periods.yesterday.sessions[key].totalTokens]
  expect(detail).toEqual([null, Date.parse('2026-12-25T04:00:00Z'), Date.parse('2026-12-26T03:59:57Z'), 102845564])
})

test('跨项目的自动审查组保留两条第二段连线，滚动和缩放后都落在对应端口',async({page})=>{
  await open(page)
  await page.evaluate(()=>{
    const h=window as any
    h.sample.reduce_motion='on'
    h.send('dashboard-state')
  })
  const group=page.locator('.topo-node--endpoint').filter({hasText:'自动审查'})
  await group.hover()
  await expect(page.locator('.topo-edge[data-related=true][data-edge-id^="h2e:"]')).toHaveCount(2)
  await expect(page.locator('.topo-node--hub[data-related=true]')).toHaveCount(2)
  await page.mouse.move(1,1)
  for(const width of [1180,730,1463]){
    await page.setViewportSize({width,height:760})
    const error=()=>page.locator('.dash-topo-canvas').evaluate(root=>{
      const pins=new Map(Array.from(root.querySelectorAll<HTMLElement>('[data-port]'),el=>{
        const r=el.getBoundingClientRect()
        return [el.dataset.port!,{x:r.left+r.width/2,y:r.top+r.height/2}]
      }))
      return Array.from(root.querySelectorAll<SVGPathElement>('.topo-edge .topo-edge-base')).reduce((max,path)=>{
        const id=path.parentElement!.getAttribute('data-edge-id')!
        const [a,b]=id.slice(4).split('->')
        const first=id.startsWith('d2h:')
        for(const [key,at] of [[(first?'dev:':'hub-out:')+a,0],[(first?'hub-in:':'end:')+b,path.getTotalLength()]] as const){
          const center=pins.get(key)!
          const end=path.getPointAtLength(at).matrixTransform(path.getScreenCTM()!)
          max=Math.max(max,Math.hypot(center.x-end.x,center.y-end.y))
        }
        return max
      },0)
    })
    await expect(page.locator('.topo-edge')).toHaveCount(6)
    // 大窗沿用整数 viewBox 和十分之一像素路径，端口按实际 CSS 像素定位。
    await expect.poll(error).toBeLessThan(.6)
  }
})

test('活动项目增减时已显示会话的交错相位不变，关掉悬停详情后仍可高亮整条路径',async({page})=>{
  await open(page,true)
  const phases=()=>page.locator('.topo-node--hub.is-active').evaluateAll(items=>Object.fromEntries(
    items.map(x=>[x.getAttribute('data-topo-id')!,x.getAttribute('data-flow-phase')])
  ))
  const before=await phases()
  expect(Object.keys(before)).toHaveLength(12)
  await page.evaluate(()=>{
    const h=window as any
    const id='e'.repeat(64)
    h.snapshot.groups.push({...h.snapshot.groups[2],session:id,project:'Fresh',at:Date.now()})
    h.snapshot.live[id]={turnEnded:false}
    h.send('dashboard-usage')
  })
  await expect(page.locator('.topo-node--hub.is-active')).toHaveCount(13)
  const after=await phases()
  expect(after).toMatchObject(before)
  expect(new Set(Object.values(after)).size).toBe(13)
  await page.locator('#dashSettingsTrigger').click()
  await page.locator('#dashShowFlowTooltips').uncheck()
  await page.keyboard.press('Escape')
  await page.locator('.topo-node--endpoint').first().hover()
  await expect(page.locator('.topo-edge[data-related=true]')).toHaveCount(2)
  await page.waitForTimeout(450)
  await expect(page.locator('#dashTooltip')).not.toBeVisible()
})
