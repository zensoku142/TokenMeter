import { expect, test, type Page, type TestInfo } from '@playwright/test'
import { monitorSnapshot } from '../src/dashboard/model'
import { dashboardUsage, usageInput } from './usage-fixture'
import { monitorFixture } from './monitor-fixture'

test.use({ viewport: { width: 1180, height: 760 } })
const exceptions = new WeakMap<Page, string[]>()
async function open(page: Page) {
  const errors: string[] = []
  exceptions.set(page, errors)
  page.on('pageerror', e => errors.push(e.message))
  page.on('response', r => { if (r.status() >= 400 && r.url().includes('/assets/')) errors.push(r.url()) })
  await page.addInitScript(monitorFixture)
  await page.goto('/#dashboard')
  await expect(page.locator('#dashHeroTokens')).toHaveText('108,649,564')
}

test.afterEach(async ({ page }) => {
  expect(exceptions.get(page)).toEqual([])
})

test('旧版和新版工具名跨设备合并，热力图、周期、项目与会话保留同名模型', async ({ page }) => {
  await open(page)
  const { snapshot, sample, now } = await usageInput(page)
  const date = snapshot.groups[0].day
  const legacy = 'antigravity-cli'
  const current = 'antigravity'
  const group = (provider: string, input: number) => ({ ...snapshot.groups[0], provider, project: 'folder',
    model: legacy, session: 's', input, read: 0, output: 0, write: 0, unknown: 0 })
  for (const [one, two] of [[legacy,current], [current,legacy], [legacy,legacy]]) {
    const groups = [group(one, 3), group(two, 5)]
    const peer = { deviceId: 'peer', hostname: 'test', platform: 'darwin', updatedAt: new Date(now).toISOString(),
      daily: [{ date, tokens: 11, tokenComponentsAvailable: true, perClient: { [one]: { tokens: 11 } },
        perModel: { [legacy]: { tokens: 11 } } }] }
    const data = { ...snapshot, groups, sync: { name: 'local', last_sync: null, error: '', peers: [peer] } }
    const { stats, history } = monitorSnapshot(data, sample, 1, now)
    expect(stats.periods.today.clients).toEqual({ antigravity: 19 })
    expect(stats.periods.today.models).toEqual({ [legacy]: 19 })
    const local = stats.devices[0].periods.today
    expect(local.projects.folder.clients).toEqual({ antigravity: 8 })
    expect(local.sessions['antigravity:s'].totalTokens).toBe(8)
    expect(local.clientModels?.antigravity).toEqual({ [legacy]: 8 })
    for (const table of [history.daily,history.monthly]) {
      expect(Object.keys(table[0].perClient)).toEqual([current])
      expect(table[0].perClient[current].tokens).toBe(19)
      expect(table[0].perModel[legacy].tokens).toBe(19)
    }
    expect(data.groups.map(g=>g.provider)).toEqual([one,two])
  }
})

test('八个周期分别守恒，乱序、跨年和空会话不改变项目及模型归属', async ({ page }) => {
  await page.clock.setFixedTime(new Date(2024, 2, 1, 12))
  await open(page)
  const { snapshot, sample, now } = await usageInput(page)
  const days = ['2024-03-01', '2024-02-29', '2024-02-26', '2024-02-24', '2024-02-01',
    '2023-12-31', '2023-03-03', '2023-03-02', '2024-02-30', '2024-03-02']
  const rows = Array.from({ length: 180 }, (_, i) => ({
    day: days[i % days.length], provider: i % 3 ? 'codex' : 'claude',
    project: i % 4 ? 'p' + i % 3 : '', session: i % 5 ? 's' + i % 7 : '', model: 'm' + i % 4,
    at: now - i, input: i, read: 2, write: 3, output: 4, unknown: 1,
    priced_usd: i * .25, unpriced_tokens: i % 7,
  }))
  let checked = 0
  for (const groups of [rows, [...rows].reverse(), rows.slice(17, 98), []]) {
    const data = { ...snapshot, groups, activity: {}, titles: {}, live: {
      s1: { latestModel: 'm3', lastActivityMs: now },
      s2: { latestModel: 'absent', archived: true, lastActivityMs: now },
    } }
    const { stats } = monitorSnapshot(data, sample, 1, now)
    for (const [name, p] of Object.entries<any>(stats.periods)) {
      const { start, end } = stats.nativeRangeWindows[name]
      const matches = groups.filter(r => r.day !== '2024-02-30' && r.day >= start && r.day <= end)
      const total = (items: typeof rows) => items.reduce((n, row) => n + row.input + 10, 0)
      const projects = Object.values<any>(p.projects).reduce((n, v) => n + v.tokens, 0)
      const sessions = Object.values<any>(p.sessions)
      if (p.totalTokens !== total(matches) || projects !== total(matches.filter(r => r.project))
        || sessions.reduce((n, s) => n + s.totalTokens, 0) !== total(matches.filter(r => r.session)))
        throw Error(name + ' 用量不守恒')
      for (const s of sessions) {
        const items = matches.filter(r => r.session === s.sessionId && r.provider === s.client)
        if (s.totalTokens !== total(items)) throw Error(name + ' 会话跨工具合并')
        for (const model of new Set(items.map(r => r.model))) {
          if (s.models[model] !== total(items.filter(r => r.model === model))) throw Error(name + ' 模型归属错误')
        }
        const latest = items.reduce((a, b) => b.at > a.at ? b : a)
        const useLive = s.sessionId === 's1' && end === '2024-03-01'
        if (s.latestModel !== (useLive && s.models.m3 ? 'm3' : latest.model)
          || s.lastUsedAt !== new Date(useLive ? now : latest.at).toISOString()) throw Error(name + ' 活跃时间错误')
      }
      checked++
    }
  }
  expect(checked).toBe(32)
})

async function capture(page: Page, info: TestInfo, name: string) {
  await page.screenshot({ path: info.outputPath(name + '.png') })
}

test('仪表盘横向伸缩后两列等高，行距跟随实际高度，重复布局不重新读取用量', async ({ page }) => {
  await open(page)
  await expect(page.locator('#dashHeroMessages')).toHaveText('387')
  for (const width of [1180, 1320, 1463, 1279, 1180]) {
    await page.setViewportSize({ width, height: 800 })
    await expect.poll(() => page.evaluate(() => {
      const [a, b, c, d, e] = ['.dash-hero-main', '#dashVelocity', '#dashActivityCol', '#dashQuotasCard', '#dashCards']
        .map(selector => document.querySelector(selector)!.getBoundingClientRect())
      return [a.y - b.y, a.bottom - b.bottom, c.y - d.y, c.bottom - d.bottom, c.y - a.bottom,
        e.y - c.bottom, c.x - a.x, b.right - d.right].map(value => Math.round(value) || 0)
    })).toEqual([0, 0, 0, 0, 14, 14, 0, 0])
  }
  expect(await page.evaluate(() => (window as any).calls.filter((c: any) => c.command === 'dashboard_snapshot').length)).toBe(1)
})

