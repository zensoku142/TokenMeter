import { expect, test, type Page } from '@playwright/test'
import { monitorFixture } from './monitor-fixture'

test.use({ viewport: { width: 1180, height: 760 }, timezoneId: 'Asia/Shanghai' })

function speedFixture() {
  const host = window as any
  const sample = host.snapshot.groups.find((g: any) => !g.session)
  const requests: Record<string, Record<string, any[]>> = host.requests = {}
  host.snapshot.groups = []
  function point(d: number, minute: number, output: number, duration?: number, other = false) {
    const day = '2026-12-' + d
    const provider = other ? 'claude' : 'codex'
    const model = other ? 'beta' : 'alpha'
    const items = (requests[day] ??= {})[provider] ??= []
    items.push({
      at: Date.parse(day + 'T00:00:00+08:00') + minute * 60000 + items.length, minute, model,
      read: 40, miss: 60, output, duration, first: 350, cost: output / 100,
    })
    host.snapshot.groups.push({ ...sample, day, provider, model, input: 100, output, priced_usd: output / 100 })
  }
  // 09:00 同一时段应保留最后一笔有效速度 60，后续小输出、过短与未计时请求仅算用量。
  point(27, 540, 220, 2000)
  point(27, 544, 300, 5000)
  point(27, 544, 199, 1000)
  point(27, 544, 400, 999)
  point(27, 544, 500)
  point(27, 549, 450, 3000)
  point(27, 568, 200, 4000)
  point(27, 675, 360, 3000)
  point(27, 700, 400, 2000, true)
  point(26, 630, 600, 3000)
  point(25, 1439, 220, 2000)
  point(24, 0, 50, 2000)
  point(22, 60, 300, 1000)
  const invoke = host.__TAURI_INTERNALS__.invoke
  host.__TAURI_INTERNALS__.invoke = async (command: string, args: any) => {
    if (command !== 'dashboard_intraday') return invoke(command, args)
    host.calls.push({ command, args })
    if (host.failDay === args.start) throw new Error('outdated')
    const rows = Object.entries(requests).filter(([day]) => day >= args.start && day <= args.end)
    if (host.holdDay === args.start) await new Promise(resolve => { host.release = resolve })
    return structuredClone(Object.fromEntries(rows))
  }
}

async function open(page: Page) {
  await page.clock.setFixedTime(new Date('2026-12-27T08:00:00Z'))
  await page.addInitScript({ content: '(' + monitorFixture.toString() + ')();(' + speedFixture.toString() + ')()' })
  await page.goto('/#dashboard')
  await expect(page.locator('#dashHeroTokens')).toHaveText('3,929')
  await page.locator('#trendsTab').click()
  await expect(page.locator('#dashChart .bar-hover')).toHaveCount(30)
}

const queries = (page: Page) => page.evaluate(() =>
  (window as any).calls.filter((c: any) => c.command === 'dashboard_intraday').map((c: any) => c.args.start))

test('speed has one candle per day using the selected model and last valid request per interval', async ({ page }) => {
  await open(page)
  await page.locator('[data-mode=kline]').click()
  await expect(page.locator('#dashChart .bar-hover')).toHaveCount(10)
  expect(await queries(page)).toEqual([])
  await page.locator('[data-tmetric=speed]').click()
  const tip = page.locator('#dashTooltip')
  const candles = page.locator('#dashChart .bar-hover')
  await expect(candles).toHaveCount(30)
  await expect(page.locator('#dashChart .candle-body')).toHaveCount(4)
  await expect(page.locator('[data-day="2026-12-27"]')).toContainText('90 tok/s')
  await candles.last().hover()
  await expect(tip.locator('.tt-head')).toHaveText('12月27日 · 速度')
  await expect(tip.locator('.tt-name')).toHaveText(['首个时段', '最后时段', '最快时段', '最慢时段'])
  await expect(tip.locator('.tt-val')).toHaveText(['60 tok/s', '120 tok/s', '150 tok/s', '50 tok/s'])
  await expect(tip.locator('.tt-date')).toHaveText(['09:00–09:04', '11:15–11:19', '09:05–09:09', '09:25–09:29'])
  await candles.nth(-2).hover()
  await expect(tip.locator('.tt-val')).toHaveText(['200 tok/s'])
  await candles.nth(-4).hover()
  await expect(tip).toContainText('暂无可计速请求')
  await page.locator('[data-interval="15"]').click()
  await candles.last().hover()
  await expect(tip.locator('.tt-val')).toHaveText(['150 tok/s', '120 tok/s', '150 tok/s', '50 tok/s'])
  await page.locator('[data-speed-model=beta]').click()
  await candles.last().hover()
  await expect(tip.locator('.tt-val')).toHaveText(['200 tok/s'])
  await page.locator('#dashTrendFilterTrigger').click()
  await page.locator('[data-trend-series=codex]').check()
  await page.keyboard.press('Escape')
  await expect(page.locator('[data-speed-model=beta]')).toHaveCount(0)
  expect(await queries(page)).toEqual(['2026-11-28'])
  await candles.last().click()
  await expect(page.locator('#dashIntradayDate')).toHaveValue('2026-12-27')
  await expect(page.locator('#dashIntradayPlot .speed-bar')).toHaveCount(3)
  await page.locator('#dashIntradayPlot .slot').first().hover()
  await expect(page.locator('.usage-tip')).toContainText('150.0 t/s')
})

