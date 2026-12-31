import { expect, test, type Page } from '@playwright/test'

async function open(page: Page) {
  const errors: string[] = []
  page.on('pageerror', error => errors.push(error.message))
  await page.setViewportSize({ width: 1180, height: 760 })
  await page.addInitScript(() => {
    const host = window as any
    const now = Math.floor(Date.now() / 1000)
    const state = host.sample = {
      visible: true, reduce_motion: 'system',
      language: 'zh-cn', theme: 'light', light: '#3478f6', dark: '#b7ead4', threshold: 10,
      options: JSON.parse(sessionStorage.getItem('dashboard') || 'null') ?? {
        periods: ['today', 'yesterday', 'week', 'last7', 'last30', 'month', 'all'],
        follow_periods: false, show_velocity: true, show_quotas: true, hidden_cards: [], highlight_low: true,
        ribbon: 'tokens', window: 'normal', backdrop: 'inherit',
        flow_animation: true, flow_mode: 'sync', flow_tooltips: true,
      },
      glass: false, light_opacity: 70, dark_opacity: 88, light_transparency: 12, dark_transparency: 16,
      accounts: [
        ['codex', 'Plus', 82, 53], ['claude', 'Pro', 68, 38], ['cursor', 'Pro', 8],
        ['deepseek', 'API', null], ['workbuddy', '', null],
      ].map(([provider, plan, q, week]) => ({
        provider, key: provider, alias: '', error: '', loading: false, interval: 900,
        data: {
          at: now - 30, plan, metrics: {}, warning: '', unlimited: false,
          balance: provider === 'deepseek' ? 92.56 : provider === 'workbuddy' ? 6800 : null,
          currency: provider === 'workbuddy' ? 'credits' : 'CNY',
          windows: q == null ? [] : [
            { title: week == null ? 'Monthly' : '5h', remaining: q, reset: now + 3600 },
            ...(week == null ? [] : [{ title: '7d', remaining: week, reset: now + 300000 }]),
          ],
        },
      })),
    }
    const calls: string[] = host.calls = []
    let id = 0
    const callbacks = new Map()
    const events = new Map()
    host.unlisten = []
    host.send = (event: string, payload?: unknown) => callbacks.get(events.get(event))?.({ event, payload })
    host.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} }
    host.__TAURI_INTERNALS__ = {
      metadata: { currentWindow: { label: 'dashboard' }, currentWebview: { label: 'dashboard' } },
      transformCallback(fn: Function) { callbacks.set(++id, fn); return id },
      unregisterCallback(key: number) { callbacks.delete(key) },
      async invoke(command: string, args: any) {
        if (command === 'plugin:event|listen') {
          events.set(args.event, args.handler)
          return args.handler
        }
        if (command === 'plugin:event|unlisten') {
          host.unlisten.push(args.event)
          events.delete(args.event)
          return
        }
        if (command === 'read_background') return new ArrayBuffer(0)
        calls.push(command)
        if (command === 'dashboard_background') return args.inherit && args.glass ? 'glass' : 'solid'
        if (command === 'dashboard_open_settings') return
        if (command === 'save_dashboard_settings') {
          if (host.holdSave) await new Promise(done => { host.finishSave = done })
          if (host.failSave) {
            host.failSave = false
            throw new Error('unwritable')
          }
          state.options = structuredClone(args.options)
          sessionStorage.setItem('dashboard', JSON.stringify(state.options))
          return
        }
        if (command === 'dashboard_state') {
          const snapshot = structuredClone(state)
          if (host.hold) await new Promise(done => { host.release = done })
          return snapshot
        }
        if (command !== 'dashboard_report') throw new Error('Unexpected command ' + command)
        host.range = args
        if (host.fail) throw new Error('fixture failure')
        const today = new Date().toLocaleDateString('sv-SE')
        const yesterday = args.start === args.end && args.end !== today
        if (yesterday && host.delay) await new Promise(done => setTimeout(done, 500))
        const records = Object.entries<number>(host.activityFixture ?? {}).filter(([day]) => day >= args.start && day <= args.end)
          .sort(([a], [b]) => a.localeCompare(b))
        const n = host.empty ? 0 : host.activityFixture ? records.reduce((sum, [, amount]) => sum + amount, 0) / 500000
          : yesterday ? 1 : args.start === args.end ? 2 : 7
        const total = Math.round(n * 500000)
        const parts = { input: Math.round(n*80000), read: Math.round(n*378000), write: Math.round(n*4800), output: Math.round(n*37100), unknown: 0 }
        parts.unknown = total - parts.input - parts.read - parts.write - parts.output
        const tools: [string, number][] = [['codex', 61], ['claude', 24], ['gemini', 9], ['antigravity', 4], ['zcode', 2]]
        if (!host.activityFixture && n) records.push([args.end, total])
        const daily = Object.fromEntries(records.map(([key, amount]) => [key, {
          total: amount, calls: host.activityFixture ? Math.max(1, amount / 1000) : n * 83,
          sources: amount ? Object.fromEntries(tools.map(([tool, pct]) => [tool, amount * pct / 100])) : { codex: 0 },
        }]))
        const groups = (rows: [string, number][]) => Object.fromEntries(rows.map(([key, pct]) =>
          [key, { total: total * pct / 100 }]))
        const breakdown: [string, string, string, string, number][] = [
          ['codex', 'meter', 'TokenMeter', '42ee3a8c38e5', 31],
          ['claude', 'meter', 'TokenMeter', 'c2190eb0693b', 13],
          ['codex', 'appA', 'web-client · 1a320dc4', '109afd68eea3', 21],
          ['claude', 'appB', 'web-client · 247ea2fe', 'bb4a5419153b', 7],
          ['codex', 'api', 'api-service', 'ba7310f007cc', 9],
          ['gemini', 'api', 'api-service', '', 7],
          ['claude', 'docs', 'docs', '75cc348a52bb', 4],
          ['antigravity', 'docs', 'docs', '', 4],
          ['zcode', '', '', '', 2],
          ['gemini', '', '', '', 2],
        ]
        const relations = breakdown.map(([provider, project_key, project, session_key, pct]) =>
          ({ provider, project_key, project, session_key, total: total * pct / 100 }))
        const sessions: Record<string, Record<string, { total: number }>> = {}
        for (const r of relations) {
          const bucket = sessions[r.provider] ??= {}
          const item = bucket[r.session_key] ??= { total: 0 }
          item.total += r.total
        }
        return {
          last_scan: now, issues: 0, collectors: { codex: 'tokscale', claude: 'tokscale' },
          daily, first_day: host.activityFixture ? records[0]?.[0] ?? null : n ? args.start || '2026-02-01' : null,
          last_day: records.at(-1)?.[0] ?? null,
          totals: { total, input: parts.input+parts.read+parts.write, output: parts.output,
            calls: Object.values(daily).reduce((sum, day) => sum + day.calls, 0), usd: null },
          parts, eligible_input: parts.input+parts.read+parts.write, eligible_read: parts.read,
          tools: groups(tools),
          models: groups([['gpt-5.4', 61], ['claude-sonnet-4-5', 24], ['gemini-2.5-pro', 15]]),
          projects: groups([['TokenMeter', 44], ['web-client · 1a320dc4', 21], ['web-client · 247ea2fe', 7], ['api-service', 16], ['docs', 8], ['', 4]]),
          sessions, relations: n ? host.relations ?? relations : [],
        }
      },
    }
  })
  await page.goto('/#local-analysis')
  await expect(page.locator('.total')).toHaveText('1,000,000')
  return errors
}