test('monitor overview matches the original window and uses one local snapshot', async ({ page }, info) => {
  await open(page)
  await page.evaluate(() => (window as any).rate(390000, 6300))
  await page.waitForTimeout(200)
  await page.evaluate(() => (window as any).rate(539500))
  await page.waitForTimeout(1000)
  await capture(page, info, 'overview')
  // Windows 字体回退会让标题栏和首行各差 1px。按实际行高检查对齐和 14px 行距，避免误差累积。
  const first = (await page.locator('.dash-hero-main').boundingBox())!
  expect([55, 56]).toContain(Math.round(first.y))
  const secondY = first.y + first.height + 14
  for (const [selector, x, y, width, height] of [
    ['.dash-hero-main', 22, first.y, 741, 171], ['#dashVelocity', 777, first.y, 381, 171],
    ['#dashActivityCol', 22, secondY, 741, 368], ['#dashQuotasCard', 777, secondY, 381, 368],
    ['#dashCards', 22, secondY + 368 + 14, 1136, 71],
  ] as const) {
    const box = (await page.locator(selector).boundingBox())!
    expect([box.x, box.y, box.width].map(Math.round)).toEqual([x, Math.round(y), width])
    expect(Math.abs(box.height - height)).toBeLessThan(2)
  }
  await expect(page.locator('.topo-node--device')).toContainText('24 tok/s')
  await expect(page.locator('#dashHeroMessages')).toHaveText('387')
  await expect(page.locator('#dashHeroActiveTime')).toHaveText('1h 49m')
  await expect(page.locator('#dashCards .dash-card')).toHaveCount(8)
  await expect(page.locator('#dashTopology')).toContainText('TokenSpider')
  await expect(page.locator('#dashTopology')).toContainText('重新创建定时任务')
  await expect(page.locator('#dashTopology')).toContainText('Codex 自动审查')
  await expect(page.locator('#dashTopology')).toContainText('3 次后台运行')
  await expect(page.locator('#dashTopology')).toContainText('2 个子代理')
  await expect(page.locator('#dashQuotas')).toContainText('95%')
  await expect(page.locator('#dashVelocityUnit')).toHaveText('TPM')
  await page.locator('#dashVelocityFigure').click()
  await expect(page.locator('#dashVelocityUnit')).toHaveText('tok/s')
  await page.locator('[data-period=yesterday]').click()
  await expect(page.locator('#dashHeroTokens')).toHaveText('62,423,891')
  await expect(page.locator('#dashCards .dash-card[data-stat=activeDays]')).toContainText('172')
  await page.locator('[data-period=last7]').click()
  await expect(page.locator('#dashHeroMessages')).toHaveText('4,095')
  await expect(page.locator('#dashQuotas')).toContainText('95%')
  const calls = await page.evaluate(() => (window as any).calls.map((c: any) => c.command))
  expect(calls.filter((c: string) => c === 'dashboard_snapshot')).toHaveLength(1)
  expect(calls).not.toContain('refresh')
})

test('monitor topology, hover, drawers, session groups, running, projects and attribution', async ({ page }, info) => {
  await open(page)
  const drawer = page.locator('#dashDrawer')
  const device = page.locator('[data-topo-kind=device]')
  await device.hover()
  await expect(page.locator('#dashTooltip')).toBeVisible()
  await device.click()
  await expect(drawer).toHaveAttribute('data-kind', 'machine')
  await page.keyboard.press('Escape')
  await expect(drawer).not.toBeVisible()
  await page.locator('[data-topo-kind=hub]').filter({ hasText: 'TokenSpider' }).click()
  await expect(drawer).toHaveAttribute('data-kind', 'workspace')
  await expect(drawer).toContainText('TokenSpider')
  await page.locator('#dashDrawerClose').click()
  await page.locator('[data-topo-kind=endpoint]').filter({ hasText: '重新创建定时任务' }).click()
  await expect(drawer).toHaveAttribute('data-kind', 'session')
  await expect(drawer).toContainText('缓存读取')
  await capture(page, info, 'session')
  await page.locator('#dashDrawerClose').click()
  await page.locator('[data-work=running]').click()
  await page.evaluate(() => {
    const host = window as any
    host.snapshot.live['3'.repeat(64)].turnEnded = false
    host.send('dashboard-usage')
  })
  await expect(page.locator('#dashWorkPanel')).toContainText('重新创建定时任务')
  await page.locator('[data-work=workspaces]').click()
  await expect(page.locator('#dashWorkPanel')).toContainText('TokenSpider')
  await page.locator('[data-work=devices]').click()
  await expect(page.locator('#dashWorkPanel')).toContainText('dd')
  await page.locator('[data-sort=cost]').click()
  await page.locator('[data-bd=model]').click()
  await expect(page.locator('#dashBreakdown')).toContainText('$53.37')
  await page.locator('#dashBreakdown [data-bd-kind=model]').first().click()
  await expect(drawer).toHaveAttribute('data-kind', 'model')
  await expect(drawer).toContainText('gpt-6.3-astra')
})

test('monitor switches live flow, interactive 3D and 2D, preserving the chosen view', async ({ page }, info) => {
  await open(page)
  await page.locator('[data-view="3d"]').click()
  await expect(page.locator('#dashSkylineCanvasHost canvas')).toBeVisible()
  await page.locator('[data-color=tool]').click()
  await expect(page.locator('#dashSkylineToolLegend')).toBeVisible()
  const canvas = page.locator('#dashSkylineCanvasHost canvas')
  await canvas.hover()
  await page.mouse.down()
  await page.mouse.move(420, 390, { steps: 6 })
  await page.mouse.up()
  await page.locator('#skylineReset').click()
  await page.locator('#dashHeatmapMetricControl [data-val=tokens]').click()
  await page.waitForTimeout(900)
  await capture(page, info, 'skyline')
  await page.locator('[data-view="2d"]').click()
  await expect(page.locator('#dashHeatmap svg')).toBeVisible()
  await page.reload()
  await expect(page.locator('[data-view="2d"]')).toHaveAttribute('aria-pressed', 'true')
  await expect(page.locator('#dashHeatmapMetricControl [data-val=tokens]')).toHaveAttribute('aria-pressed', 'true')
  await page.waitForTimeout(900)
  await capture(page, info, 'heatmap')
  await page.locator('#dashHeatmap .heat[role=button]').last().press('Enter')
  await expect(page.locator('#dashDrawer')).toBeVisible()
  await page.keyboard.press('Escape')
  await page.locator('[data-view=flow]').click()
  await expect(page.locator('#dashTopology')).toBeVisible()
})

