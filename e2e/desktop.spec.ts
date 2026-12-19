import { expect, test, type Page } from '@playwright/test'
import { readFileSync } from 'node:fs'
import { activitySeries } from '../src/activity'
import { railOutline, railPlacement } from '../src/railGeometry'

async function launch(page: Page, floating = false, empty = false) {
  if (!floating)
    await page.exposeFunction('fitFixture', (height: number) =>
      page.setViewportSize({ width: 460, height }),
    )
  const issues: string[] = []
  page.on('pageerror', (e) => issues.push(e.message))
  // 测试桥只在 Playwright 注入，发布包内无预览账户或随机读数。
  await page.addInitScript((empty) => {
    const prefs = {
      active: 'codex',
      language: 'zh-cn',
      theme: 'dark',
      accent: '#3478F6',
      opacity: 100,
      glass: true,
      sync_accent: true,
      minute_interval: 5,
      minute_chart: 'bar',
      ring_width: 58,
      ring_follow_theme: true,
      ring_color: '#2F72E8',
      threshold: 10,
      pets: [],
      pet_show_ball: true,
      multi: false,
      pricing: {
        enabled: false,
        periods: [
          ['09:00', '12:00'],
          ['14:00', '18:00'],
        ],
        weekdays: [0, 1, 2, 3, 4],
        holidays: '',
      },
      interval: 60,
      size: 88,
      floating: 'ball',
      roots: { codex: 'C:/example' },
      alerts: false,
      task_monitor: { codex: { enabled: false, auto_enable: false, approval: false, completion: false } },
      quiet: false,
      edge_hide: true,
      auto_collapse: true,
    }
    const accounts = ['codex', 'claude', 'cursor', 'antigravity', 'deepseek'].map((id) => ({
      id,
      provider: id,
      name: '',
      pinned: true,
      revision: id,
      fields: {},
    }))
    Object.assign(prefs, JSON.parse(sessionStorage.getItem('saved-prefs') || '{}'))
    if (empty) {
      accounts.length = 0
      prefs.active = ''
    }
    const config = { prefs, accounts }
    const snapshots = Object.fromEntries(
      accounts.map((a, i) => [
        a.id,
        {
          revision: a.revision,
          data: {
            at: Date.now() / 1000,
            plan: i ? 'Pro' : 'Plus',
            metrics:
              i === 4
                ? {
                    today_cost: 1.34,
                    total_cost: 41.82,
                    month_tokens: 123654,
                    month_cost: 23.89,
                    today_tokens: 4890,
                  }
                : {},
            balance: i === 4 ? 99.92 : undefined,
            currency: 'CNY',
            windows:
              i === 4
                ? []
                : i === 2
                  ? [{ title: 'Monthly', remaining: 64, reset: Date.now() / 1000 + 604800 }]
                  : [
                      { title: '5h', remaining: i === 1 ? 64 : 82, reset: Date.now() / 1000 + 9620 },
                      { title: '7d', remaining: i === 1 ? 42 : 53, reset: Date.now() / 1000 + 356620 },
                    ],
          },
        },
      ]),
    )
    let next = 0
    const callbacks: Record<number, Function> = {}
    const handlers: Record<string, number[]> = {}
    const emit = (event: string, payload: unknown) =>
      (handlers[event] || []).forEach((id) => callbacks[id]({ event, payload }))
    window.addEventListener('fixture-notice', (e) => emit('notice-account', (e as CustomEvent).detail))
    window.addEventListener('fixture-hover', (e) => emit('ring-target', (e as CustomEvent).detail))
    window.addEventListener('fixture-reading', (e) => emit('reading', (e as CustomEvent).detail))
    let tasks: unknown[] = []
    window.addEventListener('fixture-tasks', (e) => {
      tasks = (e as CustomEvent).detail
      emit('task_snapshot', structuredClone(tasks))
    })
    function setMonitoring(enabled: boolean, auto_enable = false) {
      tasks = []
      Object.assign(prefs.task_monitor.codex, { enabled, auto_enable })
      sessionStorage.setItem('saved-prefs', JSON.stringify(prefs))
      emit('configuration', structuredClone(config))
    }
    window.addEventListener('fixture-task-trust', async (e) => {
      const { state, prefsFirst } = (e as CustomEvent).detail
      sessionStorage.setItem('task-extension', state)
      // 首次授权时后台只开启一次。信任事件和偏好更新可能以任一顺序到达。
      const activate = state === 'trusted' && prefs.task_monitor.codex.auto_enable
      if (activate && prefsFirst) setMonitoring(true)
      await Promise.resolve()
      emit('task_trust', state)
      await Promise.resolve()
      if (activate && !prefsFirst) setMonitoring(true)
    })
    window.addEventListener('fixture-style', (e) => {
      prefs.floating = (e as CustomEvent).detail
      emit('configuration', structuredClone(config))
    })
    const area = { position: { x: 0, y: 0 }, size: { width: 1920, height: 1032 } }
    const monitor = { ...area, workArea: area, scaleFactor: 1 }
    const bounds = { x: 0, y: 0, width: 88, height: 88 }
    Object.assign(window, { bounds })
    window.addEventListener('fixture-move', (e) => {
      Object.assign(bounds, (e as CustomEvent).detail)
      emit('tauri://move', { x: bounds.x, y: bounds.y })
    })
    window.addEventListener('fixture-codex-visible', (e) => {
      accounts[0].pinned = (e as CustomEvent).detail
      emit('configuration', structuredClone(config))
    })
    window.addEventListener('fixture-pins', (e) => {
      accounts.forEach((a, i) => (a.pinned = i < (e as CustomEvent).detail))
      emit('configuration', structuredClone(config))
    })
    window.addEventListener('fixture-prefs', (e) => {
      Object.assign(prefs, (e as CustomEvent).detail)
      emit('configuration', structuredClone(config))
    })
    const activity = Array.from({ length: 34 }, (_, i) => ({
      minute: 445 + i * 5 + (i > 14 ? 40 : 0),
      at: i,
      model: i % 4 ? 'alpha' : 'beta',
      read: 5000 + (i % 4) * 1500,
      miss: 1000 + (i % 7) * 1250,
      output: 500 + (i % 8) * 100,
      duration: 20000 + (i % 4) * 2300,
      first: 300,
    }))
    const total = {
      input: 12000,
      output: 4000,
      read: 2100,
      write: 500,
      calls: 85,
      total: 16000,
      timed_output: 3000,
      duration: 60000,
      first: 3000,
      first_count: 3,
      usd: null,
    }
    const daily = Object.fromEntries(
      [2000, 1200, 1500, 5300, 2700, 1800, 1500].map((v, i) => {
        const d = new Date()
        d.setDate(d.getDate() - 6 + i)
        return [d.toLocaleDateString('sv-SE'), { total: v }]
      }),
    )
    const annual = Object.fromEntries(
      Array.from({ length: 366 }, (_, i) => {
        const d = new Date()
        d.setDate(d.getDate() - 365 + i)
        const key = d.toLocaleDateString('sv-SE')
        return [
          key,
          {
            model: {
              tokens: daily[key]?.total ?? (i % 4 ? (i % 15) * 9300 : 0),
              cost: (i % 7) * 1.8,
              calls: 1,
            },
          },
        ]
      }),
    )
    let allPlatforms = false
    window.addEventListener('fixture-notices', (e) => emit('notices', (e as CustomEvent).detail))
    window.addEventListener('fixture-expanded', (e) =>
      emit('panel-visibility', (e as CustomEvent).detail),
    )
    window.addEventListener('fixture-all', () => {
      allPlatforms = true
      for (const id of ['openai', 'mimo', 'nayuto', 'workbuddy', 'trae', 'qoder'])
        accounts.push({ ...accounts[0], id, provider: id, revision: id })
      for (const a of accounts) {
        const id = a.id
        const old = snapshots[id]?.data
        const item = {
          ...old,
          at: Date.now() / 1000,
          windows: old?.windows || [],
          metrics: old?.metrics || {},
          plan: 'Pro',
          currency: 'CNY',
        }
        if (id === 'codex') item.metrics = { Credits: 0 }
        if (id === 'cursor') item.metrics = { bonusSpend: 6, autoSpend: 5.4, apiPercentUsed: 20 }
        if (id === 'antigravity') a.name = 'demo@example.com'
        if (id === 'workbuddy')
          Object.assign(item, {
            currency: 'credits',
            balance: 865,
            metrics: { plan_base: 865, plan_base_total: 1000, benefit: 0, benefit_total: 0 },
          })
        if (id === 'trae')
          Object.assign(item, {
            currency: 'credits',
            balance: 1234.56,
            metrics: { credits: 1234.56, credits_total: 2500, credits_used: 1265.44 },
          })
        if (id === 'qoder')
          Object.assign(item, {
            currency: 'credits',
            balance: 300,
            metrics: { plan_base: 200, plan_base_total: 300, extra: 100, extra_total: 100 },
          })
        if (id === 'mimo' || id === 'nayuto' || id === 'deepseek')
          Object.assign(item, {
            currency: id === 'nayuto' ? 'USD' : 'CNY',
            balance: 128.64,
            metrics: {
              today_cost: 3.94,
              today_tokens: 280000,
              month_cost: 50.69,
              month_tokens: 9743000,
              total_cost: 570.92,
              ...(id === 'deepseek' ? { balance_tokens: 12864000 } : {}),
            },
          })
        if (id === 'openai') Object.assign(item, { currency: 'USD', balance: 15.6 })
        snapshots[id] = { revision: id, data: item }
      }
      emit('configuration', structuredClone(config))
      emit('notices', { peak: false })
      for (const a of accounts) emit('reading', [a.id, snapshots[a.id]])
    })
    Object.assign(window, {
      __TAURI_EVENT_PLUGIN_INTERNALS__: { unregisterListener() {} },
      __TAURI_INTERNALS__: {
        metadata: {
          currentWindow: { label: location.hash ? 'floating' : 'main' },
          currentWebview: { label: 'main' },
        },
        transformCallback(fn: Function) {
          callbacks[++next] = fn
          return next
        },
        unregisterCallback() {},
        async invoke(cmd: string, args: any) {
          switch (cmd) {
            case 'plugin:event|emit_to':
              if (args.event === 'ring-ready') Object.assign(window, { ringReady: true })
              return
            case 'test_connection':
              Object.assign(window, { connectionSource: args.fields.ANTIGRAVITY_SOURCE })
              return
            case 'finish_login':
              Object.assign(window, { savedLogin: args.provider })
              return
            case 'place_details':
              return true
            case 'reset_post':
              Object.assign(window, { openedResetPost: true })
              return
            case 'plugin:event|unlisten':
              return
            case 'plugin:event|listen':
              ;(handlers[args.event] ??= []).push(args.handler)
              return args.handler
            case 'notices':
              return {}
            case 'configuration':
              return structuredClone(config)
            case 'snapshots':
              return snapshots
            case 'account_options':
              if (sessionStorage.getItem('fail-pin')) throw '无法保存设置'
              Object.assign(accounts.find((a) => a.id === args.id)!, args)
              if (!accounts.some((a) => a.id === prefs.active && a.pinned))
                prefs.active = accounts.find((a) => a.pinned)?.id || ''
              emit('configuration', structuredClone(config))
              return
            case 'save_preferences':
              Object.assign(prefs, args.patch)
              if (args.patch.task_monitor && !prefs.task_monitor.codex.enabled) tasks = []
              sessionStorage.setItem('saved-prefs', JSON.stringify(prefs))
              emit('configuration', structuredClone(config))
              return
            case 'billing_history':
              return {
                at: Date.now() / 1000,
                days: args.id === 'workbuddy' && sessionStorage.getItem('empty-credit') ? {} : annual,
                activity: allPlatforms
                  ? { [new Date().toLocaleDateString('sv-SE')]: activity }
                  : undefined,
                expires: Date.now() / 1000 + 19 * 86400,
                minutes: {},
                stats: {
                  ...(allPlatforms ? { current_streak_days: 7 } : {}),
                  lifetime_tokens: 33545262272,
                  peak_daily_tokens: 3904345000,
                  longest_running_turn_sec: 55740,
                },
                unit: '',
                stale: false,
              }
            case 'local_report':
              if (args.filter.record_page != null)
                ((window as any).recordPages ??= []).push(args.filter.record_page)
              return {
                activity:
                  args.filter?.activity && args.filter.start === new Date().toLocaleDateString('sv-SE')
                    ? activity
                    : [],
                files: 12,
                issues: 0,
                grouped:
                  args.filter.group === 'day'
                    ? { codex: { '2026-12-14': total } }
                    : args.filter.group === 'session'
                      ? { codex: { 'session-a': total } }
                      : args.filter.group === 'daily_model'
                        ? { '2026-12-14': { sample: total } }
                        : undefined,
                models: ['sample'],
                projects: ['notes'],
                totals: total,
                daily,
                records: [
                  {
                    at: Date.now(),
                    provider: 'codex',
                    model: 'sample',
                    total: 1500,
                    duration: 1000,
                    output: 10,
                  },
                ],
                by_model: { sample: total },
                by_project: { notes: total },
                minutes: { 0: total },
              }
            case 'export_usage':
              return true
            case 'rendered':
              return false
            case 'clear_history':
              sessionStorage.setItem('cleared', JSON.stringify(args))
              return
            case 'data_location':
              return { current: 'C:/example/data', error: '' }
            case 'pet_state':
              return { roles: ['whale'], version: '0.3.2', active: false }
            case 'task_extension':
              return sessionStorage.getItem('task-extension') ?? 'missing'
            case 'task_hook_positions':
              return [
                ['UserPromptSubmit', 3],
                ['PermissionRequest', 2],
                ['PostToolUse', 3],
                ['Stop', 3],
              ]
            case 'change_task_extension': {
              const repairing = args.install && sessionStorage.getItem('task-extension') === 'repair'
              const state = args.install ? 'checking' : 'missing'
              sessionStorage.setItem('task-extension', state)
              if (!repairing) setMonitoring(false, args.install)
              return state
            }
            case 'task_snapshot':
              return structuredClone(tasks)
            case 'apply_surface':
              return args.glass ? 'glass' : 'solid'
            case 'window_dragging':
              return false
            case 'plugin:window|start_dragging': {
              // 只模拟系统拖动的落点，默认距右侧 18px，由组件负责实际吸附。
              const detail = (window as any).dragEnd ?? { x: 1844, y: 230 }
              window.dispatchEvent(new CustomEvent('fixture-move', { detail }))
              return
            }
            case 'plugin:window|available_monitors':
              return [monitor]
            case 'plugin:window|current_monitor':
              return monitor
            case 'plugin:window|outer_position':
            case 'plugin:window|outer_size':
              return { ...bounds }
            case 'plugin:window|set_position':
              Object.assign(bounds, args.value.position)
              return
            case 'plugin:window|set_size':
              Object.assign(bounds, args.value.size)
              // 与原生窗口相同，短内容按最小高度显示，不能沿用上个平台的窗口高度。
              if (args.label === 'main' && (window as any).fitFixture) {
                bounds.height = Math.max(252, args.value.size.height)
                await (window as any).fitFixture(bounds.height)
              }
              return
            case 'panel_visible':
              return false
            case 'show_panel':
              ;((window as any).opened ??= []).push(prefs.active)
              return
            case 'collapse_panel':
            case 'prepare_details':
            case 'compact_menu':
            case 'localize_tray':
            case 'start_login':
            case 'cancel_login':
            case 'scan_usage':
            case 'refresh':
              return
            default:
              if (!cmd.startsWith('plugin:')) throw new Error('unexpected ' + cmd)
          }
        },
      },
    })
  }, empty)
  await page.goto('/' + (floating ? '#floating' : ''), { waitUntil: 'domcontentloaded' })
  return issues
}
test('compact platform overview', async ({ page }, info) => {
  const issues = await launch(page)
  await expect(page.locator('.hero strong')).toHaveText('82%')
  await expect(page.locator('.trend .weekly button')).toHaveCount(7)
  await expect(page.locator('.statistics')).toContainText('335.5亿')
  await expect(page.locator('.heatmap button')).toHaveCount(53 * 7)
  await expect.poll(() => page.locator('.year-scroll').evaluate((el) => el.scrollLeft > 0)).toBe(true)
  await expect(page.locator('aside')).toHaveCount(0)
  await page.screenshot({ path: info.outputPath('codex.png') })
  await page.locator('.heatmap .today').hover()
  await expect(page.getByRole('tooltip')).toContainText('Token')
  const calendar = page.locator('.year-scroll')
  const offset = () => calendar.evaluate((el) => el.scrollLeft)
  const end = await offset()
  await calendar.hover()
  await page.mouse.wheel(0, -80)
  await expect.poll(offset).toBeLessThan(end)
  const beforeDrag = await offset()
  const rect = (await calendar.boundingBox())!
  await page.mouse.move(rect.x + 80, rect.y + 40)
  await page.mouse.down()
  await page.mouse.move(rect.x + 125, rect.y + 40, { steps: 5 })
  await page.mouse.up()
  await expect.poll(offset).toBeLessThan(beforeDrag - 30)
  await page.mouse.move(2, 2)
  expect(await page.locator('main').evaluate((el) => el.scrollHeight <= el.clientHeight + 1)).toBe(true)
  await page.locator('.weekly button').last().click()
  await expect(page.getByLabel('来源')).toHaveValue('codex')
  await expect(page.getByText('恢复筛选')).toBeVisible()
  await page.getByText('返回面板').click()
  await page.locator('.chip-row button.chip').nth(1).click()
  await expect(page.locator('.hero strong')).toHaveText('64%')
  await page.screenshot({ path: info.outputPath('claude.png') })
  await page.keyboard.press('Control+k')
  await page.screenshot({ path: info.outputPath('picker.png') })
  await page.getByPlaceholder('搜索 AI 平台').fill('Cursor')
  await expect(page.locator('dialog .provider-entry')).toHaveCount(1)
  await page.locator('dialog .switch').click()
  await page.getByText('编辑', { exact: true }).click()
  await expect(page.locator('.titlebar h1')).toHaveText('账户连接')
  await expect(page.getByText('Cursor 存储目录')).toBeVisible()
  await page.getByText('高级设置').click()
  await expect(page.getByText('Cursor 存储目录')).toHaveCount(0)
  await page.keyboard.press('Escape')
  await page.keyboard.press('Escape')
  await expect(page.locator('.chip-row .chip')).toHaveCount(4)
  await page.getByRole('button', { name: '管理平台' }).click()
  await page.locator('.provider-entry .identity').filter({ hasText: 'DeepSeek' }).click()
  await expect(page.locator('.hero strong')).toHaveText('¥1.34')
  await page.screenshot({ path: info.outputPath('deepseek.png') })
  expect(issues).toEqual([])
})
test('platform list and header share a persistent order without changing the selection', async ({
  page,
}, info) => {
  const issues = await launch(page)
  const chips = page.locator('.chip-scroll .chip')
  const entries = page.locator('.provider-entry .identity strong')
  const names = ['Codex', 'Claude Code', 'Cursor', 'Gemini', 'DeepSeek']
  await expect(chips).toHaveText(names)
  await page.keyboard.press('Control+k')
  await page
    .locator('[data-entry="cursor"] .grip')
    .dragTo(page.locator('.provider-entry[data-entry="codex"] .identity'))
  const moved = ['Cursor', 'Codex', 'Claude Code', 'Gemini', 'DeepSeek']
  await expect(chips).toHaveText(moved)
  await expect(entries.first()).toHaveText('Cursor')
  await expect(page.locator('.chip.selected')).toHaveText('Codex')
  await page.screenshot({ path: info.outputPath('sorted.png') })
  await page.getByRole('checkbox', { name: 'Claude 显示' }).uncheck()
  await expect(chips).toHaveText(moved.filter((x) => x !== 'Claude Code'))
  await page.keyboard.press('Escape')
  await chips.nth(0).dragTo(chips.nth(1))
  await expect(chips).toHaveText(['Codex', 'Cursor', 'Gemini', 'DeepSeek'])
  await expect(page.locator('.chip.selected')).toHaveText('Codex')
  await page.keyboard.press('Control+k')
  await page.getByRole('checkbox', { name: 'Claude 显示' }).check()
  await expect(chips).toHaveText(['Codex', 'Cursor', 'Claude Code', 'Gemini', 'DeepSeek'])
  const search = page.getByPlaceholder('搜索 AI 平台')
  await search.fill('编程')
  await expect(entries).toHaveText(['Codex', 'Claude'])
  await search.press('ArrowDown')
  await page.keyboard.press('Alt+ArrowDown')
  await expect(chips).toHaveText(['Claude Code', 'Cursor', 'Codex', 'Gemini', 'DeepSeek'])
  await search.fill('谷歌 agy')
  await expect(entries).toHaveText(['Gemini'])
  await search.press('Control+d')
  await expect(chips).toHaveCount(4)
  await search.press('Control+d')
  await expect(chips).toHaveCount(5)
  await page.keyboard.press('Escape')
  await page.reload()
  await expect(chips).toHaveText(['Claude Code', 'Cursor', 'Codex', 'Gemini', 'DeepSeek'])
  await page.locator('.chip-row').hover()
  await page.getByTitle('向右滚动').click()
  await expect(chips.nth(3)).toHaveCSS('opacity', '1')
  expect(issues).toEqual([])
})
test('unconnected shortcuts and ring-only order survive rearranging', async ({ page }) => {
  const issues = await launch(page)
  await page.keyboard.press('Control+k')
  await page.getByRole('checkbox', { name: 'MiMo 显示' }).check()
  await page.getByRole('checkbox', { name: 'OpenAI API 显示' }).check()
  await page
    .locator('[data-entry="add-openai"] .grip')
    .dragTo(page.locator('.provider-entry[data-entry="add-mimo"] .identity'))
  const chips = page.locator('.chip-scroll .chip')
  await expect(chips).toHaveText([
    'Codex',
    'Claude Code',
    'Cursor',
    'Gemini',
    'DeepSeek',
    'OpenAI API',
    'MiMo',
  ])
  await page.keyboard.press('Escape')
  await page.setViewportSize({ width: 58, height: 526 })
  await page.goto('/#floating')
  await page.reload()
  await page.evaluate(() =>
    window.dispatchEvent(new CustomEvent('fixture-style', { detail: 'light_ring' })),
  )
  const buttons = page.locator('.rail button')
  await expect(buttons).toHaveCount(7)
  await page.mouse.move(28, 45)
  await page.mouse.down()
  await expect(buttons.first()).toHaveClass(/moving/)
  await page.mouse.move(28, 117, { steps: 6 })
  await page.mouse.up()
  await expect(buttons.first().locator('img')).toHaveClass(/claude/)
  await page.goto('/')
  await page.reload()
  await expect(chips.first()).toHaveText('Codex')
  expect(issues).toEqual([])
})
test('the Pro Lite API row opens organization settings and can return', async ({ page }) => {
  const issues = await launch(page)
  await expect(page.locator('.hero strong')).toHaveText('82%')
  await page.evaluate(() =>
    window.dispatchEvent(
      new CustomEvent('fixture-reading', {
        detail: [
          'codex',
          { revision: 'codex', data: { plan: 'prolite', windows: [], metrics: {}, currency: 'USD' } },
        ],
      }),
    ),
  )
  await page.locator('.api-row button').click()
  await expect(page.locator('.source button').first()).toContainText('OpenAI API')
  const auth = page.getByLabel('Authorization', { exact: true })
  const org = page.getByLabel('OpenAI-Organization', { exact: true })
  await auth.fill('Bearer manual')
  await org.fill('org-manual')
  await page.getByText('浏览器授权…', { exact: true }).click()
  await expect(auth).toBeDisabled()
  await page.getByText('手动填写', { exact: true }).click()
  await expect(auth).toHaveValue('Bearer manual')
  await expect(org).toHaveValue('org-manual')
  await page.getByText('测试连接', { exact: true }).click()
  await expect(page.getByText('验证通过', { exact: true })).toBeVisible()
  await page.getByText('浏览器授权…', { exact: true }).click()
  await page.getByText('验证并保存', { exact: true }).click()
  await expect.poll(() => page.evaluate(() => (window as any).savedLogin)).toBe('openai')
  expect(issues).toEqual([])
})
test('OpenAI browser reads only the displayed billing balance', async ({ page }) => {
  const script = readFileSync('src-tauri/src/login/openai-balance.js', 'utf8')
  await page.route('https://platform.openai.com/**', (route) =>
    route.fulfill({ contentType: 'text/html', body: '<body></body>' }),
  )
  await page.goto('https://platform.openai.com/settings/organization/billing/overview')
  for (const [text, amount] of [
    ['Credit balance\n$1,234.56\nAuto recharge\n$10', 1234.56],
    ['Credit balance\n$0.00', 0],
    ['Credit balance\nAuto recharge\n$10', null],
    ['Monthly spend\n$20', null],
  ] as const) {
    await page.evaluate((value) => (document.body.innerText = value), text)
    expect(await page.evaluate(script)).toBe(amount)
  }
})
test('failed visibility writes roll back, stale notifications never open another account', async ({
  page,
}) => {
  const issues = await launch(page)
  await page.keyboard.press('Control+k')
  const toggle = page.getByRole('checkbox', { name: 'Claude 显示' })
  await expect(toggle).toBeChecked()
  await page.evaluate(() => sessionStorage.setItem('fail-pin', '1'))
  await toggle.click()
  await expect(page.getByRole('status')).toHaveText('无法保存设置')
  await expect(toggle).toBeChecked()
  await page.keyboard.press('Escape')
  const notice = (revision: string) =>
    page.evaluate(
      (rev) =>
        window.dispatchEvent(new CustomEvent('fixture-notice', { detail: ['cursor', rev, true] })),
      revision,
    )
  await notice('old')
  await expect(page.locator('.chip.selected')).toHaveText('Codex')
  await notice('cursor')
  await expect(page.locator('.source button').first()).toContainText('Cursor')
  expect(issues).toEqual([])
})
test('return from daily chart restores the previous local filter', async ({ page }) => {
  const issues = await launch(page)
  await page.getByTitle('切换视图').click()
  await page.getByText('本机统计').click()
  await page.getByLabel('来源').selectOption('claude')
  await page.getByLabel('日期', { exact: true }).selectOption('30')
  await page.getByPlaceholder('筛选项目').fill('notes')
  await page.getByText('返回面板').click()
  await page.locator('.weekly button').last().click()
  await expect(page.getByLabel('来源')).toHaveValue('codex')
  await page.getByText('恢复筛选').click()
  await expect(page.getByLabel('来源')).toHaveValue('claude')
  await expect(page.getByLabel('日期', { exact: true })).toHaveValue('30')
  await expect(page.getByPlaceholder('筛选项目')).toHaveValue('notes')
  expect(issues).toEqual([])
})
test('display switches control collection and hidden accounts remain manageable', async ({ page }) => {
  const issues = await launch(page)
  await page.getByTitle('设置', { exact: true }).click()
  await page.locator('.home-link').filter({ hasText: '采集与提醒' }).click()
  await expect(page.getByText('仅自动采集已连接且开启“显示”的账户。')).toBeVisible()
  await expect(page.getByText('后台采集')).toHaveCount(0)
  await expect(page.getByRole('checkbox')).toHaveCount(0)
  await page.keyboard.press('Escape')
  await page.keyboard.press('Escape')
  await page.keyboard.press('Control+k')
  const display = (name: string) => page.getByRole('checkbox', { name: name + ' 显示' })
  await display('Codex').uncheck()
  await expect(page.locator('.chip.selected')).toHaveText('Claude Code')
  for (const name of ['Claude', 'Cursor', 'Gemini', 'DeepSeek']) await display(name).uncheck()
  await page.keyboard.press('Escape')
  await expect(page.getByText('所有账户均已隐藏')).toBeVisible()
  await expect(page.locator('.statusbar')).toContainText('已停止采集')
  await expect(page.getByTitle('刷新', { exact: true })).toBeDisabled()
  await page.locator('.empty button').click()
  await page.locator('[data-entry="antigravity"] .identity').click()
  await expect(page.getByRole('status')).toHaveText('请先打开该账户的“显示”开关')
  await display('Gemini').check()
  await page.keyboard.press('Escape')
  await expect(page.locator('.chip.selected')).toHaveText('Gemini')
  await expect(page.getByTitle('刷新', { exact: true })).toBeEnabled()
  expect(issues).toEqual([])
})
test('a hidden OpenAI API account does not supply the Codex balance row', async ({ page }) => {
  const issues = await launch(page)
  await expect(page.locator('.chip.selected')).toHaveText('Codex')
  await page.evaluate(() => window.dispatchEvent(new Event('fixture-all')))
  await expect(page.locator('.api-row')).toBeVisible()
  await page.keyboard.press('Control+k')
  const display = page.getByRole('checkbox', { name: 'OpenAI API 显示' })
  await display.uncheck()
  await expect(page.locator('.api-row')).toHaveCount(0)
  await display.check()
  await expect(page.locator('.api-row')).toBeVisible()
  expect(issues).toEqual([])
})
test('Gemini account tiers and amount-only quotas remain legible', async ({ page }, info) => {
  const issues = await launch(page)
  await page.keyboard.press('Control+k')
  await page.locator('.identity').filter({ hasText: 'Gemini' }).click()
  await page.evaluate(() =>
    window.dispatchEvent(
      new CustomEvent('fixture-reading', {
        detail: [
          'antigravity',
          {
            revision: 'antigravity',
            data: {
              plan: 'Antigravity Google AI Premium Quota',
              windows: [],
              metrics: { 'Gemini Pro': 145 },
              at: Date.now() / 1000,
            },
          },
        ],
      }),
    ),
  )
  await expect(page.locator('.account-value')).toHaveText('Google AI Premium')
  await expect(page.locator('.hero strong')).toHaveText('145')
  await expect(page.locator('.main-card .progress')).toHaveCount(0)
  await page.screenshot({ path: info.outputPath('gemini.png') })
  await page.getByRole('button', { name: '全部额度' }).click()
  await expect(page.locator('dialog[open]')).toContainText('Gemini Pro')
  await page.keyboard.press('Escape')
  await expect(page.locator('.chip.selected')).toHaveText('Gemini')
  expect(issues).toEqual([])
})
test('title controls and vertical chip movement drag without accidental activation', async ({
  page,
}) => {
  const issues = await launch(page)
  await expect(page.locator('.hero strong')).toHaveText('82%')
  const box = () => page.evaluate(() => (window as any).bounds)
  let x = 0,
    y = 0
  const gap = await page
    .locator('.chip-scroll .chip')
    .first()
    .evaluate((el) => Math.round(el.getBoundingClientRect().right) + 3)
  for (const [sx, sy, dx, dy] of [
    [200, 7, 24, 12],
    [gap, 28, 14, 5],
    [140, 29, 3, 30],
    [355, 28, -22, 14],
    [390, 28, -15, 16],
    [428, 28, -20, 18],
  ]) {
    await page.mouse.move(sx, sy)
    await page.mouse.down()
    await page.mouse.move(sx + dx, sy + dy, { steps: 4 })
    await page.mouse.up()
    x += dx
    y += dy
    await expect.poll(box).toMatchObject({ x, y })
    await expect(page.locator('.chip.selected')).toHaveText('Codex')
    await expect(page.locator('.picker')).not.toBeVisible()
    await expect(page.getByTitle('固定面板')).toHaveAttribute('aria-pressed', 'false')
  }
  await page.getByRole('button', { name: '管理平台' }).click()
  await expect(page.locator('.picker')).toBeVisible()
  expect(issues).toEqual([])
})
test('original compact quota typography and provider-supplied history only', async ({ page }) => {
  const issues = await launch(page)
  await page.setViewportSize({ width: 360, height: 240 })
  await page.goto('/?fixture=details#ring-details')
  await page.waitForFunction(() => !!(window as any).ringReady)
  const card = page.locator('.hover-card')
  async function display(history: number[]) {
    await page.evaluate((h) => {
      const q = {
        title: '7d',
        remaining: 59,
        minutes: 10080,
        reset: Date.now() / 1000 + 439200,
        remaining_history: h,
      }
      const data = { windows: [q], plan: 'prolite', at: Date.now() / 1000, metrics: {} }
      window.dispatchEvent(
        new CustomEvent('fixture-reading', {
          detail: [
            'codex',
            {
              revision: 'codex',
              history: [
                [1, 100],
                [2, 60],
              ],
              data,
            },
          ],
        }),
      )
      window.dispatchEvent(new CustomEvent('fixture-hover', { detail: { id: 'codex', top: 22 } }))
    }, history)
  }
  await display([])
  await expect(card).toContainText('接口数据')
  await expect(card.locator('.metric b')).toHaveText('剩余 59%')
  await expect(card.locator('.metric b')).toHaveCSS('font-size', '18px')
  await expect(card.locator('.gauge')).toHaveCSS('height', '6px')
  await expect(card.locator('svg')).toHaveCount(0)
  await expect(card).toHaveCSS('height', '145px')
  await display([89, 75, 59])
  await expect(card.getByText('每周额度 · 剩余额度历史')).toBeVisible()
  await expect(card.locator('svg')).toHaveCSS('height', '38px')
  await expect(card).toHaveCSS('height', '220px')
  expect(issues).toEqual([])
})
test('Codex preview survives cache expiry until the deadline or a reset', async ({ page }, info) => {
  const issues = await launch(page, true)
  await page.setViewportSize({ width: 360, height: 500 })
  await page.goto('/?fixture=details#ring-details')
  await page.waitForFunction(() => !!(window as any).ringReady)
  const card = page.locator('.hover-card')
  await page.evaluate(() => {
    window.dispatchEvent(new CustomEvent('fixture-prefs', { detail: { reset_news: true } }))
    window.dispatchEvent(new CustomEvent('fixture-hover', { detail: { id: 'codex', top: 22 } }))
  })
  const publish = (detail: Record<string, unknown>) =>
    page.evaluate(
      (detail) => window.dispatchEvent(new CustomEvent('fixture-notices', { detail })),
      detail,
    )
  const now = Date.now() / 1000
  const post = { id: '123', text: 'Reset by tomorrow.', translation: '预计明天前重置。' }
  await publish({ reference: now + 3300, expires: now + 166, post })
  await expect(card).toContainText('公开重置预告')
  await expect(card).toContainText('已预告')
  await expect(card).toContainText(/预计 \d+ 分钟内/)
  await expect(card).toContainText(post.translation)
  await card.screenshot({ path: info.outputPath('reset-preview.png') })
  await card.getByRole('button', { name: /查看原帖/ }).click()
  expect(await page.evaluate(() => (window as any).openedResetPost)).toBe(true)
  await card.getByRole('button', { name: '公告' }).click()
  await expect(card).not.toContainText('公开重置动态暂不可用')
  await publish({ reference: now + 3600, expires: now - 60 })
  await expect(card).toContainText('公开重置预告')
  await expect(card).not.toContainText('公开重置动态暂不可用')
  await publish({ reference: now - 60, expires: now + 300 })
  await expect(card).not.toContainText('公开重置预告')
  await expect(card.getByRole('button', { name: /查看原帖/ })).toHaveCount(0)
  await expect(card).toContainText('公开重置动态暂不可用')
  await publish({ announced: now - 600, reference: now + 3600, expires: now + 300 })
  await expect(card).toContainText('上次公开重置')
  await expect(card).toContainText('公开重置预告')
  await publish({ announced: now - 10, expires: now + 300 })
  await expect(card).toContainText('上次公开重置')
  await expect(card).not.toContainText('公开重置预告')
  expect(issues).toEqual([])
})
test('panel fonts follow the Windows reference and Gemini source stays optional', async ({ page }) => {
  const issues = await launch(page)
  for (const [selector, px] of [
    ['.hero strong', '30px'],
    ['.account-value', '20px'],
    ['.statistics b', '16px'],
    ['.weekly small', '10px'],
    ['.months', '10px'],
    ['.chip-scroll .chip', '13px'],
  ]) {
    await expect(page.locator(selector).first()).toHaveCSS('font-size', px)
    await expect(page.locator(selector).first()).toHaveCSS('font-family', /^"Microsoft YaHei UI"/)
  }
  await page.keyboard.press('Control+k')
  await page.locator('.provider-entry[data-entry="antigravity"]').getByText('编辑').click()
  const select = page.getByLabel('额度来源')
  await expect(select).toHaveValue('')
  for (const source of ['cli', '', 'desktop', '']) {
    await select.selectOption(source)
    await page.getByText('测试连接', { exact: true }).click()
    await expect(page.getByText('验证通过')).toBeVisible()
    expect(await page.evaluate(() => (window as any).connectionSource)).toBe(source)
  }
  expect(issues).toEqual([])
})
test('Codex totals, durations and charts use the language selected in settings', async ({ page }) => {
  const issues = await launch(page)
  await expect(page.locator('.hero strong')).toHaveText('82%')
  for (const [language, total, peak, duration, trend] of [
    ['zh-cn', '335.5亿', '39亿', '15时 29分', '1.6万'],
    ['zh-tw', '335.5億', '39億', '15時 29分', '1.6萬'],
    ['en', '33.5B', '3.9B', '15h 29m', '16K'],
    ['ja', '335.5億', '39億', '15時間29分', '1.6万'],
    ['ko', '335.5억', '39억', '15시간 29분', '1.6만'],
  ]) {
    await page.evaluate(
      (language) => window.dispatchEvent(new CustomEvent('fixture-prefs', { detail: { language } })),
      language,
    )
    const values = page.locator('.statistics b')
    await expect(values).toHaveText([total, peak, duration])
    await expect(page.locator('.trend-values strong')).toHaveText(trend)
    const month = new Date().toLocaleDateString(language, { month: 'short' })
    await expect(page.locator('.months span').last()).toHaveText(month)
    expect(
      await values.evaluateAll((els) =>
        els.filter((el) => el.scrollWidth > el.clientWidth + 1).map((el) => el.textContent),
      ),
    ).toEqual([])
  }
  expect(issues).toEqual([])
})
test('minute chart stacks active periods, speed filters by model and supports navigation', async ({
  page,
}, info) => {
  const issues = await launch(page)
  await page.getByRole('button', { name: '今日分时' }).click()
  const points = page.locator('.activity-plot .slot')
  await expect(points).toHaveCount(24)
  await expect(points.first()).toHaveAttribute('data-minute', '495')
  await expect(page.locator('.legend .push')).toHaveText('42.95万 · 命中 60.7%')
  await expect(points.first().locator('.stack')).toHaveCount(3)
  expect(
    await points
      .first()
      .locator('.stack')
      .first()
      .evaluate((el) => el.getBoundingClientRect().width),
  ).toBeGreaterThan(6)
  await expect(page.locator('.navigator>i')).toHaveCount(34)
  await page.screenshot({ path: info.outputPath('usage.png') })
  await points.first().hover()
  await expect(page.getByRole('tooltip')).toContainText('08:15–08:19')
  await page.screenshot({ path: info.outputPath('usage-tip.png') })
  await page.getByRole('button', { name: '命中缓存' }).click()
  await expect(page.locator('.stack.read')).toHaveCount(0)
  await page.evaluate(() =>
    window.dispatchEvent(new CustomEvent('fixture-prefs', { detail: { minute_chart: 'line' } })),
  )
  await expect(page.locator('.bars path')).toHaveCount(2)
  await page.getByRole('button', { name: '命中缓存' }).click()
  await expect(page.locator('.bars path')).toHaveCount(3)
  await page.screenshot({ path: info.outputPath('usage-line.png') })
  await page.getByRole('button', { name: '速度', exact: true }).click()
  await expect(points).toHaveCount(7)
  await expect(page.locator('.models button').first()).toHaveText('alpha')
  await expect(page.locator('.speed-readout')).toContainText('26.9 t/s')
  await expect(page.locator('.speed-readout')).toContainText('均速 ≈36.2')
  await page.screenshot({ path: info.outputPath('speed.png') })
  await points.last().hover()
  await expect(page.getByRole('tooltip')).toContainText('MA5')
  await expect(page.getByRole('tooltip')).toContainText('0.30s')
  const firstTime = await points.first().getAttribute('data-minute')
  await page.getByRole('slider').press('ArrowLeft')
  expect(await points.first().getAttribute('data-minute')).not.toBe(firstTime)
  await page.getByRole('button', { name: 'beta' }).click()
  await expect(page.getByRole('button', { name: 'beta' })).toHaveAttribute('aria-pressed', 'true')
  await expect(page.locator('.speed-readout')).toContainText('25 t/s')
  await page.getByTitle('前一天').click()
  await expect(page.locator('.empty-plot')).toContainText('输出至少 200 Token')
  await page.getByRole('button', { name: '年度', exact: true }).click()
  await expect(page.locator('.heatmap .today')).toHaveCount(1)
  expect(issues).toEqual([])
})
test('speed uses the last valid request per bucket and weighted daily average', () => {
  const sample = {
    minute: 500,
    read: 430,
    miss: 100,
    output: 500,
    duration: 2000,
    first: 230,
    at: 10,
    model: 'm',
  }
  const data = activitySeries(
    [
      sample,
      { ...sample, at: 12, duration: 10000, output: 1000, first: 12000 },
      { ...sample, at: 13, output: 199 },
      { ...sample, at: 14, duration: 999 },
      { ...sample, at: 15, duration: null },
      { ...sample, minute: 540, model: 'b', duration: 1000, output: 200 },
    ],
    5,
  )
  expect(data.points).toHaveLength(2)
  expect(data.models[0].points).toHaveLength(1)
  expect(data.models[0].points[0]).toMatchObject({ speed: 100, first: null })
  expect(data.models[0].avg).toBe(125)
  expect(data.models[1].points[0].speed).toBe(200)
  expect(data.points[0].output).toBe(2699)
})
test('all provider cards, direct platform navigation and account-specific units', async ({
  page,
}, info) => {
  const issues = await launch(page)
  await expect(page.locator('.hero strong')).toHaveText('82%')
  await page.evaluate(() => window.dispatchEvent(new Event('fixture-all')))
  await expect(page.getByRole('button', { name: '总览', exact: true })).toHaveCount(0)
  await page.evaluate(() =>
    window.dispatchEvent(new CustomEvent('fixture-prefs', { detail: { active: 'claude' } })),
  )
  await expect(page.locator('.chip.selected')).toHaveText('Claude Code')
  const check = async () => {
    const layout = await page.locator('main').evaluate((el) => ({
      id: document.querySelector('.chip.selected')?.getAttribute('data-entry'),
      language: document.documentElement.lang,
      x: el.scrollWidth - el.clientWidth,
      y: el.scrollHeight - el.clientHeight,
      heights: Array.from(el.querySelectorAll('.dashboard>section')).map((e) => e.clientHeight),
    }))
    expect.soft(layout.x, JSON.stringify(layout)).toBeLessThanOrEqual(1)
    expect.soft(layout.y, JSON.stringify(layout)).toBeLessThanOrEqual(1)
    expect
      .soft(
        await page
          .locator('.statistics b')
          .evaluateAll((els) =>
            els.filter((el) => el.scrollWidth > el.clientWidth + 1).map((el) => el.textContent),
          ),
      )
      .toEqual([])
  }
  for (const id of [
    'codex',
    'claude',
    'cursor',
    'antigravity',
    'openai',
    'deepseek',
    'mimo',
    'nayuto',
    'workbuddy',
    'trae',
    'qoder',
  ]) {
    await page.evaluate(
      (active) => window.dispatchEvent(new CustomEvent('fixture-prefs', { detail: { active } })),
      id,
    )
    await expect(page.locator('.chip.selected')).toHaveAttribute('data-entry', id)
    await expect(page.locator('.dashboard')).toBeVisible()
    await page.waitForFunction(
      () =>
        !document
          .getAnimations()
          .some((a) => a.playState === 'running' && a.effect?.getTiming().iterations !== Infinity),
    )
    await expect
      .poll(() =>
        page
          .locator('main')
          .evaluate((el) => el.clientHeight - el.querySelector('.dashboard')!.clientHeight),
      )
      .toBeLessThanOrEqual(8)
    await page.screenshot({ path: info.outputPath(id + '.png') })
    await check()
    for (const language of ['zh-tw', 'ja', 'ko', 'en', 'zh-cn']) {
      await page.evaluate(
        (language) => window.dispatchEvent(new CustomEvent('fixture-prefs', { detail: { language } })),
        language,
      )
      await expect(page.locator('html')).toHaveAttribute('lang', language)
      await check()
    }
    if (id === 'codex') {
      await expect(page.locator('.statistics')).toContainText('7 天')
      await page.getByRole('button', { name: '额度明细', exact: true }).click()
      await expect(page.locator('dialog[open]')).toContainText('15时 29分')
      await page.keyboard.press('Escape')
    }
    if (id === 'antigravity')
      await expect(page.getByRole('button', { name: '全部额度', exact: true })).toBeVisible()
    if (id === 'openai') {
      await expect(page.locator('.balance-value')).toHaveText('$15.60')
      await expect(page.locator('.trend,.activity')).toHaveCount(0)
    }
    if (id === 'workbuddy') await expect(page.locator('.secondary').first()).toContainText('865 / 1,000')
    if (id === 'trae' || id === 'qoder') {
      await expect(page.locator('.hero strong')).toHaveText(id === 'trae' ? '1,234.56' : '300')
      await expect(page.locator('.checkin')).toHaveCount(3)
      await expect(page.locator('.trend,.credit-rank,.statistics')).toHaveCount(0)
    }
    if (['deepseek', 'mimo', 'nayuto'].includes(id)) {
      await page.locator('.trend .segments button').last().click()
      await expect(page.locator('.model-spend')).toContainText('model')
      await page.screenshot({ path: info.outputPath(id + '-models.png') })
      await page.locator('.trend .segments button').first().click()
      await page.getByText('今日分时', { exact: true }).click()
      await expect(page.locator('.activity-plot .slot')).toHaveCount(24)
      // 分时图先渲染，ResizeObserver 随后才调整窗口。沿用原有 1px 容差，等尺寸生效再截图。
      await expect
        .poll(() => page.locator('main').evaluate((el) => el.scrollHeight - el.clientHeight))
        .toBeLessThanOrEqual(1)
      await page.screenshot({ path: info.outputPath(id + '-minute.png') })
      await check()
    }
  }
  expect(issues).toEqual([])
})
test('credit connections use masked fields and explicit verification', async ({ page }, info) => {
  const issues = await launch(page)
  await page.keyboard.press('Control+k')
  await page.getByPlaceholder('搜索 AI 平台').fill('签到')
  await expect(page.locator('.identity strong')).toHaveText(['WorkBuddy', 'TRAE CN', 'Qoder CN'])
  await page.locator('[data-entry="add-trae"] .identity').click()
  await expect(page.getByPlaceholder('X-Cloudide-Session')).toHaveAttribute('type', 'password')
  await page.screenshot({ path: info.outputPath('trae-login.png') })
  await page.getByText('浏览器授权…', { exact: true }).click()
  await page.getByText('验证并保存', { exact: true }).click()
  expect(await page.evaluate(() => (window as any).savedLogin)).toBe('trae')
  await page.keyboard.press('Control+k')
  await page.locator('[data-entry="add-qoder"] .identity').click()
  await expect(page.getByPlaceholder('个人访问令牌（PAT）')).toHaveAttribute('type', 'password')
  await expect(page.getByText('打开 Qoder 令牌设置')).toBeVisible()
  await page.getByText('测试连接', { exact: true }).click()
  await expect(page.getByText('验证通过', { exact: true })).toBeVisible()
  expect(issues).toEqual([])
})
test('manual check-in isolates accounts, handles partial failure and skips hidden accounts', async ({
  page,
}, info) => {
  const issues = await launch(page)
  await expect(page.locator('.hero strong')).toBeVisible()
  await page.evaluate(() => {
    const bridge = (window as any).__TAURI_INTERNALS__
    const original = bridge.invoke
    const calls: string[] = []
    Object.assign(window, { checkins: calls })
    bridge.invoke = async (cmd: string, args: any) => {
      if (cmd !== 'daily_checkin') return original(cmd, args)
      calls.push(args.id + '/' + args.revision)
      if (args.id === 'workbuddy') throw 'AUTH_EXPIRED'
      if (args.id === 'qoder') return { state: 'unavailable' }
      await new Promise<void>((resolve) => window.addEventListener('claimed', () => resolve(), { once: true }))
      return { state: 'claimed', credits: 50 }
    }
    window.dispatchEvent(new Event('fixture-all'))
    window.dispatchEvent(new CustomEvent('fixture-prefs', { detail: { active: 'trae', theme: 'light' } }))
  })
  const calls = () => page.evaluate(() => (window as any).checkins)
  const row = (id: string) => page.locator('.checkin[data-id="' + id + '"]')
  const all = page.getByRole('button', { name: '全部签到' })
  await expect(row('trae')).toContainText('1,234.56 积分')
  await page.keyboard.press('F5')
  expect(await calls()).toEqual([])
  await row('trae').getByText('签到', { exact: true }).click()
  await expect(all).toBeDisabled()
  await page.locator('.chip[data-entry="qoder"]').click()
  await expect(row('trae')).toContainText('签到中')
  await expect(all).toBeDisabled()
  await page.evaluate(() => window.dispatchEvent(new Event('claimed')))
  await expect(row('trae')).toContainText('+50 积分')
  await all.click()
  await expect(row('workbuddy')).toContainText('登录已过期')
  await expect(row('qoder')).toContainText('暂无可领积分')
  expect(await calls()).toEqual(['trae/trae', 'workbuddy/workbuddy', 'qoder/qoder'])
  await page.screenshot({ path: info.outputPath('checkins.png') })
  await page.keyboard.press('Control+k')
  await page.getByRole('checkbox', { name: 'WorkBuddy 显示' }).uncheck()
  await page.keyboard.press('Escape')
  await expect(row('workbuddy')).toHaveCount(0)
  await all.click()
  expect(await calls()).toEqual(['trae/trae', 'workbuddy/workbuddy', 'qoder/qoder', 'qoder/qoder'])
  expect(issues).toEqual([])
})
test('Codex token estimates and public reset notices stay separate', async ({ page }, info) => {
  const issues = await launch(page)
  const hint = page.locator('.main-card .hint')
  await expect(page.locator('.hero strong')).toBeVisible()
  await page.evaluate(() => {
    window.dispatchEvent(
      new CustomEvent('fixture-prefs', { detail: { theme: 'light', forecast: true, reset_news: true } }),
    )
    window.dispatchEvent(
      new CustomEvent('fixture-notices', {
        detail: { announced: Date.now() / 1000 - 200, expires: Date.now() / 1000 + 500 },
      }),
    )
  })
  const read = (status: Record<string, unknown>) =>
    page.evaluate((status) => {
      const at = Date.now() / 1000
      window.dispatchEvent(
        new CustomEvent('fixture-reading', {
          detail: [
            'codex',
            {
              revision: 'codex',
              data: {
                at,
                plan: 'prolite',
                metrics: {},
                windows: [{ title: '7d', remaining: 49, minutes: 10080, reset: at + 432000 }],
              },
              ...status,
            },
          ],
        }),
      )
    }, status)
  await read({ forecast_note: 'sampling' })
  await expect(hint).toContainText('正在积累样本')
  await read({ forecast_note: 'low_spend' })
  await expect(hint).toContainText('降幅不足 2 个百分点')
  await expect(hint).toHaveAttribute('title', /10 分钟/)
  await page.screenshot({ path: info.outputPath('forecast-pending.png') })
  await read({ forecast_note: 'local_usage' })
  await expect(hint).toContainText('缺少同期本机用量')
  await read({ remaining_tokens: 600, forecast_window: '7d' })
  await expect(hint).toHaveText('每周额度 · 约剩 600 Token')
  await read({ remaining_tokens: 245000, forecast_window: '7d' })
  await expect(hint).toHaveText('每周额度 · 约剩 24.5万 Token')
  await page.screenshot({ path: info.outputPath('forecast-ready.png') })
  await page.locator('.quota-detail').click()
  await expect(page.locator('.details .hint')).toHaveText('每周额度 · 约剩 24.5万 Token')
  await page.keyboard.press('Escape')
  await page.evaluate(() =>
    window.dispatchEvent(new CustomEvent('fixture-prefs', { detail: { language: 'en' } })),
  )
  await expect(hint).toContainText('245K tokens left')
  await read({ remaining_tokens: 245000, forecast_window: '7d', error: 'NETWORK_ERROR' })
  await expect(hint).toHaveCount(0)
  await page.evaluate(() =>
    window.dispatchEvent(
      new CustomEvent('fixture-prefs', { detail: { forecast: false, language: 'zh-cn' } }),
    ),
  )
  const reconnect = page.getByRole('button', { name: '重新连接' })
  await read({ error: 'AUTH_EXPIRED' })
  await expect(reconnect).toBeVisible()
  await read({ error: 'NETWORK_TIMEOUT' })
  await expect(page.getByText('离线缓存 · 连接超时')).toBeVisible()
  await expect(reconnect).toHaveCount(0)
  await expect(page.locator('.account-card .bank')).toBeVisible()
  await read({ remaining_tokens: 245000, forecast_window: '7d' })
  await expect(hint).toHaveCount(0)
  await expect(page.locator('.main-card')).not.toContainText('上次公开重置')
  expect(issues).toEqual([])
})
test('single quota, empty credit history and consistent detail buttons', async ({ page }, info) => {
  const issues = await launch(page)
  await expect(page.locator('.hero strong')).toBeVisible()
  await page.evaluate(() => {
    sessionStorage.setItem('empty-credit', '1')
    window.dispatchEvent(new Event('fixture-all'))
    window.dispatchEvent(
      new CustomEvent('fixture-prefs', { detail: { theme: 'light', reset_news: true } }),
    )
    window.dispatchEvent(
      new CustomEvent('fixture-notices', {
        detail: { announced: Date.now() / 1000 - 900, expires: Date.now() / 1000 + 900 },
      }),
    )
    window.dispatchEvent(
      new CustomEvent('fixture-reading', {
        detail: [
          'codex',
          {
            revision: 'codex',
            data: {
              at: Date.now() / 1000,
              plan: 'prolite',
              metrics: {},
              windows: [
                { title: '7d', minutes: 10080, remaining: 50, reset: Date.now() / 1000 + 432000 },
              ],
            },
          },
        ],
      }),
    )
  })
  const heading = page.locator('.account-card .quota-detail')
  const bounds = () =>
    page.locator('main').evaluate((el) => ({
      x: el.scrollWidth - el.clientWidth,
      y: el.scrollHeight - el.clientHeight,
      gap: el.clientHeight - el.querySelector('.dashboard')!.clientHeight,
    }))
  await expect(page.locator('.hero strong')).toHaveText('50%')
  await expect.poll(bounds).toEqual({ x: 0, y: 0, gap: 0 })
  expect((await page.locator('.top-cards').boundingBox())!.height).toBeLessThan(185)
  await expect(page.locator('.year-scroll')).toHaveCSS('scrollbar-width', 'none')
  await page.screenshot({ path: info.outputPath('compact.png') })
  await heading.click()
  await expect(page.locator('.primaryLimit strong')).toHaveText('50%')
  await expect(page.locator('.details dt').first()).toHaveText('累计 Token')
  await expect(page.locator('.details footer')).toContainText('编辑连接')
  await page.mouse.move(1, 1)
  await page.screenshot({ path: info.outputPath('detail.png') })
  await page.keyboard.press('Escape')
  const right = async () => heading.evaluate((el) => el.getBoundingClientRect().right)
  const base = await right()
  for (const active of [
    'antigravity',
    'deepseek',
    'cursor',
    'mimo',
    'nayuto',
    'openai',
    'claude',
    'workbuddy',
  ]) {
    await page.evaluate(
      (active) => window.dispatchEvent(new CustomEvent('fixture-prefs', { detail: { active } })),
      active,
    )
    await expect(page.locator('.chip.selected')).toHaveAttribute('data-entry', active)
    await expect(heading).toBeVisible()
    expect(Math.abs((await right()) - base)).toBeLessThanOrEqual(2)
    if (active === 'antigravity')
      await page.screenshot({ path: info.outputPath('gemini-detail-entry.png') })
  }
  await expect(page.locator('.credits .vacant')).toHaveCount(1)
  await expect(page.locator('.secondary')).toHaveCount(1)
  await expect.poll(bounds).toEqual({ x: 0, y: 0, gap: 0 })
  await page.screenshot({ path: info.outputPath('credit-empty.png') })
  expect(issues).toEqual([])
})
test('ball has continuous motion, antialiasing clearance and skips hidden frames', async ({
  page,
}, info) => {
  await page.setViewportSize({ width: 88, height: 88 })
  const issues = await launch(page, true)
  await page.evaluate(() =>
    window.dispatchEvent(
      new CustomEvent('fixture-reading', {
        detail: [
          'codex',
          {
            revision: 'codex',
            data: {
              at: Date.now() / 1000,
              windows: [{ title: '7d', remaining: 50, minutes: 10080 }],
              metrics: {},
            },
          },
        ],
      }),
    ),
  )
  const liquid = page.locator('.water .liquid')
  await expect(liquid).toBeVisible()
  const initial = await liquid.getAttribute('d')
  await page.screenshot({ path: info.outputPath('ball-a.png'), omitBackground: true })
  await expect.poll(() => liquid.getAttribute('d')).not.toBe(initial)
  await page.waitForTimeout(440)
  await page.screenshot({ path: info.outputPath('ball-b.png'), omitBackground: true })
  const shell = await page.locator('.shell').boundingBox()
  expect(shell!.x).toBeGreaterThan(2.5)
  await page.evaluate(() => window.dispatchEvent(new CustomEvent('fixture-expanded', { detail: true })))
  const hiddenPath = await liquid.getAttribute('d')
  await page.waitForTimeout(150)
  expect(await liquid.getAttribute('d')).toBe(hiddenPath)
  await page.evaluate(() => window.dispatchEvent(new CustomEvent('fixture-expanded', { detail: false })))
  await expect.poll(() => liquid.getAttribute('d')).not.toBe(hiddenPath)
  expect(issues).toEqual([])
})
test('settings scroll is clipped below fixed tabs and resets on switch', async ({ page }, info) => {
  const issues = await launch(page)
  await page.keyboard.press('Control+,')
  await page.locator('.home-link').filter({ hasText: '悬浮与桌宠' }).click()
  await expect(page.getByLabel('悬浮样式').locator('option')).toHaveText(['悬浮球', '细环', '仅托盘'])
  await page.keyboard.press('Escape')
  await page.locator('.home-link').filter({ hasText: '采集与提醒' }).click()
  await page.getByText('提醒规则').click()
  await page.evaluate(() =>
    window.dispatchEvent(
      new CustomEvent('fixture-prefs', {
        detail: {
          theme: 'light',
          alerts: true,
          quiet: true,
          pricing: {
            enabled: true,
            periods: [
              ['09:00', '12:00'],
              ['14:00', '18:00'],
            ],
            weekdays: [0, 1, 2, 3, 4],
            holidays: '',
          },
        },
      }),
    ),
  )
  const tabs = page.locator('.section-tabs')
  const content = page.locator('.settings-content')
  const top = await tabs.boundingBox()
  await content.evaluate((el) => (el.scrollTop = el.scrollHeight))
  expect(await content.evaluate((el) => el.scrollTop)).toBeGreaterThan(0)
  expect((await content.boundingBox())!.y).toBeGreaterThan(top!.y + top!.height)
  expect(await tabs.boundingBox()).toEqual(top)
  await page.screenshot({ path: info.outputPath('scrolled.png') })
  await page.getByText('采集与统计', { exact: true }).click()
  await expect.poll(() => content.evaluate((el) => el.scrollTop)).toBe(0)
  expect(issues).toEqual([])
})
test('usage history requires a valid inclusive range and explicit confirmation', async ({ page }) => {
  const issues = await launch(page)
  await page.getByTitle('设置', { exact: true }).click()
  await page.locator('.home-link').filter({ hasText: '系统与数据' }).click()
  const start = page.getByLabel('开始日期')
  const end = page.getByLabel('结束日期')
  const clear = page.getByRole('button', { name: '清除数据' })
  await expect(clear).toBeDisabled()
  await start.fill('2024-02-29')
  await end.fill('2024-02-28')
  await expect(clear).toBeDisabled()
  await end.fill('2024-02-29')
  await clear.click()
  await expect(start).toBeDisabled()
  await page.getByRole('button', { name: '取消', exact: true }).click()
  expect(await page.evaluate(() => sessionStorage.getItem('cleared'))).toBeNull()
  await end.fill('2024-03-01')
  await clear.click()
  await page.getByRole('button', { name: '确认清除' }).click()
  await expect(clear).toBeDisabled()
  expect(await page.evaluate(() => JSON.parse(sessionStorage.getItem('cleared')!))).toEqual({
    start: '2024-02-29', end: '2024-03-01',
  })
  expect(issues).toEqual([])
})
test('Codex task extension works without an account and keeps notification preferences', async ({
  page,
}, info) => {
  const issues = await launch(page, false, true)
  const monitor = page.getByLabel('启用任务监控', { exact: true })
  const approval = page.getByLabel('审批提醒', { exact: true })
  const completion = page.getByLabel('完成通知', { exact: true })
  const trust = page.locator('.task-trust')
  const positions = page.locator('.hook-position')
  const changeTrust = (state: string, prefsFirst = false) =>
    page.evaluate(
      (detail) => window.dispatchEvent(new CustomEvent('fixture-task-trust', { detail })),
      { state, prefsFirst },
    )
  const openTasks = async () => {
    await page.getByTitle('切换视图').click()
    await page.getByRole('menuitem', { name: '任务监控' }).click()
  }
  await page.getByTitle('设置', { exact: true }).click()
  await expect(page.getByRole('button', { name: '添加连接', exact: true })).toBeVisible()
  await page.locator('.home-link').filter({ hasText: '任务监控' }).click()
  await expect(monitor).toBeDisabled()
  await page.getByRole('button', { name: '安装扩展' }).click()
  await expect(trust).toHaveText('正在检查')
  await changeTrust('pending')
  await expect(trust).toHaveText('等待授权')
  await expect(page.locator('main')).toContainText('授权后自动开启任务监控')
  await expect(page.locator('main')).toContainText('/hooks')
  await expect(page.locator('main')).toContainText('--codex-task-hook')
  await expect(page.locator('main')).toContainText('只信任')
  await expect(page.locator('.hook-positions')).toContainText('TokenMeter')
  await expect(positions).toHaveCount(4)
  await expect(positions.filter({ hasText: 'PermissionRequest' })).toContainText('钩子 2')
  for (const name of ['UserPromptSubmit', 'PostToolUse', 'Stop'])
    await expect(positions.filter({ hasText: name })).toContainText('钩子 3')
  await expect(monitor).toBeDisabled()
  await expect(monitor).not.toBeChecked()
  await expect(approval).toBeDisabled()
  await page.screenshot({ path: info.outputPath('task-monitor-waiting.png') })
  await changeTrust('unavailable')
  await expect(trust).toHaveText('无法检查')
  await page.evaluate(() => sessionStorage.setItem('task-extension', 'disabled'))
  await page.getByRole('button', { name: '刷新', exact: true }).click()
  await expect(trust).toHaveText('已禁用')
  await expect(positions).toHaveCount(4)
  await expect(monitor).toBeDisabled()
  await changeTrust('trusted')
  await expect(trust).toHaveText('已授权')
  await expect(positions).toHaveCount(0)
  await expect(monitor).toBeChecked()
  await expect(approval).not.toBeChecked()
  await approval.check()
  await expect(completion).not.toBeChecked()
  await completion.check()
  await monitor.uncheck()
  await changeTrust('repair')
  await expect(trust).toHaveText('需要更新')
  await expect(monitor).toBeDisabled()
  await expect(page.getByRole('button', { name: '移除扩展' })).toBeVisible()
  await page.screenshot({ path: info.outputPath('task-monitor-repair.png') })
  await page.getByRole('button', { name: '更新钩子' }).click()
  await expect(trust).toHaveText('正在检查')
  await changeTrust('pending')
  await expect(trust).toHaveText('等待授权')
  await expect(positions).toHaveCount(4)
  await expect(page.locator('main')).not.toContainText('授权后自动开启任务监控')
  await changeTrust('trusted')
  await expect(trust).toHaveText('已授权')
  await expect(monitor).not.toBeChecked()
  await expect(approval).toBeDisabled()
  await expect(completion).toBeDisabled()
  await monitor.check()
  await page.keyboard.press('Escape')
  await expect(page.locator('.titlebar h1')).toHaveText('设置')

  await page.reload()
  await openTasks()
  for (const toggle of [monitor, approval, completion]) await expect(toggle).toBeChecked()
  const updated = Math.floor(Date.now() / 1000)
  const send = (state: string) =>
    page.evaluate(
      (detail) => window.dispatchEvent(new CustomEvent('fixture-tasks', { detail })),
      [
        { id: 'one', project: 'notes', state, started: updated - 80, updated },
        { id: 'two', project: 'docs', state: 'running', started: updated - 15, updated },
      ],
    )
  const rows = page.locator('.task-row')
  await send('approval')
  await expect(rows.filter({ hasText: 'notes' })).toContainText('已请求审批')
  await expect(rows.filter({ hasText: 'docs' })).toContainText('运行中')
  await page.screenshot({ path: info.outputPath('task-monitor.png') })
  await send('completed')
  await expect(rows.filter({ hasText: 'notes' })).toContainText('已完成')
  await expect(rows).toHaveCount(2)
  await page.locator('.back').click()
  await expect(page.getByText('连接账户', { exact: true })).toBeVisible()
  await openTasks()
  await expect(rows.filter({ hasText: 'notes' })).toContainText('已完成')
  await monitor.uncheck()
  await expect(rows).toHaveCount(0)
  await monitor.check()
  await expect(page.getByText('暂无进行中的任务')).toBeVisible()
  await expect(rows).toHaveCount(0)
  await page.getByRole('button', { name: '移除扩展' }).click()
  await expect(trust).toHaveText('未安装')
  await expect(monitor).toBeDisabled()
  await expect(monitor).not.toBeChecked()
  await expect(rows).toHaveCount(0)
  await page.getByRole('button', { name: '安装扩展' }).click()
  await expect(trust).toHaveText('正在检查')
  await changeTrust('trusted', true)
  await expect(trust).toHaveText('已授权')
  await expect(monitor).toBeChecked()
  await expect(page.getByText('暂无进行中的任务')).toBeVisible()
  expect(issues).toEqual([])
})
test('original settings navigation', async ({ page }, info) => {
  const issues = await launch(page)
  await page.getByTitle('设置', { exact: true }).click()
  await expect(page.locator('.home-link')).toHaveCount(5)
  await page.screenshot({ path: info.outputPath('settings.png') })
  for (const [key, name] of ['外观', '悬浮与桌宠', '采集与提醒', '系统与数据'].entries()) {
    await page.locator('.home-link').filter({ hasText: name }).click()
    await expect(page.locator('.titlebar h1')).toHaveText(name)
    await page.screenshot({
      path: info.outputPath(['appearance', 'desktop', 'collection', 'system'][key] + '.png'),
    })
    if (key === 1) {
      const style = page.getByLabel('悬浮样式')
      await style.selectOption('light_ring')
      await expect(page.getByText('贴边自动隐藏', { exact: true })).toHaveCount(0)
      await page.getByLabel('圆环颜色跟随主题').uncheck()
      await page.getByLabel('圆环自定义颜色').fill('#778899')
      await page.getByLabel('圆环自定义颜色').blur()
      await expect(page.getByLabel('选择颜色')).toHaveValue('#778899')
      await style.selectOption('ball')
      await expect(page.getByText('贴边自动隐藏', { exact: true })).toBeVisible()
      await page.getByRole('button', { name: '桌宠', exact: true }).click()
      await page.screenshot({ path: info.outputPath('pets.png') })
      await page.getByTitle('新增实例').click()
      await page.getByText('关闭全部桌宠').click()
      await expect(page.getByText('关闭全部桌宠')).toHaveCount(0)
    }
    if (key === 2) {
      await page.getByText('提醒规则').click()
      await page.getByText('低额度提醒', { exact: true }).click()
      await expect(page.getByText('剩余额度阈值', { exact: false })).toBeVisible()
    }
    if (key === 3) {
      for (const lang of ['en', 'zh-tw', 'ja', 'ko', 'zh-cn']) {
        await page.getByLabel('Language').selectOption(lang)
        await expect(page.locator('html')).toHaveAttribute('lang', lang)
        expect(await page.locator('main').evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
      }
    }
    await page.keyboard.press('Escape')
  }
  await page.getByText('管理连接').click()
  await page.screenshot({ path: info.outputPath('connections.png') })
  await page.getByText('管理多账户').click()
  await page.screenshot({ path: info.outputPath('multi.png') })
  await page.keyboard.press('Escape')
  await page.keyboard.press('Escape')
  await page.locator('.home-link').first().click()
  await page.getByText('浅色', { exact: true }).click()
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light')
  await page.keyboard.press('Escape')
  await page.screenshot({ path: info.outputPath('light-settings.png') })
  await page.keyboard.press('Escape')
  await expect(page.locator('.statistics')).toBeVisible()
  await page.screenshot({ path: info.outputPath('light-codex.png') })
  expect(issues).toEqual([])
})
test('local statistics and export', async ({ page }, info) => {
  const issues = await launch(page)
  await page.getByTitle('切换视图').click()
  await page.getByText('本机统计').click()
  await expect(page.locator('.points button')).toHaveCount(7)
  await page.screenshot({ path: info.outputPath('stats.png') })
  await page.getByText('分组汇总').click()
  await page.getByLabel('分组', { exact: true }).selectOption('by_project')
  await expect(page.locator('tbody')).toContainText('notes')
  await page.getByLabel('分组', { exact: true }).selectOption('day')
  await expect(page.locator('tbody')).toContainText('2026-12-14')
  await page.getByLabel('分组', { exact: true }).selectOption('session')
  await expect(page.locator('tbody')).toContainText('session-a')
  await page.getByText('趋势', { exact: true }).click()
  await page.getByLabel('图表', { exact: true }).selectOption('daily')
  await expect(page.locator('.local-legend')).toContainText('sample')
  await page.getByText('用量记录').click()
  await expect(page.locator('tbody')).toContainText('sample')
  const pager = page.locator('.analytics .table + .row')
  for (const value of ['notes', '']) {
    await pager.getByRole('button').last().click()
    await expect(pager).toContainText('2 / 2')
    await page.getByPlaceholder('筛选项目').fill(value)
    await expect(pager).toContainText('1 / 2')
  }
  expect(await page.evaluate(() => (window as any).recordPages)).toEqual([0, 1, 0, 1, 0])
  await page.getByText('日志与导出').click()
  await page.getByText('导出 Excel').click()
  await expect(page.getByRole('status')).toContainText('已导出')
  expect(issues).toEqual([])
})
test('connection verification and isolated sign in', async ({ page }, info) => {
  const issues = await launch(page)
  await page.keyboard.press('Control+k')
  await page.locator('.provider-entry .identity').filter({ hasText: 'MiMo' }).click()
  await page.screenshot({ path: info.outputPath('mimo.png') })
  await page.getByText('浏览器授权…', { exact: true }).click()
  await expect(page.getByText('验证并保存', { exact: true })).toBeVisible()
  await page.getByText('手动填写', { exact: true }).click()
  await page.getByText('测试连接', { exact: true }).click()
  await expect(page.getByText('验证通过', { exact: true })).toBeVisible()
  expect(issues).toEqual([])
})
test('悬浮球和细环各自保留位置，展开面板并切换样式时不串位', async ({ page }) => {
  await page.setViewportSize({ width: 88, height: 420 })
  const issues = await launch(page, true)
  const move = (x: number, y: number) =>
    page.evaluate((detail) => window.dispatchEvent(new CustomEvent('fixture-move', { detail })), {
      x,
      y,
    })
  const toggle = (expanded: boolean, style: string) =>
    page.evaluate(
      ({ expanded, style }) => {
        window.dispatchEvent(new CustomEvent('fixture-expanded', { detail: expanded }))
        window.dispatchEvent(new CustomEvent('fixture-style', { detail: style }))
      },
      { expanded, style },
    )
  const pos = () => page.evaluate(() => (window as any).bounds)
  const saved = () =>
    page.evaluate(() =>
      ['floating', 'rail'].map((key) => localStorage.getItem('tokenmeter.window.' + key)),
    )
  await expect.poll(pos).toMatchObject({ width: 88, x: 1796 })
  await move(410, 200)
  await expect.poll(saved).toEqual(['[410,200]', null])
  await toggle(true, 'light_ring')
  await toggle(false, 'light_ring')
  await expect.poll(pos).toMatchObject({ width: 58 })
  await move(1858, 240)
  await expect.poll(saved).toEqual(['[410,200]', '[1862,240]'])
  for (const style of ['ball', 'light_ring', 'ball', 'light_ring']) {
    await toggle(true, style)
    await toggle(false, style)
    await expect
      .poll(pos)
      .toMatchObject(style === 'ball' ? { x: 410, y: 200, width: 88 } : { x: 1862, y: 240, width: 58 })
    await expect.poll(saved).toEqual(['[410,200]', '[1862,240]'])
  }
  expect(issues).toEqual([])
})
test('OpenAI 余额环仅在 Codex 可用时打开它', async ({ page }) => {
  await page.setViewportSize({ width: 58, height: 720 })
  const issues = await launch(page, true)
  await expect(page.locator('.ball')).toBeVisible()
  await page.evaluate(() => {
    window.dispatchEvent(new Event('fixture-all'))
    window.dispatchEvent(
      new CustomEvent('fixture-prefs', { detail: { active: 'claude', floating: 'light_ring' } }),
    )
  })
  const api = page.locator('.rail button').filter({ has: page.locator('img.openai') })
  for (const enabled of [false, true]) {
    await page.evaluate(
      (detail) => window.dispatchEvent(new CustomEvent('fixture-codex-visible', { detail })),
      enabled,
    )
    await expect(page.locator('.rail img.codex')).toHaveCount(Number(enabled))
    await api.click()
    await expect
      .poll(() => page.evaluate(() => (window as any).opened || []))
      .toEqual(enabled ? ['codex'] : [])
  }
  expect(issues).toEqual([])
})
test('floating views', async ({ page }, info) => {
  await page.setViewportSize({ width: 88, height: 88 })
  const issues = await launch(page, true)
  await expect(page.locator('.water')).toBeVisible()
  await expect(page.locator('.water .labels').first()).toContainText('82%')
  await expect(page.locator('.secondary-ring')).toHaveCount(1)
  await page.screenshot({ path: info.outputPath('float-ball.png'), omitBackground: true })
  await page.setViewportSize({ width: 58, height: 386 })
  await page.evaluate(() =>
    window.dispatchEvent(new CustomEvent('fixture-style', { detail: 'light_ring' })),
  )
  await expect(page.locator('.rail button')).toHaveCount(5)
  await page.mouse.move(27, 36)
  await page.mouse.down()
  await page.mouse.move(39, 36, { steps: 3 })
  await page.mouse.up()
  await expect(page.locator('.rail.right button')).toHaveCount(5)
  await expect(page.locator('.rail button').first().locator('circle')).toHaveCount(4)
  const box = () => page.evaluate(() => (window as any).bounds)
  await expect.poll(box).toMatchObject({ x: 1862, y: 230, width: 58, height: 386 })
  await expect(page.locator('.rail')).toHaveCSS('clip-path', /^polygon/)
  await page.screenshot({ path: info.outputPath('float-rings.png'), omitBackground: true })
  await page.clock.install()
  await page.locator('.rail').dispatchEvent('pointerleave')
  await page.clock.fastForward(1000)
  expect(await box()).toMatchObject({ x: 1862 })
  await page.evaluate(() => window.dispatchEvent(new CustomEvent('fixture-pins', { detail: 2 })))
  await expect.poll(box).toMatchObject({ x: 1862, height: 176 })
  await page.evaluate(() =>
    window.dispatchEvent(new CustomEvent('fixture-move', { detail: { x: 19, y: 100 } })),
  )
  await expect(page.locator('.rail.left')).toBeVisible()
  await expect.poll(box).toMatchObject({ x: 0, height: 176 })
  await page.evaluate(() =>
    window.dispatchEvent(new CustomEvent('fixture-move', { detail: { x: 21, y: 100 } })),
  )
  await expect.poll(box).toMatchObject({ x: 21, height: 148 })
  expect(issues).toEqual([])
})
test('细环拖到顶部横排，可长按排序，切换样式后仍贴顶，拖离恢复竖排', async ({ page }, info) => {
  await page.setViewportSize({ width: 58, height: 386 })
  const issues = await launch(page, true)
  const box = () => page.evaluate(() => (window as any).bounds)
  const buttons = page.locator('.rail button')
  const style = (value: string) =>
    page.evaluate((detail) => window.dispatchEvent(new CustomEvent('fixture-style', { detail })), value)
  async function dragTo(y: number) {
    await page.evaluate((y) => {
      ;(window as any).dragEnd = { x: 700, y }
    }, y)
    await buttons.first().hover()
    await page.mouse.down()
    await buttons.nth(1).hover()
    await page.mouse.up()
  }
  await expect(page.locator('.ball')).toBeVisible()
  await style('light_ring')
  await expect.poll(box).toMatchObject({ width: 58, height: 386 })
  await dragTo(18)
  await expect(page.locator('.rail.top button')).toHaveCount(5)
  await expect.poll(box).toMatchObject({ y: 0, width: 346, height: 78 })
  const pinned = await box()
  expect(pinned.x).toBeLessThanOrEqual(700)
  expect(pinned.x + pinned.width).toBeGreaterThan(700)
  await page.setViewportSize({ width: pinned.width, height: pinned.height })
  await expect(buttons.last().locator('b')).toBeInViewport({ ratio: 1 })
  await page.screenshot({ path: info.outputPath('float-rings-top.png'), omitBackground: true })
  await buttons.first().hover()
  await page.mouse.down()
  await expect(buttons.first()).toHaveClass(/moving/)
  await buttons.nth(1).hover()
  await page.mouse.up()
  await expect(buttons.first().locator('img')).toHaveClass(/claude/)
  await style('ball')
  await expect.poll(box).toMatchObject({ width: 88, height: 88 })
  await style('light_ring')
  await expect.poll(box).toEqual(pinned)
  await dragTo(180)
  await expect.poll(box).toMatchObject({ y: 180, width: 58, height: 358 })
  await page.setViewportSize({ width: 58, height: 358 })
  await expect(page.locator('.rail.top')).toHaveCount(0)
  await expect(buttons.last().locator('b')).toBeInViewport({ ratio: 1 })
  expect(await page.evaluate(() => (window as any).opened || [])).toEqual([])
  expect(issues).toEqual([])
})
test('rail outline, pinned width and scaled work area', () => {
  const area = { position: { x: -1920, y: -100 }, size: { width: 1920, height: 1080 } }
  const place = (x: number, width = 58, count = 5) =>
    railPlacement(area, 1.5, { x, y: 900 }, 87, width, count)
  expect(place(-117)).toEqual({ edge: 'right', x: -87, y: 401, width: 87, height: 579 })
  expect(place(-118).edge).toBe('')
  expect(place(-99, 40)).toMatchObject({ edge: 'right', x: -60, width: 60 })
  expect(place(-87, 40)).toMatchObject({ edge: 'right', x: -60, width: 60 })
  expect(place(-1890, 58, 20)).toMatchObject({ edge: 'left', x: -1920, y: -52, height: 1032 })
  const right = railOutline(58, 386, 'right')
  const left = railOutline(58, 386, 'left')
  expect(right[0]).toEqual([1, 0])
  expect(right.at(-1)).toEqual([1, 1])
  expect(left).toEqual(right.map(([x, y]) => [1 - x, y]))
  expect(railOutline(58, 358, '').every(([x, y]) => x > 0 && x < 1 && y > 0 && y < 1)).toBe(true)
})
test('panel glass can be switched and retains independent theme levels', async ({ page }) => {
  const issues = await launch(page)
  await page.getByTitle('设置', { exact: true }).click()
  await page.locator('.home-link').filter({ hasText: '外观' }).click()
  const control = page.getByLabel('使用系统磨砂')
  const slider = page.getByRole('slider', { name: /背景不透明度/ })
  await expect(control).toBeChecked()
  await slider.press('Home')
  await expect(slider).toHaveValue('70')
  const alpha = () =>
    page.evaluate(() => Number(document.documentElement.style.getPropertyValue('--surface-alpha')))
  await expect.poll(alpha).toBeCloseTo(143 / 255, 3)
  await control.uncheck()
  await expect.poll(alpha).toBe(1)
  await control.check()
  await expect.poll(alpha).toBeCloseTo(143 / 255, 3)
  await page.getByText('浅色', { exact: true }).click()
  await expect(slider).toHaveValue('100')
  await expect.poll(alpha).toBeCloseTo(214 / 255, 3)
  await page.getByText('深色', { exact: true }).click()
  await expect(slider).toHaveValue('70')
  expect(issues).toEqual([])
})
test('stale results and unrelated weekly windows never replace the current pair', async ({ page }) => {
  await page.setViewportSize({ width: 88, height: 88 })
  const issues = await launch(page, true)
  await expect(page.locator('.water .labels').first()).toContainText('82%')
  await page.evaluate(() => {
    window.dispatchEvent(
      new CustomEvent('fixture-reading', {
        detail: [
          'codex',
          {
            revision: 'codex',
            data: {
              windows: [
                { title: 'Gemini · 5h', minutes: 300, remaining: 60 },
                { title: 'Claude/GPT · 7d', minutes: 10080, remaining: 30 },
              ],
            },
          },
        ],
      }),
    )
  })
  await expect(page.locator('.water .labels').first()).toContainText('60%')
  await expect(page.locator('.secondary-ring')).toHaveCount(0)
  await page.evaluate(() =>
    window.dispatchEvent(
      new CustomEvent('fixture-reading', {
        detail: [
          'codex',
          {
            revision: 'old',
            data: { windows: [{ title: '5h', remaining: 7 }] },
          },
        ],
      }),
    ),
  )
  await expect(page.locator('.water .labels').first()).toContainText('60%')
  expect(issues).toEqual([])
})
