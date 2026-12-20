import { expect, test, type Page } from '@playwright/test'
import { readFileSync } from 'node:fs'
import { activitySeries } from '../src/activity'
import { railOutline, railPlacement } from '../src/railGeometry'

async function launch(page: Page, floating = false, empty = false, tasksAvailable = false) {
  if (!floating)
    await page.exposeFunction('fitFixture', (height: number) =>
      page.setViewportSize({ width: 460, height }),
    )
  const issues: string[] = []
  page.on('pageerror', (e) => issues.push(e.message))
  // 测试桥只在 Playwright 注入，发布包内无预览账户或随机读数。
  await page.addInitScript(({ empty, tasksAvailable }) => {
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
      task_monitor: {
        codex: { enabled: false, auto_enable: false, approval: false, completion: false },
        sources: {} as Record<string, { enabled: boolean; approval: boolean; completion: boolean }>,
      },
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
    window.addEventListener('fixture-dock', (e) => emit('rail-dock', (e as CustomEvent).detail))
    window.addEventListener('fixture-dock-target', (e) => emit('dock-target', (e as CustomEvent).detail))
    window.addEventListener('fixture-navigate', (e) => emit('navigate', (e as CustomEvent).detail))
    window.addEventListener('fixture-reading', (e) => emit('reading', (e as CustomEvent).detail))
    let tasks: { provider?: string }[] = []
    window.addEventListener('fixture-tasks', (e) => {
      tasks = (e as CustomEvent).detail
      emit('task_snapshot', structuredClone(tasks))
    })
    function setMonitoring(enabled: boolean, auto_enable = false) {
      tasks = tasks.filter((task) => task.provider && task.provider !== 'codex')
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
    window.addEventListener('fixture-checkin', (e) => {
      const { id, ...receipt } = (e as CustomEvent).detail
      const period = Math.floor((Date.now() + (id === 'qoder' ? -2 : 8) * 3600000) / 86400000)
      Object.assign(accounts.find((a) => a.id === id)!, {
        checkin: { period, auto_attempted: true, ...receipt },
      })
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
      if (sessionStorage.getItem('overview-example')) {
        for (const a of accounts) a.pinned = ['codex', 'deepseek', 'workbuddy', 'openai'].includes(a.id)
        snapshots.codex.data.windows = [{ title: '7d', remaining: 24, reset: Date.now() / 1000 + 560000 }]
        snapshots.deepseek.data.balance = 13.91
        prefs.active = 'deepseek'
        Object.assign(prefs, { provider_order: ['codex', 'deepseek', 'workbuddy', 'openai'] })
        snapshots.workbuddy.data.balance = 9900.86
        snapshots.openai.data.balance = 75.39
      }
      emit('configuration', structuredClone(config))
      emit('notices', { peak: false })
      for (const a of accounts) emit('reading', [a.id, snapshots[a.id]])
    })
    Object.assign(window, {
      __TAURI_EVENT_PLUGIN_INTERNALS__: { unregisterListener() {} },
      __TAURI_INTERNALS__: {
        metadata: {
          currentWindow: {
            label: location.hash === '#task-dock' ? 'task-dock' : location.hash ? 'floating' : 'main',
          },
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
              if (args.event === 'rail-dock') Object.assign(window, { dock: args.payload })
              if (args.event === 'dock-ready') Object.assign(window, { dockReady: true })
              if (args.event === 'dock-target') Object.assign(window, { dockTarget: args.payload })
              return
            case 'checkin_status':
              return null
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
            case 'tasks_available':
              return tasksAvailable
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
              if (args.patch.task_monitor) {
                const { codex, sources } = prefs.task_monitor
                tasks = tasks.filter(({ provider }) =>
                  provider && provider !== 'codex' ? sources?.[provider]?.enabled : codex.enabled,
                )
              }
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
            case 'task_platforms':
              return [
                { id: 'dsh', name: 'DeepSeek Harness', local: true },
                { id: 'claude', name: 'Claude Code', local: false },
                { id: 'cursor', name: 'Cursor', local: false },
              ]
            case 'agent_installed':
              return sessionStorage.getItem('agent-' + args.provider) === 'true'
            case 'change_agent': {
              sessionStorage.setItem('agent-' + args.provider, String(args.install))
              if (!args.install) {
                const options = prefs.task_monitor.sources?.[args.provider]
                if (options) options.enabled = false
                tasks = tasks.filter((task) => task.provider !== args.provider)
                sessionStorage.setItem('saved-prefs', JSON.stringify(prefs))
                emit('configuration', structuredClone(config))
                emit('task_snapshot', structuredClone(tasks))
              }
              return args.install
            }
            case 'task_extension':
              return sessionStorage.getItem('task-extension') ?? 'missing'
            case 'task_interactive':
              return sessionStorage.getItem('task-interactive') === 'true'
            case 'set_task_interactive':
              sessionStorage.setItem('task-interactive', String(args.enabled))
              return 'checking'
            case 'task_approvals':
              return {
                id: args.id, task: 'first', directory: 'E:/github/TokenSpider',
                command: 'npm.cmd test -- -g "Codex task extension"',
                reason: '需要启动 Chrome，验证审批提醒能否正确显示。',
                expires: Math.floor(Date.now()/1000) + 26,
              }
            case 'decide_task':
              ;((window as any).decisions ??= []).push(args)
              return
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
            case 'task_rail':
              return { active: 2, approvals: 1 }
            case 'open_task_thread':
              Object.assign(window, { openedTaskId: args.id })
              return
            case 'open_dsh':
              Object.assign(window, { openedDsh: true })
              return
            case 'usage_overview': {
              // 近 1、7、30 日各使用不同占比，更早的记录保留整年热力图。
              const dates = Object.keys(annual)
              const day = (offset: number) => dates[dates.length - 1 - offset]
              if (sessionStorage.getItem('overview-example')) {
                  // 保持截图中的今日、7 日、30 日和全年量级，日分布仅用模拟数据。
                  const byDay = [760, 170, 110, 50, 260, 170, 80]
                  for (let i = 1; i <= 11; i++) byDay.push(i * 7, 100 - i * 7)
                  byDay.push(0)
                  for (let i = 1; i <= 34; i++) byDay.push(i % 4 * 15, 85 - i % 4 * 15, 0, 0)
                  const series = (weight: number) => Object.fromEntries(byDay.map((n, i) => [day(i), n * weight]))
                return {
                  days: {
                      codex: series(997000), deepseek: series(3000), dsh: { [day(1)]: 100000 },
                    claude: { [day(31)]: 200 }, gemini: { [day(60)]: 300 }, zcode: { [day(90)]: 500 },
                  },
                  at: Math.floor(Date.now() / 1000),
                    codex_billing: true,
                    issues: 27,
                }
              }
              return {
                days: {
                  codex: {
                    ...Object.fromEntries(dates.slice(0, -30).map((d) => [d, annual[d].model.tokens])),
                    [day(0)]: 1200, [day(1)]: 900, [day(7)]: 3000,
                  },
                  claude: { [day(0)]: 800, [day(1)]: 100, [day(7)]: 1000 },
                  ...(snapshots.deepseek ? { deepseek: { [day(0)]: snapshots.deepseek.data.metrics.today_tokens } } : {}),
                  ...(sessionStorage.getItem('overview-dsh') ? { dsh: { [day(0)]: 320, [day(1)]: 120 } } : {}),
                  ...(allPlatforms ? {
                    codex: { [day(0)]: 160000, [day(1)]: 5100000, [day(7)]: 80600000,
                      ...Object.fromEntries(dates.slice(0,-30).map(d => [d, annual[d].model.tokens])) },
                    claude: { [day(0)]: 180000, [day(1)]: 3000000, [day(7)]: 43510000 },
                    cursor: { [day(1)]: 20390000 }, antigravity: { [day(0)]: 2300000, [day(1)]: 17590000 },
                  } : {}),
                },
                at: Math.floor(Date.now() / 1000),
                issues: 0,
              }
            }
            case 'apply_surface':
              if (args.bounds) {
                const [x, y, width, height] = args.bounds
                Object.assign(bounds, { x, y, width, height })
                emit('tauri://move', { x, y })
              }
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
              Object.assign(window, { panelTarget: args?.page })
              ;((window as any).opened ??= []).push(prefs.active)
              return
            case 'collapse_panel':
              Object.assign(window, { collapsed: true })
              return
            case 'prepare_details':
              if (args?.tasks) emit('dock-ready', null)
              return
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
  }, { empty, tasksAvailable })
  await page.goto('/' + (floating ? '#floating' : ''), { waitUntil: 'domcontentloaded' })
  return issues
}

// WebView 根据内容高度异步改窗，等待布局和模拟窗口尺寸同步后再截图。
async function waitPanelLayout(page: Page) {
  await page.waitForFunction(async () => {
    await document.fonts.ready
    const size = () => [innerWidth, innerHeight, document.querySelector('main')?.scrollHeight].join('/')
    const before = size()
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))
    return before === size() && innerHeight === (window as any).bounds.height
  })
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
test('细环排序可用箭头和手柄，保留快捷入口且不改变主面板顺序', async ({ page }, info) => {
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
  await page.evaluate(() =>
    window.dispatchEvent(new CustomEvent('fixture-navigate', { detail: 'ring-order' })),
  )
  const dialog = page.getByRole('dialog', { name: '细环排序' })
  const rows = dialog.locator('[data-entry]')
  await expect(rows).toHaveCount(7)
  await expect(dialog.getByLabel('上移 Codex')).toBeDisabled()
  await expect(dialog.getByLabel('下移 小米 MiMo')).toBeDisabled()
  await dialog.getByLabel('下移 Codex').click()
  await expect(rows.first()).toHaveAttribute('data-entry', 'claude')
  await dialog.locator('[data-entry="add-openai"] .grip').dragTo(rows.nth(2))
  await expect(rows.nth(2)).toHaveAttribute('data-entry', 'add-openai')
  await dialog.screenshot({ path: info.outputPath('ring-order.png') })
  await dialog.getByRole('button', { name: '完成' }).click()
  await expect.poll(() => page.evaluate(() => (window as any).collapsed)).toBe(true)
  await expect(chips.first()).toHaveText('Codex')
  expect(await page.evaluate(() => JSON.parse(sessionStorage.getItem('saved-prefs')!).ring_order))
    .toEqual(['claude', 'codex', 'openai', 'cursor', 'antigravity', 'deepseek', 'mimo'])
  await page.setViewportSize({ width: 58, height: 526 })
  await page.goto('/#floating')
  await page.reload()
  await page.evaluate(() =>
    window.dispatchEvent(new CustomEvent('fixture-style', { detail: 'light_ring' })),
  )
  const buttons = page.locator('.rail button')
  await expect(buttons).toHaveCount(7)
  await expect(buttons.first().locator('img')).toHaveClass(/claude/)
  await expect(buttons.nth(2).locator('img')).toHaveClass(/openai/)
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
test('细环详情按周期分段，仅展示平台历史，过期不推算消耗进度', async ({ page }, info) => {
  const issues = await launch(page, true)
  await page.setViewportSize({ width: 360, height: 480 })
  await page.goto('/?fixture=details#ring-details')
  await page.waitForFunction(() => !!(window as any).ringReady)
  const card = page.locator('.hover-card')
  async function display(history: number[], seconds = 439200) {
    await page.evaluate(({ history, seconds }) => {
      const q = {
        title: '7d',
        remaining: 59,
        minutes: 10080,
        reset: Date.now() / 1000 + seconds,
        remaining_history: history,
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
    }, { history, seconds })
  }
  await display([])
  await expect(card).toContainText('接口数据')
  await expect(card.locator('.metric b')).toHaveText('剩余 59%')
  await expect(card.locator('.metric b')).toHaveCSS('font-size', '16px')
  await expect(card.locator('.gauge')).toHaveCSS('height', '9px')
  await expect(card.locator('.segment')).toHaveCount(7)
  expect(await card.locator('.segment i').evaluateAll((els) => els.map((e) => e.style.width)))
    .toEqual(['100%', '100%', '100%', '100%', '13%', '0%', '0%'])
  await expect(card.locator('.pace.fast')).toContainText('消耗偏快')
  await expect(card.locator('.marker')).toHaveCount(1)
  await expect(card.locator('svg')).toHaveCount(0)
  const height = (await card.boundingBox())!.height
  await display([89, 75, 59])
  await expect(card.getByText('每周额度 · 剩余额度历史')).toBeVisible()
  await expect(card).toHaveCSS('width', '360px')
  await expect(card.locator('svg')).toHaveCSS('height', '44px')
  expect((await card.boundingBox())!.height).toBeGreaterThan(height)
  await card.screenshot({ path: info.outputPath('ring-details.png') })
  await page.evaluate(() =>
    window.dispatchEvent(new CustomEvent('fixture-prefs', { detail: { ring_segmented: false } })),
  )
  await expect(card.locator('.segment')).toHaveCount(1)
  await display([], -60)
  await expect(card.locator('.marker, .pace')).toHaveCount(0)
  await page.evaluate(() =>
    window.dispatchEvent(new CustomEvent('fixture-hover', { detail: { id: 'deepseek', top: 30 } })),
  )
  await expect(card.locator('.usage')).toContainText('¥1.34')
  await expect(card.locator('.usage')).toContainText('¥23.89')
  expect(issues).toEqual([])
})
test('细环详情按模型保留独立额度，限高时可滚动，悬停隐藏邮箱用户名', async ({ page }, info) => {
  const issues = await launch(page, true)
  await page.setViewportSize({ width: 360, height: 600 })
  await page.goto('/?fixture=details#ring-details')
  await page.waitForFunction(() => !!(window as any).ringReady)
  await page.evaluate(() => {
    const at = Date.now() / 1000
    const id = 'antigravity'
    const windows = [
      {
        title: 'Gemini · 5h', minutes: 300, remaining: 24, reset: at + 1380,
        remaining_history: [83, 79, 73, 66, 70, 58, 50, 38, 36, 27, 24],
      },
      { title: 'Gemini · 7d', minutes: 10080, remaining: 63, reset: at + 547200 },
      { title: 'Claude/GPT · 7d', minutes: 10080, remaining: 44, reset: at + 259200 },
    ]
    window.dispatchEvent(new Event('fixture-all'))
    window.dispatchEvent(new CustomEvent('fixture-prefs', { detail: { ring_colors: { [id]: 'auto' } } }))
    window.dispatchEvent(new CustomEvent('fixture-reading', {
      detail: [id, { revision: id, data: { at, plan: 'Google AI Pro', metrics: {}, windows } }],
    }))
    window.dispatchEvent(new CustomEvent('fixture-hover', { detail: { id, top: 22 } }))
  })
  const card = page.locator('.hover-card')
  await expect(card).toContainText('d***@example.com')
  await expect(card).not.toContainText('demo@example.com')
  await expect(card.locator('.cycle strong')).toHaveText([
    'Gemini · 5 小时额度', 'Gemini · 每周额度', 'Claude/GPT · 每周额度',
  ])
  await expect(card.locator('.cycle').first().locator('.segment')).toHaveCount(5)
  await expect(card.locator('.cycle').nth(1).locator('.segment')).toHaveCount(7)
  await expect(card.locator('.pace.slow')).toHaveCount(2)
  await expect(card.locator('.pace.fast')).toHaveCount(1)
  await card.screenshot({ path: info.outputPath('ring-multi.png') })
  await page.setViewportSize({ width: 360, height: 220 })
  await card.locator('.history').scrollIntoViewIfNeeded()
  await expect(card.locator('.history')).toBeInViewport({ ratio: 1 })
  expect(await page.locator('.details-scroll').evaluate((el) => el.scrollTop)).toBeGreaterThan(0)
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
  await expect(page.locator('.titlebar .summary-tab')).toBeVisible()
  await expect(page.locator('.usage-overview')).toHaveCount(0)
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
test('automatic check-in defaults to daily and shares the selected time and days', async ({ page }, info) => {
  const issues = await launch(page)
  await page.getByTitle('设置', { exact: true }).click()
  await page.locator('.home-link').filter({ hasText: '采集与提醒' }).click()
  const schedule = page.locator('.checkin-schedule')
  const toggle = schedule.getByRole('switch', { name: '自动签到' })
  const time = schedule.getByLabel('签到时间', { exact: true })
  const day = (name: string) => schedule.getByRole('button', { name, exact: true })
  await expect(toggle).not.toBeChecked()
  await expect(time).toHaveValue('10:05')
  await expect(day('每天')).toHaveAttribute('aria-pressed', 'true')
  await time.fill('08:35')
  await time.blur()
  await expect(schedule).toContainText('Qoder CN')
  await day('周日').click()
  await day('周二').click()
  await expect(schedule.locator('[aria-pressed=true]')).toHaveText(['周二', '周日'])
  await day('周二').click()
  await toggle.check()
  await expect(toggle).toBeChecked()
  await page.screenshot({ path: info.outputPath('schedule-sunday.png') })
  await page.reload()
  await expect(page.locator('.hero strong')).toBeVisible()
  await page.evaluate(() => {
    window.dispatchEvent(new Event('fixture-all'))
    window.dispatchEvent(new CustomEvent('fixture-prefs', { detail: { active: 'trae', theme: 'light' } }))
  })
  await expect(toggle).toBeChecked()
  await expect(schedule.locator('.link')).toContainText('周日')
  await expect(schedule.locator('.link')).toContainText('08:35')
  await schedule.locator('.link').click()
  await day('每天').click()
  await time.fill('14:25')
  await time.blur()
  await expect(schedule.locator('.link')).toContainText('14:25')
  const row = page.locator('.checkin[data-id="trae"]')
  const receipt = (state: string) =>
    page.evaluate((state) => {
      window.dispatchEvent(
        new CustomEvent('fixture-checkin', { detail: { id: 'trae', state, credits: 50 } }),
      )
    }, state)
  await receipt('pending')
  await expect(row).toContainText('签到中')
  await expect(page.getByRole('button', { name: '全部签到' })).toBeDisabled()
  await receipt('claimed')
  await expect(row).toContainText('+50 积分')
  await expect(row).toContainText('已签到')
  await expect(page.getByRole('button', { name: '全部签到' })).toBeEnabled()
  await page.screenshot({ path: info.outputPath('schedule-daily.png') })
  await toggle.uncheck()
  await expect(time).toHaveValue('14:25')
  await expect(day('每天')).toHaveAttribute('aria-pressed', 'true')
  expect(issues).toEqual([])
})
test('single WorkBuddy account syncs external check-in on refresh without claiming', async ({ page }, info) => {
  const issues = await launch(page)
  await expect(page.locator('.hero strong')).toBeVisible()
  await page.evaluate(() => {
    const bridge = (window as any).__TAURI_INTERNALS__
    const original = bridge.invoke
    const calls: string[] = []
    Object.assign(window, { checkins: calls })
    bridge.invoke = async (cmd: string, args: any) => {
      if (cmd === 'daily_checkin' || cmd === 'checkin_status') {
        calls.push(cmd + '/' + args.id)
        if (sessionStorage.getItem('external')) return { state: 'already' }
        if (sessionStorage.getItem('offline')) throw 'NETWORK_ERROR'
        return null
      }
      return original(cmd, args)
    }
    sessionStorage.setItem('overview-example', 'true')
    window.dispatchEvent(new Event('fixture-all'))
    window.dispatchEvent(new CustomEvent('fixture-prefs', { detail: { active: 'workbuddy' } }))
  })
  const card = page.locator('.checkins')
  await expect(card.getByText('签到领积分')).toBeVisible()
  await expect(card).not.toContainText('WorkBuddy')
  await expect(card).not.toContainText('9,900.86')
  await expect(card.locator('.info,.logo')).toHaveCount(0)
  expect((await card.boundingBox())!.height).toBeLessThan(60)
  await page.screenshot({ path: info.outputPath('workbuddy-ready.png') })
  await page.evaluate(() => sessionStorage.setItem('offline', '1'))
  await page.keyboard.press('F5')
  await expect(card.getByText('重查状态')).toBeVisible()
  await expect(card.getByText('已签到')).toHaveCount(0)
  await page.evaluate(() => sessionStorage.setItem('external', '1'))
  await page.keyboard.press('F5')
  await expect(card.getByText('已签到')).toBeVisible()
  await expect(card.getByText('签到领积分')).toHaveCount(0)
  await expect(card.getByRole('switch', { name: '自动签到' })).not.toBeChecked()
  await page.screenshot({ path: info.outputPath('workbuddy-checked.png') })
  await card.locator('.checkin-schedule .link').click()
  await expect(card.getByLabel('签到时间', { exact: true })).toBeVisible()
  for (const language of ['en', 'ja', 'ko', 'zh-tw', 'zh-cn']) {
    await page.evaluate((language) => {
      window.dispatchEvent(new CustomEvent('fixture-prefs', { detail: { language } }))
    }, language)
    expect(await card.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
  }
  const calls: string[] = await page.evaluate(() => (window as any).checkins)
  expect(calls.length).toBeGreaterThanOrEqual(3)
  expect([...new Set(calls)]).toEqual(['checkin_status/workbuddy'])
  expect(issues).toEqual([])
})
test('opening the panel recognizes platform receipts and only submits eligible accounts', async ({ page }) => {
  const issues = await launch(page)
  await expect(page.locator('.hero strong')).toBeVisible()
  await page.evaluate(() => {
    const bridge = (window as any).__TAURI_INTERNALS__
    const original = bridge.invoke
    const claims: string[] = []
    Object.assign(window, { claims })
    bridge.invoke = async (cmd: string, args: any) => {
      if (cmd === 'checkin_status') {
        if (args.id === 'workbuddy') return { state: 'already' }
        if (args.id === 'qoder') return { state: 'unavailable' }
        return null
      }
      if (cmd === 'daily_checkin') {
        claims.push(args.id)
        return { state: 'claimed', credits: 50 }
      }
      return original(cmd, args)
    }
    window.dispatchEvent(new Event('fixture-all'))
    window.dispatchEvent(new CustomEvent('fixture-prefs', { detail: { active: 'workbuddy' } }))
  })
  const row = (id: string) => page.locator('.checkin[data-id="' + id + '"]')
  await expect(row('workbuddy')).toContainText('已签到')
  await expect(row('workbuddy').locator('button')).toHaveCount(0)
  await expect(row('qoder')).toContainText('暂无可领')
  expect(await page.evaluate(() => (window as any).claims)).toEqual([])
  await page.getByRole('button', { name: '全部签到' }).click()
  await expect(row('trae')).toContainText('+50 积分')
  expect(await page.evaluate(() => (window as any).claims)).toEqual(['trae'])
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
  await expect(page.locator('.hero strong')).toHaveText('1,234.56')
  await expect(row('trae')).not.toContainText('1,234.56 积分')
  await expect(row('workbuddy')).toContainText('865 积分')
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
  const issues = await launch(page, false, true, true)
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
  const interactive = page.getByLabel('在顶部细环审批命令', { exact: true })
  await expect(interactive).not.toBeChecked()
  await interactive.check()
  await expect(trust).toHaveText('正在检查')
  await changeTrust('pending')
  await expect(trust).toHaveText('等待授权')
  await changeTrust('trusted')
  await expect(interactive).toBeChecked()
  await interactive.uncheck()
  await changeTrust('trusted')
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
  await expect(rows).toHaveCount(1)
  await expect(rows).toContainText('docs')
  await page.locator('.back').click()
  await expect(page.getByText('连接账户', { exact: true })).toBeVisible()
  await openTasks()
  await expect(rows).toHaveCount(1)
  await expect(rows).toContainText('docs')
  await expect(page.getByText('最近记录', { exact: true })).toHaveCount(0)
  await monitor.uncheck()
  await expect(rows).toHaveCount(0)
  await monitor.check()
  await expect(monitor).toBeChecked()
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
  await expect(rows).toHaveCount(0)
  expect(issues).toEqual([])
})
test('多平台任务来源按平台安装、保存开关和过滤任务', async ({ page }, info) => {
  const issues = await launch(page, false, true, true)
  const open = async () => {
    await page.getByTitle('切换视图').click()
    await page.getByRole('menuitem', { name: '任务监控' }).click()
  }
  const platform = page.getByLabel('任务平台', { exact: true })
  const enabled = page.getByLabel('启用任务监控', { exact: true })
  const approval = page.getByLabel('审批提醒', { exact: true })
  const completion = page.getByLabel('完成通知', { exact: true })
  const install = page.getByRole('button', { name: '安装扩展', exact: true })
  const rows = page.locator('.task-row')
  await open()
  await expect(platform).toHaveValue('codex')
  await platform.selectOption('dsh')
  await expect(install).toHaveCount(0)
  await enabled.check()
  await completion.check()
  await expect(approval).not.toBeChecked()
  await platform.selectOption('claude')
  await expect(enabled).toBeDisabled()
  await install.click()
  await enabled.check()
  await approval.check()
  await expect(completion).not.toBeChecked()
  await expect(page.getByText('在顶部细环审批命令', { exact: true })).toHaveCount(0)
  await platform.selectOption('cursor')
  await expect(install).toBeEnabled()
  await expect(enabled).toBeDisabled()
  await platform.selectOption('dsh')
  await expect(enabled).toBeChecked()
  await expect(completion).toBeChecked()
  await expect(approval).not.toBeChecked()
  // 切换后必须从完整快照重新筛选，不能沿用前一个来源的任务列表。
  await page.evaluate(() => {
    const updated = Math.floor(Date.now() / 1000)
    const base = { project: 'TokenSpider', state: 'running', started: updated - 54, updated }
    window.dispatchEvent(new CustomEvent('fixture-tasks', { detail: [
      { ...base, id: 'harness', provider: 'dsh', platform: 'DeepSeek Harness', title: '核验账单去重' },
      { ...base, id: 'claude', provider: 'claude', platform: 'Claude Code', title: '修复工具提示' },
      { ...base, id: 'legacy', title: '旧版 Codex 任务' },
    ] }))
  })
  await expect(rows).toHaveCount(1)
  await expect(rows).toContainText('核验账单去重')
  await page.screenshot({ path: info.outputPath('task-sources-dsh.png') })
  await platform.selectOption('claude')
  await expect(rows).toHaveCount(1)
  await expect(rows).toContainText('修复工具提示')
  await expect(approval).toBeChecked()
  await page.getByRole('button', { name: '移除扩展', exact: true }).click()
  await expect(enabled).toBeDisabled()
  await expect(rows).toHaveCount(0)
  await platform.selectOption('dsh')
  await expect(rows).toContainText('核验账单去重')
  await page.reload()
  await open()
  await platform.selectOption('dsh')
  await expect(enabled).toBeChecked()
  await expect(completion).toBeChecked()
  await expect(approval).not.toBeChecked()
  expect(issues).toEqual([])
})

test('十条 Harness 旧会话不进主面板、监控设置或顶部浮层，审批结束即移除', async ({ page }, info) => {
  const issues = await launch(page, false, false, true)
  const send = (event: string, detail: unknown) =>
    page.evaluate(
      ({ event, detail }) => window.dispatchEvent(new CustomEvent('fixture-' + event, { detail })),
      { event, detail },
    )
  const options = { enabled: true, approval: true, completion: true }
  const prefs = { task_monitor: { codex: { ...options, enabled: false }, sources: { dsh: options } } }
  const updated = Math.floor(Date.now() / 1000)
  const base = { provider: 'dsh', platform: 'DeepSeek Harness', project: '示例项目', updated }
  const history = Array.from({ length: 10 }, (_, i) => ({
    ...base, id: 'past-' + i, title: '已结束的会话 ' + i,
    state: ['completed', 'failed', 'interrupted', 'stale'][i % 4],
    started: updated - 300 - i, updated: updated - 60 - i,
  }))
  const pending = { ...base, id: 'pending', state: 'approval', title: '检查构建输出', started: updated - 18 }
  const running = { ...base, id: 'running', state: 'running', title: '验证窗口位置', started: updated - 29 }
  const rows = page.locator('.session-row')
  await send('prefs', prefs)
  await send('tasks', history)
  await expect(page.locator('.session-link b')).toHaveCount(0)
  await page.locator('.session-link').click()
  await expect(page.locator('.dock-overview')).toBeVisible()
  await expect(rows).toHaveCount(0)
  await expect(page.locator('.history-toggle')).toHaveCount(0)
  await waitPanelLayout(page)
  await page.screenshot({ path: info.outputPath('harness-empty.png') })
  await send('tasks', [pending, running, ...history])
  await expect(rows).toHaveCount(2)
  await expect(rows.first()).toContainText(pending.title)
  await send('tasks', [{ ...pending, state: 'completed' }, running, ...history])
  await expect(rows).toHaveCount(1)
  await expect(rows).toContainText(running.title)
  await send('navigate', 'tasks')
  await page.getByLabel('任务平台', { exact: true }).selectOption('dsh')
  await expect(page.locator('.task-row')).toHaveCount(1)
  await send('tasks', history)
  await expect(page.locator('.task-row,.history-toggle')).toHaveCount(0)
  await expect(page.locator('main')).not.toContainText('最近记录')

  await page.setViewportSize({ width: 492, height: 840 })
  await page.goto('/?fixture=history#task-dock')
  await page.waitForFunction(() => !!(window as any).dockReady)
  await send('prefs', prefs)
  await send('tasks', history)
  await send('dock-target', { mode: 'click', centerX: 246 })
  await expect(page.locator('.task-dock .dock-overview')).toBeVisible()
  await expect(rows).toHaveCount(0)
  await expect(page.locator('.history-toggle')).toHaveCount(0)
  await send('tasks', [pending, ...history])
  await expect(rows).toHaveCount(1)
  await expect(rows).toContainText('已请求审批')
  await send('tasks', [{ ...pending, state: 'completed' }, ...history])
  await expect(rows).toHaveCount(0)
  await expect(page.locator('.task-dock')).not.toContainText('已结束的会话')
  expect(issues).toEqual([])
})

test('顶部混合会话独立显示并限制非 Codex 操作', async ({ page }, info) => {
  const issues = await launch(page, true, false, true)
  await page.setViewportSize({ width: 492, height: 840 })
  await page.goto('/?fixture=mixed#task-dock')
  await page.waitForFunction(() => !!(window as any).dockReady)
  const send = (event: string, detail: unknown) =>
    page.evaluate(
      ({ event, detail }) => window.dispatchEvent(new CustomEvent('fixture-' + event, { detail })),
      { event, detail },
    )
  const options = { enabled: true, approval: true, completion: true }
  const sources = { dsh: options, claude: options }
  await send('prefs', { task_monitor: { codex: { ...options, enabled: false }, sources } })
  const dock = page.locator('.task-dock')
  const rows = dock.locator('.session-row')
  const updated = Math.floor(Date.now() / 1000)
  const base = { project: 'TokenSpider', started: updated - 132, updated, can_open: false }
  const dsh = {
    ...base, provider: 'dsh', platform: 'DeepSeek Harness', session_key: 'dsh-a', id: 'harness',
    model: 'deepseek-v4', title: '核验同日账单计量', state: 'approval', tool: 'shell', total: 52100,
  }
  const claude = {
    ...base, provider: 'claude', platform: 'Claude Code', session_key: 'claude-a', id: 'claude',
    model: 'Sonnet', title: '优化工具提示位置', state: 'running', tool: 'edit',
  }
  const codex = {
    ...base, session_key: 'codex-a', id: 'legacy', title: '修复细环贴边', state: 'reviewing',
    model: 'gpt-5.4', total: 26300, can_open: true,
  }
  // 只开其他来源，也应显示任务；没有 provider 的老快照仍按 Codex 处理。
  await send('tasks', [claude, dsh])
  await send('dock-target', { mode: 'click', centerX: 246 })
  await expect(rows).toHaveCount(2)
  await send('prefs', { task_monitor: { codex: options, sources } })
  await send('tasks', [claude, codex, dsh])
  await expect(rows).toHaveCount(3)
  await expect(rows.first()).toContainText(dsh.title)
  await expect(rows.first()).toContainText('DeepSeek Harness')
  await expect(rows.filter({ hasText: codex.title })).toContainText('自动审核中')
  await expect(rows.filter({ hasText: claude.title })).toContainText('Claude Code')
  const detail = dock.locator('.session-detail')
  await expect(detail).toContainText('52,100 Token')
  await expect(detail).not.toContainText('请回到 Codex')
  await expect(dock.getByRole('button', { name: '允许一次' })).toHaveCount(0)
  const jump = dock.getByRole('button', { name: '前往对话' })
  await expect(jump).toHaveCount(0)
  const openDsh = dock.getByRole('button', { name: '打开 DeepSeek Harness', exact: true })
  await expect(openDsh).toBeVisible()
  await dock.screenshot({ path: info.outputPath('task-dock-mixed.png'), omitBackground: true })
  await openDsh.click()
  await expect.poll(() => page.evaluate(() => (window as any).openedDsh)).toBe(true)
  expect(await page.evaluate(() => (window as any).openedTaskId)).toBeUndefined()
  await rows.filter({ hasText: claude.title }).click()
  await expect(jump).toHaveCount(0)
  await expect(openDsh).toHaveCount(0)
  await rows.filter({ hasText: codex.title }).click()
  await jump.click()
  await expect.poll(() => page.evaluate(() => (window as any).openedTaskId)).toBe('legacy')
  expect(issues).toEqual([])
})

test('DeepSeek 与 Harness 共用余额和平台入口，账单与本机日志按日去重', async ({ page }, info) => {
  const issues = await launch(page)
  await page.evaluate(() => sessionStorage.setItem('overview-dsh', 'true'))
  await page.locator('.titlebar .summary-tab').click()
  const overview = page.locator('.usage-overview')
  const totals = overview.locator('.overview-totals b')
  const tab = (name: string) => page.locator('.titlebar').getByRole('button', { name, exact: true })
  // 今天已有 API 账单，Harness 的 320 不再相加。昨天无 API 账单，补入 Harness 的 120。
  await expect(totals.first()).toHaveText('6,890')
  await expect(totals.nth(1)).toHaveText('8,010')
  await expect(tab('DeepSeek Harness')).toHaveCount(0)
  await expect(overview.locator('[data-provider="dsh"]')).toHaveCount(0)
  const deepseek = overview.locator('[data-provider="deepseek"]')
  await expect(deepseek).toHaveCount(1)
  await expect(deepseek).toContainText('99.92')
  const share = overview.locator('.legend span').filter({ hasText: 'DeepSeek' })
  await expect(share).toHaveAttribute('title', '5,010 Token')
  await expect(overview.locator('.source-share')).not.toContainText('Harness')
  await expect(deepseek).toHaveAttribute('title', /API 与 Harness 共用余额/)
  await waitPanelLayout(page)
  await page.screenshot({ path: info.outputPath('usage-dsh.png') })
  await overview.getByRole('button', { name: '按日', exact: true }).click()
  const cells = overview.locator('.usage-grid i:not(.padding)')
  await cells.nth(363).hover()
  await expect(overview.locator('.token-activity')).toContainText('1,120 Token')
  await cells.last().hover()
  await expect(overview.locator('.token-activity')).toContainText('6,890 Token')
  await deepseek.click()
  await expect(page.locator('.hero strong')).toHaveText('¥1.34')
  await expect(overview).toHaveCount(0)
  await tab('总览').click()
  await expect(totals.nth(1)).toHaveText('8,010')
  expect(issues).toEqual([])
})

test('仅有 Harness 本机记录时使用 DeepSeek 入口，不虚构余额', async ({ page }) => {
  const issues = await launch(page, false, true)
  await page.evaluate(() => sessionStorage.setItem('overview-dsh', 'true'))
  await page.locator('.titlebar .summary-tab').click()
  const overview = page.locator('.usage-overview')
  const card = overview.locator('[data-provider="deepseek"]')
  await expect(card).toContainText('440')
  await expect(card).toHaveAttribute('title', /本机日志/)
  await expect(card).not.toContainText('余额')
  await expect(overview.locator('.legend span').filter({ hasText: 'DeepSeek' })).toHaveAttribute('title', '440 Token')
  expect(issues).toEqual([])
})

test('顶部任务浮层按会话接收实时进展并切换用量总览', async ({ page }, info) => {
  const issues = await launch(page, true, false, true)
  const send = (event: string, detail: unknown) =>
    page.evaluate(
      ({ event, detail }) => window.dispatchEvent(new CustomEvent('fixture-' + event, { detail })),
      { event, detail },
    )
  const prefs = {
    floating: 'light_ring',
    task_monitor: { codex: { enabled: true, approval: true, completion: true } },
  }
  await expect(page.locator('.ball')).toBeVisible()
  await page.setViewportSize({ width: 320, height: 78 })
  await send('prefs', prefs)
  await expect(page.locator('.rail')).toBeVisible()
  await send('dock', 'top')
  const trigger = page.locator('.task-trigger')
  await expect(trigger.locator('i')).toHaveText('1')
  await trigger.click()
  const open = { mode: 'click', centerX: 160 }
  await expect.poll(() => page.evaluate(() => (window as any).dockTarget)).toEqual(open)
  // 切换独立窗口需要重新加载页面，不能只改变当前悬浮窗的 hash。
  await page.setViewportSize({ width: 492, height: 840 })
  await page.goto('/?fixture=dock#task-dock')
  await page.waitForFunction(() => !!(window as any).dockReady)
  await send('prefs', prefs)
  const dock = page.locator('.task-dock')
  const rows = dock.locator('.session-row')
  const updated = Math.floor(Date.now() / 1000)
  const common = {
    project: 'TokenSpider', model: 'gpt-5.4', effort: 'high', tool: 'shell', can_open: true,
    started: updated - 120, updated,
  }
  const first = {
    ...common, id: 'first', session_key: 'session-a', title: '验证任务监控和审批提醒',
    state: 'approval', total: 125400, speed: 84, turn_total: 5200, plan: [1, 3],
  }
  const second = {
    ...common, id: 'second', session_key: 'session-b', title: '修复细环贴顶位置',
    state: 'running', total: 89200, speed: 65,
  }
  const old = { ...second, id: 'old', title: '同一会话上一轮', state: 'completed', started: updated - 220 }
  await send('tasks', [old, first, second])
  await send('dock-target', open)
  await expect(rows).toHaveCount(2)
  const target = rows.filter({ hasText: second.title })
  await expect(target).toContainText('运行中')
  await expect(rows.first()).toContainText('已请求审批')
  await expect(rows.first()).toHaveAttribute('aria-expanded', 'true')
  const detail = dock.locator('.session-detail')
  await expect(detail).toContainText('请回到 Codex')
  await expect(detail).toContainText('84.0 tok/s')
  await expect(detail).toContainText('125,400 Token')
  await expect(detail).toContainText('5,200 Token')
  await expect(detail).toContainText('1 / 3')
  await expect(detail.getByText('允许一次')).toHaveCount(0)
  await dock.screenshot({ path: info.outputPath('task-dock.png'), omitBackground: true })
  const completed = { ...common, id: 'third', session_key: 'session-c', state: 'completed', title: '合并重复的完成通知' }
  await send('tasks', [{ ...first, request: 'offer-1' }, second, completed])
  const allow = dock.getByRole('button', { name: '允许一次' })
  await expect(allow).toBeVisible()
  await expect(allow).toBeDisabled()
  await expect(allow).toBeEnabled()
  await dock.screenshot({ path: info.outputPath('task-approval.png'), omitBackground: true })
  await allow.click()
  await expect.poll(() => page.evaluate(() => (window as any).decisions)).toEqual([{ id:'offer-1', choice:'allow' }])
  await send('tasks', [{ ...first, request: 'offer-2' }, second])
  await expect(allow).toBeVisible()
  await send('tasks', [first, second])
  await expect(allow).toHaveCount(0)
  await send('tasks', [{ ...first, request: 'offer-3' }, second])
  await dock.getByRole('button', { name: /交给 Codex/ }).click()
  await expect.poll(() => page.evaluate(() => (window as any).openedTaskId)).toBe('first')
  await expect.poll(() => page.evaluate(() => (window as any).decisions)).toEqual([
    { id: 'offer-1', choice: 'allow' }, { id: 'offer-3', choice: 'handoff' },
  ])
  await send('tasks', [first, second])
  await target.click()
  await expect(detail).toBeVisible()
  await expect(target).toHaveAttribute('aria-expanded', 'true')
  await detail.getByRole('button', { name: '前往对话' }).click()
  await expect.poll(() => page.evaluate(() => (window as any).openedTaskId)).toBe('second')
  // 用户正在阅读第二条会话时，新的审批只在顶部提醒，点击后才切换。
  await send('dock-target', {mode:'approval', id:'first', centerX:160})
  await expect(dock.locator('.task-alert')).toContainText(first.title)
  await expect(target).toHaveAttribute('aria-expanded', 'true')
  await dock.locator('.task-alert').click()
  await expect(detail).toContainText('请回到 Codex')
  await send('tasks', [first, { ...second, state: 'completed', updated: updated + 1 }])
  await expect(rows).toHaveCount(1)
  await expect(target).toHaveCount(0)
  await send('tasks', [{ ...first, state: 'reviewing' }, second])
  await expect(rows.filter({hasText:first.title})).toContainText('自动审核中')
  await expect(allow).toHaveCount(0)
  await dock.locator('.dock-overview').click()
  await expect.poll(() => page.evaluate(() => (window as any).panelTarget)).toBe('summary')
  await expect(dock.locator('.usage-overview,.overview-tabs,.dock-tasks')).toHaveCount(0)
  await send('dock-target', null)
  await expect(rows).toHaveCount(0)
  await send('tasks', [completed, second, old])
  await send('dock-target', { mode: 'completed', id: completed.id, platform: 'Codex', centerX: 160 })
  const notice = dock.locator('.task-completed')
  await expect(notice).toContainText('本轮任务已完成')
  await expect(notice).toContainText('Codex')
  await expect(rows).toHaveCount(1)
  await expect(target).toContainText('运行中')
  await expect(dock).not.toContainText(completed.title)
  await dock.screenshot({ path: info.outputPath('task-completed.png'), omitBackground: true })
  await expect(notice).toHaveCount(0, { timeout: 6000 })
  expect(issues).toEqual([])
})

test('未连接额度账户时顶部仍可查看总览，切回细环保留入口', async ({ page }) => {
  const issues = await launch(page, true, true, true)
  await page.setViewportSize({width:100,height:78})
  await expect(page.locator('.ball')).toBeVisible()
  await page.evaluate(() => window.dispatchEvent(new CustomEvent('fixture-dock', {detail:'top'})))
  await expect.poll(() => page.evaluate(() => localStorage.getItem('tokenmeter.window.rail.edge'))).toBe('top')
  const style = (detail:string) => page.evaluate(value => window.dispatchEvent(new CustomEvent('fixture-style',{detail:value})),detail)
  await style('light_ring')
  await expect(page.locator('.rail.top .task-trigger')).toHaveText('任务')
  await expect(page.locator('.task-trigger i')).toHaveCount(0)
  await style('ball')
  await expect(page.locator('.task-trigger')).toHaveCount(0)
  await style('light_ring')
  await expect(page.locator('.rail.top .task-trigger')).toBeVisible()
  expect(issues).toEqual([])
})

test('暂停任务后旧开关和旧通知不再显示任务，保留用量总览', async ({ page }) => {
  const issues = await launch(page)
  await page.evaluate(() => {
    const codex = { enabled: true, approval: true, completion: true }
    window.dispatchEvent(new CustomEvent('fixture-prefs', { detail: { task_monitor: { codex } } }))
    window.dispatchEvent(new CustomEvent('fixture-navigate', { detail: 'sessions' }))
  })
  await expect(page.locator('.hero strong')).toHaveText('82%')
  await expect(page.locator('.session-link')).toHaveCount(0)
  await page.getByTitle('切换视图').click()
  await expect(page.getByRole('menuitem', { name: '任务监控' })).toHaveCount(0)
  await page.keyboard.press('Escape')
  await page.locator('.summary-tab').click()
  await expect(page.locator('.overview-totals b')).toHaveCount(4)
  await expect(page.locator('.session-link')).toHaveCount(0)
  expect(issues).toEqual([])
})

test('任务首屏直接看执行进展，从额度切回首位总览与原平台详情', async ({ page }, info) => {
  const issues = await launch(page, false, false, true)
  await expect(page.locator('.titlebar .chip').first()).toHaveText('总览')
  await page.evaluate(() => {
    const updated = Math.floor(Date.now() / 1000)
    const options = { enabled: true, approval: true, completion: true }
    window.dispatchEvent(new CustomEvent('fixture-prefs', { detail: { task_monitor: { codex: options, sources: { dsh: options } } } }))
    window.dispatchEvent(new CustomEvent('fixture-tasks', { detail: [
      { id: 'one', title: '核对平台账单与本机记录', project: 'TokenSpider', state: 'running', model: 'gpt-5.4', tool: 'read', updated, started: updated - 135, total: 26640, can_open: true },
      { id: 'two', title: '修复顶部细环的位置偏移', project: 'TokenSpider', state: 'running', provider: 'dsh', platform: 'DeepSeek Harness', tool: 'edit', model: 'deepseek-v4', updated: updated - 3, started: updated - 30 },
    ] }))
  })
  await expect(page.locator('.session-link b')).toHaveText('2')
  await waitPanelLayout(page)
  await page.screenshot({ path: info.outputPath('platform-entry.png') })
  await page.locator('.session-link').click()
  await expect(page.locator('.session-row')).toHaveCount(2)
  await expect(page.locator('.session-detail')).toContainText('读取文件')
  await waitPanelLayout(page)
  await page.screenshot({ path: info.outputPath('active-tasks.png') })
  await page.locator('.dock-overview').click()
  await expect(page.locator('.hero strong')).toHaveText('82%')
  await page.locator('.titlebar .summary-tab').click()
  await expect(page.locator('.titlebar .chip.selected')).toHaveText('总览')
  await expect(page.locator('.usage-overview .overview-tabs')).toHaveCount(0)
  await expect(page.getByRole('button', { name: '返回任务' })).toHaveCount(0)
  await expect(page.locator('.overview-totals b')).toHaveCount(4)
  await waitPanelLayout(page)
  await page.screenshot({ path: info.outputPath('summary-tab.png') })
  await page.locator('.session-link').click()
  await expect(page.locator('.session-row')).toHaveCount(2)
  await page.locator('.dock-overview').click()
  await expect(page.locator('.titlebar .summary-tab')).toHaveAttribute('aria-pressed', 'true')
  await expect(page.locator('.usage-overview')).toBeVisible()
  await page.locator('.titlebar .chip[data-entry="claude"]').click()
  await expect(page.locator('.hero strong')).toHaveText('64%')
  expect(issues).toEqual([])
})

test('用量总览四账户和七日柱状图，低占比来源仍可辨认', async ({ page }, info) => {
  const issues = await launch(page)
  await page.evaluate(() => {
    sessionStorage.setItem('overview-example', 'true')
    window.dispatchEvent(new Event('fixture-all'))
  })
  await page.locator('.titlebar .summary-tab').click()
  const overview = page.locator('.usage-overview')
  const card = (id: string) => overview.locator('.overview-card[data-provider="' + id + '"]')
  await expect(card('codex')).toContainText('24%')
  await expect(card('deepseek')).toContainText('¥13.91')
  await expect(card('workbuddy')).toContainText(/9,?900\.86/)
  await expect(card('openai')).toContainText('$75.39')
  await expect(overview.locator('.overview-totals b')).toHaveCount(4)
  await expect(overview.locator('.overview-week i')).toHaveCount(7)
  await expect(overview.locator('.codex-source')).toContainText('账户日统计')
  const scroll = overview.locator('.plot-scroll')
  await expect.poll(() => scroll.evaluate(el => el.scrollLeft)).toBeGreaterThan(0)
  expect(await overview.locator('.usage-grid i').last().evaluate(el => el.getBoundingClientRect().width)).toBeGreaterThan(10)
  await scroll.hover()
  await page.mouse.wheel(0, -90)
  await expect.poll(() => scroll.evaluate(el => el.scrollWidth - el.clientWidth - el.scrollLeft)).toBeGreaterThan(20)
  await overview.getByRole('button', { name: '查看全年' }).click()
  await expect.poll(() => scroll.evaluate(el => el.scrollWidth === el.clientWidth)).toBe(true)
  await overview.getByRole('button', { name: '放大' }).click()
  await expect(overview.locator('.overview-totals b')).toHaveText(['7.6亿', '16亿', '27亿', '55.9亿'])
  await expect(overview.locator('.overview-card')).toHaveCount(4)
  await expect(overview.locator('.legend span').filter({ hasText: 'Codex' })).toContainText('99.7%')
  await expect(overview.locator('.legend span').filter({ hasText: 'DeepSeek' })).toContainText('0.3%')
  await expect(page.locator('.statusbar')).toContainText('27')
  await expect(overview.locator('.usage-grid i')).toHaveCount(53 * 7)
  await overview.locator('.usage-grid i').last().hover()
  await expect(overview.getByRole('tooltip')).toContainText('起的一周')
  await page.screenshot({ path: info.outputPath('weekly-tip.png') })
  await page.mouse.move(1, 1)
  for (const theme of ['dark', 'light']) {
    await page.evaluate(
      (theme) => window.dispatchEvent(new CustomEvent('fixture-prefs', { detail: { theme } })),
      theme,
    )
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme)
    await waitPanelLayout(page)
    await page.screenshot({ path: info.outputPath('overview-example-' + theme + '.png') })
  }
  await card('deepseek').click()
  await expect(page.locator('.titlebar .chip.selected')).toHaveText('DeepSeek')
  await expect(overview).toHaveCount(0)
  expect(issues).toEqual([])
})

test('主面板用量总览切换平台、占比周期和热力图维度', async ({ page }) => {
  const issues = await launch(page)
  await page.locator('.titlebar .summary-tab').click()
  const overview = page.locator('.usage-overview')
  const tabs = page.locator('.titlebar .platform-tabs')
  const cards = overview.locator('.overview-card')
  const totals = overview.locator('.overview-totals b')
  const shares = overview.locator('.source-share')
  const grid = overview.locator('.usage-grid')
  await expect(cards).toHaveCount(5)
  await expect(overview.locator('[data-provider="codex"]')).toContainText('82%')
  await expect(overview.locator('[data-provider="deepseek"]')).toContainText('99.92')
  await expect(totals).toHaveCount(4)
  await expect(totals.nth(0)).toHaveText('6,890')
  await expect(overview.locator('.codex-source')).toContainText('本机日志')
  await expect(totals.nth(1)).toHaveText('7,890')
  await expect(overview.locator('.overview-totals > div').nth(2)).toHaveAttribute('title', '11,890 Token')
  const codex = shares.locator('.legend span').filter({ hasText: 'Codex' })
  await expect(codex).toContainText('42.9%')
  await shares.getByRole('button', { name: '7日', exact: true }).click()
  await expect(codex).toContainText('26.6%')
  await shares.getByRole('button', { name: '1日', exact: true }).click()
  await expect(codex).toContainText('17.4%')
  await overview.getByRole('button', { name: '按日', exact: true }).click()
  await expect(grid.locator('i:not(.padding)')).toHaveCount(365)
  await grid.locator('i:not(.padding)').last().hover()
  await expect(overview.locator('.token-activity')).toContainText('6,890 Token')
  for (const name of ['按周', '累计']) {
    const button = overview.locator('.token-activity').getByRole('button', { name, exact: true })
    await button.click()
    await expect(button).toHaveAttribute('aria-pressed', 'true')
    await expect(grid.locator('i:not(.padding)')).toHaveCount(53 * 7)
  }
  await tabs.getByRole('button', { name: 'Codex', exact: true }).click()
  await expect(page.locator('.hero strong')).toHaveText('82%')
  await expect(overview).toHaveCount(0)
  await tabs.getByRole('button', { name: '总览', exact: true }).click()
  await expect(cards).toHaveCount(5)
  expect(issues).toEqual([])
})

test('original settings navigation', async ({ page }, info) => {
  const issues = await launch(page)
  await page.getByTitle('设置', { exact: true }).click()
  await expect(page.locator('.home-link')).toHaveCount(4)
  await expect(page.getByText('任务监控', { exact: true })).toHaveCount(0)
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
test('跨午夜时年历更新今日，已查询的趋势仍按原结束日期展示', async ({ page }) => {
  await page.clock.install({ time: new Date(2024, 1, 28, 23, 59, 30) })
  const issues = await launch(page)
  const today = page.locator('.heatmap .today')
  await expect(today).toHaveAttribute('aria-label', /^2024-02-28/)
  await page.clock.fastForward(45000)
  await expect(today).toHaveAttribute('aria-label', /^2024-02-29/)
  await page.getByTitle('切换视图').click()
  await page.getByText('本机统计').click()
  const end = page.locator('.points button').last()
  await expect(end).toHaveAttribute('title', /^2024-02-29/)
  await page.clock.fastForward(86400000)
  await page.getByPlaceholder('筛选项目').fill('notes')
  await expect(end).toHaveAttribute('title', /^2024-02-29/)
  await page.getByLabel('日期', { exact: true }).selectOption('1')
  await expect(end).toHaveAttribute('title', /^2024-03-01/)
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
test('细环设置可调整停靠、宽度、进度条和单个账户的颜色与显示', async ({ page }, info) => {
  const issues = await launch(page)
  await page.getByTitle('设置', { exact: true }).click()
  await page.locator('.home-link').filter({ hasText: '悬浮与桌宠' }).click()
  await page.getByLabel('悬浮样式').selectOption('light_ring')
  const settings = page.locator('.settings-page')
  await settings.getByRole('button', { name: '底部' }).click()
  expect(await page.evaluate(() => (window as any).dock)).toBe('bottom')
  await settings.getByRole('button', { name: '紧凑' }).click()
  await expect(settings).toContainText('44 px')
  await settings.getByRole('button', { name: '连续' }).click()
  await expect(settings.getByRole('button', { name: '连续' })).toHaveAttribute('aria-pressed', 'true')
  await page.screenshot({ path: info.outputPath('ring-settings.png') })
  await settings.getByRole('button', { name: '账户一览' }).click()
  const colors = settings.getByRole('group', { name: 'Codex 圆环颜色' })
  await colors.getByRole('button', { name: '按额度' }).click()
  await settings.getByRole('group', { name: 'Claude Code 圆环颜色' }).getByLabel('#AE80FF').click()
  const saved = () => page.evaluate(() => JSON.parse(sessionStorage.getItem('saved-prefs')!))
  await expect.poll(saved).toMatchObject({
    ring_width: 44,
    ring_segmented: false,
    ring_colors: { codex: 'auto', claude: '#AE80FF' },
  })
  await settings.getByLabel('Cursor 显示').uncheck()
  await expect(settings).toContainText('已显示 4 个')
  await page.screenshot({ path: info.outputPath('ring-accounts.png') })
  await settings.getByRole('button', { name: '细环排序' }).click()
  const order = page.getByRole('dialog', { name: '细环排序' })
  await expect(order.locator('[data-entry]')).toHaveCount(4)
  await expect(order.locator('[data-entry="cursor"]')).toHaveCount(0)
  await order.getByLabel('上移 DeepSeek').click()
  await expect(order.locator('[data-entry]').nth(2)).toHaveAttribute('data-entry', 'deepseek')
  await page.keyboard.press('Escape')
  await expect(order).toHaveCount(0)
  await expect(settings.getByLabel('Cursor 显示')).toBeVisible()
  await colors.getByRole('button', { name: '默认' }).click()
  expect((await saved()).ring_colors).toEqual({ claude: '#AE80FF' })
  for (const language of ['en', 'zh-tw', 'ja', 'ko', 'zh-cn']) {
    await page.evaluate((language) => {
      window.dispatchEvent(new CustomEvent('fixture-prefs', { detail: { language, theme: 'light' } }))
    }, language)
    await expect(page.locator('html')).toHaveAttribute('lang', language)
    for (const i of [2, 0]) {
      await settings.locator('.section-tabs button').nth(i).click()
      expect(await settings.locator('.settings-content').evaluate((el) =>
        el.scrollWidth <= el.clientWidth && [...el.querySelectorAll('button')].every(
          (button) => button.scrollWidth <= button.clientWidth + 1,
        ),
      )).toBe(true)
    }
  }
  await page.goto('/#floating')
  await page.reload()
  await expect(page.locator('.rail button').nth(1).locator('circle[stroke]').first())
    .toHaveAttribute('stroke', '#AE80FF')
  expect(issues).toEqual([])
})

test('隐藏时设置底部停靠，重新显示后横排并可切换到自由悬浮', async ({ page }, info) => {
  const issues = await launch(page, true)
  const send = (type: string, detail: unknown) => page.evaluate(
    ({ type, detail }) => window.dispatchEvent(new CustomEvent('fixture-' + type, { detail })),
    { type, detail },
  )
  const box = () => page.evaluate(() => (window as any).bounds)
  await expect(page.locator('.ball')).toBeVisible()
  await send('expanded', true)
  await send('style', 'light_ring')
  await send('dock', 'bottom')
  await expect.poll(() => page.evaluate(() => localStorage.getItem('tokenmeter.window.rail.edge')))
    .toBe('bottom')
  await send('expanded', false)
  await expect.poll(box).toMatchObject({ x: 787, y: 954, width: 346, height: 78 })
  await page.setViewportSize({ width: 346, height: 78 })
  await expect(page.locator('.rail.bottom button b').last()).toBeInViewport({ ratio: 1 })
  await page.screenshot({ path: info.outputPath('ring-bottom.png'), omitBackground: true })
  await send('dock', '')
  await expect.poll(box).toMatchObject({ x: 931, y: 337, width: 58, height: 358 })
  expect(issues).toEqual([])
})

test('细环贴顶和拖离时，即使长按后拖动也只移动窗口', async ({ page }, info) => {
  await page.setViewportSize({ width: 58, height: 386 })
  const issues = await launch(page, true)
  // 超过旧版长按阈值后再移动，确保不会把拖窗误判成排序。
  const start = Date.now()
  await page.clock.install({ time: start })
  await page.clock.pauseAt(start + 60_000)
  const box = () => page.evaluate(() => (window as any).bounds)
  const buttons = page.locator('.rail .float-items button')
  const style = (value: string) =>
    page.evaluate((detail) => window.dispatchEvent(new CustomEvent('fixture-style', { detail })), value)
  async function dragTo(y: number, hold = 0) {
    await page.evaluate((y) => {
      ;(window as any).dragEnd = { x: 700, y }
    }, y)
    const next = (await buttons.nth(1).boundingBox())!
    await buttons.first().hover()
    await page.mouse.down()
    if (hold) await page.clock.fastForward(hold)
    await page.mouse.move(next.x + next.width / 2, next.y + next.height / 2)
    await page.mouse.up()
    await page.clock.fastForward(100)
  }
  await expect(page.locator('.ball')).toBeVisible()
  await style('light_ring')
  await expect.poll(box).toMatchObject({ width: 58, height: 386 })
  await dragTo(18)
  await expect(page.locator('.rail.top .float-items button')).toHaveCount(5)
  await expect(page.locator('.rail.top .task-trigger')).toHaveCount(0)
  await expect.poll(box).toMatchObject({ y: 0, width: 346, height: 78 })
  const pinned = await box()
  expect(pinned.x).toBeLessThanOrEqual(700)
  expect(pinned.x + pinned.width).toBeGreaterThan(700)
  await page.setViewportSize({ width: pinned.width, height: pinned.height })
  const rings = await buttons.evaluateAll((buttons) =>
    buttons.map((b) => {
      const { top, left, right } = b.getBoundingClientRect()
      return { top, left, right }
    }),
  )
  for (const [i, ring] of rings.entries()) {
    expect(ring.top).toBe(rings[0].top)
    if (i) expect(ring.left).toBeGreaterThanOrEqual(rings[i - 1].right)
  }
  await expect(buttons.last().locator('b')).toBeInViewport({ ratio: 1 })
  await expect(page.locator('.task-trigger')).toHaveCount(0)
  await page.screenshot({ path: info.outputPath('float-rings-top.png'), omitBackground: true })
  await style('ball')
  await expect.poll(box).toMatchObject({ width: 88, height: 88 })
  await style('light_ring')
  await expect.poll(box).toEqual(pinned)
  await dragTo(180, 1200)
  await expect.poll(box).toMatchObject({ y: 180, width: 58, height: 358 })
  await expect(buttons.first().locator('img')).toHaveClass(/codex/)
  expect(await page.evaluate(() => JSON.parse(sessionStorage.getItem('saved-prefs') || '{}').ring_order))
    .toBeUndefined()
  await page.setViewportSize({ width: 58, height: 358 })
  await expect(page.locator('.rail.top')).toHaveCount(0)
  await expect(buttons.last().locator('b')).toBeInViewport({ ratio: 1 })
  expect(await page.evaluate(() => (window as any).opened || [])).toEqual([])
  expect(issues).toEqual([])
})
test('细环转向有连续中间态，打断后按最后位置落位，减少动态效果时直接吸附', async ({ page }) => {
  const issues = await launch(page, true, false, true)
  const box = () => page.evaluate(() => (window as any).bounds)
  const move = (x: number, y: number) =>
    page.evaluate((detail) => window.dispatchEvent(new CustomEvent('fixture-move', { detail })), { x, y })
  await expect(page.locator('.ball')).toBeVisible()
  await page.evaluate(() =>
    window.dispatchEvent(new CustomEvent('fixture-style', { detail: 'light_ring' })),
  )
  await expect.poll(box).toMatchObject({ width: 58, height: 386 })
  await page.setViewportSize({ width: 408, height: 396 })
  await page.evaluate(() => {
    const bridge = (window as any).__TAURI_INTERNALS__
    const invoke = bridge.invoke
    const frames: number[][] = []
    Object.assign(window, { framesApplied: frames })
    bridge.invoke = (command: string, args: any) => {
      if (command === 'apply_surface' && args.bounds) {
        frames.push(args.bounds)
        // 只在临时窗口就位后暂停，按真实 Web Animations 时间线取样，避免依赖机器速度。
        if (!args.outline.length) requestAnimationFrame(() => {
          for (const a of document.getAnimations()) {
            if (a instanceof CSSTransition) continue
            a.pause()
            a.currentTime = Number(a.effect!.getTiming().duration) * 0.45
          }
        })
      }
      return invoke(command, args)
    }
  })
  await move(700, 10)
  await page.waitForFunction(() =>
    document.getAnimations().some((a) => a.id === 'rail-dock' && a.playState === 'paused'),
  )
  const rail = page.locator('.rail')
  const buttons = rail.locator('.float-items button')
  const first = (await buttons.first().boundingBox())!
  const last = (await buttons.last().boundingBox())!
  expect(last.x - first.x).toBeGreaterThan(80)
  expect(last.y - first.y).toBeGreaterThan(80)
  expect(await buttons.first().evaluate((el) => new DOMMatrix(getComputedStyle(el).transform).b)).toBe(0)
  await expect(rail.locator('.task-slot')).toHaveCSS('opacity', '0')
  expect(await page.evaluate(() => localStorage.getItem('tokenmeter.window.rail.edge'))).toBe('right')
  await move(300, 230)
  await expect.poll(box).toMatchObject({ y: 230, width: 58, height: 358 })
  await expect(page.locator('.changing, .task-slot')).toHaveCount(0)
  await expect(buttons.first()).toHaveCSS('transform', 'none')
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await move(700, 8)
  await expect.poll(box).toMatchObject({ y: 0, width: 408, height: 78 })
  await expect(rail.locator('.task-slot')).toHaveCSS('opacity', '1')
  // 转向时仅开始和结束各一次，关闭动效时只发最终定位。
  expect(await page.evaluate(() => (window as any).framesApplied.length)).toBe(3)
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