test('monitor trends switch chart, metric, series and selectable range and open daily detail', async ({ page }, info) => {
  await open(page)
  await page.locator('#trendsTab').click()
  await expect(page.locator('#dashChart svg')).toBeVisible()
  await expect(page.locator('#dashDailyLedger')).toContainText('$55.97')
  await page.locator('[data-mode=kline]').click()
  await page.locator('[data-tmetric=cost]').click()
  await page.locator('[data-stack=model]').click()
  await page.locator('#rangeSelect [data-val="90"]').click()
  await page.locator('#dashTrendFilterTrigger').click()
  await page.locator('#dashTrendFilterSearch').fill('astra')
  await page.locator('#dashTrendFilterOptions input').first().check()
  await page.keyboard.press('Escape')
  await expect(page.locator('#dashTrendFilterTrigger')).toContainText('gpt-6.3-astra')
  await expect(page.locator('#dashDailyLedger')).not.toContainText('claude-sonnet')
  await page.waitForTimeout(800)
  await capture(page, info, 'trends')
  await page.locator('#dashDailyLedger .dash-ledger-row[role=button]').first().click()
  await expect(page.locator('#dashDrawer')).toBeVisible()
  await page.locator('#dashDrawerClose').click()
  await page.locator('#dashTrendFilterTrigger').click()
  await page.locator('#dashTrendFilterClear').click()
  await page.keyboard.press('Escape')
  await page.locator('[data-mode=bars]').click()
  await page.locator('#rangeSelect [data-val=all]').click()
  await expect(page.locator('#dashLegend')).toContainText('claude')
})

test('K-line tooltip shows the recorded dates for first, last, high and low values', async ({ page }) => {
  await page.clock.setFixedTime(new Date(2026, 11, 27, 12))
  await open(page)
  await page.evaluate(() => {
    const host = window as any
    const sample = host.snapshot.groups.at(-1)
    // 用量峰值和成本峰值在不同日期，切换指标时日期也要跟着变。
    host.snapshot.groups = [[21, 50, 1], [25, 100, 10], [26, 300, 5], [27, 200, 15]]
      .map(([day, input, priced_usd]) => ({ ...sample, day: '2026-12-' + day, input, priced_usd }))
    host.send('dashboard-usage')
  })
  await expect(page.locator('#dashHeroTokens')).toHaveText('200')
  await page.locator('#trendsTab').click()
  await page.locator('[data-mode=kline]').click()
  const candles = page.locator('#dashChart .bar-hover')
  const tip = page.locator('#dashTooltip')
  await candles.last().hover()
  await expect(tip.locator('.tt-name')).toHaveText(['第一天', '最后一天', '单日最高', '单日最低'])
  await expect(tip.locator('.tt-date')).toHaveText(['12/25', '12/27', '12/26', '12/25'])
  await expect(tip.locator('.tt-val')).toHaveText(['100', '200', '300', '100'])
  await page.locator('[data-tmetric=cost]').click()
  await candles.last().hover()
  await expect(tip.locator('.tt-head')).toContainText('成本')
  await expect(tip.locator('.tt-date')).toHaveText(['12/25', '12/27', '12/27', '12/26'])
  await expect(tip.locator('.tt-val')).toHaveText(['$10.00', '$15.00', '$15.00', '$5.00'])
  await candles.nth(-2).hover()
  await expect(tip).toContainText('无记录')
  await candles.nth(-3).hover()
  await expect(tip.locator('.tt-date')).toHaveText(['12/21'])
  await expect(tip.locator('.tt-sub')).toHaveText('仅统计有记录的日期')
  await expect(tip.locator('.tt-val')).toHaveText(['$1.00'])
})

test('dashboard exposes only overview and trends without a subscription editor or write API', async ({ page }) => {
  await open(page)
  await expect(page.locator('.dash-tabs [data-tab]')).toHaveText(['总览', '趋势'])
  await expect(page.locator('#subscriptionsTab, #subscriptionsPane, .dash-subs-add')).toHaveCount(0)
  await page.locator('#dashSettingsTrigger').click()
  await page.locator('#dashShowQuotas').uncheck()
  await expect(page.locator('#dashQuotasCard')).toBeHidden()
  await page.keyboard.press('Escape')
  const writes = await page.evaluate(() => (window as any).calls.filter((c: any) => c.command === 'save_dashboard_settings'))
  expect(writes).toHaveLength(1)
  expect(writes[0].args.options.show_quotas).toBe(false)
  expect(await page.evaluate(() => {
    const host = window as any
    return 'tokenMonitor' in host || Object.getOwnPropertyNames(host).some(key => key.startsWith('TokenMonitor'))
      || host.calls.some((c: any) => c.command === 'save_subscriptions' || c.args?.event === 'subscriptions-changed'
        || c.args?.options && ('subscriptions' in c.args.options || 'subscriptionProviders' in c.args.options))
  })).toBe(false)
  for (const tab of ['trends', 'activity']) {
    await page.locator('#' + tab + 'Tab').click()
    await expect(page.locator('#' + tab + 'Pane')).toBeVisible()
    await expect(page.locator('#periodSelect')).toBeVisible()
    await expect(page.locator('#periodSelect')).toHaveJSProperty('inert', false)
  }
})

test('monitor appearance, window actions, provider order, saved options, errors and local navigation', async ({ page }, info) => {
  await open(page)
  await page.locator('#dashSettingsTrigger').click()
  await page.locator('#dashFollowPeriods').check()
  await expect(page.locator('#periodSelect button')).toHaveText(['今日', '本月', '总计'])
  await page.locator('#dashFollowPeriods').uncheck()
  await page.locator('#dashShowVelocity').uncheck()
  await expect(page.locator('#dashVelocity')).not.toBeVisible()
  await page.locator('#dashShowQuotas').uncheck()
  await expect(page.locator('#dashQuotasCard')).not.toBeVisible()
  await page.locator('#dashShowQuotas').check()
  await page.locator('#dashQuotaOrderOpen').click()
  await page.locator('#dashQuotaOrderList .preference-order-handle').first().press('End')
  await expect(page.locator('#dashQuotaOrderList > *').first()).toContainText('Antigravity')
  await page.locator('#dashQuotaOrderBack').click()
  await page.getByRole('combobox', { name: '界面主题' }).click()
  await page.getByRole('option', { name: '深色' }).click()
  await page.getByRole('combobox', { name: '背景' }).click()
  await page.getByRole('option', { name: 'Mica（云母）', exact: true }).click()
  await expect(page.locator('html')).toHaveAttribute('data-backdrop', 'mica')
  await capture(page, info, 'settings')
  await page.reload()
  await expect(page.locator('html')).toHaveAttribute('data-backdrop', 'mica')
  await expect(page.locator('#dashVelocity')).not.toBeVisible()
  await page.evaluate(() => { (window as any).failSave = true })
  await page.locator('[data-view="3d"]').click()
  await expect(page.locator('#dashShortcutSaveError')).toBeVisible()
  await expect(page.locator('#dashTopology')).toBeVisible()
  await page.locator('#minBtn').click()
  await page.locator('#closeBtn').click()
  await page.locator('#refreshBtn').click()
  await expect.poll(() => page.evaluate(() => (window as any).calls.some((c: any) => c.command === 'dashboard_snapshot' && c.args.force))).toBe(true)
  const calls = await page.evaluate(() => (window as any).calls.map((c: any) => c.command))
  expect(calls).toEqual(expect.arrayContaining(['plugin:window|minimize', 'plugin:window|close']))
  await page.locator('#dashSettingsTrigger').click()
  await page.locator('#meterLocal').click()
  await expect(page.locator('.dash .total')).toBeVisible()
  await page.locator('.views button[title="仪表盘"]').click()
  await expect(page.locator('#dashHeroTokens')).toHaveText('108,649,564')
})