async function openTrend(page: Page) {
  await page.clock.setFixedTime(new Date('2024-03-03T12:00:00'))
  const errors = await open(page)
  await page.evaluate(() => {
    const host = window as any
    const items = [
      ['2024-02-26', 'codex', 'gpt-5.4', 8],
      ['2024-02-26', 'claude', 'claude-sonnet-4-5', 5],
      ['2024-02-28', 'codex', 'gpt-5.4', 1],
      ['2024-02-28', 'claude', 'claude-sonnet-4-5', 11],
      ['2024-02-29', 'codex', 'gpt-5.4', 52],
      ['2024-02-29', 'claude', 'claude-sonnet-4-5', 16],
      ['2024-03-01', 'claude', 'claude-sonnet-4-5', 22],
      ['2024-03-02', 'codex', 'gpt-5.4', 27],
      ['2024-03-02', 'claude', 'claude-sonnet-4-5', 10],
      ['2024-03-03', 'codex', 'gpt-5.4', 12],
      ['2024-03-03', 'claude', 'claude-sonnet-4-5', 9],
    ] as [string, string, string, number][]
    host.activityFixture = {}
    for (const [date, , , n] of items) host.activityFixture[date] = (host.activityFixture[date] ?? 0) + n * 100
    const invoke = host.__TAURI_INTERNALS__.invoke
    host.__TAURI_INTERNALS__.invoke = async (command: string, args: any) => {
      if (command === 'dashboard_export_trend') {
        host.exportFilter = args.filter
        return false
      }
      if (command !== 'dashboard_trend') return invoke(command, args)
      const f = args.filter
      if (host.delayTrend && f.provider === 'claude') await new Promise(resolve => { host.finishTrend = resolve })
      const grouped: any = {}, sources: any = {}, requests: any[] = []
      for (const [date, provider, model, count] of items) {
        if (date < f.start || date > f.end || (f.provider && f.provider !== provider)
          || (f.model && f.model !== model) || (f.project && !'TokenMeter'.includes(f.project))) continue
        ;(grouped[date] ??= {})[model] = { total: count * 100 }
        ;(sources[date] ??= {})[provider] = count * 100
        for (let i = 0; i < count; i++) requests.push({
          at: new Date(date + 'T14:30:00').getTime() - i * 10000, provider, model, total: 100, output: 20, duration: 900 + i * 77,
        })
      }
      return { grouped, sources, partial: false, detail_calls: requests.length,
        records: args.page == null ? [] : requests.slice(args.page * 50, (args.page + 1) * 50) }
    }
  })
  await page.getByRole('button', { name: '近 7 天', exact: true }).click()
  await page.getByRole('button', { name: '趋势', exact: true }).click()
  await expect(page.locator('.trends .bars button')).toHaveCount(7)
  return errors
}

test('M12 leap day contributions, request pagination and full range export', async ({ page }, info) => {
  const errors = await openTrend(page)
  const trends = page.locator('.trends')
  const dialog = trends.getByRole('dialog')
  const row = (day: string) => trends.locator('.daily [data-day="' + day + '"]')
  await expect(row('2024-02-29')).toContainText('+466.7%')
  await expect(row('2024-02-28')).toContainText('—')
  await expect(trends.locator('.headline strong')).toHaveText('17,300')
  const bar = trends.locator('.bars [data-day="2024-02-26"]')
  expect(await bar.evaluate(el => Math.abs(el.getBoundingClientRect().bottom -
    el.querySelector('i')!.getBoundingClientRect().bottom))).toBeLessThan(1)
  await page.mouse.move(2, 2)
  await page.screenshot({ path: info.outputPath('tools.png') })
  await trends.getByText('按模型').click()
  await expect(row('2024-02-29')).toContainText('gpt-5.4')
  await trends.locator('.bars [data-day="2024-02-29"]').click()
  await expect(dialog.locator('.pages')).toContainText('68')
  await dialog.getByText('gpt-5.4 · 5,200').click()
  await expect(dialog.locator('.pages')).toContainText('52')
  await expect(dialog.locator('tbody tr')).toHaveCount(50)
  await expect(dialog.locator('tbody')).not.toContainText('claude-sonnet')
  await page.mouse.move(2, 2)
  await page.screenshot({ path: info.outputPath('day.png') })
  await dialog.getByLabel('下一页').click()
  await expect(dialog.locator('tbody tr')).toHaveCount(2)
  await dialog.getByText('导出整个筛选范围').click()
  await expect(dialog.getByRole('status')).toContainText('已导出')
  expect(await page.evaluate(() => (window as any).exportFilter)).toEqual({
    start: '2024-02-26', end: '2024-03-03', model: '', provider: '', project: '',
  })
  await page.keyboard.press('Escape')
  await row('2024-02-27').click()
  await expect(dialog).toContainText('暂无记录')
  await dialog.getByText('返回').click()
  await expect(trends.getByText('按模型')).toHaveAttribute('aria-pressed', 'true')
  await trends.getByLabel('模型', { exact: true }).selectOption('gpt-5.4')
  await expect(trends.locator('.headline strong')).toHaveText('10,000')
  await expect(row('2024-03-01').locator('b')).toHaveText('0')
  await row('2024-03-01').click()
  await expect(dialog).toContainText('暂无 Token 消耗')
  await page.keyboard.press('Escape')
  await trends.getByText('导出 Excel', {exact: true}).click()
  expect(await page.evaluate(() => (window as any).exportFilter.model)).toBe('gpt-5.4')
  await trends.getByText('清除筛选').click()
  await expect(trends.locator('.headline strong')).toHaveText('17,300')
  await page.getByRole('button', {name:'总览',exact:true}).click()
  await expect(page.locator('.total')).toHaveText('17,300')
  expect(errors).toEqual([])
})