test('speed keeps range and day data separate, reuses narrower windows and invalidates both on refresh', async ({ page }) => {
  await open(page)
  await page.evaluate(() => {
    const host = window as any
    const old = '2026-12-10'
    host.requests[old] = { codex: [{ ...host.requests['2026-12-27'].codex[0], output: 6000, duration: 10000 }] }
    host.snapshot.groups.push({ ...host.snapshot.groups[0], day: old, output: 6000 })
    host.send('dashboard-usage')
  })
  await expect(page.locator('[data-day="2026-12-10"]')).toBeVisible()
  await page.locator('[data-mode=kline]').click()
  await page.locator('[data-tmetric=speed]').click()
  const average = page.locator('#dashLegend strong')
  await expect(average).toHaveText('262.1 tok/s')
  await page.locator('#dashChart .bar-hover').last().click()
  await expect(page.locator('.speed-readout')).toContainText('90.0')
  await page.locator('[data-mode=kline]').click()
  await expect(average).toHaveText('262.1 tok/s')
  await page.locator('#rangeSelect [data-val="7"]').click()
  await expect(average).toHaveText('115.2 tok/s')
  await page.locator('#rangeSelect [data-val="30"]').click()
  await expect(average).toHaveText('262.1 tok/s')
  await page.locator('[data-mode=intraday]').click()
  await expect(page.locator('.speed-readout')).toContainText('90.0')
  expect(await queries(page)).toEqual(['2026-11-28', '2026-12-27'])
  await page.evaluate(() => { (window as any).requests['2026-12-27'].codex[0].output += 170 })
  await page.locator('#refreshBtn').click()
  await expect(page.locator('.speed-readout')).toContainText('100.0')
  await page.locator('[data-mode=kline]').click()
  await expect(average).toHaveText('267.3 tok/s')
  expect(await queries(page)).toEqual(['2026-11-28', '2026-12-27', '2026-12-27', '2026-11-28'])
})

test('intraday reuses the old sparse slots, breakdown and timing without reloading on filter changes', async ({ page }) => {
  await open(page)
  await page.locator('[data-intraday="2026-12-27"]').click()
  const slots = page.locator('#dashIntradayPlot .slot')
  const tip = page.locator('.usage-tip')
  await expect(slots).toHaveCount(5)
  await expect(page.locator('[data-shift="1"]')).toBeDisabled()
  expect(await slots.evaluateAll(nodes => nodes.map(n => n.getAttribute('data-minute')))).toEqual(['540','545','565','675','700'])
  await slots.first().hover()
  await expect(tip).toContainText('09:00–09:04')
  await expect(tip).toContainText('2,119')
  await expect(tip).toContainText('命中缓存')
  await expect(tip).toBeInViewport({ ratio: .99 })
  await page.locator('[data-tmetric=speed]').click()
  await expect(slots).toHaveCount(4)
  await expect(page.locator('.speed-readout')).toContainText('90.0')
  await slots.first().hover()
  await expect(tip).toContainText('60.0 t/s')
  await expect(tip).toContainText('0.35s')
  await page.locator('[data-interval="60"]').click()
  await expect(slots).toHaveCount(2)
  await slots.first().hover()
  await expect(tip).toContainText('50.0 t/s')
  await page.locator('[data-stack=model]').click()
  await page.locator('#dashTrendFilterTrigger').click()
  await page.locator('[data-trend-series=beta]').check()
  await page.keyboard.press('Escape')
  await expect(slots).toHaveCount(1)
  await slots.first().hover()
  await expect(tip).toContainText('200.0 t/s')
  await page.locator('[data-tmetric=cost]').click()
  await page.locator('#dashChart .bar-hover').first().hover()
  await expect(page.locator('#dashTooltip')).toContainText('$4.00')
  expect(await queries(page)).toEqual(['2026-12-27'])
  await page.locator('[data-mode=kline]').click()
  await expect(page.locator('#rangeSelect')).toBeVisible()
  await page.locator('[data-day="2026-12-27"]').click()
  await expect(page.locator('#dashDrawer')).toHaveAttribute('data-kind', 'day')
})