test('monitor narrow display stays scrollable without clipping tabs or window controls', async ({ page }, info) => {
  await open(page)
  await page.setViewportSize({ width: 700, height: 460 })
  await page.waitForTimeout(480)
  await capture(page, info, 'compact')
  for (const id of ['#periodSelect', '#trendsTab', '#dashSettingsTrigger', '#closeBtn']) {
    await expect(page.locator(id)).toBeInViewport({ ratio: .99 })
  }
  await expect(page.locator('.dash-stage')).toHaveJSProperty('scrollLeft', 0)
  await page.locator('#dashSettingsTrigger').click()
  await page.locator('#meterLocal').scrollIntoViewIfNeeded()
  await expect(page.locator('#meterLocal')).toBeInViewport()
})


test('monitor rescans after log changes, refreshes on demand and retries without losing the previous view', async ({page}) => {
  await open(page)
  const hero = page.locator('#dashHeroTokens')
  await page.evaluate(() => {
    const host = window as any
    host.snapshot.groups[0].input += 100
    host.send('dashboard-logs')
    host.send('dashboard-logs')
  })
  await expect(hero).toHaveText('108,649,664')
  await expect.poll(() => page.evaluate(() => (window as any).calls.filter((c: any) => c.command === 'dashboard_snapshot').length)).toBe(2)
  await page.evaluate(() => { (window as any).failScan = true })
  await page.locator('#refreshBtn').click()
  await expect(page.locator('#meterError')).toBeVisible()
  await expect(hero).toHaveText('108,649,664')
  await page.evaluate(() => {
    const host = window as any
    host.failScan = false
    host.snapshot.groups[0].input += 100
  })
  await page.locator('#refreshBtn').click()
  await expect(page.locator('#meterError')).toBeHidden()
  await expect(hero).toHaveText('108,649,764')
})

test('monitor handles unsigned activity, rate expiry, stale quota, zero balance and unpriced usage', async ({page}, info) => {
  await open(page)
  await page.evaluate(() => {
    const host = window as any
    host.snapshot.activity = {}
    host.snapshot.partial_activity = true
    for (const g of host.snapshot.groups) {
      g.unpriced_tokens = g.input + g.read + g.output
      g.priced_usd = 0
    }
    const a = host.sample.accounts[0]
    a.data.windows[0].reset = Math.floor(Date.now() / 1000) - 1
    a.data.at -= 3600
    host.sample.accounts.push({ ...a, key: '4'.repeat(64), provider: 'deepseek',
      data: { ...a.data, windows: [], balance: 0, currency: 'CNY', plan: '' } })
    host.send('dashboard-state')
    host.send('dashboard-usage')
    host.rate(539500)
  })
  await expect(page.locator('#dashHeroMessages')).toHaveText('—')
  await expect(page.locator('#dashHeroActiveTime')).toHaveText('—')
  await expect(page.locator('[data-stat=activeTimeMs] .dash-card-v')).toHaveText('—')
  await expect(page.locator('#dashQuotas')).toContainText('缓存数据')
  await expect(page.locator('#dashQuotas')).not.toContainText('95%')
  await expect(page.locator('#dashQuotas')).toContainText(/¥\s*0/)
  await expect(page.locator('#dashVelocityValue')).not.toHaveText('—')
  await capture(page, info, 'partial')
  await page.evaluate(() => {
    const host = window as any
    host.sample.visible = false
    host.send('dashboard-state')
  })
  await expect(page.locator('#dashVelocityValue')).toHaveText('—')
  await page.evaluate(() => {
    const host = window as any
    host.sample.visible = true
    host.send('dashboard-state')
  })
  await expect(page.locator('#dashVelocityValue')).toHaveText('—')
})