test('M12 late filter response cannot replace current project, narrow layout and period changes', async ({ page }, info) => {
  const errors = await openTrend(page)
  await page.evaluate(() => {
    const h = window as any
    h.sample.theme = 'dark'
    h.send('dashboard-state')
    h.delayTrend = true
  })
  const trends = page.locator('.trends')
  await trends.getByLabel('来源').selectOption('claude')
  await page.waitForFunction(() => !!(window as any).finishTrend)
  await trends.getByLabel('来源').selectOption('codex')
  await page.evaluate(() => (window as any).finishTrend())
  await expect(trends.locator('.headline strong')).toHaveText('10,000')
  await trends.getByLabel('筛选项目').fill('missing')
  await expect(trends.locator('.headline strong')).toHaveText('0')
  await trends.getByLabel('筛选项目').fill('TokenMeter')
  await expect(trends.locator('.headline strong')).toHaveText('10,000')
  await page.setViewportSize({width: 680, height: 680})
  await page.getByRole('button', { name: '近 30 天', exact: true }).click()
  await expect(trends.locator('.bars button')).toHaveCount(30)
  await expect(trends.getByLabel('筛选项目')).toHaveValue('TokenMeter')
  await page.getByRole('button', {name:'总览', exact:true}).click()
  await page.getByRole('button', {name:'趋势', exact:true}).click()
  await expect(trends.getByLabel('来源')).toHaveValue('codex')
  await expect(trends.locator('.headline strong')).toHaveText('10,000')
  expect(await page.locator('.dash').evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
  await page.screenshot({path: info.outputPath('compact-trend.png')})
  expect(errors).toEqual([])
})

async function openCosts(page: Page) {
  await page.clock.setFixedTime(new Date('2026-12-10T12:00:00'))
  const errors = await open(page)
  await page.evaluate(() => {
    const h = window as any
    const invoke = h.__TAURI_INTERNALS__.invoke
    const prices: any = {}
    h.__TAURI_INTERNALS__.invoke = async (command: string, args: any) => {
      if (command === 'dashboard_report') return { ...await invoke(command, args), prices: structuredClone(prices) }
      if (command === 'save_model_price') {
        if (args.rate) prices[args.model] = args.rate
        else delete prices[args.model]
        h.lastRule = args
        return
      }
      if (command === 'dashboard_export_costs') { h.csv = structuredClone(args.rows); return true }
      if (command === 'dashboard_trend' && args.page != null && args.filter.model === 'gpt-5.4') {
        const records = Array.from({ length: 50 }, (_, i) => ({
          at: new Date(args.filter.start+'T13:28:00').getTime() - 22000*i,
          provider:'codex', model:'gpt-5.4', total:1200, output:200, uncached:200, read:800, write:0,
          rate:{input:2.5,read:.25,write:null,output:15},priced_usd:.0037,unpriced_tokens:0,free_tokens:0,
        }))
        return {records,detail_calls:310,partial:false}
      }
      if (command !== 'dashboard_costs') return invoke(command, args)
      const rows:any[] = []
      const rate = prices['gpt-5.4']
      for (const [i, size] of [120, 250, 180, 110, 310, 190, 140].entries()) {
        const day = '2026-12-' + String(i+4).padStart(2,'0')
        if (day < args.start || day > args.end) continue
        const append = (provider: string, model: string, amount:number|null, unit:string, tokens:number, missing = 0, free = 0) =>
          rows.push({ day, provider, model, amount, unit, tokens, missing, free, incomplete: missing > 0 || amount == null,
            origin: args.bills ? 'bill' : missing ? 'missing' : rate && provider === 'codex' ? 'custom' : 'standard' })
        if (args.bills) {
          append('deepseek', 'deepseek-chat', i === 2 ? 0 : size / 100, 'CNY', size * 100)
          append('mimo', 'mimo-v2', i === 3 ? null : (i + 5) / 10, 'CNY', 10000)
          append('mimo', 'sample-usd', .5, 'USD', 100)
        } else {
          const zero = rate?.input === 0 && rate?.read === 0 && rate?.output === 0
          append('codex', 'gpt-5.4', zero ? 0 : size * .0037, 'USD', size * 1200, 0, zero ? size * 1200 : 0)
          append('gemini', 'gemini-2.5-pro', (i + 2) / 10, 'USD', 20000)
          append('claude', 'claude-sonnet-4-5', null, 'USD', 500, 500)
        }
      }
      return { rows, issues: 0 }
    }
  })
  await page.getByRole('button', {name:'近 7 天',exact:true}).click()
  await page.getByRole('button', {name:'趋势',exact:true}).click()
  await page.getByRole('button', {name:'本机估价',exact:true}).click()
  await expect(page.locator('.coverage')).toContainText('3,500')
  return errors
}

test('M14 日估价、缺价和筛选导出同值，价格编辑保留原模型键', async ({ page },info) => {
  const errors=await openCosts(page)
  const ui=page.locator('.trends')
  await expect(ui.locator('.headline strong')).toHaveText('8.31')
  await expect(ui.locator('.daily .line').nth(1)).toContainText('缺价')
  await page.mouse.move(2,2)
  await page.screenshot({path: info.outputPath('estimates.png')})
  await ui.getByLabel('模型',{exact:true}).selectOption('gpt-5.4')
  await expect(ui.locator('.headline strong')).toHaveText('4.81')
  await ui.getByText('导出脱敏 CSV',{exact:true}).click()
  const amounts = await page.evaluate(() => (window as any).csv.map((r:any) => r.amount))
  expect(amounts.length).toBe(7)
  expect(amounts.reduce((a:number,b:number)=>a+b,0)).toBeCloseTo(4.81)
  await ui.locator('.daily [data-day="2026-12-08"]').click()
  const dialog=page.getByRole('dialog')
  await expect(dialog.locator('.fee-list')).toContainText('1.147 USD')
  await dialog.getByTitle('单笔估算明细').first().click()
  await expect(dialog.locator('.calculation')).toContainText('读缓存 800 × 0.25')
  await page.mouse.move(2,2)
  await page.screenshot({path: info.outputPath('request-cost.png')})
  await dialog.getByText('导出当日 CSV').click()
  expect(await page.evaluate(() => (window as any).csv)).toMatchObject([{model:'gpt-5.4',day:'2026-12-08',amount:1.147}])
  await page.keyboard.press('Escape')
  await ui.getByRole('button',{name:'模型定价',exact:true}).click()
  await dialog.getByLabel('未缓存输入').fill('-1')
  await dialog.getByText('保存并重算').click()
  await expect(dialog.getByRole('alert')).toBeVisible()
  await dialog.getByLabel('显示别名').fill('主力模型')
  for (const label of ['未缓存输入','读缓存','输出']) await dialog.getByLabel(label).fill('0')
  await dialog.getByText('保存并重算').click()
  await expect(ui.locator('.coverage')).toContainText('零价 1,560,000')
  await expect(ui.locator('.headline strong')).toHaveText('0.00')
  await expect(ui.getByLabel('模型',{exact:true})).toHaveValue('gpt-5.4')
  await expect(ui.locator('option:checked').filter({hasText:'主力模型'})).toHaveCount(1)
  await ui.getByRole('button',{name:'模型定价',exact:true}).click()
  await dialog.getByLabel('未缓存输入').fill('2.50')
  await dialog.getByLabel('读缓存').fill('0.25')
  await dialog.getByLabel('输出').fill('15')
  await page.screenshot({path:info.outputPath('pricing.png')})
  await dialog.getByText('移除覆盖').click()
  await expect(ui.locator('.headline strong')).toHaveText('4.81')
  await ui.getByLabel('模型',{exact:true}).selectOption('claude-sonnet-4-5')
  await expect(ui.locator('.headline strong')).toHaveText('—')
  expect(errors).toEqual([])
})

test('M14 平台缓存金额按币种独立，零与缺失不同，不套用本机价格',async ({page},info)=>{
  const errors=await openCosts(page)
  const ui=page.locator('.trends')
  await ui.getByText('平台账单',{exact:true}).click()
  await expect(ui.getByLabel('币种')).toHaveValue('CNY')
  await expect(ui.locator('.headline strong')).toHaveText('16.00')
  await expect(ui.getByText('模型定价',{exact:true})).toHaveCount(0)
  await page.mouse.move(2,2)
  await page.screenshot({path:info.outputPath('bills.png')})
  await ui.getByLabel('模型',{exact:true}).selectOption('deepseek-chat')
  await expect(ui.locator('.daily [data-day="2026-12-06"] b')).toHaveText('0.00')
  await ui.getByLabel('模型',{exact:true}).selectOption('mimo-v2')
  await expect(ui.locator('.daily [data-day="2026-12-07"] b')).toContainText('—')
  await ui.getByLabel('币种').selectOption('USD')
  await expect(ui.locator('.headline strong')).toHaveText('3.50')
  await ui.getByText('导出脱敏 CSV',{exact:true}).click()
  expect(await page.evaluate(() => (window as any).csv.every((r:any)=>r.unit==='USD' && r.origin==='bill'))).toBe(true)
  await ui.locator('.daily button').first().click()
  await expect(page.getByRole('dialog')).toContainText('平台日账单不拆分到本机请求')
  await page.keyboard.press('Escape')
  await ui.getByText('Token',{exact:true}).first().click()
  await expect(ui.getByText('导出 Excel',{exact:true})).toBeVisible()
  expect(errors).toEqual([])
})

async function openCalendar(page: Page) {
  await page.clock.setFixedTime(new Date('2024-03-03T12:00:00'))
  const errors = await open(page)
  await page.evaluate(() => {
    const h = window as any
    const history = h.activityFixture = {
      '2023-01-01': 10000, '2023-12-31': 10000, '2024-01-01': 25000,
      '2024-02-26': 5000, '2024-02-28': 0, '2024-02-29': 40000,
      '2024-03-01': 40000, '2024-03-02': 25000, '2024-03-03': 10000,
    } as Record<string, number>
    for (let i = 0; i < 350; i++) {
      const date = new Date(2023, 2, 5 + i, 12)
      const value = (i * 19 + Math.floor(i / 5) * 7) % 41
      if (i % 9 && date.getDay() && value > 4) history[date.toLocaleDateString('sv-SE')] ??= value * 1000
    }
  })
  await page.locator('nav.periods').getByRole('button', { name: '全部', exact: true }).click()
  await page.locator('.flow-head').getByRole('button', { name: '热力图', exact: true }).click()
  await expect(page.locator('.heat')).toHaveCount(365)
  return errors
}

// 会话编号、项目与用量均为合成样例。真实 CLI 对账见 usage/collector_tests.rs。
async function openSessions(page: Page) {
  const errors = await open(page)
  await page.evaluate(() => {
    const h = window as any
    const invoke = h.__TAURI_INTERNALS__.invoke
    const sample = (total: number, calls: number, at: number) => ({
      total, calls, day: h.range.end, at: new Date(h.range.end + 'T19:18:00').getTime() - at * 60000,
    })
    h.relations = [
      { provider: 'codex', project_key: 'appA', project: 'web-client · 1a320dc4', session_key: '109afd68eea3', total: 5200,
        models: { 'gpt-5.4': sample(2600, 26, 10), 'gpt-5.2': sample(2600, 26, 10) } },
      { provider: 'codex', project_key: 'appB', project: 'web-client · 247ea2fe', session_key: 'bb4a5419153b', total: 100,
        models: { 'gpt-5.4': sample(100, 1, 0) } },
      ...Array.from({ length: 18 }, (_, i) => ({
        provider: i % 2 ? 'codex' : 'claude', project_key: 'meter', project: 'TokenMeter', session_key: '42ee3a8c38' + (50 + i),
        total: 1900 - i * 100, models: { [i % 2 ? 'gpt-5.2' : 'claude-sonnet-4-5']: sample(1900 - i * 100, 19 - i, 20 + i) },
      })),
    ]
    h.sessionQueries = []
    h.__TAURI_INTERNALS__.invoke = async (name: string, args: any) => {
      if (name !== 'dashboard_session') return invoke(name, args)
      const { filter, groups } = args
      h.sessionQueries.push(args)
      if (h.failSession) throw new Error('unavailable')
      const relation = h.relations.find((r: any) => r.session_key === filter.session_key && r.provider === filter.provider)
      if (!relation || (filter.project_key && filter.project_key !== relation.project_key)) throw new Error('unknown session')
      if (h.delaySession) await new Promise(done => { h.finishSession = done })
      const n = (filter.model ? relation.models[filter.model].total : relation.total) / 100
      const totals = { total: n * 100, calls: n, input: n * 80, output: n * 20 }
      const at = new Date(filter.end + 'T19:08:00').getTime()
      const split = (k: number) => ({ read: k * 40, write: null, uncached: k * 40, reasoning: k * 5, hit_rate: .5 })
      const records = Array.from({ length: n }, (_, i) => ({
        at: at - i * 30000, model: filter.model || (i % 2 && n > 1 ? 'gpt-5.2' : 'gpt-5.4'),
        total: 100, input: 80, output: 20, ...split(1), first: 180, duration: 1250,
        tools: i % 2 ? ['Shell'] : ['Read', 'Edit'],
      }))
      const parts = n === 52 ? [25, 18, 8, 1] : [n]
      const items = groups ? parts.map((calls, i) => ({
        id: i, prompt: i === 3 ? null : i + 1, total: calls * 100, calls,
        at: records[n - parts.slice(0, i).reduce((sum, size) => sum + size, 0) - 1].at,
        tools: ['Shell', 'Read', 'Edit'],
      })) : []
      if (groups && !groups.by_tokens) items.sort((a, b) => b.at - a.at)
      const start = 50 * filter.record_page
      const id = groups?.expanded
      const turns = id == null ? [] : records.slice().reverse().slice(parts.slice(0, id).reduce((s, n) => s + n, 0)).slice(0, parts[id])
      return {
        totals, available: h.summaryOnly ? { total: 0, calls: 0 } : totals,
        partial: !!h.summaryOnly, breakdown: split(n),
        records: h.summaryOnly ? [] : groups ? turns : records.slice(start, start + 50),
        exchanges: items, exchange_count: items.length,
        context: h.summaryOnly ? null : { at, used: 10240, limit: n === 1 ? null : 128000 },
      }
    }
    h.send('dashboard-usage')
  })
  await expect(page.locator('[data-col=endpoint] .topo-node')).toHaveCount(20)
  return errors
}

test('M15 细环进入既有会话详情，退出仍保留仪表盘日期', async ({ page }, info) => {
  const errors = await openSessions(page)
  await page.evaluate(()=>{
    const h=window as any
    const invoke=h.__TAURI_INTERNALS__.invoke
    h.__TAURI_INTERNALS__.invoke=async(cmd:string,args:any)=>{
      const data=await invoke(cmd,args)
      if(cmd==='dashboard_report')data.recent={provider:'codex',session_key:'109afd68eea3',start:'2026-12-04',end:'2026-12-10'}
      return data
    }
    h.send('dashboard-usage')
  })
  const details=page.getByRole('dialog')
  await expect(details.locator('.request')).toHaveCount(50)
  await expect(details.locator('.caption')).toContainText('2026-12-04 – 2026-12-10')
  expect(await page.evaluate(()=>(window as any).sessionQueries[0].filter)).toMatchObject({
    provider:'codex',session_key:'109afd68eea3',start:'2026-12-04',end:'2026-12-10',
  })
  await page.screenshot({path:info.outputPath('from-rail.png')})
  await page.keyboard.press('Escape')
  await expect(page.locator('nav.periods [aria-pressed=true]')).toHaveText('今日')
  expect(errors).toEqual([])
})

test('M11 flow opens one session, pages 50 + 2, groups without recounting and retains selection', async ({ page }, info) => {
  const errors = await openSessions(page)
  const flow = page.locator('.flow')
  await flow.locator('[data-col=hub] button').filter({ hasText: '1a320dc4' }).click()
  await flow.locator('[data-col=endpoint] button').click()
  const details = page.getByRole('dialog')
  await expect(details.locator('.request')).toHaveCount(50)
  await expect(details.locator('.amount')).toContainText('5,200')
  await expect(details.locator('.context')).toContainText('8.0%')
  await expect(details.locator('.breakdown')).toContainText('50.0%')
  await expect(details.locator('footer')).toContainText('5,000')
  await page.mouse.move(3, 3)
  await page.screenshot({ path: info.outputPath('requests.png') })
  await details.getByRole('button', { name: '下一页' }).click()
  await expect(details.locator('.request')).toHaveCount(2)
  await expect(details.locator('footer')).toContainText('200 Token')
  await details.getByText('按提问归组').click()
  await expect(details.locator('.question')).toHaveCount(4)
  await expect(details.locator('.question').last()).toContainText('未归组请求')
  await details.locator('.question').first().click()
  await expect(details.locator('.replies .request')).toHaveCount(25)
  await expect(details.locator('.amount')).toContainText('5,200')
  await expect(details.locator('.replies').first()).toContainText('Shell')
  await page.mouse.move(3, 3)
  await page.screenshot({ path: info.outputPath('question.png') })
  await details.getByText('消耗最多').click()
  await expect(details.locator('.question').first()).toContainText('未归组请求')
  await page.keyboard.press('Escape')
  await expect(details).toHaveCount(0)
  await expect(flow.locator('[data-col=endpoint] button')).toHaveCount(1)
  await page.keyboard.press('Escape')
  await flow.getByText('关联列表').click()
  await flow.locator('table').getByText('109afd68eea3').click()
  await expect(details.locator('.request')).toHaveCount(50)
  await details.getByText('返回').click()
  expect(await page.evaluate(() => (window as any).sessionQueries.every((q: any) =>
    q.filter.project_key === 'appA' && q.filter.session_key === '109afd68eea3'
    && q.filter.provider === 'codex' && q.filter.end === (window as any).range.end))).toBeTruthy()
  expect(errors).toEqual([])
})

test('M11 masked search, workspace and model intersections, back position and missing context limit', async ({ page }, info) => {
  const errors = await openSessions(page)
  await page.getByRole('button', { name: '近 7 天', exact: true }).click()
  await expect(page.locator('.total')).toHaveText('3,500,000')
  await page.locator('.ranking').first().getByText('模型', { exact: true }).click()
  await page.locator('.ranking').first().getByText('gpt-5.4').click()
  const dialog = page.getByRole('dialog')
  const rows = dialog.locator('.session')
  await expect(rows).toHaveCount(2)
  await expect(rows.first()).toContainText('2,600')
  await dialog.getByLabel('筛选项目').selectOption('appA')
  await expect(rows).toHaveCount(1)
  await rows.first().click()
  await expect(dialog.locator('.request')).toHaveCount(26)
  await expect(dialog.locator('main')).not.toContainText('gpt-5.2')
  await page.screenshot({ path: info.outputPath('filtered.png') })
  await page.keyboard.press('Escape')
  await expect(rows.first()).toBeVisible()
  await expect(dialog.getByLabel('筛选项目')).toHaveValue('appA')
  await expect(dialog.getByLabel('模型', { exact: true })).toHaveValue('gpt-5.4')
  await dialog.getByText('清除筛选').click()
  await expect(rows).toHaveCount(20)
  await page.mouse.move(5, 5)
  await page.screenshot({ path: info.outputPath('sessions.png') })
  const list = dialog.locator('.list')
  await list.evaluate(node => { node.scrollTop = 330 })
  const top = await list.evaluate(node => node.scrollTop)
  expect(top).toBeGreaterThan(150)
  await rows.nth(6).click()
  await expect(dialog.locator('.amount')).toBeVisible()
  await dialog.getByText('返回').click()
  await expect.poll(() => list.evaluate(el => el.scrollTop)).toBe(top)
  await dialog.getByLabel('检索会话').fill('WEB-client bb4a')
  await expect(rows).toHaveCount(1)
  await rows.first().click()
  await expect(dialog.locator('.amount')).toContainText('100')
  await expect(dialog.locator('.context')).not.toContainText('%')
  await dialog.getByText('返回').click()
  await expect(dialog.getByLabel('检索会话')).toHaveValue('WEB-client bb4a')
  await dialog.getByText('清除筛选').click()
  await expect.poll(() => list.evaluate(el => el.scrollTop)).toBe(top)
  await dialog.getByText('消耗最多').click()
  await expect(rows.first()).toContainText('bb4a')
  await dialog.getByRole('button', { name: '关闭' }).click()
  await expect(page.getByRole('button', { name: '近 7 天', exact: true })).toHaveAttribute('aria-pressed', 'true')
  await page.locator('.ranking').last().getByText('247ea2fe', { exact: false }).click()
  await expect(rows).toHaveCount(1)
  await expect(rows.first()).toContainText('100')
  expect(errors).toEqual([])
})

test('M11 late responses, summary only and compact dark layout', async ({ page }, info) => {
  const errors = await openSessions(page)
  await page.evaluate(() => {
    const h = window as any
    h.sample.theme = 'dark'
    h.sample.text_size = 'largest'
    h.send('dashboard-state')
    h.delaySession = true
  })
  await page.setViewportSize({ width: 650, height: 560 })
  await page.getByRole('button', { name: '会话分析', exact: true }).click()
  const dialog = page.getByRole('dialog')
  const rows = dialog.locator('.session')
  await rows.first().click()
  await page.waitForFunction(() => !!(window as any).finishSession)
  await dialog.getByText('返回').click()
  await page.evaluate(() => {
    const h = window as any
    h.delaySession = false
    h.summaryOnly = true
  })
  await rows.last().click()
  await expect(dialog.getByRole('status')).toContainText('仅有会话汇总')
  await page.evaluate(() => (window as any).finishSession())
  await expect(dialog.locator('.amount')).toContainText('100')
  await expect(dialog.locator('.request')).toHaveCount(0)
  await page.screenshot({ path: info.outputPath('summary-only.png') })
  await dialog.getByText('返回').click()
  await page.evaluate(() => { (window as any).summaryOnly = false })
  await rows.first().click()
  await dialog.getByText('按提问归组').click()
  await dialog.locator('.question').last().click()
  await expect(dialog.locator('.request')).toHaveCount(1)
  await dialog.locator('.request').scrollIntoViewIfNeeded()
  await page.mouse.move(4, 5)
  await page.screenshot({ path: info.outputPath('compact.png') })
  expect(await dialog.locator('main').evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
  expect(errors).toEqual([])
})

test('dashboard 活动热力图显示全年，缺失、零值和闰日来源可区分', async ({ page }, info) => {
  const errors = await openCalendar(page)
  const plot = page.locator('.heat-scroll')
  const day = (date: string) => plot.locator('[data-d="' + date + '"]')
  const calls = await page.evaluate(() => (window as any).calls)
  await expect(plot.locator('.padding')).toHaveCount(6)
  await expect(plot.locator('.heat').first()).toHaveAttribute('data-d', '2023-03-05')
  await expect(page.locator('.dash-topo-beams')).toHaveCount(0)
  await expect(day('2024-02-27')).toHaveClass(/missing/)
  await day('2024-02-27').hover()
  await expect(page.getByRole('tooltip')).toContainText('暂无记录')
  await day('2024-02-27').click({ force: true })
  const dialog = page.locator('.day-detail')
  await expect(dialog).not.toBeVisible()
  await expect(day('2024-02-28')).toHaveClass(/zero/)
  await day('2024-02-28').click()
  await expect(dialog.locator('.entry')).toHaveText('Codex0 Token')
  await page.keyboard.press('Escape')
  await expect(dialog).not.toBeVisible()
  // 原生弹窗先隐藏，close 回调稍后才清空内容并将焦点交还原日期。
  await expect(dialog.locator('.entry')).toHaveCount(0)
  await expect(day('2024-02-28')).toBeFocused()
  await page.keyboard.press('ArrowRight')
  await expect(day('2024-02-29')).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(dialog).toContainText('40,000 Token')
  await expect(dialog.locator('.entry').first()).toContainText('24,400 Token')
  await expect(dialog.locator('.entry')).toHaveCount(5)
  await page.screenshot({ path: info.outputPath('leap-day.png') })
  await dialog.getByText('返回热力图').click()
  await expect(day('2024-02-29')).toBeFocused()
  await expect(page.locator('nav.periods [aria-pressed=true]')).toHaveText('全部')
  await page.getByRole('button', { name: '查看全年' }).click()
  await page.mouse.move(5, 5)
  await page.screenshot({ path: info.outputPath('year.png') })
  await page.getByRole('button', { name: '前 365 天' }).click()
  await expect(day('2023-01-01')).toHaveAttribute('data-t', '10000')
  await page.getByRole('button', { name: '后 365 天' }).click()
  await expect(day('2024-02-29')).toHaveAttribute('data-t', '40000')
  await page.getByRole('button', { name: '累计' }).click()
  await day('2024-03-03').hover()
  const all = await page.locator('.total').innerText()
  await expect(page.getByRole('tooltip')).toContainText(all + ' Token')
  await page.mouse.move(5, 5)
  await page.screenshot({ path: info.outputPath('cumulative.png') })
  expect(await page.evaluate(() => (window as any).calls)).toEqual(calls)
  await page.getByRole('button', { name: '近 7 天', exact: true }).click()
  await expect(page.locator('.total')).toHaveText('120,000')
  await expect(page.locator('.summary-head')).toContainText('2024-02-26 – 2024-03-03')
  await expect(page.locator('.dash-card-v')).toHaveText(['5 天', '4 天', '4万', 'gpt-5.4', '121'])
  await expect(page.locator('[data-stat=peakDayTokens]')).toHaveAttribute('title', '40,000 Token · 2024-02-29、2024-03-01')
  await expect(page.locator('[data-stat=calls]')).toContainText('请求数')
  await expect(plot.locator('.outside')).toHaveCount(358)
  await expect(plot.locator('.missing')).toHaveCount(1)
  await page.mouse.move(5, 5)
  await page.screenshot({ path: info.outputPath('seven-days.png') })
  await page.getByRole('button', { name: '按周' }).click()
  await day('2024-02-29').hover()
  await expect(page.getByRole('tooltip')).toContainText('120,000 Token')
  await page.mouse.move(4, 4)
  await page.screenshot({ path: info.outputPath('weekly.png') })
  await page.getByRole('button', { name: '累计' }).click()
  await day('2024-03-03').hover()
  await expect(page.getByRole('tooltip')).toContainText('120,000 Token')
  await page.getByRole('button', { name: '流向图', exact: true }).click()
  await expect(page.locator('.dash-topo-beams')).toHaveCount(1)
  await page.mouse.move(5, 5)
  await page.screenshot({ path: info.outputPath('metrics.png') })
  expect(errors).toEqual([])
})

test('dashboard 活动热力图缩放与关闭明细保留水平位置', async ({ page }, info) => {
  const errors = await openCalendar(page)
  await page.setViewportSize({ width: 700, height: 480 })
  const plot = page.locator('.heat-scroll')
  await plot.scrollIntoViewIfNeeded()
  await expect.poll(() => plot.evaluate(el => el.scrollLeft)).toBeGreaterThan(100)
  await plot.evaluate(el => { el.scrollLeft = 160 })
  await page.waitForTimeout(100)
  const visible = await plot.evaluate(el => {
    const left = el.getBoundingClientRect().left
    return [...el.querySelectorAll<HTMLElement>('[data-t]')].find(cell =>
      cell.getBoundingClientRect().left > left + 90)?.dataset.d
  })
  expect(visible).toBeTruthy()
  await plot.locator('[data-d="' + visible + '"]').click()
  await page.locator('.day-detail').getByRole('button', { name: '清除筛选' }).click()
  expect(await plot.evaluate(el => el.scrollLeft)).toBe(160)
  await page.getByRole('button', { name: '查看全年' }).click()
  await expect(plot).toHaveClass(/fit/)
  await expect.poll(() => plot.evaluate(el => el.scrollWidth - el.clientWidth)).toBe(0)
  expect(await plot.evaluate(el => el.scrollLeft)).toBe(0)
  await page.getByRole('button', { name: '放大', exact: true }).click()
  await expect.poll(() => plot.evaluate(el => el.scrollLeft)).toBe(160)
  await page.mouse.move(5, 5)
  await page.screenshot({ path: info.outputPath('narrow.png') })
  expect(await page.locator('.dash').evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true)
  expect(errors).toEqual([])
})

test('dashboard rate separates generation and consumption, expires and keeps the original observation time', async ({ page }, info) => {
  await page.clock.install({ time: new Date('2026-12-23T10:00:00') })
  const errors = await open(page)
  const card = page.locator('.velocity')
  await expect(card.locator('strong')).toHaveText(['—', '—'])
  await page.evaluate(() => {
    const host = window as any
    host.sampleRate = { provider: 'codex', model: 'gpt-5.4', at: Date.now(), recent: true,
      timedTokens: 600, timedOutputTokens: 48, timedDurationMs: 1200 }
    host.send('dashboard-rate', [host.sampleRate])
  })
  await expect(card.locator('strong')).toHaveText(['40', '30,000'])
  await expect(card.locator('.velocity-status')).toContainText('近期输出')
  const timestamp = await card.locator('time').innerText()
  await page.getByRole('button', { name: '昨日' }).click()
  await expect(page.locator('.total')).toHaveText('500,000')
  await expect(card.locator('time')).toHaveText(timestamp)
  await page.screenshot({ path: info.outputPath('velocity.png') })
  await page.clock.fastForward(3500)
  await page.evaluate(() => {
    const h = window as any
    h.send('dashboard-rate', [h.sampleRate])
    h.send('dashboard-state')
  })
  await page.clock.fastForward(4800)
  await expect(card.locator('.velocity-status')).toContainText('上次读数')
  await expect(card.locator('time')).toHaveText(timestamp)
  await expect(card.locator('.live')).toHaveCount(0)
  await page.screenshot({ path: info.outputPath('last-rate.png') })
  await page.clock.fastForward(173000)
  await expect(card.locator('strong')).toHaveText(['—', '—'])
  await expect(card.locator('time')).toHaveCount(0)
  await page.evaluate(() => {
    const h = window as any
    h.send('dashboard-rate', [{ ...h.sampleRate, at: Date.now(), timedDurationMs: 0 }])
  })
  await expect(card.locator('strong')).toHaveText(['—', '—'])
  expect(errors).toEqual([])
})

test('dashboard rate switch persists and old readings do not reactivate on restore', async ({ page }, info) => {
  const errors = await open(page)
  const gear = page.locator('.dash-settings-trigger')
  const toggle = page.getByRole('checkbox', { name: '实时速率' })
  await page.evaluate(() => {
    const h = window as any
    const sample = { provider: 'codex', model: 'gpt-5.4', recent: true, at: Date.now() - 2000,
      timedTokens: 1000, timedOutputTokens: 100, timedDurationMs: 2000 }
    h.send('dashboard-rate', [sample])
  })
  await expect(page.locator('.velocity .live')).toHaveCount(1)
  await page.evaluate(() => {
    const h = window as any
    h.send('dashboard-rate', [{ provider: 'claude', model: 'claude-sonnet-4-5', recent: true, at: Date.now(),
      timedTokens: 4500, timedOutputTokens: 600, timedDurationMs: 30000 }])
  })
  await expect(page.locator('.velocity polyline')).toHaveCount(1)
  await page.evaluate(() => {
    const h = window as any
    h.sample.visible = false
    h.send('dashboard-state')
  })
  await expect(page.locator('.velocity .live')).toHaveCount(0)
  await page.evaluate(() => {
    const h = window as any
    h.sample.visible = true
    h.send('dashboard-state')
  })
  await expect(page.locator('.velocity strong')).toHaveText(['—', '—'])
  await gear.click()
  await toggle.uncheck()
  await expect(page.locator('.velocity')).toHaveCount(0)
  await expect(page.locator('.limits')).toContainText('82%')
  await page.screenshot({ path: info.outputPath('velocity-settings.png') })
  await page.reload()
  await expect(page.locator('.total')).toBeVisible()
  await expect(page.locator('.velocity')).toHaveCount(0)
  await gear.click()
  await expect(toggle).not.toBeChecked()
  await toggle.check()
  await page.keyboard.press('Escape')
  await expect(page.locator('.velocity')).toContainText('等待有效计时')
  expect(errors).toEqual([])
})

test('M10 dashboard follows appearance, stops motion and retains data', async ({ page }, info) => {
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  const errors = await open(page)
  await expect(page.locator('.dash-topo-beams')).toHaveCount(1)
  await page.evaluate(() => {
    const h = window as any
    Object.assign(h.sample, {
      text_size: 'largest', reduce_motion: 'on', theme: 'classic', glass: true, windows_backdrop: 'mica',
      palettes: { classic: { bg: '#19334b', text: '#e3f2ff', muted: '#b4c8de', chart: '#ffac66' } },
    })
    h.send('dashboard-state')
  })
  await expect(page.locator('.dash-topo-beams')).toHaveCount(0)
  await expect(page.locator('.dash-card-v').first()).toHaveCSS('font-size', '20.4px')
  await expect(page.locator('.total')).toHaveCSS('color', 'rgb(227, 242, 255)')
  await expect(page.locator('.total')).toHaveText('1,000,000')
  await expect(page.locator('.topo-edge').first()).toHaveCSS('stroke', 'rgb(255, 172, 102)')
  await page.screenshot({ path: info.outputPath('dashboard-largest.png') })
  await page.setViewportSize({width: 700, height: 480})
  await page.locator('.dash-settings-trigger').click()
  await page.getByRole('dialog').getByText('打开应用设置').scrollIntoViewIfNeeded()
  expect(await page.locator('.dash').evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true)
  await page.keyboard.press('Escape')
  await page.evaluate(() => {
    const h = window as any
    Object.assign(h.sample, { reduce_motion:'system', text_size:'standard', palettes:{} })
    h.send('dashboard-state')
  })
  await expect(page.locator('.dash-topo-beams')).toHaveCount(1)
  await expect(page.locator('html')).not.toHaveAttribute('data-palette')
  expect(errors).toEqual([])
})

test('dashboard filters share local totals and never request account updates', async ({ page }, info) => {
  const errors = await open(page)
  const side = page.locator('.limits')
  await expect(side).toContainText('82%')
  const before = await side.innerText()
  await page.evaluate(() => { (window as any).delay = true })
  await page.getByRole('button', { name: '昨日' }).click()
  await page.getByRole('button', { name: '近 7 天' }).click()
  await expect(page.locator('.total')).toHaveText('3,500,000')
  await page.waitForTimeout(550)
  await expect(page.locator('.total')).toHaveText('3,500,000')
  await expect(page.locator('.ribbon i')).toHaveCount(5)
  // 与 v0.111.0 的 computeTokenAnatomy、homeToolRows 使用同一份样例。
  expect(await page.locator('.ribbon i').evaluateAll(nodes => nodes.map(n => Number(getComputedStyle(n).flexGrow))))
    .toEqual([560000, 2646000, 33600, 259700, 700])
  await expect(page.locator('.hit b')).toHaveText('81.7%')
  await expect(page.locator('.ranking').first().locator('li small')).toHaveText(['61%', '24%', '9%', '4%', '2%'])
  await expect(page.locator('.cost')).toHaveCount(0)
  await expect(side.locator('.low b')).toHaveText('8%')
  expect(await side.innerText()).toEqual(before)
  await page.mouse.move(10, 10)
  await page.screenshot({path: info.outputPath('week.png')})
  await page.getByRole('button', { name: '模型', exact: true }).click()
  await expect(page.locator('.ranking').first()).toContainText('gpt-5.4')
  await page.getByRole('button', { name: '会话', exact: true }).click()
  await expect(page.locator('.ranking').last()).toContainText('42ee3a8c38e5')
  await page.getByRole('button', { name: '全部', exact: true }).click()
  await expect(page.locator('.eyebrow')).toContainText('2026-02-01')
  await expect(page.locator('.ranking').first()).toContainText('gpt-5.4')
  expect(await page.evaluate(() => (window as any).calls)).toEqual([
    'dashboard_state', 'dashboard_background', 'dashboard_report', 'dashboard_report', 'dashboard_report', 'dashboard_report',
  ])
  expect(errors).toEqual([])
})

test('dashboard flow follows only real project and session edges', async ({ page }, info) => {
  const errors = await open(page)
  const flow = page.locator('.flow')
  const nodes = (kind: string) => flow.locator('[data-col="' + kind + '"] .topo-node')
  const hubs = nodes('hub')
  const sessions = nodes('endpoint')
  const sum = (hop: number) => flow.locator('[data-hop="' + hop + '"]').evaluateAll(paths =>
    paths.reduce((n, p) => n + Number(p.getAttribute('data-tokens')), 0))
  for (const hop of [1, 2]) await expect.poll(() => sum(hop)).toBe(1000000)
  await expect(hubs.first()).toContainText('TokenMeter')
  await expect(hubs.last()).toContainText('未知项目')
  await expect(sessions.last()).toContainText('未知会话')
  await hubs.first().hover()
  await expect(flow.getByRole('tooltip')).toContainText('440,000 Token')
  await expect(flow.locator('[data-col=endpoint] [data-related=true]')).toHaveCount(2)
  await page.screenshot({ path: info.outputPath('hover.png') })
  await hubs.first().click()
  await expect(sessions).toHaveCount(2)
  await expect(sessions.first()).toContainText('42ee3a8c38e5')
  await expect(sessions.last()).toContainText('c2190eb0693b')
  await expect(nodes('device')).toHaveCount(2)
  for (const hop of [1, 2]) await expect.poll(() => sum(hop)).toBe(440000)
  await page.mouse.move(5, 5)
  await page.screenshot({ path: info.outputPath('pinned.png') })
  await flow.getByRole('button', { name: '关联列表' }).click()
  await expect(flow.locator('tbody tr')).toHaveCount(2)
  await page.keyboard.press('Escape')
  await expect(flow.locator('tbody tr')).toHaveCount(8)
  await flow.getByRole('button', { name: '下一页' }).click()
  await expect(flow.locator('tbody tr')).toHaveCount(2)
  await flow.getByRole('button', { name: '流向图' }).click()
  await hubs.filter({ hasText: '247ea2fe' }).click()
  await expect(nodes('device')).toHaveCount(1)
  await expect(sessions).toHaveCount(1)
  await expect(sessions).toContainText('bb4a5419153b')
  await page.keyboard.press('Escape')
  await expect(hubs).toHaveCount(6)
  await page.getByRole('button', { name: '近 7 天', exact: true }).click()
  await expect.poll(() => sum(2)).toBe(3500000)
  await page.mouse.move(5, 5)
  await page.screenshot({ path: info.outputPath('overview.png') })
  expect(await page.evaluate(() => (window as any).calls.filter((s: string) => s === 'dashboard_report'))).toHaveLength(2)
  expect(errors).toEqual([])
})

test('dashboard animation settings survive reopen and stop when the flow is not visible', async ({ page }, info) => {
  await page.addInitScript(() => {
    const host = window as any
    host.strokes = 0
    const stroke = CanvasRenderingContext2D.prototype.stroke
    CanvasRenderingContext2D.prototype.stroke = function(this: CanvasRenderingContext2D, path?: Path2D) {
      if (this.canvas.classList.contains('dash-topo-beams')) host.strokes++
      if (path) stroke.call(this, path)
      else Reflect.apply(stroke, this, [])
    }
  })
  const errors = await open(page)
  const gear = page.locator('.dash-settings-trigger')
  const panel = page.getByRole('dialog')
  const flow = page.locator('.flow')
  const canvas = flow.locator('canvas')
  const strokes = () => page.evaluate(() => (window as any).strokes as number)
  async function moving() {
    await expect(canvas).toHaveCount(1)
    const count = await strokes()
    await expect.poll(strokes).toBeGreaterThan(count)
  }
  async function stopped() {
    await expect(canvas).toHaveCount(0)
    const count = await strokes()
    await page.waitForTimeout(900)
    expect(await strokes()).toBe(count)
  }
  await moving()
  await gear.click()
  await expect(panel.getByLabel('动画模式')).toHaveValue('sync')
  await panel.getByLabel('动画模式').selectOption('stagger')
  await panel.getByLabel('流向悬停详情').uncheck()
  await page.mouse.move(1, 1)
  await page.screenshot({ path: info.outputPath('flow-settings.png') })
  await panel.getByLabel('流向动画').uncheck()
  await expect(panel.getByLabel('动画模式')).toBeDisabled()
  await stopped()
  await page.reload()
  await expect(flow).toBeVisible()
  await stopped()
  await gear.click()
  await expect(panel.getByLabel('动画模式')).toHaveValue('stagger')
  await expect(panel.getByLabel('流向悬停详情')).not.toBeChecked()
  await panel.getByLabel('流向动画').check()
  await page.keyboard.press('Escape')
  await moving()
  await flow.locator('[data-col=hub] button').first().hover()
  await page.waitForTimeout(400)
  await expect(flow.getByRole('tooltip')).toHaveCount(0)
  await expect(flow.locator('[data-col=endpoint] [data-related=true]')).toHaveCount(2)
  await flow.getByRole('button', { name: '关联列表' }).click()
  await stopped()
  await page.screenshot({ path: info.outputPath('list.png') })
  await flow.getByRole('button', { name: '流向图' }).click()
  await moving()
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await stopped()
  // 水平 SVG 路径的外接矩形高度为零，按真实长度和描边检查静态连线。
  await expect(flow.locator('.dash-topo-links')).toBeVisible()
  expect(await flow.locator('.topo-edge').first().evaluate(path => {
    const style = getComputedStyle(path)
    return (path as SVGPathElement).getTotalLength() > 0 && style.stroke !== 'none' && Number(style.opacity) > 0
  })).toBe(true)
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  await moving()
  for (const hidden of [true, false]) {
    await page.evaluate(hidden => {
      Object.defineProperty(document, 'hidden', { configurable: true, value: hidden })
      document.dispatchEvent(new Event('visibilitychange'))
    }, hidden)
    if (hidden) await stopped()
    else await moving()
  }
  for (const visible of [false, true]) {
    await page.evaluate(visible => {
      const h = window as any
      h.sample.visible = visible
      h.send('dashboard-state')
    }, visible)
    if (visible) await moving()
    else await stopped()
  }
  expect(errors).toEqual([])
})

test('dashboard large flow retains other and unknown subtotals on resize and scroll', async ({ page }, info) => {
  const errors = await open(page)
  await page.evaluate(() => {
    const h = window as any
    h.relations = Array.from({ length: 5000 }, (_, i) => ({
      provider: 'codex', project_key: 'p' + i, project: 'package-' + i, session_key: 's' + i, total: 199,
    }))
    h.relations.push({ provider: 'gemini', project_key: '', project: '', session_key: '', total: 5000 })
    h.send('dashboard-usage')
  })
  const nodes = page.locator('[data-col=endpoint] button')
  await expect(nodes).toHaveCount(42)
  await page.setViewportSize({ width: 700, height: 480 })
  await nodes.last().scrollIntoViewIfNeeded()
  await expect(nodes.last()).toContainText('未知会话')
  await expect(nodes.nth(40)).toContainText('其他 · 4960')
  expect(await page.locator('.dash').evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true)
  await page.screenshot({ path: info.outputPath('overflow.png') })
  await nodes.nth(40).click()
  await expect(page.locator('.selection b')).toHaveText('987,040 Token')
  await page.keyboard.press('Escape')
  await expect(page.locator('.selection')).toHaveCount(0)
  expect(errors).toEqual([])
})

test('dashboard handles missing data, retries and current account changes', async ({ page }, info) => {
  const errors = await open(page)
  await page.evaluate(() => {
    const h = window as any
    h.sample.accounts[0].data.windows[0].remaining = 0
    h.sample.threshold = 5
    h.send('dashboard-state')
  })
  await expect(page.locator('.empty-quota b')).toHaveText('0%')
  await expect(page.locator('[data-provider="cursor"] .normal b')).toHaveText('8%')
  await page.evaluate(() => {
    const h = window as any
    h.sample.theme = 'classic'
    h.sample.accounts = [
      { ...h.sample.accounts[0], alias: 'A*** · 1', error: 'NETWORK_ERROR' },
      { ...h.sample.accounts[0], key: 'codex2', alias: 'B*** · 2', data: null },
      h.sample.accounts[3],
    ]
    h.sample.accounts[0].data.windows[0].reset = 1
    h.sample.accounts[2].data.balance = 0
    h.send('dashboard-state')
  })
  await expect(page.locator('html')).toHaveAttribute('data-preset', 'classic')
  await expect(page.locator('.limits')).toContainText('¥0.00')
  await expect(page.locator('.limits')).toContainText('已过期')
  await expect(page.locator('article').first()).toContainText('缓存数据')
  await expect(page.locator('article').nth(1)).toContainText('等待同步')
  await expect(page.locator('article').nth(1)).not.toContainText('53%')
  await page.screenshot({ path: info.outputPath('classic.png') })
  await page.evaluate(() => { (window as any).fail = true; (window as any).send('dashboard-usage') })
  await expect(page.getByRole('status')).toContainText('刷新失败')
  await page.evaluate(() => { (window as any).fail = false; (window as any).empty = true })
  await page.getByRole('button', { name: '重试' }).click()
  await expect(page.locator('.usage')).toContainText('没有本机用量记录')
  await expect(page.locator('.hit')).toContainText('—')
  await expect(page.locator('.ribbon i')).toHaveCount(0)
  await expect(page.locator('.flow')).toHaveCount(0)
  await expect(page.locator('.dash-card-v')).toHaveText(['—', '—', '—', '—', '—'])
  await expect(page.locator('.heat')).toHaveCount(365)
  await page.screenshot({ path: info.outputPath('empty.png') })
  expect(errors).toEqual([])
})

test('dashboard discards late account snapshots and releases listeners when closed', async ({ page }) => {
  const errors = await open(page)
  await page.evaluate(() => {
    const h = window as any
    h.hold = true
    h.send('dashboard-state')
    h.hold = false
    h.sample.accounts = []
    h.send('dashboard-state')
  })
  await expect(page.locator('.limits')).toContainText('暂无可见账户')
  await page.evaluate(async () => {
    const h = window as any
    h.release()
    await new Promise(requestAnimationFrame)
    window.dispatchEvent(new PageTransitionEvent('pagehide'))
  })
  await expect(page.locator('.limits')).toContainText('暂无可见账户')
  await expect.poll(() => page.evaluate(() => (window as any).unlisten)).toEqual(['dashboard-usage', 'dashboard-state', 'background-changed', 'dashboard-rate'])
  expect(errors).toEqual([])
})

test('dashboard settings preserve local choices, last period and global preferences', async ({ page }, info) => {
  const errors = await open(page)
  await page.setViewportSize({ width: 1180, height: 760 })
  const gear = page.getByRole('button', { name: '仪表盘设置', exact: true })
  const panel = page.getByRole('dialog')
  const nav = page.locator('nav.periods button')
  await gear.click()
  await expect(panel).toBeVisible()
  await page.mouse.move(5, 5)
  await page.screenshot({ path: info.outputPath('settings.png') })
  // 同一渲染帧连续更改，不能每次都从上一次渲染的七个按钮开始计算。
  await panel.locator('.period-tab-chip:not([value="last7"])').evaluateAll(buttons => {
    for (const btn of buttons) (btn as HTMLButtonElement).click()
  })
  await expect(nav).toHaveText(['近 7 天'])
  await expect(panel.locator('button[value="last7"]')).toBeDisabled()
  await expect(page.locator('.total')).toHaveText('3,500,000')
  await panel.getByLabel('跟随主应用').check()
  await expect(nav).toHaveText(['今日','近 7 天','近 30 天','近一年'])
  await expect(panel.locator('.period-tab-chip:enabled')).toHaveCount(0)
  await panel.getByLabel('跟随主应用').uncheck()
  await expect(nav).toHaveText('近 7 天')
  await panel.getByLabel('显示低额度提示').uncheck()
  await expect(page.locator('.quota.low')).toHaveCount(0)
  await panel.getByText('额度卡片', { exact: true }).click()
  await panel.getByLabel('Claude Code').uncheck()
  await expect(page.locator('.limits article')).toHaveCount(4)
  await expect(page.locator('.limits')).not.toContainText('Claude Code')
  await panel.getByLabel('用量条分段').selectOption('tools')
  await expect(page.locator('.legend')).toContainText('Claude Code')
  expect(await page.locator('.ribbon i').evaluateAll(nodes => nodes.map(n => Number(getComputedStyle(n).flexGrow))))
    .toEqual([610,240,90,40,20])
  await panel.getByLabel('显示方式').selectOption('floating')
  await panel.getByRole('combobox', { name: '背景' }).selectOption('solid')
  await expect.poll(() => page.evaluate(() => (window as any).sample.options.backdrop)).toBe('solid')
  await page.screenshot({ path: info.outputPath('cards.png') })
  await page.keyboard.press('Escape')
  await expect(panel).toHaveCount(0)
  const calls: string[] = await page.evaluate(() => (window as any).calls)
  expect(new Set(calls)).toEqual(new Set(['dashboard_state','dashboard_background','dashboard_report','save_dashboard_settings']))
  expect(calls.filter(c => c === 'dashboard_state')).toHaveLength(1)
  await page.reload()
  await expect(nav).toHaveText('近 7 天')
  await expect(page.locator('.total')).toHaveText('3,500,000')
  await expect(page.locator('.limits article')).toHaveCount(4)
  await gear.click()
  await expect(panel.getByLabel('显示方式')).toHaveValue('floating')
  await expect(panel.getByLabel('用量条分段')).toHaveValue('tools')
  await panel.getByLabel('额度', { exact: true }).uncheck()
  await expect(page.locator('.limits')).toHaveCount(0)
  await expect(page.locator('.workspace')).toHaveClass(/single/)
  await panel.getByRole('button', { name: '重置仪表盘设置' }).click()
  await expect(nav).toHaveCount(7)
  await expect(page.locator('.limits article')).toHaveCount(5)
  await expect(panel.getByLabel('显示方式')).toHaveValue('normal')
  await expect(panel.getByRole('combobox', { name: '背景' })).toHaveValue('inherit')
  await expect(panel.getByLabel('用量条分段')).toHaveValue('tokens')
  await panel.getByText('打开应用设置').click()
  await expect(panel).toHaveCount(0)
  expect(await page.evaluate(() => (window as any).calls.at(-1))).toBe('dashboard_open_settings')
  expect(errors).toEqual([])
})

test('local analysis can select frosted glass independently or inherit it without reloading usage', async ({ page }, info) => {
  const errors = await open(page)
  const reports = () => page.evaluate(() => (window as any).calls.filter((key: string) => key === 'dashboard_report').length)
  const before = await reports()
  const root = page.locator('html')
  const dash = page.locator('.dash')
  await page.locator('.dash-settings-trigger').click()
  const backdrop = page.getByRole('dialog').getByRole('combobox', { name: '背景' })
  await backdrop.selectOption({ label: '磨砂玻璃' })
  await expect(root).toHaveAttribute('data-frosted')
  await expect(dash).toHaveCSS('background-color', /^rgba\(252, 253, 255, 0\.64/)
  await expect(dash.locator('.hero')).toHaveCSS('background-image', /145deg.*58%/)
  await backdrop.selectOption('inherit')
  await expect(root).not.toHaveAttribute('data-frosted')
  await expect(root).toHaveAttribute('data-material', 'solid')
  await page.evaluate(() => {
    const h = window as any
    Object.assign(h.sample, { glass: true, windows_backdrop: 'frosted', theme: 'classic', dark_opacity: 70 })
    h.send('dashboard-state')
  })
  await expect(dash).toHaveCSS('background-color', /^rgba\(5, 5, 11, 0\.56/)
  await expect.poll(() => dash.evaluate(el => getComputedStyle(el, '::after').opacity)).toBe('0.025')
  await backdrop.selectOption('acrylic')
  await expect(root).not.toHaveAttribute('data-frosted')
  await expect(root).toHaveAttribute('data-preset', 'classic')
  await backdrop.selectOption('inherit')
  await expect(root).toHaveAttribute('data-frosted')
  await page.keyboard.press('Escape')
  await page.screenshot({ path: info.outputPath('frosted-inherit.png'), omitBackground: true })
  expect(await reports()).toBe(before)
  expect(errors).toEqual([])
})

test('dashboard settings preview and roll back failed writes without losing the next change', async ({ page }, info) => {
  const errors = await open(page)
  await page.evaluate(() => {
    const h = window as any
    h.holdSave = h.failSave = true
    h.sample.theme = 'classic'
    h.sample.glass = true
    h.send('dashboard-state')
  })
  const panel = page.getByRole('dialog')
  await expect(page.locator('html')).toHaveAttribute('data-material', 'glass')
  await page.locator('.dash-settings-trigger').click()
  await panel.getByLabel('额度', { exact: true }).uncheck()
  await expect(page.locator('.limits')).toHaveCount(0)
  await panel.getByLabel('显示方式').selectOption('desktop')
  await page.evaluate(() => {
    const h = window as any
    h.send('dashboard-state')
    h.holdSave = false
    h.finishSave()
  })
  await expect(page.locator('.limits')).toBeVisible()
  await expect(panel.getByRole('alert')).toContainText('保存失败')
  await expect.poll(() => page.evaluate(() => (window as any).sample.options.window)).toBe('desktop')
  expect(await page.evaluate(() => (window as any).sample.options.show_quotas)).toBe(true)
  await page.screenshot({ path: info.outputPath('rollback.png') })
  await panel.getByRole('combobox', { name: '背景' }).selectOption('solid')
  await expect(page.locator('html')).toHaveAttribute('data-material', 'solid')
  await panel.getByRole('combobox', { name: '背景' }).selectOption('inherit')
  await expect(page.locator('html')).toHaveAttribute('data-material', 'glass')
  await page.mouse.click(10, 10)
  await expect(panel).toHaveCount(0)
  expect(errors).toEqual([])
})

test.describe('dashboard scaled window', () => {
  test.use({ deviceScaleFactor: 1.5 })
  test('compact layout keeps both columns usable', async ({ page }, info) => {
    const errors = await open(page)
    await page.setViewportSize({ width: 700, height: 480 })
    await expect(page.locator('.total')).toBeInViewport()
    await expect(page.locator('.limits-head')).toBeInViewport()
    expect(await page.locator('.dash').evaluate(el => el.clientWidth >= el.scrollWidth)).toBe(true)
    await page.screenshot({ path: info.outputPath('scaled.png') })
    await page.locator('.dash-settings-trigger').click()
    const panel = page.getByRole('dialog')
    await expect(panel).toBeInViewport({ ratio: 1 })
    expect(await panel.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true)
    await page.screenshot({ path: info.outputPath('narrow-settings.png') })
    await page.keyboard.press('Escape')
    await page.setViewportSize({ width: 1450, height: 900 })
    await page.evaluate(() => {
      const h = window as any
      h.sample.theme = 'dark'
      h.send('dashboard-state')
    })
    await expect(page.locator('html')).toHaveAttribute('data-preset', 'dark')
    await page.screenshot({ path: info.outputPath('dark.png') })
    await page.locator('.dash-settings-trigger').click()
    await page.screenshot({ path: info.outputPath('dark-settings.png') })
    expect(errors).toEqual([])
  })
})