test('分时面板在连续缩放后保留时段顺序、首尾悬浮详情和同一份读数', async ({ page }) => {
  await open(page)
  await page.locator('[data-intraday="2026-12-27"]').click()
  const slots = page.locator('#dashIntradayPlot .slot')
  for (const [width, height] of [[1180, 760], [700, 460], [920, 600], [1440, 900], [1180, 760]]) {
    await page.setViewportSize({ width, height })
    await expect(slots).toHaveCount(5)
    await expect.poll(() => slots.evaluateAll(nodes => {
      const rects = nodes.map(node => node.getBoundingClientRect())
      return rects.every((r, i) => r.width > 0 && r.height > 0 && (!i || rects[i - 1].right <= r.left + 1))
    })).toBe(true)
    expect(await slots.evaluateAll(nodes => nodes.map(n => n.getAttribute('data-minute'))))
      .toEqual(['540', '545', '565', '675', '700'])
    for (const [slot, time] of [[slots.first(), '09:00'], [slots.last(), '11:40']] as const) {
      await slot.hover()
      const tip = page.locator('.usage-tip')
      await expect(tip).toContainText(time)
      await expect(tip).toBeInViewport({ ratio: .99 })
    }
    await page.locator('[data-tmetric=speed]').click()
    await expect(slots).toHaveCount(4)
    await expect(page.locator('.speed-readout')).toContainText('90.0')
    await page.locator('[data-tmetric=tokens]').click()
    await expect(slots).toHaveCount(5)
  }
  expect(await queries(page)).toEqual(['2026-12-27'])
})

test('a failed month does not block a shorter speed query', async ({ page }) => {
  await open(page)
  await page.evaluate(() => { (window as any).failDay = '2026-11-28' })
  await page.locator('[data-tmetric=speed]').click()
  await expect(page.locator('#dashChart')).toContainText('分时数据读取失败')
  await page.locator('#rangeSelect [data-val="7"]').click()
  await expect(page.locator('#dashLegend strong')).toHaveText('115.2 tok/s')
  expect(await queries(page)).toEqual(['2026-11-28', '2026-12-21'])
})

test('late dates, missing timing and failed scans do not display stale speed samples', async ({ page }) => {
  await open(page)
  await page.evaluate(() => { (window as any).holdDay = '2026-12-27' })
  await page.locator('[data-mode=intraday]').click()
  await page.waitForFunction(() => !!(window as any).release)
  const prev = page.locator('[data-shift="-1"]')
  const chart = page.locator('#dashChart')
  await prev.click()
  await page.locator('[data-tmetric=speed]').click()
  await expect(page.locator('.speed-readout')).toContainText('200 t/s')
  await page.evaluate(() => (window as any).release())
  await expect(page.locator('#dashIntradayDate')).toHaveValue('2026-12-26')
  await expect(page.locator('.speed-readout')).toContainText('200 t/s')
  await prev.click()
  await page.locator('#dashIntradayPlot [data-minute="1435"]').hover()
  await expect(page.locator('.usage-tip')).toContainText('23:55–23:59')
  await prev.click()
  await expect(page.locator('#dashIntradayPlot')).toContainText('暂无可计速请求')
  await prev.click()
  await expect(chart).toContainText('无记录')
  await page.evaluate(() => { (window as any).failDay = '2026-12-22' })
  await prev.click()
  await expect(chart).toContainText('分时数据读取失败')
  await page.evaluate(() => { (window as any).failDay = '' })
  await page.locator('#refreshBtn').click()
  await expect(page.locator('.speed-readout')).toContainText('300 t/s')
})

test('saved minute interval and line style apply without another day query', async ({ page }) => {
  await open(page)
  await page.locator('[data-mode=intraday]').click()
  const plot = page.locator('#dashIntradayPlot')
  await expect(plot.locator('.slot')).toHaveCount(5)
  await page.evaluate(() => {
    const host = window as any
    Object.assign(host.sample, { minute_interval: 10, minute_chart: 'line' })
    host.send('dashboard-state')
  })
  await expect(page.locator('#dashCustomInterval')).toHaveAttribute('aria-pressed', 'true')
  await expect(plot.locator('.bars path')).toHaveCount(3)
  await expect(plot.locator('.slot')).toHaveCount(4)
  await plot.locator('.slot').first().hover()
  await expect(page.locator('.usage-tip')).toContainText('09:00–09:09')
  await page.locator('[data-tmetric=speed]').click()
  await expect(plot.locator('.slot')).toHaveCount(3)
  await plot.locator('.slot').first().hover()
  await expect(page.locator('.usage-tip')).toContainText('150.0 t/s')
  await plot.locator('.models button').filter({ hasText: 'beta' }).click()
  await expect(plot.locator('.speed-readout')).toContainText('200 t/s')
  expect(await queries(page)).toEqual(['2026-12-27'])
  await page.locator('[data-mode=kline]').click()
  await page.locator('#rangeSelect [data-val="7"]').click()
  await expect(page.locator('#dashChart .bar-hover')).toHaveCount(7)
  await expect(page.locator('#dashChart .candle-body')).toHaveCount(1)
  await page.locator('#dashChart .bar-hover').last().hover()
  await expect(page.locator('#dashTooltip .tt-date')).toHaveText(['11:40–11:49'])
})