test('monitor inherited appearance, motion, English and large usage in a narrow window', async ({page}, info) => {
  await open(page)
  await page.locator('#dashSettingsTrigger').click()
  await page.getByRole('combobox', { name: '界面主题' }).click()
  await page.getByRole('option', { name: '跟随主应用' }).click()
  await page.keyboard.press('Escape')
  await page.evaluate(() => {
    const host = window as any
    Object.assign(host.sample, { language:'en', theme:'dark', glass_strength:52, glass_depth:40, text_size:'largest', reduce_motion:'on' })
    host.send('dashboard-state')
  })
  await expect(page.locator('body')).toHaveCSS('background-color', 'rgba(18, 18, 18, 0.52)')
  await expect(page.locator('#activityTab')).toHaveText('Overview')
  await page.locator('[data-period=allTime]').click()
  await expect(page.locator('#dashHeroTokens')).toContainText(/^18,/)
  await page.setViewportSize({width:700,height:460})
  await page.waitForTimeout(360)
  await capture(page, info, 'compact-en')
  const header = await page.locator('.dash-header').evaluate(el => ({scroll:el.scrollWidth, width:el.clientWidth}))
  expect(header.scroll).toBeLessThanOrEqual(header.width + 1)
  expect(await page.locator('#periodSelect').evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
  await expect(page.locator('#closeBtn')).toBeInViewport({ratio: .99})
  await expect(page.locator('.dash-tabs [data-tab]')).toHaveText(['Overview', 'Trends'])
  await page.locator('#trendsTab').click()
  await expect(page.locator('#trendsPane')).toBeVisible()
})

test('monitor log changes remain live with speed card off and after minimize', async ({page}) => {
  await open(page)
  await page.locator('#dashSettingsTrigger').click()
  await page.locator('#dashShowVelocity').uncheck()
  await expect(page.locator('#dashVelocity')).toBeHidden()
  await page.keyboard.press('Escape')
  await page.evaluate(() => {
    const host = window as any
    host.snapshot.groups[0].input += 10
    host.send('dashboard-logs')
  })
  await expect(page.locator('#dashHeroTokens')).toHaveText('108,649,574')
  await page.evaluate(() => {
    const host = window as any
    host.sample.visible = false
    host.send('dashboard-state')
  })
  await expect(page.locator('html')).toHaveAttribute('data-suspended', '')
  await page.evaluate(() => {
    const host = window as any
    host.snapshot.groups[0].input += 1000
    host.sample.visible = true
    host.send('dashboard-state')
  })
  await expect(page.locator('#dashHeroTokens')).toHaveText('108,650,574')
  const calls = await page.evaluate(() => (window as any).calls.filter((c: any) => c.command === 'dashboard_snapshot'))
  expect(calls.at(-1).args.force).toBe(true)
})

test('WorkBuddy 积分独立展示，仪表盘只按本机 Token 归属会话与工作区', async ({page},info) => {
  await open(page)
  await page.evaluate(() => {
    const host = window as any
    const a = host.sample.accounts[0]
    host.sample.accounts.push({ ...a, provider:'workbuddy', key:'3'.repeat(64),
      data: { ...a.data, plan:'', windows:[], currency:'credits', balance:600 } })
    const invoke = host.__TAURI_INTERNALS__.invoke
    host.__TAURI_INTERNALS__.invoke = (cmd:string,args:any) =>
      cmd === 'dashboard_workbuddy' ? Promise.resolve([2826.88,false]) : invoke(cmd,args)
    host.send('dashboard-state')
  })
  const quotas = page.locator('#dashQuotas')
  await expect(quotas).toContainText('本月积分消耗')
  await expect(quotas).toContainText('2,826.88')
  await expect(quotas).toContainText('本机本月 Token')
  await expect(quotas).toContainText('暂无记录')
  await expect(page.locator('#dashHeroTokens')).toHaveText('108,649,564')
  await page.evaluate(() => {
    const host = window as any
    host.snapshot.groups = [{ ...host.snapshot.groups[0], provider:'workbuddy', project:'Example',
      session:'wb1', model:'deepseek-v4-pro', input:10, read:40, write:0, output:20, unknown:0, priced_usd:0 }]
    host.snapshot.titles = { wb1:'WorkBuddy 测试' }
    host.snapshot.activity = { [host.snapshot.groups[0].day]: [1, 5000] }
  })
  const { stats: { periods: { today } } } = await dashboardUsage(page)
  expect([today.totalTokens, today.projects.Example.tokens, today.sessions['workbuddy:wb1'].totalTokens,
    today.clientModels?.workbuddy['deepseek-v4-pro']]).toEqual([70,70,70,70])
  await page.evaluate(() => (window as any).send('dashboard-usage'))
  await expect(page.locator('#dashHeroTokens')).toHaveText('70')
  await expect(quotas).toContainText('70')
  await expect(page.locator('#dashWorkspace')).toContainText('WorkBuddy 测试')
  await expect(page.locator('#dashWorkspace')).toContainText('Example')
  await page.screenshot({path:info.outputPath('workbuddy-quotas.png')})
})

test('monitor excludes hidden accounts from the quota cards', async ({page}) => {
  await open(page)
  await page.evaluate(() => {
    const { sample } = window as any
    sample.options.hidden_cards = [sample.accounts[0].key]
    sessionStorage.setItem('monitor-options', JSON.stringify(sample.options))
  })
  await page.reload()
  await expect(page.locator('#dashHeroTokens')).toHaveText('108,649,564')
  await expect(page.locator('#dashQuotas')).not.toContainText('Codex')
  await page.evaluate(() => {
    const host = window as any
    const [original] = host.sample.accounts
    host.sample.accounts.push({ ...original, key: '2'.repeat(64), data: { ...original.data, plan: 'Plus' } })
    host.send('dashboard-state')
  })
  await expect(page.locator('#dashQuotas')).toContainText('Codex')
  await expect(page.locator('#dashQuotas')).toContainText('Plus')
  await expect(page.locator('#dashQuotas')).not.toContainText('Pro 100')
})

test('monitor protects the calendar from invalid dates, handles missing records and an empty snapshot', async ({page}) => {
  await open(page)
  await page.evaluate(() => {
    const host = window as any
    for (const day of ['+10000-01-01', '2026-13-11', '2026-02-30', '']) {
      host.snapshot.groups.push({...host.snapshot.groups[0],day})
    }
    host.snapshot.issues = 2
    host.send('dashboard-usage')
  })
  await expect(page.locator('#meterError')).toContainText('2')
  await page.locator('[data-period=allTime]').click()
  await expect(page.locator('#dashHeroTokens')).toHaveText('18,400,022,213')
  await page.evaluate(() => {
    const host = window as any
    host.snapshot.groups = []
    host.snapshot.activity = {}
    host.snapshot.issues = 0
    host.send('dashboard-usage')
  })
  await expect(page.locator('#meterError')).toBeHidden()
  await expect(page.locator('#dashHeroTokens')).toHaveText('0')
  await expect(page.locator('#dashQuotas')).toContainText('95%')
  await page.locator('#trendsTab').click()
  await expect(page.locator('#trendsPane')).toBeVisible()
  await expect(page.locator('#dashChart .dash-trend-ghost-chart')).toBeVisible()
  await page.locator('#activityTab').click()
  await expect(page.locator('#activityPane')).toBeVisible()
})


test('monitor handles thousands of sessions and keeps API balances separate from Codex', async ({ page }, info) => {
  await open(page)
  const result = await page.evaluate(() => {
    const host = window as any
    const account = host.sample.accounts[0]
    host.sample.accounts.push({
      ...account, key: 'a'.repeat(64), provider: 'openai',
      data: { ...account.data, plan: '', windows: [], balance: 75.39, currency: 'USD' },
    })
    const sample = host.snapshot.groups[0]
    host.snapshot.groups = Array.from({ length: 3108 }, (_, i) => ({
      ...sample, project: 'Project ' + (i % 170), session: (i + 1).toString(16).padStart(4, '0').padEnd(64, 'f'),
      provider: ['codex', 'claude', 'antigravity', 'zcode'][i % 4],
      model: i % 2 ? 'claude-sonnet-4-5' : 'gpt-6.3-astra',
      at: 0, input: 1000 + i, output: 3000, read: 2000000, priced_usd: 1,
    }))
    host.sample.reduce_motion = 'on'
    host.send('dashboard-state')
    host.send('dashboard-usage')
    return host.snapshot.groups.reduce((sum: number, row: any) => sum + row.input + row.output + row.read, 0).toLocaleString('en-US')
  })
  await expect(page.locator('#dashHeroTokens')).toHaveText(result, { timeout: 15000 })
  await expect(page.locator('#dashQuotas')).toContainText('OpenAI API')
  await expect(page.locator('#dashQuotas')).toContainText('$75.39')
  await expect(page.locator('#dashQuotas')).toContainText('Pro 100')
  await expect(page.locator('#dashWorkSummary')).toHaveText(/3,?108/)
  await expect(page.locator('#dashHeroCache')).toHaveText('99.9%')
  await expect(page.locator('#dashTopology .dash-topo-col-head').nth(1)).toContainText('32')
  await expect(page.locator('#dashTopology .dash-topo-col-head').last()).toContainText('3,108')
  await expect(page.locator('.topo-node--device')).toContainText('Project 0')
  await capture(page, info, 'many-sessions')
  await page.locator('#trendsTab').click()
  await expect(page.locator('#dashChart svg')).toBeVisible()
  await page.locator('#activityTab').click()
  await expect(page.locator('#dashHeroTokens')).toHaveText(result)
})

test('monitor reveals a hidden initial WebView once, without a second scan', async ({ page }) => {
  await open(page)
  await page.addInitScript(() => {
    window.addEventListener('DOMContentLoaded', () => {
      const host = window as any
      host.sample.visible = false
    })
  })
  await page.reload()
  await expect(page.locator('html')).toHaveClass(/meter-ready/)
  await expect(page.locator('html')).toHaveAttribute('data-suspended','')
  await page.evaluate(() => {
    const host = window as any
    host.sample.visible = true
    host.send('dashboard-state')
  })
  await expect(page.locator('html')).not.toHaveAttribute('data-suspended','')
  const calls = await page.evaluate(() => (window as any).calls.map((c: any) => c.command))
  expect(calls.filter((name: string) => name === 'dashboard_ready')).toHaveLength(1)
  expect(calls.filter((name: string) => name === 'dashboard_snapshot')).toHaveLength(1)
})


test('monitor inherits frosted glass and lets solid and other materials override it',async({page},info)=>{
  await open(page)
  const root = page.locator(':root[data-frosted]')
  const shell = page.locator('.dash-shell')
  const backdrop = page.locator('#dashBackdrop')
  const alpha = () => page.evaluate(()=>parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--surface-alpha')))
  const native = () => page.evaluate(()=>(window as any).calls.filter((c:any)=>c.command==='dashboard_background').at(-1)?.args)
  await expect(root).toHaveCount(0)
  await page.evaluate(()=>{
    const host = window as any
    Object.assign(host.sample,{windows_backdrop:'frosted',glass:true,light_opacity:85,dark_opacity:100,glass_strength:55,glass_depth:50})
    // 主窗选择磨砂时，原生合成成功仍只返回通用的 glass。
    host.material = 'glass'
    host.send('dashboard-state')
  })
  await expect(root).toHaveAttribute('data-backdrop','glass')
  await expect.poll(native).toMatchObject({glass:true,backdrop:{style:'frosted',dark:false}})
  await expect.poll(alpha).toBeCloseTo((163+51/2)/255,4)
  await expect(shell).toHaveCSS('background-color',/^rgba\(252, 253, 255, 0\.7[34]/)
  await expect(shell).toHaveCSS('background-image',/153deg.*32%.*70%.*55%/)
  await expect(shell).toHaveCSS('box-shadow',/22px/)
  await expect.poll(()=>shell.evaluate(el=>getComputedStyle(el,'::after').opacity)).toBe('0.025')
  await expect(page.locator('#dashHero .dash-hero-main')).toHaveCSS('background-image',/145deg.*58%/)
  await expect(page.locator('#dashHero .dash-hero-main')).toHaveCSS('box-shadow',/2px 7px/)
  await capture(page,info,'frosted-inherit')
  await page.locator('#dashSettingsTrigger').click()
  await expect(backdrop).toHaveValue('inherit')
  await page.locator('#meterTheme').selectOption('dark',{force:true})
  await expect.poll(alpha).toBeCloseTo(204/255,4)
  await expect(shell).toHaveCSS('background-color','rgba(5, 5, 11, 0.8)')
  await expect.poll(native).toMatchObject({glass:true,backdrop:{style:'frosted',dark:true}})

  await page.evaluate(()=>{(window as any).material=undefined})
  await backdrop.selectOption('solid',{force:true})
  await expect(root).toHaveCount(0)
  await expect(page.locator('body')).toHaveCSS('background-color','rgb(18, 18, 18)')
  await expect(shell).toHaveCSS('background-image','none')
  await expect.poll(native).toMatchObject({glass:false})
  await backdrop.selectOption('mica',{force:true})
  await expect(page.locator('html')).toHaveAttribute('data-backdrop','mica')
  await expect(root).toHaveCount(0)
  await expect(page.locator('body')).toHaveCSS('background-color','rgba(18, 18, 18, 0.55)')
  await expect.poll(()=>page.evaluate(()=>getComputedStyle(document.documentElement).getPropertyValue('--line-alpha').trim())).toBe('0.145')
  expect(await page.evaluate(()=>(window as any).sample.windows_backdrop)).toBe('frosted')
  await page.evaluate(()=>{
    const host = window as any
    Object.assign(host.sample,{glass:false,transparent:true})
    host.material='transparent'
    host.send('dashboard-state')
  })
  await backdrop.selectOption('inherit',{force:true})
  await expect(page.locator('html')).toHaveAttribute('data-backdrop','transparent')
  await expect(root).toHaveCount(0)
  await expect.poll(native).toMatchObject({glass:false,backdrop:{transparent:true}})
})

test('monitor saves an independent frosted backdrop and uses basic transparency when native blur fails',async({page},info)=>{
  await page.addInitScript(()=>{(window as any).material='glass'})
  await open(page)
  const root = page.locator(':root[data-frosted]')
  const backdrop = page.locator('#dashBackdrop')
  const alpha = () => page.evaluate(()=>parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--surface-alpha')))
  await page.locator('#dashSettingsTrigger').click()
  await page.getByRole('combobox',{name:'背景',exact:true}).click()
  await page.getByRole('option',{name:'磨砂玻璃',exact:true}).click()
  await expect(backdrop).toHaveValue('frosted')
  await expect(root).toHaveAttribute('data-backdrop','glass')
  await expect.poll(alpha).toBeCloseTo(163/255,4)
  await page.keyboard.press('Escape')
  await page.locator('#closeBtn').click()
  await page.reload()
  await expect(page.locator('#dashHeroTokens')).toHaveText('108,649,564')
  await expect(root).toHaveAttribute('data-backdrop','glass')
  await expect(backdrop).toHaveValue('frosted')
  await expect.poll(()=>page.evaluate(()=>(window as any).calls.filter((c:any)=>c.command==='dashboard_background').at(-1)?.args))
    .toMatchObject({glass:true,backdrop:{style:'frosted'}})
  await page.evaluate(()=>{
    const host = window as any
    Object.assign(host.sample,{glass:false,transparent:true,windows_backdrop:'accent',dark_transparency:19})
    host.material='basic'
    host.send('dashboard-state')
  })
  await page.locator('#dashSettingsTrigger').click()
  await page.locator('#meterTheme').selectOption('dark',{force:true})
  await expect(root).toHaveAttribute('data-backdrop','basic')
  await expect.poll(alpha).toBeCloseTo(.81)
  await expect(page.locator('.dash-shell')).toHaveCSS('background-color',/^rgba\(34, 37, 45, 0\.8/)
  await expect(page.locator('.dash-shell')).toHaveCSS('background-image','none')
  await page.locator('#meterTheme').selectOption('light',{force:true})
  await expect.poll(alpha).toBeCloseTo(.88)
  await expect(page.locator('.dash-shell')).toHaveCSS('background-color','rgba(241, 243, 246, 0.88)')
  await capture(page,info,'frosted-fallback')
  await page.evaluate(()=>{(window as any).failSave=true})
  await backdrop.selectOption('solid',{force:true})
  await expect(page.locator('#dashSettingsError')).toBeVisible()
  await expect(backdrop).toHaveValue('frosted')
  await expect(root).toHaveCount(1)
  expect(await page.evaluate(()=>(window as any).sample)).toMatchObject({
    windows_backdrop:'accent',glass:false,glass_strength:35,glass_depth:0,options:{backdrop:'frosted'},
  })
})

test('monitor follows the glass controls and uses readable transparency when native blur is unavailable', async ({page}) => {
  await open(page)
  await expect(page.locator('body')).toHaveCSS('background-color', 'rgba(255, 255, 255, 0.35)')
  await page.evaluate(() => {
    const host = window as any
    host.sample.glass_strength = 55
    host.sample.glass_depth = 50
    host.send('dashboard-state')
  })
  await expect(page.locator('body')).toHaveCSS('background-color', 'rgba(255, 255, 255, 0.55)')
  await expect.poll(() => page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--line-alpha').trim())).toBe('0.145')
  await page.evaluate(() => {
    const host = window as any
    host.sample.windows_backdrop = 'accent'
    host.material = 'basic'
    host.send('dashboard-state')
  })
  await expect(page.locator('body')).toHaveCSS('background-color', 'rgba(255, 255, 255, 0.88)')
  await page.evaluate(() => {
    const host = window as any
    host.sample.glass = false
    host.material = 'solid'
    host.send('dashboard-state')
  })
  await expect(page.locator('body')).toHaveCSS('background-color', 'rgb(255, 255, 255)')
  await expect(page.locator('#dashHeroTokens')).toHaveText('108,649,564')
})

test('设备图标沿用已存覆盖，工具、模型和速率各按实际身份选取图标', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('tokenmeter.widget',
    JSON.stringify({deviceIconOverrides:{local:{local:'cloud'}}})))
  await open(page)
  await expect(page.locator('.topo-node--device .device-kind-cloud')).toBeVisible()
  await page.evaluate(() => {
    const host = window as any
    const seed = host.snapshot.groups[0]
    host.snapshot.groups = [
      {...seed,provider:'gemini',model:'gemini-pro'},
      {...seed,provider:'dsh',model:'deepseek-v4'},
      {...seed,provider:'opencode',model:'unknown-1234'},
    ]
    host.send('dashboard-usage')
    const point = { at:Date.now(), recent:true, timedTokens:1000, timedOutputTokens:100, timedDurationMs:10000 }
    host.send('dashboard-rate', [
      {...point,provider:'codex',model:'gemini-pro'},
      {...point,provider:'opencode',model:'gemini-pro'},
      {...point,provider:'opencode',model:'qwen3',timedOutputTokens:300},
      {...point,provider:'dsh',model:'deepseek-v4'},
    ])
  })
  const rows = page.locator('#dashVelocityModels .dash-velocity-model')
  const titles = rows.locator('.dash-velocity-model-name')
  await expect(titles).toHaveText(['gemini-pro','deepseek-v4','qwen3'])
  await expect(rows.first().locator('.row-icon-gemini')).toBeVisible()
  await page.locator('#dashVelocityFigure').click()
  await expect(titles).toHaveText(['qwen3','gemini-pro','deepseek-v4'])
  await expect(rows.nth(1)).toContainText('20 tok/s')
  const tools = page.locator('#dashBreakdown [data-bd-kind=client]')
  const models = page.locator('#dashBreakdown [data-bd-kind=model]')
  await expect(tools.locator('.row-icon-gemini')).toHaveCSS('background-image', /url\(/)
  await expect(models.locator('.row-icon-gemini')).toHaveCSS('mask-image', /url\(/)
  await expect(tools.locator('.row-icon-dsh')).toHaveCSS('mask-image', /url\(/)
  await expect(models.locator('.row-icon-deepseek')).toHaveCSS('mask-image', /url\(/)
  await expect(models.filter({hasText:'unknown-1234'}).locator('.dash-bd-swatch')).toBeVisible()
})

test('仪表盘跟随主窗时同步显示选中项，取消跟随后按原有排列回显并追加手动时段',async({page})=>{
  await open(page)
  await page.evaluate(()=>{
    const options=(window as any).sample.options
    sessionStorage.setItem('monitor-options',JSON.stringify({...options,periods:['last7','yesterday']}))
  })
  await page.reload()
  const tabs=page.locator('#periodSelect button')
  const selected=page.locator('#dashPeriodChoices button[aria-pressed=true]')
  await expect(tabs).toHaveText(['昨日','7天'])
  await page.locator('#dashSettingsTrigger').click()
  const follow=page.locator('#dashFollowPeriods')
  await follow.check()
  await expect(tabs).toHaveText(['今日','本月','总计'])
  await expect(selected).toHaveText(['今日','本月','总计'])
  await expect(page.locator('#dashPeriodChoices button:enabled')).toHaveCount(0)
  await follow.uncheck()
  await expect(selected).toHaveText(['昨日','7天'])
  await page.locator('#dashPeriodChoices button').filter({hasText:'本周'}).click()
  await expect(tabs).toHaveText(['昨日','本周','7天'])
  const writes=await page.evaluate(()=>(window as any).calls.filter((x:any)=>x.command==='save_dashboard_settings')
    .map((x:any)=>[x.args.options.follow_periods,x.args.options.periods]))
  expect(writes).toEqual([[true,['last7','yesterday']],[false,['last7','yesterday']],[false,['yesterday','last7','week']]])
})

test('纯历史项目保留总量，设备连线只跟随实际会话，不受末列显示上限影响',async({page})=>{
  await page.emulateMedia({reducedMotion:'reduce'})
  await open(page)
  await page.evaluate(()=>{
    const h=window as any
    const base=h.snapshot.groups[0]
    h.snapshot.groups=Array.from({length:42},(_,i)=>({
      ...base,project:i<40?'Visible':i===40?'Beyond':'History',
      session:i===41?'':String(i+1).padStart(64,'0'),input:100-i,read:0,output:0,priced_usd:1,
    }))
    h.snapshot.live={}
    h.snapshot.titles={}
    h.send('dashboard-usage')
  })
  const first=page.locator('#dashTopology [data-edge-id^="d2h:"]')
  await expect(page.locator('#dashHeroTokens')).toHaveText('3,339')
  await expect(page.locator('[data-topo-kind=hub]')).toHaveCount(3)
  await expect(page.locator('[data-topo-kind=endpoint]')).toHaveCount(40)
  await expect(first).toHaveCount(2)
  await expect(first.last()).toHaveAttribute('data-edge-id','d2h:local->ws:beyond')
  await page.evaluate(()=>{
    const h=window as any
    h.snapshot.groups=h.snapshot.groups.slice(-1)
    h.send('dashboard-usage')
  })
  await expect(page.locator('#dashHeroTokens')).toHaveText('59')
  await expect(page.locator('[data-topo-kind=hub]')).toContainText('History')
  await expect(first).toHaveCount(0)
})

test('大窗额度排序保留键盘焦点，拖动越过相邻行中心才保存，取消不会退出设置',async({page})=>{
  await page.emulateMedia({reducedMotion:'reduce'})
  await open(page)
  const trigger=page.locator('#dashSettingsTrigger')
  const order=page.locator('#dashQuotaOrderOpen')
  const back=page.locator('#dashQuotaOrderBack')
  const handles=page.locator('#dashQuotaOrderList .preference-order-handle')
  const names=page.locator('#dashQuotaOrderList .tool-preference-name')
  const saves=()=>page.evaluate(()=>(window as any).calls.filter((c:any)=>c.command==='save_dashboard_settings')
    .map((c:any)=>c.args.options.quota_order))
  await trigger.click()
  await expect(page.locator('#dashFollowPeriods')).toBeFocused()
  await order.click()
  await expect(back).toBeFocused()
  await expect(page.locator('#dashSettings')).toHaveAttribute('aria-labelledby','dashQuotaOrderTitle')
  await expect(back).toHaveCSS('border-radius','6px')
  await page.keyboard.press('Tab')
  await expect(handles.first()).toBeFocused()
  await expect(handles.first()).toHaveAttribute('aria-keyshortcuts','ArrowUp ArrowDown Home End')
  await expect(handles.first()).toHaveAccessibleName(/Codex.*上下键/)
  await expect(handles.first()).toHaveCSS('outline-offset','1px')
  await page.keyboard.press('End')
  await expect(names).toHaveText(['Antigravity','Codex'])
  await expect(handles.last()).toBeFocused()
  await page.keyboard.press('Home')
  await expect(names).toHaveText(['Codex','Antigravity'])
  await expect(handles.first()).toBeFocused()
  const writes=['antigravity,codex','codex,antigravity']
  expect(await saves()).toEqual(writes)

  const from=(await handles.first().boundingBox())!
  const next=(await handles.last().boundingBox())!
  async function drag(extra:number,reverse=false) {
    const [a,b]=reverse?[next,from]:[from,next]
    const x=a.x+a.width/2
    await page.mouse.move(x,a.y+a.height/2)
    await page.mouse.down()
    await page.mouse.move(x,b.y+b.height/2+(reverse?-extra:extra),{steps:6})
  }
  await drag(-1)
  await page.mouse.up()
  for(const reverse of [false,true]){
    await drag(5,reverse)
    await page.keyboard.press('Escape')
    await page.mouse.up()
    await expect(handles.nth(reverse?1:0)).toBeFocused()
    await expect(names).toHaveText(['Codex','Antigravity'])
    expect(await saves()).toEqual(writes)
  }
  await drag(5)
  await page.mouse.up()
  await expect(names).toHaveText(['Antigravity','Codex'])
  expect(await saves()).toEqual([...writes,'antigravity,codex'])
  await back.click()
  await expect(order).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(trigger).toBeFocused()
})

test('大窗同时保留最紧张的 24 个账户，手动排序后沿用各平台的连接顺序',async({page})=>{
  await page.emulateMedia({reducedMotion:'reduce'})
  await open(page)
  await page.evaluate(()=>{
    const h=window as any
    const base=h.sample.accounts[0]
    h.sample.accounts=Array.from({length:28},(_,i)=>({
      ...base,key:String(i).padStart(64,'0'),alias:'#'+(i+1),
      data:{...base.data,plan:'team',windows:[{...base.data.windows[0],title:'7d',remaining:87-i}]},
    }))
    h.send('dashboard-state')
  })
  const rows=page.locator('#dashQuotas .home-limit-account')
  await expect(rows).toHaveCount(24)
  await expect(rows.first().locator('.home-list-name')).toHaveText('Codex · #28')
  await expect(rows.last().locator('.home-list-name')).toHaveText('Codex · #5')
  await expect(rows.first().locator('.home-limit-plan')).toHaveText('Team')
  await expect(rows.first().locator('.home-limit-window-label')).toHaveText('Weekly')
  await page.evaluate(()=>{
    const h=window as any
    const [first,next]=h.sample.accounts
    first.data.windows[0].remaining=45
    next.data.windows[0].remaining=0
    first.data.windows.push({...first.data.windows[0],title:'5h',minutes:300,remaining:20})
    h.sample.accounts=[first,next,{...first,alias:'',key:'f'.repeat(64),provider:'claude'}]
    h.send('dashboard-state')
  })
  await expect(rows).toHaveCount(3)
  await expect(rows.locator('.home-list-name')).toHaveText(['Codex · #2','Claude','Codex · #1'])
  await expect(rows.last().locator('.home-limit-window-label')).toHaveText(['Session','Weekly'])
  await page.locator('#dashSettingsTrigger').click()
  await page.locator('#dashQuotaOrderOpen').click()
  await page.locator('#dashQuotaOrderList .preference-order-handle').first().press('End')
  await expect(rows.locator('.home-list-name')).toHaveText(['Codex · #1','Codex · #2','Claude'])
  expect(await page.evaluate(()=>(window as any).calls.filter((c:any)=>c.command==='dashboard_snapshot'))).toHaveLength(1)
})

test('上下文不足时区分两档提醒，自动审查组不显示单个成员的上下文',async({page})=>{
  await open(page)
  await page.evaluate(()=>{
    const h=window as any
    for(const [i,entry] of Object.values<any>(h.snapshot.live).entries()){
      entry.contextTokens=[920,700,750,801,982,330][i%6]
      entry.contextWindow=1000
    }
    h.send('dashboard-usage')
  })
  for(const prefix of ['#dashTopology','#dashWorkPanel']){
    const meters=page.locator(prefix+' .home-session-context')
    await expect(meters).toHaveText(['92%','75%'])
    await expect(meters.first()).toHaveCSS('color','rgb(244, 160, 115)')
    await expect(meters.last()).toHaveCSS('color','rgb(241, 217, 115)')
  }
})

test('小窗关闭工具图标时大窗仍为账户留出图标列，经典主题高亮当前时段',async({page})=>{
  await page.addInitScript(()=>document.addEventListener('readystatechange',()=>{
    if(document.readyState!=='interactive')return
    const h=window as any
    h.sample.theme='classic'
    h.sample.options.theme='inherit'
    h.sample.language='en'
    localStorage.setItem('tokenmeter.widget',JSON.stringify({showToolIcons:false}))
  },{once:true}))
  await open(page)
  const first=page.locator('#dashQuotas .home-limit-account').first()
  await expect(first.locator('.home-list-mark')).toBeVisible()
  const layout=await first.evaluate(card=>{
    const name=card.querySelector('.home-list-name')!
    const logo=card.querySelector('.home-list-mark')!
    return name.getBoundingClientRect().left-logo.getBoundingClientRect().right
  })
  expect(layout).toBe(8)
  await expect(page.locator('#dashVelocity .dash-section-label')).toHaveCSS('text-transform','uppercase')
  await expect(page.locator('.dash-topo-col-head').first()).toHaveCSS('text-transform','uppercase')
  const selected=page.locator('#periodSelect [aria-pressed=true]')
  const colors=await selected.evaluate(el=>{
    const accent=getComputedStyle(document.documentElement).getPropertyValue('--accent').trim()
    const swatch=document.createElement('span')
    swatch.style.color=accent
    document.body.append(swatch)
    const target=getComputedStyle(swatch).color
    swatch.remove()
    return [getComputedStyle(el).color,target]
  })
  expect(colors[0]).toBe(colors[1])
})

