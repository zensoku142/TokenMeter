import { expect, test, type Page } from '@playwright/test'
import { readFileSync } from 'node:fs'
import { activitySeries } from '../src/activity'
import { railOutline, railPlacement } from '../src/railGeometry'

const detailsWidth = 280 + 12

async function launch(page: Page, floating = false, empty = false, tasksAvailable = false) {
  if (!floating)
    await page.exposeFunction('fitFixture', (height: number) =>
      page.setViewportSize({ width: 360, height }),
    )
  const issues: string[] = []
  page.on('pageerror', (e) => issues.push(e.message))
  // 测试桥只在 Playwright 注入，发布包内无预览账户或随机读数。
  await page.addInitScript(({ empty, tasksAvailable }) => {
    const prefs = {
      active: 'codex',
      widget_view: 'limits',
      widget_window: 'normal',
      provider_order: [] as string[],
      language: 'zh-cn',
      theme: 'dark',
      accent: '#3478F6',
      opacity: 100,
      glass: true,
      sync_accent: true,
      minute_interval: 5,
      minute_chart: 'bar',
      ring_width: 58,
      ring_recent: false,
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
    window.addEventListener('fixture-ring-ready', () => emit('ring-ready', null))
    window.addEventListener('fixture-ring-closed', () => emit('ring-closed', null))
    window.addEventListener('fixture-ring-shown', (e) => emit('ring-shown', (e as CustomEvent).detail))
    window.addEventListener('fixture-activity', (e) => emit('ring-activity', (e as CustomEvent).detail))
    window.addEventListener('fixture-rate', (e) => emit('dashboard-rate', (e as CustomEvent).detail))
    window.addEventListener('fixture-pet-active', (e) => emit('pet_active', (e as CustomEvent).detail))
    window.addEventListener('fixture-toggle-float', () => emit('toggle_float', null))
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
    window.addEventListener('fixture-ring-profiles', () => {
      prefs.multi = true
      for (const [i, name] of ['个人', '工作'].entries()) {
        const id = 'buddy-' + i
        accounts.push(Object.assign({ id, name, provider: 'workbuddy', pinned: true, fields: {}, revision: id }, { profile: !!i }))
      }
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
    const daily = Object.fromEntries(
      [2000, 1200, 1500, 5300, 2700, 1800, 1500].map((tokens, i) => {
        const d = new Date()
        d.setDate(d.getDate() - 6 + i)
        return [d.toLocaleDateString('sv-SE'), { model: { tokens, cost: i * 1.8, calls: 1 } }]
      }),
    )
    window.addEventListener('fixture-notices', (e) => emit('notices', (e as CustomEvent).detail))
    window.addEventListener('fixture-expanded', (e) =>
      emit('panel-visibility', (e as CustomEvent).detail),
    )
    window.addEventListener('fixture-all', () => {
      for (const id of ['openai', 'mimo', 'workbuddy', 'trae', 'qoder'])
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
            balance_level: { full: 1000, official: true },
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
        if (id === 'mimo' || id === 'deepseek')
          Object.assign(item, {
            currency: 'CNY',
            balance: 128.64,
            balance_level: { full: 300, official: false },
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
            label: location.hash === '#task-dock' ? 'task-dock' : ['#ring-details', '#floating'].includes(location.hash) ? 'floating' : 'main',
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
            case 'read_background':
              return (await caches.match('/fixture-background'))?.arrayBuffer() ?? new ArrayBuffer(0)
            case 'save_background':
              if (sessionStorage.getItem('fail-appearance')) throw '无法保存背景图片'
              await (await caches.open('image')).put('/fixture-background', new Response(args))
              return
            case 'clear_background':
              await caches.delete('image')
              return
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
              Object.assign(window, { detailPlacement: args })
              if (location.hash !== '#ring-details') return true
              return {
                side: (window as any).cardSide ?? (args.centerX == null ? 'right' : 'top'),
                width: innerWidth,
                height: Math.min(innerHeight, args.height + (args.centerX == null ? 0 : 12)),
                anchor: (window as any).cardAnchor ?? (args.centerX == null ? args.height : innerWidth) / 2,
              }
            case 'ring_corridor':
              return (window as any).inGap || false
            case 'watch_ring_activity':
              Object.assign(window, { ringSources: args.providers })
              return
            case 'reset_ring_balance': {
              const snapshot = snapshots[args.id]
              if (snapshot.revision !== args.revision || snapshot.data.at !== args.at) throw 'STALE_DATA'
              Object.assign(snapshot.data,{balance_level:{full:snapshot.data.balance,official:false}})
              emit('reading',[args.id,structuredClone(snapshot)])
              return
            }
            case 'ring_recent_sessions':
              return {
                sessions: !prefs.ring_recent ? [] : [32500,9740,2200].map((total,i)=>({
                  session_key: ['1fa745bc2301','8591f1cad35e','c57abd32312f'][i].padEnd(64,'0'),
                  total,at:Date.now()-i*7200000,day:new Date().toLocaleDateString('sv-SE'),
                })),
                usage: { today: 718000000, month: 8211000000,
                  today_cost: { priced_usd: 563.35, unpriced_tokens: 0 },
                  month_cost: { priced_usd: 4683.04, unpriced_tokens: 0 } },
              }
            case 'open_ring_session':
              Object.assign(window,{openedSession:args})
              return
            case 'set_ring_details':
              Object.assign(window, { cardVelocity: args.mode !== 'hidden' && !!args.velocity })
              Object.assign(window, { cardPinned: args.mode === 'pinned', cardVisible: args.mode !== 'hidden' })
              return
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
            case 'plugin:app|version':
              return '2.1.0'
            case 'widget_watch':
              return
            case 'widget_sources':
              return { sources: [] }
            case 'sync_status':
              return (window as any).syncProfile ?? { enabled: false, name: 'Windows', address: '', allow_http: false,
                models: false, devices: [], last_sync: null, error: '', busy: false }
            case 'sync_configure': {
              const { secret, ...input } = args.input
              if (secret === 'wrong') throw '同步密钥无效'
              ;(window as any).syncProfile = { ...input, enabled: true, last_sync: Date.now() / 1000, busy: false, error: '',
                devices: [{ id: 'test', platform: 'darwin', name: 'MacBook', updated_at: new Date().toISOString() }] }
              emit('sync-usage', null)
              return
            }
            case 'sync_now':
              ;(window as any).manualSync = true
              return
            case 'sync_disconnect':
              ;(window as any).removedRemote = args.removeRemote
              ;(window as any).syncProfile = undefined
              emit('sync-usage', null)
              return
            case 'dashboard_state': {
              const rank = (id: string) => {
                const index = prefs.provider_order.indexOf(id)
                return index < 0 ? Infinity : index
              }
              return structuredClone({
                visible: true, windows_build: 22631,
                accounts: await Promise.all(accounts.filter(a => a.pinned).sort((a, b) => rank(a.provider) - rank(b.provider))
                  .map(async a => {
                    const digest = await crypto.subtle.digest('SHA-256',new TextEncoder().encode(a.id))
                    const key = Array.from(new Uint8Array(digest),byte=>byte.toString(16).padStart(2,'0')).join('')
                    return { id: a.id, key, alias: a.name, provider: a.provider, interval: prefs.interval, ...snapshots[a.id] }
                  })),
              })
            }
            case 'dashboard_snapshot':
              return { last_scan: Date.now() / 1000, groups: [], activity: {}, titles: {}, live: {}, issues: 0 }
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
              if (sessionStorage.getItem('fail-appearance')) throw '无法保存设置'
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
              if (args.id === 'workbuddy') return { days: {}, unit: 'credits', at: Date.now()/1000, stale: false }
              return { days: daily, unit: '', stale: false }
            case 'rendered':
              return false
            case 'clearable_history_days':
            case 'clear_history':
              sessionStorage.setItem('history-command', cmd)
              throw 'History deletion is disabled'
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
            case 'apply_surface':
              if (args.bounds) {
                const [x, y, width, height] = args.bounds
                Object.assign(bounds, { x, y, width, height })
                emit('tauri://move', { x, y })
              }
              if (sessionStorage.getItem('basic-surface') && args.glass) return 'basic'
              if (args.glass && args.backdrop?.style === 'accent') return 'accent'
              return args.glass ? 'glass' : args.backdrop?.transparent ? 'transparent' : 'solid'
            case 'window_dragging':
              return false
            case 'plugin:window|start_dragging':
              // 主面板标题栏仍使用系统拖动，悬浮窗则通过 set_position 自行移动。
              window.dispatchEvent(new CustomEvent('fixture-move', { detail: { x: 1844, y: 230 } }))
              return
            case 'set_floating_visible':
              if (location.hash !== '#floating') throw new Error('unexpected floating visibility request')
              ;(window as any).petHidden = !args.visible
              return
            case 'plugin:window|show':
              if (location.hash === '#floating') throw new Error('restoring the floating window must not steal focus')
              return
            case 'plugin:window|available_monitors':
              return [monitor]
            case 'plugin:window|current_monitor':
              return monitor
            case 'plugin:window|outer_position':
              if ((window as any).delayPosition) {
                const delay = (window as any).delayPosition
                ;(window as any).delayPosition = 0
                await new Promise(resolve => setTimeout(resolve, delay))
              }
              return { ...bounds }
            case 'plugin:window|outer_size':
              return { ...bounds }
            case 'plugin:window|set_position':
              Object.assign(bounds, args.value.position)
              return
            case 'plugin:window|set_size':
              Object.assign(bounds, args.value.size)
              // 窗口的实际视口跟随桌面端请求，切入管理子页不能改变尺寸。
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
            case 'check_update':
              return {version:'2.2.0',hash:'a'.repeat(64),notes:'',size:8192,newer:false,
                checked_at:Date.now(),next_check_at:Date.now()+3600000}
            case 'tray_reading':
              Object.assign(window, { trayReading: args })
              return
            case 'localize_tray':
              Object.assign(window, { trayTitles: args.titles })
              return
            case 'compact_menu':
            case 'start_login':
            case 'cancel_login':
            case 'scan_usage':
            case 'refresh':
              return
            case 'open_dashboard':
              ;(window as any).dashboardOpens = ((window as any).dashboardOpens ?? 0) + 1
              return
            default:
              if (!cmd.startsWith('plugin:')) throw new Error('unexpected ' + cmd)
          }
        },
      },
    })
  }, { empty, tasksAvailable })
  await page.goto('/' + (floating ? '#floating' : ''), { waitUntil: 'domcontentloaded' })
  if (!floating) await expect(page.locator('#homePanel')).toBeVisible({ timeout: 12000 })
  return issues
}

function homeRow(page: Page, provider: string) {
  return page.locator('#homeLimits .home-limit-account[data-provider="'+provider+'"]')
}

async function expandHomeAccount(page: Page, provider = 'codex') {
  const toggle = homeRow(page, provider).locator('.home-limit-toggle')
  await expect(toggle).toBeVisible()
  if (await toggle.getAttribute('aria-expanded') !== 'true') await toggle.click()
  await expect(homeRow(page, provider).locator('#quotaContent .widget-billing')).toBeVisible()
}

async function showAllAccounts(page: Page) {
  await page.locator('#homeLimits .home-limit-more[aria-expanded=false]').click()
}

function homeOrder(page: Page) {
  return () => page.locator('#homeLimits .home-limit-account').evaluateAll(rows => rows.map(row=>row.getAttribute('data-provider')))
}

async function navigate(page: Page, target: string) {
  await expect(page.locator('.shell .titlebar')).toBeVisible()
  await page.evaluate(detail => window.dispatchEvent(new CustomEvent('fixture-navigate', { detail })), target)
}

async function openPanelPage(page: Page, target: string) {
  await navigate(page, target)
  await expect(page.locator('.meter-page')).toHaveAttribute('data-page', target)
}

// 按用户实际点击的增强下拉框选项操作，隐藏的原生 select 只用于核对选值。
async function pickValue(page: Page, label: string, value: string) {
  const button = page.locator('.meter-page').getByRole('combobox', { name: label, exact: true })
  const select = button.locator('xpath=preceding-sibling::select[1]')
  const option = select.locator('option[value="' + value + '"]')
  const name = (await option.textContent())!.trim()
  await button.click()
  await page.getByRole('option', { name, exact: true }).click()
  await expect(select).toHaveValue(value)
}

async function widgetSelect(page: Page, id: string, value: string) {
  const select = page.locator('#' + id)
  const label = (await select.locator('option[value="' + value + '"]').textContent())!.trim()
  await page.locator('#' + id + '-trigger').click()
  await page.getByRole('option', { name: label, exact: true }).click()
  await expect(select).toHaveValue(value)
}

async function openSettingsSection(page: Page, section: string) {
  if (!await page.locator('#settingsPanel').isVisible()) await page.keyboard.press('Control+,')
  const panel = page.locator('#settingsPanel')
  const current = await panel.getAttribute('data-page')
  if (current === section) return
  if (current) await page.locator('#settingsPageBack').click()
  await page.locator('[data-settings-section="' + section + '"]').click()
  await expect(panel).toHaveAttribute('data-page', section)
}

async function waitPanelLayout(page: Page) {
  await page.waitForFunction(async () => {
    await document.fonts.ready
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
    return innerWidth === 360 && innerHeight === 650
  })
}

test('主面板内管理保留原窗口，旧配置和旧地址不能重新打开旧面板', async ({ page }, info) => {
  const issues = await launch(page, false, false, true)
  await page.evaluate(() => sessionStorage.setItem('saved-prefs', JSON.stringify({ widget_view: 'accounts' })))
  await page.goto('/?fixture=retired#manage')
  await expect(homeRow(page,'codex')).toContainText('Codex')
  await expect(page).toHaveURL('/?fixture=retired')
  await waitPanelLayout(page)
  const shell = await page.locator('.shell').elementHandle()
  await page.screenshot({ path: info.outputPath('widget.png') })
  await page.keyboard.press('Control+,')
  await expect(page.locator('#settingsPanel')).toBeVisible()
  for (const [section, targets] of [
    ['general', ['system']],
    ['window', ['pets', 'tasks']],
  ] as const) {
    await openSettingsSection(page, section)
    const links = page.locator('#' + section + 'SettingsDetails .meter-management button')
    expect(await links.evaluateAll(nodes => nodes.map(el => el.getAttribute('data-manage')))).toEqual([...targets])
    for (const target of targets) {
      const entry = page.locator('#settingsPanel [data-manage="' + target + '"]')
      await entry.click()
      const view = page.locator('.meter-page')
      await expect(view).toHaveAttribute('data-page', target)
      await expect(view.locator(':scope > *').first()).toBeVisible()
      await expect(page.locator('#settingsPanel')).toBeHidden()
      await expect(page.locator('.frame,.panel-home,.chip-row,.statusbar')).toHaveCount(0)
      await expect(page).toHaveURL('/?fixture=retired')
      await expect(page.locator('#closeButton')).toBeVisible()
      await page.screenshot({ path: info.outputPath(target + '.png'), animations: 'disabled' })
      expect(await view.evaluate(el => el.scrollWidth - el.clientWidth), target).toBeLessThanOrEqual(1)
      await page.getByRole('button', { name: '返回', exact: true }).click()
      await expect(entry).toBeVisible()
      await expect(page.locator('.meter-page')).toHaveCount(0)
    }
  }
  expect(await shell!.evaluate(el => el === document.querySelector('.shell'))).toBe(true)
  expect(await page.viewportSize()).toEqual({ width: 360, height: 650 })
  expect(issues).toEqual([])
})

test('首次加载额度账户有延迟时，返回仍聚焦原入口',async ({page})=>{
  // 让菜单先经历一轮浏览器绘制，稳定覆盖首次分包返回较慢的情况。
  await page.route(/\/Management(?:-[\w-]+\.js|\.vue)(?:\?.*)?$/,async route=>{
    await page.evaluate(()=>new Promise<void>(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve()))))
    await route.continue()
  })
  const issues=await launch(page)
  await waitPanelLayout(page)
  await page.locator('#settingsButton').click()
  const entry=page.locator('#settingsPanel [data-manage=platforms]')
  await entry.focus()
  await page.keyboard.press('Enter')
  await expect(page.locator('.meter-page .provider-list')).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(entry).toBeFocused()
  expect(issues).toEqual([])
})

test('七个设置入口都在原窗口整页切换，返回菜单后恢复原视图', async ({ page }, info) => {
  const issues = await launch(page)
  await waitPanelLayout(page)
  const shell = await page.locator('.shell').elementHandle()
  const root = page.locator('#settingsPanel')
  const entries = root.locator('.settings-section-toggle:visible')
  const beneath = page.locator(':is(#homePanel, #totalPanel, #serviceStatusPanel, #pluginMainPanel):visible')
  const names = ['常规', '主画面', '窗口', '外观', '本机用量', '额度账户', '多设备同步']
  for (const view of ['summary','overview']) {
    await navigate(page, view)
    const source = page.locator('#homePanel')
    await expect(source).toBeVisible()
    await page.locator('#settingsButton').click()
    await expect(entries.locator('.settings-section-heading')).toHaveText(names)
    await expect(beneath).toHaveCount(0)
    await page.screenshot({ path: info.outputPath(view + '-menu.png'), animations: 'disabled' })
    for (const [i, name] of names.entries()) {
      const entry = entries.nth(i)
      await entry.click()
      const title = page.locator('.titlebar :is(#settingsPageTitle, #meter-title):visible')
      await expect(title).toHaveText(name)
      await expect(entries).toHaveCount(0)
      await expect(beneath).toHaveCount(0)
      await expect(page.locator('#settingsButton')).toBeHidden()
      await expect(page.locator('#closeButton')).toBeInViewport()
      await expect(page.locator('#settingsPanel > .expanded:visible, .meter-page:visible')).toHaveCount(1)
      if (i % 2 === 0) await page.keyboard.press('Escape')
      else await page.getByRole('button', { name: '返回', exact: true }).click()
      await expect(entry).toBeFocused()
      await expect(entries).toHaveCount(names.length)
      await expect(beneath).toHaveCount(0)
    }
    await page.keyboard.press('Escape')
    await expect(source).toBeVisible()
  }
  expect(await shell!.evaluate(el => el === document.querySelector('.shell'))).toBe(true)
  expect(page.context().pages()).toHaveLength(1)
  expect(issues).toEqual([])
})

test('设置搜索直达窗口页签和管理页，返回保留结果，Esc 先清空', async ({ page }, info) => {
  const issues = await launch(page, false, false, true)
  await waitPanelLayout(page)
  await page.keyboard.press('Control+,')
  const search = page.getByRole('searchbox', { name: '搜索设置' })
  const hits = page.locator('.settings-result')
  await expect(search).toBeFocused()
  await expect(page.locator('[data-settings-section=window]')).toContainText('任务监控')
  await page.screenshot({ path: info.outputPath('menu.png'), animations: 'disabled' })
  await search.fill('细环')
  await expect(hits).toHaveCount(2)
  await expect(hits.first()).toContainText('悬浮额度条')
  await page.screenshot({ path: info.outputPath('rings.png'), animations: 'disabled' })
  await search.press('Enter')
  await expect(page.getByRole('tab', { name: '悬浮额度条' })).toHaveAttribute('aria-selected', 'true')
  await expect(page.locator('#display-page-edgeDock')).toContainText('查看各账户剩余额度')
  await expect(page.locator('#meterRingEnabled')).not.toBeChecked()
  await page.screenshot({ path: info.outputPath('quota-bar.png'), animations: 'disabled' })
  await page.keyboard.press('Escape')
  await expect(hits.first()).toBeFocused()
  await expect(search).toHaveValue('细环')
  await hits.last().click()
  await expect(page.locator('.meter-page')).toHaveAttribute('data-page', 'rings')
  await page.keyboard.press('Escape')
  await expect(hits.last()).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(search).toHaveValue('')
  await expect(search).toBeFocused()
  await search.fill('气泡')
  await search.press('Enter')
  await expect(page.getByRole('tab', { name: '悬浮球' })).toHaveAttribute('aria-selected', 'true')
  await page.keyboard.press('Escape')
  for (const [term, target] of [['多账号', 'multi'], ['通知', 'collection'], ['hooks', 'tasks']]) {
    await search.fill(term)
    await search.press('Enter')
    await expect(page.locator('.meter-page')).toHaveAttribute('data-page', target)
    await page.keyboard.press('Escape')
    await expect(search).toHaveValue(term)
  }
  await search.fill('自动签到')
  await expect(hits).toContainText('先连接积分账户')
  await search.fill('不存在的设置')
  await expect(page.locator('.settings-results')).toContainText('没有相符的项目')
  await page.keyboard.press('Escape')
  await page.keyboard.press('Escape')
  await expect(page.locator('#homePanel')).toBeVisible()
  expect(issues).toEqual([])
})

test('窄窗设置搜索等待分包挂载并定位，普通入口不沿用上次搜索', async ({ page }) => {
  const issues = await launch(page)
  await waitPanelLayout(page)
  await page.setViewportSize({ width: 320, height: 340 })
  await page.keyboard.press('Control+,')
  const search = page.locator('#settingsSearch')
  await search.fill('任务监控')
  await expect(page.locator('.settings-result')).toHaveCount(0)
  for (const [term, selector] of [['日志目录', '.roots[open] button'], ['速率', '#showLiveTokenRateInput'], ['汇率', '[data-reset-setting=currency]']]) {
    await search.fill(term)
    await search.press('Enter')
    await expect(page.locator(selector)).toBeInViewport()
    await page.keyboard.press('Escape')
  }
  await search.fill('托盘')
  await search.press('Enter')
  await expect(page.locator('#display-tab-tray')).toHaveAttribute('aria-selected', 'true')
  await page.keyboard.press('Escape')
  await page.keyboard.press('Escape')
  await page.locator('[data-settings-section=window]').click()
  await expect(page.locator('#display-tab-main')).toHaveAttribute('aria-selected', 'true')
  expect(issues).toEqual([])
})

test('多设备同步校验地址与密钥，编辑不回显密钥，断开仅影响本机', async ({ page }, info) => {
  const errors = await launch(page)
  await waitPanelLayout(page)
  await page.keyboard.press('Control+,')
  await page.locator('[data-manage=sync]').click()
  const form = page.locator('.device-sync')
  const connect = form.getByRole('button', { name: '连接并同步' })
  await expect(connect).toBeDisabled()
  await form.getByLabel('设备名称').fill('公司 Windows')
  await form.getByLabel('Hub 地址').fill('http://192.168.1.10:17321')
  const secret = form.getByLabel('同步密钥')
  await secret.fill('wrong')
  await expect(connect).toBeDisabled()
  await form.getByLabel(/可信局域网/).check()
  await connect.click()
  await expect(form.getByRole('alert')).toHaveText('同步密钥无效')
  await expect(secret).toHaveValue('')
  await secret.fill('test-only')
  await page.screenshot({ path: info.outputPath('windows-setup.png') })
  await connect.click()
  await expect(form).toContainText('MacBook')
  await form.getByText('立即同步').click()
  await expect.poll(() => page.evaluate(() => (window as any).manualSync)).toBe(true)
  await page.screenshot({ path: info.outputPath('windows-connected.png') })
  await form.getByText('编辑').click()
  await expect(secret).toHaveValue('')
  await expect(connect).toBeEnabled()
  await form.getByLabel('Hub 地址').fill('https://example.org')
  await expect(connect).toBeDisabled()
  await form.getByText('取消').click()
  await form.getByText('断开同步').click()
  await expect(form.getByLabel(/同时删除/)).toHaveCount(0)
  await expect(form.getByText('仅断开本机连接，Hub 上的统计会保留。')).toBeVisible()
  await form.getByText('确认断开').click()
  await expect(connect).toBeVisible()
  expect(await page.evaluate(() => (window as any).removedRemote)).toBe(false)
  expect(errors).toEqual([])
})

test('设置子页从顶部开始，Esc 优先清空搜索，再回到原菜单位置', async ({ page }) => {
  const issues = await launch(page)
  await waitPanelLayout(page)
  await page.setViewportSize({ width: 320, height: 302 })
  await page.keyboard.press('Control+,')
  const panel = page.locator('#settingsPanel')
  const entry = panel.locator('[data-settings-section=tools]')
  await expect(entry).toBeVisible()
  const position = await panel.evaluate(async el => {
    // 进入设置时外层仍在调整高度，记录最终滚动位置，避免把动画中间帧当成返回目标。
    await Promise.allSettled(el.getAnimations().map(animation => animation.finished))
    el.scrollTop = el.scrollHeight
    return el.scrollTop
  })
  expect(position).toBeGreaterThan(0)
  await entry.click()
  const search = page.locator('#clientDisplaySearchInput')
  await expect(search).toBeInViewport()
  await search.fill('Codex')
  await page.keyboard.press('Escape')
  await expect(search).toHaveValue('')
  await expect(page.locator('#settingsPageTitle')).toHaveText('本机用量')
  await page.keyboard.press('Escape')
  await expect(entry).toBeFocused()
  await expect.poll(() => panel.evaluate(el => el.scrollTop)).toBe(position)
  expect(issues).toEqual([])
})

test('窗口设置整行可点，菜单更新后桌宠、开关和快捷键仍生效', async ({ page }) => {
  const issues = await launch(page)
  await waitPanelLayout(page)
  await page.keyboard.press('Control+,')
  const group = page.locator('#settingsPanel .settings-window-section-group')
  const toggle = group.locator('[data-settings-section=window]')
  await expect(toggle).toBeInViewport()
  // 快捷键打开时入口还在平移。让 Playwright 等待稳定并按容器底部点击，仍检查整行热区。
  const height = await group.evaluate(el => el.clientHeight)
  await group.click({ position: { x: 50, y: height - 5 } })
  await expect(page.locator('#settingsPanel')).toHaveAttribute('data-page', 'window')
  const collapse = group.getByRole('checkbox', { name: '主面板失去焦点时收起' })
  const saved = () => page.evaluate(() => JSON.parse(sessionStorage.getItem('saved-prefs')!))
  await collapse.uncheck()
  await expect.poll(saved).toMatchObject({ auto_collapse: false })
  await page.evaluate(() => window.dispatchEvent(new CustomEvent('fixture-prefs', {
    detail: { widget_window: 'floating' },
  })))
  await expect(collapse).toBeDisabled()
  await expect(group.getByText('取消置顶后可调整')).toBeVisible()

  // 开发版热替换会卸载旧的 Teleport。只从新页面启动无法覆盖按钮残留却失效的情况。
  await page.evaluate(async () => {
    const hot = (window as any).__VUE_HMR_RUNTIME__
    if (!hot) return
    const url = '/src/widget/WindowSurfaces.vue'
    const { default: root } = await import(url)
    hot.reload(root.__hmrId, { ...root })
  })
  await expect(page.locator('#settingsPageTitle')).toHaveText('窗口')
  await group.getByRole('button', { name: '桌宠', exact: true }).click()
  await expect(page.locator('#meter-title')).toHaveText('桌宠')
  const enable = page.getByRole('checkbox', { name: '启用桌宠' })
  await enable.check()
  await expect.poll(saved).toMatchObject({ pets: ['whale'] })
  await enable.uncheck()
  await expect.poll(saved).toMatchObject({ pets: [] })
  await page.keyboard.press('Escape')
  await expect(page.locator('#settingsPanel')).toHaveAttribute('data-page', 'window')
  await page.keyboard.press('Control+k')
  await expect(page.locator('#meter-title')).toHaveText('额度账户')
  await page.keyboard.press('Escape')
  await page.locator('#settingsPageBack').click()
  await expect(toggle).toBeFocused()
  await page.locator('#settingsButton').click()
  await expect(page.locator('#homePanel')).toBeVisible()
  expect(issues).toEqual([])
})

test('窄窗设置沿用同一套卡片和开关，键盘返回后保留位置与焦点', async ({ page }) => {
  await page.addInitScript(() => sessionStorage.setItem('saved-prefs', JSON.stringify({
    language: 'en', text_size: 'largest', reduce_motion: 'on', windows_backdrop: 'frosted',
  })))
  const issues = await launch(page, false, false, true)
  await waitPanelLayout(page)
  await page.setViewportSize({ width: 320, height: 500 })
  await openSettingsSection(page, 'general')
  await expect(page.locator('html')).toHaveAttribute('data-frosted')
  const title = page.locator('#settingsPageTitle')
  await expect(title).toHaveText('General')
  await expect(title).toBeInViewport()
  const heading = (await title.boundingBox())!
  const buttons = (await page.locator('.titlebar .window-actions').boundingBox())!
  expect(heading.x + heading.width).toBeLessThan(buttons.x)

  const cardStyle = (el: Element) => {
    const style = getComputedStyle(el)
    return [style.fontSize, style.backgroundColor, style.boxShadow, style.borderRadius, style.paddingInlineStart]
  }
  const switchStyle = (el: Element) => {
    const style = getComputedStyle(el)
    return [style.width, style.height, style.borderRadius, getComputedStyle(el, '::before').width]
  }
  const group = page.locator('#generalSettingsDetails')
  const nativeCard = await group.locator('.settings-general-preferences').evaluate(cardStyle)
  const nativeSwitch = await group.locator('#startAtLoginInput').evaluate(switchStyle)
  expect(await group.locator('.meter-management').evaluate(cardStyle)).toEqual(nativeCard)
  const entry = group.locator('[data-manage=system]')
  await entry.focus()
  await expect(entry).toBeInViewport()
  const position = (await entry.boundingBox())!.y
  await page.keyboard.press('Enter')
  await expect(page.locator('.meter-heading .main-view-back')).toBeFocused()
  const card = page.locator('.meter-page .settings-page-card').first()
  await expect(card).toBeVisible()
  expect(await card.evaluate(cardStyle)).toEqual(nativeCard)
  expect(await card.locator('input[type=checkbox]').first().evaluate(switchStyle)).toEqual(nativeSwitch)
  await page.keyboard.press('Escape')
  await expect(entry).toBeFocused()
  await expect(entry).toBeInViewport()
  expect((await entry.boundingBox())!.y).toBeCloseTo(position, 0)
  expect(issues).toEqual([])
})

test('额度账户直接编辑，取消删除保留表单，延迟保存不影响其他账户', async ({page}) => {
  const issues = await launch(page)
  const panel = page.locator('.meter-page')
  const original = await page.locator('.shell').elementHandle()
  await page.evaluate(() => {
    const w = window as any
    const api = w.__TAURI_INTERNALS__
    const invoke = api.invoke
    w.connectionActions = []
    api.invoke = async (command: string, args: any) => {
      if (command === 'save_connection') {
        w.connectionActions.push([command, args.provider, args.name])
        if (args.name === '延迟提交') await new Promise(resolve => { w.finishSave = resolve })
        return
      }
      if (command === 'start_login' || command === 'cancel_login') w.connectionActions.push([command, args.provider])
      return invoke(command, args)
    }
  })
  const source = panel.locator('.source')
  await page.keyboard.press('Control+k')
  const picker = panel.locator('.picker.inline')
  await expect(picker.locator('[data-entry^=add-]')).toHaveCount(0)
  await expect(picker.getByText('删除', { exact: true })).toHaveCount(0)
  await picker.locator('[data-entry=codex]').getByText('编辑').click()
  const alias = panel.getByLabel('显示名称')
  await alias.fill('未保存的名称')
  await expect(source.locator('button')).toHaveCount(0)
  await expect(panel.getByText('切换 AI 平台')).toHaveCount(0)
  await panel.getByRole('button', { name: '删除连接' }).click()
  await expect(picker.getByText('取消')).toBeFocused()
  await expect(panel.locator('dialog[open]')).toHaveCount(0)
  await page.getByRole('button', { name: '返回', exact: true }).click()
  await expect(alias).toHaveValue('未保存的名称')
  await page.keyboard.press('Escape')
  await picker.locator('[data-entry=cursor]').getByText('编辑').click()
  await expect(picker).toHaveCount(0)
  await expect(source).toContainText('Cursor')
  await panel.getByLabel('显示名称').fill('窗口内保存')
  await panel.getByText('保存并连接').click()
  await expect(panel.locator('.picker.inline')).toBeVisible()
  await panel.locator('[data-entry=codex]').getByText('编辑').click()
  await panel.getByLabel('显示名称').fill('延迟提交')
  await panel.getByText('保存并连接').click()
  await page.waitForFunction(() => !!(window as any).finishSave)
  await navigate(page, 'connect:openai')
  await expect(source).toContainText('OpenAI API')
  await page.evaluate(() => (window as any).finishSave())
  await panel.getByText('浏览器授权…').click()
  await expect(panel.getByText('手动填写')).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(homeRow(page,'codex')).toContainText('Codex')
  expect(await page.evaluate(() => (window as any).connectionActions)).toEqual([
    ['save_connection','cursor','窗口内保存'], ['save_connection','codex','延迟提交'],
    ['start_login','openai'], ['cancel_login','openai'],
  ])
  expect(await original!.evaluate(el => el === document.querySelector('.shell'))).toBe(true)
  expect(issues).toEqual([])
})

test('已隐藏的额度来源收到通知时不打开明细，不切换当前账户', async ({page}) => {
  await page.addInitScript(() => localStorage.setItem('tokenmeter.widget', JSON.stringify({ hiddenLimitProviders: ['cursor'] })))
  const issues = await launch(page)
  const notice = (id: string, revision = id) => page.evaluate(detail =>
    window.dispatchEvent(new CustomEvent('fixture-notice', { detail })), [id, revision, false])
  await page.keyboard.press('Control+,')
  await page.locator('[data-manage=platforms]').click()
  await expect(page.getByRole('checkbox', { name: 'Cursor 显示' })).not.toBeChecked()
  await page.keyboard.press('Escape')
  await notice('cursor','stale')
  await expect(page.locator('#settingsPanel')).toBeVisible()
  await notice('cursor')
  await expect(page.locator('#widgetNotice')).toHaveText('该平台已在主页隐藏')
  await expect(page.locator('#settingsPanel')).toBeVisible()
  await expect(page.locator('.meter-page')).toHaveCount(0)
  await expect(homeRow(page,'codex')).toContainText('Codex')
  await notice('claude')
  await expect(homeRow(page,'claude').locator('.hero strong')).toHaveText('64%')
  await expect(homeRow(page,'cursor')).toHaveCount(0)
  await expect(page.locator('.meter-page, .frame')).toHaveCount(0)
  await expect(page).toHaveURL('/')
  expect(issues).toEqual([])
})

test('常规页统一更新偏好，管理页内没有第二套版本设置', async ({page}) => {
  const issues = await launch(page)
  const saved = () => page.evaluate(() => JSON.parse(sessionStorage.getItem('saved-prefs')!))
  await openSettingsSection(page, 'general')
  const install = page.locator('#generalSettingsDetails .app-update-settings')
  await install.getByLabel('自动检查更新（每小时）').check()
  await widgetSelect(page, 'meterUpdateChannel', 'preview')
  await expect.poll(saved).toMatchObject({ updates: true, preview: true })
  await page.locator('[data-manage=system]').click()
  await page.locator('.meter-page').getByText('更新与关于').click()
  await expect(page.locator('.meter-page')).toContainText('GitHub')
  await expect(page.locator('.meter-page')).not.toContainText('自动检查更新（每小时）')
  await expect(page.locator('.meter-page')).not.toContainText('更新通道')
  await page.keyboard.press('Escape')
  await expect(page.locator('#meterUpdateChannel')).toHaveValue('preview')
  expect(issues).toEqual([])
})

test('主页内展开七天汇总，快捷键仍可编辑连接和切换平台', async ({ page }, info) => {
  const issues = await launch(page)
  await expandHomeAccount(page)
  await expect(page.locator('.hero strong')).toHaveText('82%')
  await expect(page.locator('.trend .weekly button')).toHaveCount(7)
  await expect(page.locator('.widget-billing .weekly button').last()).toHaveAttribute('aria-pressed', 'true')
  await expect(page.locator('.billing-summary, .heatmap, .activity-plot')).toHaveCount(0)
  await expandHomeAccount(page,'claude')
  await expect(page.locator('.hero strong')).toHaveText('64%')
  await page.screenshot({ path: info.outputPath('claude.png') })
  await page.keyboard.press('Control+k')
  await expect(page.locator('.picker.inline')).toBeVisible()
  await page.screenshot({ path: info.outputPath('picker.png') })
  await page.getByPlaceholder('搜索平台或账户').fill('Cursor')
  await expect(page.locator('.picker .provider-entry')).toHaveCount(1)
  await page.locator('.picker .switch').click()
  await page.getByText('编辑', { exact: true }).click()
  await expect(page.locator('.titlebar h1')).toHaveText('编辑账户')
  await expect(page.getByText('Cursor 存储目录')).toBeVisible()
  await page.getByText('高级设置').click()
  await expect(page.getByText('Cursor 存储目录')).toHaveCount(0)
  await page.keyboard.press('Escape')
  await page.keyboard.press('Escape')
  await showAllAccounts(page)
  await expect(page.locator('#homeLimits .home-limit-account')).toHaveCount(4)
  await page.keyboard.press('Control+k')
  await page.locator('.provider-entry .identity').filter({ hasText: 'DeepSeek' }).click()
  await expect(homeRow(page,'deepseek').locator('.home-limit-toggle')).toHaveAttribute('aria-expanded','true')
  await expect(page.locator('.balance-value')).toHaveText('¥99.92')
  await page.screenshot({ path: info.outputPath('deepseek.png') })
  expect(issues).toEqual([])
})
test('platform list and home share a persistent order without changing the selection', async ({
  page,
}, info) => {
  const issues = await launch(page)
  const orderOnHome = homeOrder(page)
  const entries = page.locator('.provider-entry .identity strong')
  await showAllAccounts(page)
  await expect.poll(orderOnHome).toEqual(['codex','claude','cursor','antigravity','deepseek'])
  await page.keyboard.press('Control+k')
  await page
    .locator('[data-entry="cursor"] .grip')
    .dragTo(page.locator('.provider-entry[data-entry="codex"] .identity'))
  const moved = ['Cursor', 'Codex', 'Claude Code', 'Gemini', 'DeepSeek']
  await expect(entries.first()).toHaveText('Cursor')
  await page.screenshot({ path: info.outputPath('sorted.png') })
  await page.getByRole('checkbox', { name: 'Claude 显示' }).uncheck()
  await page.keyboard.press('Escape')
  await expect.poll(orderOnHome).toEqual(['cursor','codex','antigravity','deepseek'])
  await expect(homeRow(page,'codex')).toContainText('Codex')
  await page.keyboard.press('Control+k')
  await page.getByRole('checkbox', { name: 'Claude 显示' }).check()
  await page.locator('[data-entry="cursor"] .grip').dragTo(page.locator('[data-entry="codex"] .identity'))
  await expect(entries.first()).toHaveText('Codex')
  const search = page.getByPlaceholder('搜索平台或账户')
  await search.fill('编程')
  await expect(entries).toHaveText(['Codex', 'Claude'])
  await search.press('ArrowDown')
  await page.keyboard.press('Alt+ArrowDown')
  await expect(entries).toHaveText(['Claude', 'Codex'])
  await search.fill('谷歌 agy')
  await expect(entries).toHaveText(['Gemini'])
  await search.press('Control+d')
  await expect(page.getByRole('checkbox', { name: 'Gemini 显示' })).not.toBeChecked()
  await search.press('Control+d')
  await expect(page.getByRole('checkbox', { name: 'Gemini 显示' })).toBeChecked()
  await page.keyboard.press('Escape')
  await page.reload()
  await showAllAccounts(page)
  await expect.poll(orderOnHome).toEqual(['claude','cursor','codex','antigravity','deepseek'])
  await expect(homeRow(page,'codex')).toContainText('Codex')
  await homeRow(page,'deepseek').locator('.home-limit-toggle').press('Enter')
  await expect(homeRow(page,'deepseek').locator('.home-limit-toggle')).toHaveAttribute('aria-expanded','true')
  expect(issues).toEqual([])
})
test('旧平台顺序沿用到额度账户，重新排序后主页与列表一致且重启保留', async ({ page }) => {
  await page.addInitScript(() => {
    if (!localStorage.getItem('tokenmeter.widget')) localStorage.setItem('tokenmeter.widget', JSON.stringify({
      limitProviderOrder: 'cursor,codex,claude,antigravity,deepseek',
    }))
  })
  const issues = await launch(page)
  await showAllAccounts(page)
  const orderOnHome = homeOrder(page)
  await expect.poll(orderOnHome).toEqual(['cursor','codex','claude','antigravity','deepseek'])
  await page.keyboard.press('Control+,')
  await page.locator('#settingsPanel [data-manage=platforms]').click()
  const entries = page.locator('.provider-entry .identity strong')
  await expect(entries.first()).toHaveText('Cursor')
  await page.locator('[data-entry=codex] .grip').dragTo(page.locator('[data-entry=cursor] .identity'))
  await expect(entries).toHaveText(['Codex', 'Cursor', 'Claude', 'Gemini', 'DeepSeek'])
  await page.keyboard.press('Escape')
  await page.locator('#settingsButton').click()
  await expect.poll(orderOnHome).toEqual(['codex','cursor','claude','antigravity','deepseek'])
  await page.reload()
  await showAllAccounts(page)
  await expect.poll(orderOnHome).toEqual(['codex','cursor','claude','antigravity','deepseek'])
  await page.keyboard.press('Control+k')
  await expect(entries).toHaveText(['Codex', 'Cursor', 'Claude', 'Gemini', 'DeepSeek'])
  expect(issues).toEqual([])
})

test('细环排序可用箭头和手柄，保留快捷入口且不改变主面板顺序', async ({ page }, info) => {
  const issues = await launch(page)
  await openPanelPage(page, 'rings')
  await page.getByText('额度条快捷入口').click()
  await page.getByRole('checkbox', { name: 'MiMo 显示' }).check()
  await page.getByRole('checkbox', { name: 'OpenAI API 显示' }).check()
  const orderOnHome = homeOrder(page)
  await page.keyboard.press('Escape')
  // 未连接的快捷入口只显示在细环里，主页只列出已连接账户。
  await showAllAccounts(page)
  await expect.poll(orderOnHome).toEqual(['codex','claude','cursor','antigravity','deepseek'])
  await page.evaluate(() =>
    window.dispatchEvent(new CustomEvent('fixture-navigate', { detail: 'ring-order' })),
  )
  const order = page.locator('.meter-page .ring-order')
  await expect(page.locator('#meter-title')).toHaveText('额度条排序')
  await expect(page.locator('dialog[open]')).toHaveCount(0)
  const rows = order.locator('[data-entry]')
  await expect(rows).toHaveCount(7)
  await expect(order.getByLabel('上移 Codex')).toBeDisabled()
  await expect(order.getByLabel('下移 OpenAI API')).toBeDisabled()
  await order.getByLabel('下移 Codex').click()
  await expect(rows.first()).toHaveAttribute('data-entry', 'claude')
  await order.locator('[data-entry="add-openai"] .grip').dragTo(rows.nth(2))
  await expect(rows.nth(2)).toHaveAttribute('data-entry', 'add-openai')
  await order.screenshot({ path: info.outputPath('ring-order.png') })
  await order.getByRole('button', { name: '完成' }).click()
  await expect.poll(() => page.evaluate(() => (window as any).collapsed)).toBe(true)
  await expect.poll(async()=>(await orderOnHome())[0]).toBe('codex')
  expect(await page.evaluate(() => JSON.parse(sessionStorage.getItem('saved-prefs')!).ring_order))
    .toEqual(['claude', 'codex', 'openai', 'cursor', 'antigravity', 'deepseek', 'mimo'])
  await page.setViewportSize({ width: 58, height: 566 })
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
  await expect.poll(async()=>(await orderOnHome())[0]).toBe('codex')
  expect(issues).toEqual([])
})
test('OpenAI 组织设置从账户连接打开，授权和手动填写保持独立', async ({ page }) => {
  const issues = await launch(page)
  await page.keyboard.press('Control+k')
  await page.getByRole('button', { name: '添加账户', exact: true }).click()
  await page.locator('.picker [data-entry=add-openai]').click()
  await expect(page.locator('.connection .source')).toContainText('OpenAI API')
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
  await expect(page.locator('.picker [role=status]')).toHaveText('无法保存设置')
  await expect(toggle).toBeChecked()
  await page.keyboard.press('Escape')
  const notice = (revision: string) =>
    page.evaluate(
      (rev) =>
        window.dispatchEvent(new CustomEvent('fixture-notice', { detail: ['cursor', rev, true] })),
      revision,
    )
  await notice('old')
  await expect(homeRow(page,'codex')).toContainText('Codex')
  await notice('cursor')
  await expect(page.locator('.connection .source')).toContainText('Cursor')
  expect(issues).toEqual([])
})
test('旧报表导航、过期地址和快捷键不能再把明细带回小窗', async ({ page }) => {
  const issues = await launch(page)
  await page.evaluate(() => {
    const api = (window as any).__TAURI_INTERNALS__
    const original = api.invoke
    const reports: string[] = []
    Object.assign(window, { reports })
    api.invoke = (cmd: string, args: any) => {
      if (['usage_overview', 'local_report', 'codex_archive', 'codex_quota_history', 'export_usage',
        'dashboard_trend', 'dashboard_session', 'open_dashboard'].includes(cmd)) reports.push(cmd)
      return original(cmd, args)
    }
  })
  for (const name of ['analytics', 'sources', 'account']) {
    await navigate(page, name)
    await expect(homeRow(page,'codex')).toContainText('Codex')
    await expect(page.locator('.meter-page,.account-report,.usage-overview,.analytics')).toHaveCount(0)
  }
  await page.keyboard.press('F5')
  await page.keyboard.press('Control+,')
  await expect(page.locator('#settingsPanel')).toBeVisible()
  await expect(page.locator('#settingsPanel .meter-management [data-manage]')).toHaveCount(2)
  await expect(page.locator('#settingsPanel')).not.toContainText('账户明细')
  await expect(page.locator('#settingsPanel .meter-management button')).toHaveText(['系统与数据','桌宠'])
  expect(await page.evaluate(() => (window as any).reports)).toEqual([])
  expect(issues).toEqual([])
})

test('display switches control collection and hidden accounts remain manageable', async ({ page }) => {
  const issues = await launch(page)
  await openPanelPage(page, 'collection')
  await expect(page.getByText('只刷新已开启“显示”的额度账户。')).toBeVisible()
  await expect(page.getByText('后台采集')).toHaveCount(0)
  await expect(page.locator('.section-tabs')).toHaveCount(0)
  await page.keyboard.press('Escape')
  await page.keyboard.press('Escape')
  await page.keyboard.press('Control+k')
  const display = (name: string) => page.getByRole('checkbox', { name: name + ' 显示' })
  await display('Codex').uncheck()
  await expect(page.locator('[data-entry=claude]')).toContainText('当前')
  for (const name of ['Claude', 'Cursor', 'Gemini', 'DeepSeek']) await display(name).uncheck()
  await page.keyboard.press('Escape')
  await expect(page.locator('#homePanel [data-manage=connections]')).toBeVisible()
  await expect(page.locator('#homeLimits .home-limit-account')).toHaveCount(0)
  await page.keyboard.press('Control+k')
  await page.locator('[data-entry="antigravity"] .identity').click()
  await expect(page.locator('.picker [role=status]')).toHaveText('请先打开该账户的“显示”开关')
  await display('Gemini').check()
  await page.locator('[data-entry="antigravity"] .identity').click()
  await expect(homeRow(page,'antigravity').locator('.home-limit-toggle')).toHaveAttribute('aria-expanded','true')
  expect(issues).toEqual([])
})
test('隐藏 OpenAI 连接后主页不显示该账户，Codex 读数不受影响', async ({ page }) => {
  const issues = await launch(page)
  await page.evaluate(() => window.dispatchEvent(new Event('fixture-all')))
  await showAllAccounts(page)
  await expandHomeAccount(page)
  const api = homeRow(page,'openai')
  await expect(api).toBeVisible()
  for (const enabled of [false, true]) {
    await page.keyboard.press('Control+k')
    await page.getByRole('checkbox', { name: 'OpenAI API 显示' }).setChecked(enabled)
    await page.keyboard.press('Escape')
    await expect(homeRow(page,'codex')).toContainText('Codex')
    await expect(api).toHaveCount(enabled ? 1 : 0)
    await expect(page.locator('.main-card .hero strong')).toHaveText('82%')
    await expect(page.locator('.api-row')).toHaveCount(0)
  }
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
  await expect(page.locator('.quota-plan')).toHaveText('Google AI Premium')
  await expect(page.locator('.hero strong')).toHaveText('145')
  await expect(page.locator('.main-card .progress')).toHaveCount(0)
  await page.screenshot({ path: info.outputPath('gemini.png') })
  await expect(page.locator('.quota-detail, dialog.details')).toHaveCount(0)
  await expect(homeRow(page,'antigravity').locator('.home-limit-toggle')).toHaveAttribute('aria-expanded','true')
  expect(issues).toEqual([])
})
test('标题栏空白处允许拖动，平台和子页操作不会误拖窗口', async ({page}) => {
  const issues = await launch(page)
  const position = () => page.evaluate(() => (window as any).bounds)
  const initial = await position()
  await expandHomeAccount(page,'claude')
  await expect(homeRow(page,'claude').locator('.home-limit-toggle')).toHaveAttribute('aria-expanded','true')
  await page.keyboard.press('Control+k')
  await page.getByPlaceholder('搜索平台或账户').fill('Cursor')
  await page.locator('.meter-heading button').first().click()
  expect(await position()).toEqual(initial)
  for (const x of [78, 100, 128]) {
    await page.evaluate(() => window.dispatchEvent(new CustomEvent('fixture-move', { detail: { x: 400, y: 360 } })))
    await page.locator('.titlebar').click({ position: { x, y: 9 } })
    await expect.poll(position).toMatchObject({x:1844, y:230})
  }
  await expect(homeRow(page,'claude').locator('.home-limit-toggle')).toHaveAttribute('aria-expanded','true')
  expect(issues).toEqual([])
})

test('M15 细环不再展示周期曲线，读取用量时不请求平台、不重扫历史', async ({page})=>{
  const issues=await launch(page,true)
  await page.setViewportSize({width:detailsWidth,height:640})
  await page.goto('/?fixture=details#ring-details')
  await page.waitForFunction(()=>!!(window as any).ringReady)
  await page.evaluate(()=>{
    const h=window as any
    const invoke=h.__TAURI_INTERNALS__.invoke
    h.cardQueries=[]
    h.__TAURI_INTERNALS__.invoke=(cmd:string,args:any)=>{
      if (['refresh','billing_history','codex_quota_history','scan_usage','local_report'].includes(cmd)) h.cardQueries.push(cmd)
      return invoke(cmd,args)
    }
    window.dispatchEvent(new CustomEvent('fixture-prefs',{detail:{active:'claude'}}))
    window.dispatchEvent(new CustomEvent('fixture-hover',{detail:{id:'codex',top:20}}))
  })
  await expect(page.locator('.hover-card .usage b')).toHaveText(['7.18亿', '82.11亿'])
  await expect(page.locator('.hover-card')).not.toContainText('周期曲线')
  await expect(page.locator('.quota-history')).toHaveCount(0)
  expect(await page.evaluate(()=>(window as any).cardQueries)).toEqual([])
  expect(issues).toEqual([])
})

test('细环有速度时替换本月，切换平台或没有读数时保留本月', async ({ page }, info) => {
  const issues = await launch(page, true)
  await page.setViewportSize({ width: detailsWidth, height: 500 })
  await page.goto('/?fixture=speed#ring-details')
  await page.waitForFunction(() => !!(window as any).ringReady)
  const hover = (id: string) => page.evaluate(id => window.dispatchEvent(
    new CustomEvent('fixture-hover', { detail: id ? { id, top: 70 } : null }),
  ), id)
  const rate = (provider: string) => page.evaluate(provider => window.dispatchEvent(
    new CustomEvent('fixture-rate', { detail: [{
      provider, model: 'test', timedTokens: 1200, timedOutputTokens: 245,
      timedDurationMs: 10000, at: Date.now(), recent: true,
    }] }),
  ), provider)
  const watching = () => page.evaluate(() => (window as any).cardVelocity)
  const tiles = page.locator('.hover-card .usage')
  await hover('codex')
  await expect.poll(watching).toBe(true)
  await rate('claude')
  await expect(tiles.locator('small')).toHaveText(['今日', '本月'])
  await rate('codex')
  await expect(tiles.locator('small')).toHaveText(['今日', '速度'])
  await expect(tiles.locator('b')).toHaveText(['7.18亿', '24.5 tok/s'])
  await expect(tiles.locator('span')).toHaveText(['$563.35', '当前速度'])
  await page.locator('.details-body').screenshot({ path: info.outputPath('ring-speed.png') })
  await hover('deepseek')
  await expect.poll(watching).toBe(false)
  await expect(tiles.locator('small')).toHaveText(['今日', '本月'])
  await expect(tiles).toContainText('¥23.89')
  await hover('codex')
  await expect(tiles.locator('span')).toHaveText(['$563.35', '上次速度'])
  await expect(tiles.locator('b').last()).toHaveText('24.5 tok/s')
  await hover('')
  await expect.poll(watching).toBe(false)
  expect(issues).toEqual([])
})

test('细环用量区分免费、缺价和已知小计，禁用采集后不显示本机用量', async ({ page }) => {
  const issues = await launch(page, true)
  await page.setViewportSize({ width: detailsWidth, height: 500 })
  await page.goto('/?fixture=costs#ring-details')
  await page.waitForFunction(() => !!(window as any).ringReady)
  await page.evaluate(() => {
    const bridge = (window as any).__TAURI_INTERNALS__
    const invoke = bridge.invoke
    bridge.invoke = (cmd: string, args: any) => cmd !== 'ring_recent_sessions' ? invoke(cmd, args) : {
      sessions: [],
      usage: {
        today: 50, month: 11000, today_cost: { priced_usd: 0, unpriced_tokens: 0 },
        month_cost: { priced_usd: args.provider === 'codex' ? 1.25 : 0, unpriced_tokens: 500 },
      },
    }
    window.dispatchEvent(new CustomEvent('fixture-hover', { detail: { id: 'codex', top: 28 } }))
  })
  const tiles = page.locator('.hover-card .usage')
  await expect(tiles.locator('b')).toHaveText(['50', '1.1万'])
  await expect(tiles.locator('span')).toHaveText(['$0.00', '$1.25 *'])
  await expect(tiles.locator('span').last()).toHaveAttribute('title', /500 Token/)
  await page.evaluate(() => window.dispatchEvent(new CustomEvent('fixture-hover', { detail: { id: 'claude', top: 88 } })))
  await expect(tiles.locator('span')).toHaveText(['$0.00', '—'])
  await page.evaluate(() => window.dispatchEvent(new CustomEvent('fixture-prefs', { detail: { disabled_clients: ['claude'] } })))
  await expect(tiles).toHaveCount(0)
  expect(issues).toEqual([])
})

test('详情气泡四边的尖角对准细环，限高时正文独立滚动', async ({ page }, info) => {
  const issues = await launch(page, true)
  await page.goto('/?fixture=bubble#ring-details')
  await page.waitForFunction(() => !!(window as any).ringReady)
  const card = page.locator('.hover-card')
  for (const side of ['right', 'left', 'top', 'bottom']) {
    const horizontal = side === 'top' || side === 'bottom'
    await page.setViewportSize({ width: horizontal ? 280 : detailsWidth, height: 224 })
    await page.evaluate(({ side, horizontal }) => {
      Object.assign(window, { cardSide: side, cardAnchor: 54 })
      window.dispatchEvent(new CustomEvent('fixture-prefs', {
        detail: { ring_recent: true, theme: 'light', reduce_motion: 'on' },
      }))
      window.dispatchEvent(new CustomEvent('fixture-hover', {
        detail: { id: 'codex', top: 54, centerX: horizontal ? 54 : undefined },
      }))
    }, { side, horizontal })
    await expect(card).toHaveClass(new RegExp(side))
    await expect(card.locator('.recent button')).toHaveCount(3)
    await expect(card.locator('.details-body')).toHaveCSS('width', '280px')
    await expect(card).toHaveCSS('height', '224px')
    const points = await card.locator('polygon').evaluate(el => Array.from((el as SVGPolygonElement).points, p => [p.x, p.y]))
    const axis = horizontal ? 1 : 0
    const start = side === 'left' || side === 'top'
    const tip = points.reduce((a, b) => (start ? a[axis] < b[axis] : a[axis] > b[axis]) ? a : b)
    const length = horizontal ? 224 : detailsWidth
    expect(tip[axis] * length).toBeCloseTo(start ? 1 : length - 1, 2)
    expect(tip[1 - axis] * (horizontal ? 280 : 224)).toBeCloseTo(54, 2)
    await card.locator('.usage').scrollIntoViewIfNeeded()
    await expect(card.locator('.usage')).toBeInViewport({ ratio: 1 })
    expect(await card.locator('.details-scroll').evaluate(el => el.scrollTop)).toBeGreaterThan(0)
    await card.screenshot({ path: info.outputPath('bubble-' + side + '.png'), omitBackground: true })
  }
  expect(issues).toEqual([])
})

test('M15 近期会话仅在开启后显示本机历史，点击交接脱敏身份',async({page},info)=>{
  const issues=await launch(page,true)
  await page.setViewportSize({width:detailsWidth,height:670})
  await page.goto('/?fixture=details#ring-details')
  await page.waitForFunction(()=>!!(window as any).ringReady)
  await page.evaluate(()=>window.dispatchEvent(new CustomEvent('fixture-hover',{detail:{id:'codex',top:15}})))
  await expect(page.locator('.heading')).toContainText('Codex')
  const list=page.locator('.recent')
  await expect(list).toHaveCount(0)
  const usage=page.locator('.hover-card .usage')
  await expect(usage.locator('small')).toHaveText(['今日','本月'])
  await expect(usage.locator('b')).toHaveText(['7.18亿', '82.11亿'])
  await expect(usage.locator('span')).toHaveText(['$563.35', '$4,683.04'])
  const toggle=(ring_recent:boolean)=>page.evaluate(ring_recent=>window.dispatchEvent(new CustomEvent('fixture-prefs',{detail:{ring_recent}})),ring_recent)
  await toggle(true)
  await expect(list.locator('button')).toHaveCount(3)
  await expect(list).toContainText('本机历史')
  await expect(usage).toHaveCount(1)
  await expect(list).not.toContainText(/运行中|审批|等待|00000000/)
  await page.locator('.hover-card').screenshot({path:info.outputPath('recent.png')})
  await toggle(false)
  await expect(list).toHaveCount(0)
  await expect(usage.locator('b')).toHaveText(['7.18亿', '82.11亿'])
  await toggle(true)
  await list.locator('button').nth(1).click()
  expect(await page.evaluate(()=>(window as any).openedSession)).toEqual({provider:'codex',sessionKey:'8591f1cad35e'.padEnd(64,'0')})
  await expect(list).toHaveCount(0)
  expect(issues).toEqual([])
})

test('M15 细环间隙保护、点击固定、Esc 和拖动清除', async ({page},info)=>{
  const issues=await launch(page,true)
  await page.setViewportSize({width:detailsWidth,height:600})
  await page.goto('/?fixture=details#ring-details')
  await page.waitForFunction(() => !!(window as any).ringReady)
  const target=(id:string|null)=>page.evaluate(id=>{
    window.dispatchEvent(new CustomEvent('fixture-hover',{detail:id==null?null:{id,top:15}}))
  },id)
  const card=page.locator('.hover-card')
  await target('codex')
  await expect(card.locator('.heading')).toContainText('Codex')
  await expect.poll(() => page.evaluate(() => (window as any).cardPinned)).toBe(false)
  await page.evaluate(()=>{(window as any).inGap=true})
  await target('')
  await page.waitForTimeout(700)
  await expect(card.locator('.heading')).toContainText('Codex')
  await card.locator('.heading strong').click()
  await expect.poll(()=>page.evaluate(()=>(window as any).cardPinned)).toBe(true)
  await page.evaluate(()=>{(window as any).inGap=false})
  await target('claude')
  await target('')
  await expect(card.locator('.heading')).toContainText('Codex')
  await card.screenshot({path:info.outputPath('pinned.png')})
  await page.keyboard.press('Escape')
  await expect(card.locator('.heading')).toHaveCount(0)
  await expect.poll(() => page.evaluate(() => (window as any).cardVisible)).toBe(false)
  await target('deepseek')
  await expect(card).toContainText('¥99.92')
  await card.getByRole('button',{name:'固定',exact:true}).click()
  await target(null)
  await expect(card.locator('.heading')).toHaveCount(0)
  await target('claude')
  await card.locator('.heading').waitFor()
  await page.mouse.move(5,500)
  await card.dispatchEvent('pointerleave')
  await target('')
  await expect(card.locator('.heading')).toHaveCount(0)
  expect(issues).toEqual([])
})

test('M15 同组双周期并排，连续条保留零值、重置时刻和用户配色', async ({ page }, info) => {
  await page.clock.setFixedTime(new Date('2026-12-26T11:34:00'))
  const issues = await launch(page, true)
  await page.setViewportSize({ width: detailsWidth, height: 680 })
  await page.goto('/?fixture=details#ring-details')
  await page.waitForFunction(() => !!(window as any).ringReady)
  await page.evaluate(() => {
    const now = Date.now() / 1000
    window.dispatchEvent(new CustomEvent('fixture-prefs', { detail: { ring_recent: true, ring_segmented: false } }))
    window.dispatchEvent(new CustomEvent('fixture-reading', { detail: ['codex', { revision: 'codex', data: {
      at: now - 180, plan: 'Plus', metrics: {}, windows: [
        { title: '5h', remaining: 0, minutes: 300, reset: now + 5160 },
        { title: '7d', remaining: 68, minutes: 10080, reset: now + 554400 },
      ],
    } }] }))
    window.dispatchEvent(new CustomEvent('fixture-hover', { detail: { id: 'codex', top: 18 } }))
  })
  const card = page.locator('.hover-card')
  await expect(card.locator('.recent button')).toHaveCount(3)
  await expect(card.locator('.metric b')).toHaveText(['剩余 0%', '剩余 68%'])
  await expect(card.locator('.reset').first()).toHaveAttribute('title', '12/26 13:00')
  await expect(card.locator('.segment i')).toHaveCount(2)
  expect(await card.locator('.segment i').evaluateAll(bars => bars.map(b => b.style.width))).toEqual(['0%', '68%'])
  const meters = await card.locator('.gauge').evaluateAll(bars => bars.map(b => b.getBoundingClientRect()))
  expect(meters[0].y).toEqual(meters[1].y)
  expect(meters[0].right).toBeLessThan(meters[1].left)
  await card.screenshot({ path: info.outputPath('counterpart.png') })
  await page.evaluate(() => window.dispatchEvent(new CustomEvent('fixture-prefs', {
    detail: { theme: 'light', ring_colors: { codex: '#6855ba' } },
  })))
  await expect(card.locator('.segment i').last()).toHaveCSS('background-color', 'rgb(104, 85, 186)')
  await card.screenshot({ path: info.outputPath('counterpart-light.png') })
  expect(issues).toEqual([])
})

test('细环详情按周期分段，仅展示平台历史，过期不推算消耗进度', async ({ page }, info) => {
  const issues = await launch(page, true)
  await page.setViewportSize({ width: detailsWidth, height: 480 })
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
  await expect(card.locator('.metric b')).toHaveCSS('font-size', '11px')
  await expect(card.locator('.gauge')).toHaveCSS('height', '6px')
  await expect(card.locator('.segment')).toHaveCount(7)
  expect(await card.locator('.segment i').evaluateAll((els) => els.map((e) => e.style.width)))
    .toEqual(['100%', '100%', '100%', '100%', '13%', '0%', '0%'])
  await expect(card.locator('.pace.fast')).toContainText('消耗偏快')
  await expect(card.locator('.marker')).toHaveCount(1)
  await expect(card.locator('.history')).toHaveCount(0)
  await expect(card.locator('.usage')).toBeVisible()
  const height = (await card.boundingBox())!.height
  await display([89, 75, 59])
  await expect(card.getByText('每周额度 · 剩余额度历史')).toBeVisible()
  await expect(card).toHaveCSS('width', `${detailsWidth}px`)
  await expect(card.locator('.history')).toHaveCSS('height', '44px')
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
  await page.setViewportSize({ width: detailsWidth, height: 600 })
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
  await page.setViewportSize({ width: detailsWidth, height: 220 })
  await card.locator('.history').scrollIntoViewIfNeeded()
  await expect(card.locator('.history')).toBeInViewport({ ratio: 1 })
  expect(await page.locator('.details-scroll').evaluate((el) => el.scrollTop)).toBeGreaterThan(0)
  expect(issues).toEqual([])
})

test('细环仅按更早的 Codex 公开重置预告缩短周额度的消耗预估周期', async ({ page }, info) => {
  const at = new Date('2026-12-29T10:42:00')
  await page.clock.install({ time: at.getTime() - 60000 })
  await page.clock.pauseAt(at)
  const issues = await launch(page, true)
  await page.setViewportSize({ width: detailsWidth, height: 500 })
  await page.goto('/?fixture=details#ring-details')
  await page.waitForFunction(() => !!(window as any).ringReady)
  const now = at.getTime() / 1000
  const reset = new Date('2027-01-05T08:32:00').getTime() / 1000
  const reference = new Date('2026-12-30T16:00:00').getTime() / 1000
  const emit = (name: string, detail: unknown) => page.evaluate(
    ({ name, detail }) => window.dispatchEvent(new CustomEvent(name, { detail })), { name, detail },
  )
  const weekly = { title: '7d', remaining: 90, minutes: 10080, reset }
  const data = { at: now, plan: 'prolite', metrics: {}, windows: [weekly] }
  await emit('fixture-prefs', { reset_news: true })
  await emit('fixture-reading', ['codex', { revision: 'codex', data }])
  await emit('fixture-hover', { id: 'codex', top: 22 })
  const card = page.locator('.hover-card')
  const pace = card.locator('.pace').last()
  await expect(pace).toHaveText('消耗偏快 · 匀速使用应剩 98.7%')
  await emit('fixture-notices', { reference, expires: now - 60 })
  await expect(pace).toHaveText('消耗偏快 · 匀速使用应剩 93.1%（按预告）')
  await expect(card.locator('.gauge')).toHaveAttribute('title', '匀速使用应剩 93.1%（按预告）')
  await expect(pace).toHaveAttribute('title', '匀速使用应剩 93.1%（按预告） · 相差 3.1 个百分点')
  await expect(card.locator('.reset time')).toHaveText('01/05 08:32')
  await expect(card.locator('.metric b')).toHaveText('剩余 90%')
  await card.screenshot({ path: info.outputPath('weekly-reset-pace.png') })

  // 本周已过 130 分钟，若再过 130 分钟就重置，均匀使用的刻度应落在一半。
  const short = { title: '5h', remaining: 70, minutes: 300, reset: now + 4 * 3600 }
  const paired = { ...data, windows: [short, weekly] }
  await emit('fixture-reading', ['codex', { revision: 'codex', data: paired }])
  await emit('fixture-notices', { reference: now + 130 * 60 })
  await expect(card.locator('.pace')).toHaveText(['消耗偏快', '消耗偏慢（按预告）'])
  expect(await card.locator('.marker').evaluateAll(nodes => nodes.map(el => el.style.left))).toEqual(['80%', '50%'])
  await emit('fixture-prefs', { reset_news: false })
  await expect(pace).toHaveAttribute('title', /匀速使用应剩 98.7%/)
  await emit('fixture-prefs', { reset_news: true })
  await emit('fixture-reading', ['claude', { revision: 'claude', data }])
  await emit('fixture-hover', { id: 'claude', top: 22 })
  await expect(pace).toHaveText('消耗偏快 · 匀速使用应剩 98.7%')
  await emit('fixture-hover', { id: 'codex', top: 22 })
  await expect(pace).toHaveText('消耗偏慢（按预告）')
  for (const notice of [{}, { reference: reset + 60 }, { estimate: [now, reference], expires: now + 60 }]) {
    await emit('fixture-notices', notice)
    await expect(pace).toHaveText('消耗偏快')
    await expect(pace).toHaveAttribute('title', /匀速使用应剩 98.7%/)
  }
  await emit('fixture-notices', { reference: now + 130 * 60 })
  await expect(pace).toHaveText('消耗偏慢（按预告）')
  await page.clock.fastForward(130 * 60000)
  await expect(pace).toHaveText('消耗偏快')
  await expect(pace).toHaveAttribute('title', /匀速使用应剩 97.4%/)
  expect(issues).toEqual([])
})

test('Codex preview survives cache expiry until the deadline or a reset', async ({ page }, info) => {
  const issues = await launch(page, true)
  await page.setViewportSize({ width: detailsWidth, height: 500 })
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
  const post = { id: '123', text: 'Reset by tomorrow.', translation: '预计明天前重置。具体时间请关注后续公告，以实际到账为准。' }
  await publish({ reference: now + 3300, expires: now + 166, post })
  await expect(card).toContainText('公开重置预告')
  await expect(card).toContainText('已预告')
  await expect(card).toContainText(/预计 \d+ 分钟内/)
  await expect(card).toContainText(post.translation)
  await expect(card.locator('.details-scroll')).toHaveCSS('border-radius', '18px')
  await expect(card.locator('.details-body')).toHaveCSS('width', '280px')
  await expect(card.locator('.usage')).toBeVisible()
  expect(await card.evaluate(el => el.scrollWidth)).toBe(detailsWidth)
  expect(await card.evaluate(el => el.scrollHeight)).toBeLessThanOrEqual(320)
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
test('panel fonts follow the widget and Gemini source stays optional', async ({ page }) => {
  const issues = await launch(page)
  await expandHomeAccount(page)
  const homeFont = await page.locator('#totalTokens').evaluate(el=>getComputedStyle(el).fontFamily)
  await expect(page.locator('.widget-billing .hero strong')).toHaveCSS('font-family',homeFont)
  await expect(page.locator('.widget-billing .hero strong')).toHaveCSS('font-size','25px')
  await page.keyboard.press('Control+k')
  await page.locator('.provider-entry[data-entry="antigravity"]').getByText('编辑').click()
  const select = page.locator('.connection select')
  await expect(select).toHaveValue('')
  for (const source of ['cli', '', 'desktop', '']) {
    await pickValue(page, '额度来源', source)
    await page.getByText('测试连接', { exact: true }).click()
    await expect(page.getByText('验证通过')).toBeVisible()
    expect(await page.evaluate(() => (window as any).connectionSource)).toBe(source)
  }
  expect(issues).toEqual([])
})
test('主面板的七日用量跟随界面语言', async ({ page }) => {
  const issues = await launch(page)
  await expandHomeAccount(page)
  for (const [language, trend] of [['zh-cn','1.6万'],['zh-tw','1.6萬'],['en','16K'],['ja','1.6万'],['ko','1.6만']]) {
    await page.evaluate(
      (language) => window.dispatchEvent(new CustomEvent('fixture-prefs', { detail: { language } })),
      language,
    )
    await expect(page.locator('.trend-values strong')).toHaveText(trend)
    await expect(page.locator('.statistics,.months')).toHaveCount(0)
  }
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
test('逐个平台只展示本账户额度、余额或积分，不渲染第二套账单', async ({page},info) => {
  const issues = await launch(page)
  await page.evaluate(() => window.dispatchEvent(new Event('fixture-all')))
  await showAllAccounts(page)
  await expect(page.locator('#homeLimits .home-limit-account')).toHaveCount(10)
  for (const [provider, value] of [
    ['codex','82%'], ['claude','64%'], ['cursor','64%'], ['antigravity','82%'],
    ['deepseek','¥128.64'], ['mimo','¥128.64'], ['openai','$15.60'],
    ['workbuddy','865'], ['trae','1,234.56'], ['qoder','300'],
  ]) {
    await navigate(page, provider)
    await expect(homeRow(page, provider).locator('.home-limit-toggle')).toHaveAttribute('aria-expanded','true')
    await expect(page.locator('.widget-billing .hero strong')).toHaveText(value)
    await expect(page.locator('.billing-summary,.overview-card,.quota-detail,.usage-overview,.activity-plot')).toHaveCount(0)
    if (provider === 'workbuddy') {
      await expect(page.locator('.credit-groups')).toContainText('865 / 1,000')
      await expect(page.locator('.credit-trend')).toContainText('暂无记录')
    }
    if (['openai', 'workbuddy', 'trae', 'qoder'].includes(provider))
      await expect(page.locator('.trend .weekly button')).toHaveCount(0)
    expect(await page.locator('.widget-billing').evaluate(el=>el.scrollWidth-el.clientWidth)).toBeLessThanOrEqual(1)
    expect(page.viewportSize()).toEqual({ width:360, height:650 })
    if (provider === 'openai' || provider === 'workbuddy') await page.screenshot({path:info.outputPath(provider+'.png')})
  }
  expect(issues).toEqual([])
})

test('WorkBuddy 账单按北京时间切换积分趋势和模型排行，不把积分算成 Token', async ({page},info) => {
  await page.clock.setFixedTime(new Date('2026-12-27T16:10:00Z'))
  const errors = await launch(page)
  await page.evaluate(() => {
    const host = window as any
    const invoke = host.__TAURI_INTERNALS__.invoke
    host.bills = 0
    host.__TAURI_INTERNALS__.invoke = (cmd: string, args: any) => {
      if (cmd !== 'billing_history' || args.id !== 'workbuddy') return invoke(cmd, args)
      host.bills++
      const point = (cost: number) => ({ tokens: 0, cost, calls: 1 })
      return Promise.resolve({ unit: 'credits', at: Date.now()/1000, stale: false, days: {
        '2026-11-30': { old: point(99) },
        '2026-12-02': { 'deepseek-v4.1-flash': point(65.07), 'hy4-flash-free': point(0) },
        '2026-12-07': { 'deepseek-v4.1-flash': point(195) },
        '2026-12-14': { 'deepseek-v4.1-flash': point(420) },
        '2026-12-15': { 'deepseek-v4.1-flash': point(280) },
        '2026-12-16': { 'deepseek-v4.1-flash': point(482.22) },
        '2026-12-18': { 'deepseek-v4.1-flash': point(205) },
        '2026-12-19': { 'deepseek-v4.1-flash': point(453) },
        '2026-12-25': { 'deepseek-v4-pro': point(255.59) },
        '2026-12-28': { 'deepseek-v4.1-flash': point(471), 'wb-lite': point(0) },
      } })
    }
    window.dispatchEvent(new Event('fixture-all'))
  })
  await showAllAccounts(page)
  await navigate(page, 'workbuddy')
  const trend = page.locator('.credit-trend')
  const rank = page.locator('.credit-rank')
  await expect(trend.getByRole('button', { name: '近 7 天' })).toHaveAttribute('aria-pressed', 'true')
  await expect(rank.getByRole('button', { name: '今日' })).toHaveAttribute('aria-pressed', 'true')
  await expect(trend.locator('.weekly button')).toHaveCount(7)
  await expect(trend.locator('.trend-values strong')).toHaveText('726.59')
  await expect(rank.locator('.ranking b')).toHaveText(['471','0'])
  await trend.getByRole('button', { name: '本月' }).click()
  await rank.getByRole('button', { name: '本月' }).click()
  await expect(trend.locator('.trend-values strong')).toHaveText('2,826.88')
  await expect(trend.locator('.weekly button')).toHaveCount(28)
  await expect(trend.locator('.trend-values b')).toHaveText(['100.96','482.22'])
  await expect(rank.locator('.ranking b')).toHaveText(['2,571.29','255.59','0','0'])
  await expect(page.locator('.widget-billing')).not.toContainText('Token')
  await expect.poll(() => trend.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
  await rank.scrollIntoViewIfNeeded()
  await page.screenshot({path:info.outputPath('workbuddy-month.png')})
  await trend.getByRole('button', { name: '近 7 天' }).click()
  await expect(trend.locator('.weekly button')).toHaveCount(7)
  await expect(trend.locator('.trend-values strong')).toHaveText('726.59')
  await rank.getByRole('button', {name:'今日'}).click()
  await expect(rank.locator('.ranking b')).toHaveText(['471','0'])
  await trend.locator('.weekly button').first().click()
  await expect(rank).toContainText('暂无记录')
  expect(await page.evaluate(()=>(window as any).bills)).toBe(1)
  expect(errors).toEqual([])
})

test('credit connections use masked fields and explicit verification', async ({ page }, info) => {
  const issues = await launch(page)
  await page.keyboard.press('Control+k')
  await page.getByRole('button', { name: '添加账户', exact: true }).click()
  await page.getByPlaceholder('搜索 AI 平台').fill('签到')
  await expect(page.locator('.provider-entry .main-view-link-title')).toHaveText(['WorkBuddy', 'TRAE CN', 'Qoder CN'])
  await page.locator('[data-entry="add-trae"]').click()
  await expect(page.getByPlaceholder('X-Cloudide-Session')).toHaveAttribute('type', 'password')
  await page.screenshot({ path: info.outputPath('trae-login.png') })
  await page.getByText('浏览器授权…', { exact: true }).click()
  await page.getByText('验证并保存', { exact: true }).click()
  expect(await page.evaluate(() => (window as any).savedLogin)).toBe('trae')
  await page.keyboard.press('Escape')
  await page.keyboard.press('Control+k')
  await page.getByRole('button', { name: '添加账户', exact: true }).click()
  await page.locator('[data-entry="add-qoder"]').click()
  await expect(page.getByPlaceholder('个人访问令牌（PAT）')).toHaveAttribute('type', 'password')
  await expect(page.getByText('打开 Qoder 令牌设置')).toBeVisible()
  await page.getByText('测试连接', { exact: true }).click()
  await expect(page.getByText('验证通过', { exact: true })).toBeVisible()
  expect(issues).toEqual([])
})
test('automatic check-in defaults to daily and shares the selected time and days', async ({ page }, info) => {
  const issues = await launch(page)
  await page.evaluate(() => window.dispatchEvent(new Event('fixture-all')))
  await navigate(page, 'summary')
  const schedule = page.locator('.checkin-schedule')
  const toggle = schedule.getByRole('switch', { name: '定时签到' })
  const time = schedule.getByLabel('签到时间', { exact: true })
  const day = (name: string) => schedule.getByRole('button', { name, exact: true })
  await expect(toggle).not.toBeChecked()
  await schedule.locator('.link').click()
  await expect(time).toHaveValue('10:05')
  await expect(day('每天')).toHaveAttribute('aria-pressed', 'true')
  await time.fill('08:35')
  await time.blur()
  await expect(page.locator('.checkins')).toContainText('Qoder CN')
  await day('周日').click()
  await day('周二').click()
  await expect(schedule.locator('[aria-pressed=true]')).toHaveText(['周二', '周日'])
  await day('周二').click()
  await toggle.check()
  await expect(toggle).toBeChecked()
  await page.screenshot({ path: info.outputPath('schedule-sunday.png') })
  await page.reload()
  await expect(page.locator('#homePanel')).toBeVisible()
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
  await expect(page.getByRole('button', { name: '一键签到' })).toBeDisabled()
  await receipt('claimed')
  await expect(row).toContainText('+50 积分')
  await expect(row).toContainText('已签到')
  await expect(page.getByRole('button', { name: '一键签到' })).toBeEnabled()
  await page.screenshot({ path: info.outputPath('schedule-daily.png') })
  await toggle.uncheck()
  await expect(time).toHaveValue('14:25')
  await expect(day('每天')).toHaveAttribute('aria-pressed', 'true')
  expect(issues).toEqual([])
})
test('single WorkBuddy account syncs external check-in on refresh without claiming', async ({ page }, info) => {
  const issues = await launch(page)
  await expect(homeRow(page,'codex')).toBeVisible()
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
  await navigate(page, 'summary')
  const card = page.locator('.checkins')
  const row = card.locator('.checkin[data-id=workbuddy]')
  await expect(row.getByRole('button', {name:'签到 · WorkBuddy'})).toBeVisible()
  await expect(row).toContainText('WorkBuddy')
  await expect(row).toContainText('9,900.86')
  await page.screenshot({ path: info.outputPath('workbuddy-ready.png') })
  await page.evaluate(() => sessionStorage.setItem('offline', '1'))
  await page.keyboard.press('F5')
  await expect(row.getByText('重查状态')).toBeVisible()
  await expect(row.getByText('已签到')).toHaveCount(0)
  await page.evaluate(() => sessionStorage.setItem('external', '1'))
  await page.keyboard.press('F5')
  await expect(row.getByText('已签到')).toBeVisible()
  await expect(row.getByRole('button', { name: '签到 · WorkBuddy' })).toHaveCount(0)
  await expect(card.getByRole('switch', { name: '定时签到' })).not.toBeChecked()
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
  await expect(homeRow(page,'codex')).toBeVisible()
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
  await navigate(page, 'summary')
  const row = (id: string) => page.locator('.checkin[data-id="' + id + '"]')
  await expect(row('workbuddy')).toContainText('已签到')
  await expect(row('workbuddy').locator('button')).toHaveCount(0)
  await expect(row('qoder')).toContainText('暂无可领')
  expect(await page.evaluate(() => (window as any).claims)).toEqual([])
  await page.getByRole('button', { name: '一键签到' }).click()
  await expect(row('trae')).toContainText('+50 积分')
  expect(await page.evaluate(() => (window as any).claims)).toEqual(['trae'])
  expect(issues).toEqual([])
})
test('manual check-in isolates accounts, handles partial failure and skips hidden accounts', async ({
  page,
}, info) => {
  const issues = await launch(page)
  await expect(homeRow(page,'codex')).toBeVisible()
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
  const all = page.getByRole('button', { name: '一键签到' })
  await navigate(page, 'trae')
  await expect(page.locator('.hero strong')).toHaveText('1,234.56')
  await navigate(page, 'summary')
  await expect(row('trae')).toContainText('1,234.56 积分')
  await expect(row('workbuddy')).toContainText('865 积分')
  await page.keyboard.press('F5')
  expect(await calls()).toEqual([])
  await row('trae').getByText('签到', { exact: true }).click()
  await expect(all).toBeDisabled()
  await navigate(page, 'qoder')
  await expect(homeRow(page,'qoder').locator('.home-limit-toggle')).toHaveAttribute('aria-expanded','true')
  await navigate(page, 'summary')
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
  await expandHomeAccount(page)
  await expect(homeRow(page,'codex')).toBeVisible()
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
  await read({ error: 'AUTH_EXPIRED' })
  await expect(page.locator('.main-card')).toHaveClass(/stale/)
  await read({ error: 'NETWORK_TIMEOUT' })
  await expect(page.locator('.main-card .main-line small')).toHaveAttribute('title', /连接超时/)
  await expect(page.locator('.quota-detail,.api-row')).toHaveCount(0)
  await read({ remaining_tokens: 245000, forecast_window: '7d' })
  await expect(hint).toHaveCount(0)
  await expect(page.locator('.main-card')).not.toContainText('上次公开重置')
  expect(issues).toEqual([])
})
test('单个额度窗口仅展示当前读数，不加载旧明细和年度图', async ({ page }, info) => {
  const issues = await launch(page)
  await expandHomeAccount(page)
  await expect(homeRow(page,'codex')).toBeVisible()
  await page.evaluate(() => {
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
  await expect(page.locator('.hero strong')).toHaveText('50%')
  await expect(page.locator('.main-card .progress')).toHaveCount(1)
  await expect(page.locator('.year-scroll, .quota-detail, dialog.details, .quota-history')).toHaveCount(0)
  await page.screenshot({ path: info.outputPath('compact.png') })
  expect(issues).toEqual([])
})
test('ball has continuous motion, antialiasing clearance and skips hidden frames', async ({
  page,
}, info) => {
  await page.setViewportSize({ width: 88, height: 88 })
  const issues = await launch(page, true)
  const sample = (remaining: number) => page.evaluate(remaining => {
    const data = { at: Date.now() / 1000, windows: [{ title: '7d', remaining, minutes: 10080 }], metrics: {} }
    window.dispatchEvent(new CustomEvent('fixture-reading', { detail: ['codex', { revision: 'codex', data }] }))
  }, remaining)
  await sample(50)
  const liquid = page.locator('.water .liquid')
  await expect(liquid).toBeVisible()
  const initial = await liquid.getAttribute('d')
  await page.screenshot({ path: info.outputPath('ball-a.png'), omitBackground: true })
  await expect.poll(() => liquid.getAttribute('d')).not.toBe(initial)
  await page.waitForTimeout(440)
  await page.screenshot({ path: info.outputPath('ball-b.png'), omitBackground: true })
  const shell = await page.locator('.shell').boundingBox()
  expect(shell!.x).toBeGreaterThan(2.5)
  for (const remaining of [50, 25, 75, 50]) {
    await sample(remaining)
    await sample(remaining)
    const path = await liquid.getAttribute('d')
    await expect.poll(() => liquid.getAttribute('d')).not.toBe(path)
  }
  await page.evaluate(() => window.dispatchEvent(new CustomEvent('fixture-expanded', { detail: true })))
  const hiddenPath = await liquid.getAttribute('d')
  await page.waitForTimeout(150)
  expect(await liquid.getAttribute('d')).toBe(hiddenPath)
  await page.evaluate(() => window.dispatchEvent(new CustomEvent('fixture-expanded', { detail: false })))
  await expect.poll(() => liquid.getAttribute('d')).not.toBe(hiddenPath)
  expect(issues).toEqual([])
})
test('刷新与提醒在同一页滚动，系统页仍独立切换标签并重置滚动位置', async ({ page }, info) => {
  const issues = await launch(page)
  await openPanelPage(page, 'collection')
  await expect(page.locator('.section-tabs')).toHaveCount(0)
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
  const content = page.locator('.settings-content')
  const title = page.locator('.meter-heading')
  const top = await title.boundingBox()
  await content.evaluate((el) => (el.scrollTop = el.scrollHeight))
  expect(await content.evaluate((el) => el.scrollTop)).toBeGreaterThan(0)
  expect((await content.boundingBox())!.y).toBeGreaterThan(top!.y + top!.height)
  expect(await title.boundingBox()).toEqual(top)
  await page.screenshot({ path: info.outputPath('scrolled.png') })
  await page.setViewportSize({width:320,height:390})
  await openPanelPage(page, 'system')
  await content.evaluate(el => el.scrollTop = el.scrollHeight)
  await page.getByText('更新与关于', { exact: true }).click()
  await expect.poll(() => content.evaluate((el) => el.scrollTop)).toBe(0)
  expect(issues).toEqual([])
})
test('日摘要保留开关仍可用，历史清除入口和日期查询均已停用', async ({ page }, info) => {
  const issues = await launch(page)
  await openPanelPage(page, 'system')
  const toggle = page.getByLabel('保留 Codex 本机日摘要')
  await expect(toggle).toBeChecked()
  await toggle.uncheck()
  await expect.poll(() => page.evaluate(() => JSON.parse(sessionStorage.getItem('saved-prefs')!).codex_archive)).toBe(false)
  await expect(page.getByText(/额度实测保留近 14 天/)).toBeVisible()
  await page.screenshot({ path: info.outputPath('storage.png') })
  await page.reload()
  await openPanelPage(page, 'system')
  await expect(toggle).not.toBeChecked()
  await expect(page.getByRole('button', {name:'清除数据'})).toHaveCount(0)
  await expect(page.getByText('确认清除', { exact: true })).toHaveCount(0)
  await expect(page.locator('.clear-history, .history-calendar, .meter-page input[type=date]')).toHaveCount(0)
  expect(await page.evaluate(() => sessionStorage.getItem('history-command'))).toBeNull()
  await expect(page.getByRole('button', {name:'Codex 日摘要'})).toHaveCount(0)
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
  const openTasks = () => openPanelPage(page, 'tasks')
  await expect(page.locator('#homePanel [data-manage=connections]')).toBeVisible()
  await page.keyboard.press('Control+,')
  await page.locator('[data-settings-section=window]').click()
  await page.locator('[data-manage=tasks]').click()
  await expect(monitor).toBeDisabled()
  await page.getByRole('button', { name: '安装扩展' }).click()
  await expect(trust).toHaveText('正在检查')
  await changeTrust('pending')
  await expect(trust).toHaveText('等待授权')
  await expect(page.locator('.meter-page')).toContainText('授权后自动开启任务监控')
  await expect(page.locator('.meter-page')).toContainText('/hooks')
  await expect(page.locator('.meter-page')).toContainText('--codex-task-hook')
  await expect(page.locator('.meter-page')).toContainText('只信任')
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
  const interactive = page.getByLabel('在顶部额度条审批命令', { exact: true })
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
  await expect(page.locator('.meter-page')).not.toContainText('授权后自动开启任务监控')
  await changeTrust('trusted')
  await expect(trust).toHaveText('已授权')
  await expect(monitor).not.toBeChecked()
  await expect(approval).toBeDisabled()
  await expect(completion).toBeDisabled()
  await monitor.check()
  await page.keyboard.press('Escape')
  await expect(page.locator('#settingsPanel')).toBeVisible()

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
  await page.locator('.meter-heading button').first().click()
  await expect(page.locator('#homePanel [data-manage=connections]')).toBeVisible()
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
  const open = () => openPanelPage(page, 'tasks')
  const platform = page.locator('.meter-page select[aria-label=任务平台]')
  const enabled = page.getByLabel('启用任务监控', { exact: true })
  const approval = page.getByLabel('审批提醒', { exact: true })
  const completion = page.getByLabel('完成通知', { exact: true })
  const install = page.getByRole('button', { name: '安装扩展', exact: true })
  const rows = page.locator('.task-row')
  await open()
  await expect(platform).toHaveValue('codex')
  await pickValue(page, '任务平台', 'dsh')
  await expect(install).toHaveCount(0)
  await enabled.check()
  await completion.check()
  await expect(approval).not.toBeChecked()
  await pickValue(page, '任务平台', 'claude')
  await expect(enabled).toBeDisabled()
  await install.click()
  await enabled.check()
  await approval.check()
  await expect(completion).not.toBeChecked()
  await expect(page.getByText('在顶部额度条审批命令', { exact: true })).toHaveCount(0)
  await pickValue(page, '任务平台', 'cursor')
  await expect(install).toBeEnabled()
  await expect(enabled).toBeDisabled()
  await pickValue(page, '任务平台', 'dsh')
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
  await pickValue(page, '任务平台', 'claude')
  await expect(rows).toHaveCount(1)
  await expect(rows).toContainText('修复工具提示')
  await expect(approval).toBeChecked()
  await page.getByRole('button', { name: '移除扩展', exact: true }).click()
  await expect(enabled).toBeDisabled()
  await expect(rows).toHaveCount(0)
  await pickValue(page, '任务平台', 'dsh')
  await expect(rows).toContainText('核验账单去重')
  await page.reload()
  await open()
  await pickValue(page, '任务平台', 'dsh')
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
  await expect(page.locator('.meter-tasks b')).toHaveCount(0)
  await page.locator('.meter-tasks').click()
  await expect(page.locator('.meter-page[data-page=sessions]')).toBeVisible()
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
  await pickValue(page, '任务平台', 'dsh')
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

test('暂停任务后旧开关和旧通知不再显示任务，保留主页', async ({ page }) => {
  const issues = await launch(page)
  await expandHomeAccount(page)
  await page.evaluate(() => {
    const codex = { enabled: true, approval: true, completion: true }
    window.dispatchEvent(new CustomEvent('fixture-prefs', { detail: { task_monitor: { codex } } }))
    window.dispatchEvent(new CustomEvent('fixture-navigate', { detail: 'sessions' }))
  })
  await expect(page.locator('.hero strong')).toHaveText('82%')
  await expect(page.locator('.meter-tasks')).toHaveCount(0)
  await expect(page.locator('[data-manage=tasks]')).toHaveCount(0)
  await navigate(page, 'tasks')
  await expect(page.locator('.meter-page')).toHaveCount(0)
  await navigate(page, 'summary')
  await expect(page.locator('#homePanel')).toBeVisible()
  await expect(page.locator('.meter-tasks')).toHaveCount(0)
  expect(issues).toEqual([])
})

test('任务首屏直接看执行进展，返回保留原来的额度或主页', async ({ page }, info) => {
  const issues = await launch(page, false, false, true)
  await expandHomeAccount(page)
  await expect(homeRow(page,'codex')).toContainText('Codex')
  await page.evaluate(() => {
    const updated = Math.floor(Date.now() / 1000)
    const options = { enabled: true, approval: true, completion: true }
    window.dispatchEvent(new CustomEvent('fixture-prefs', { detail: { task_monitor: { codex: options, sources: { dsh: options } } } }))
    window.dispatchEvent(new CustomEvent('fixture-tasks', { detail: [
      { id: 'one', title: '核对平台账单与本机记录', project: 'TokenSpider', state: 'running', model: 'gpt-5.4', tool: 'read', updated, started: updated - 135, total: 26640, can_open: true },
      { id: 'two', title: '修复顶部细环的位置偏移', project: 'TokenSpider', state: 'running', provider: 'dsh', platform: 'DeepSeek Harness', tool: 'edit', model: 'deepseek-v4', updated: updated - 3, started: updated - 30 },
    ] }))
  })
  await expect(page.locator('.meter-tasks b')).toHaveText('2')
  await waitPanelLayout(page)
  await page.screenshot({ path: info.outputPath('platform-entry.png') })
  await page.locator('.meter-tasks').click()
  await expect(page.locator('.session-row')).toHaveCount(2)
  await expect(page.locator('.session-detail')).toContainText('读取文件')
  await waitPanelLayout(page)
  await page.screenshot({ path: info.outputPath('active-tasks.png') })
  await page.locator('.meter-heading button').first().click()
  await expect(page.locator('.hero strong')).toHaveText('82%')
  await navigate(page, 'summary')
  await expect(page.locator('#homePanel')).toBeVisible()
  await waitPanelLayout(page)
  await page.screenshot({ path: info.outputPath('home.png') })
  await page.locator('.meter-tasks').click()
  await expect(page.locator('.session-row')).toHaveCount(2)
  await page.keyboard.press('Escape')
  await expect(page.locator('#homePanel')).toBeVisible()
  await navigate(page, 'claude')
  await expect(page.locator('.hero strong')).toHaveText('64%')
  expect(issues).toEqual([])
})

test('设置只保留一套外观、常规和窗口选项，管理子页沿原路径返回', async ({ page }, info) => {
  const issues = await launch(page)
  await openSettingsSection(page, 'general')
  await expect(page.locator('[data-manage=tasks], [data-manage=appearance], [data-manage=desktop], [data-manage=overview]')).toHaveCount(0)
  await expect(page.locator('#languageInput, #startAtLoginInput')).toHaveCount(2)
  for (const lang of ['en', 'zh-TW', 'ja', 'ko', 'zh-CN']) {
    await widgetSelect(page, 'languageInput', lang)
    await expect(page.locator('html')).toHaveAttribute('lang', new RegExp('^' + lang + '$', 'i'))
    expect(await page.locator('main').evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true)
  }
  await page.locator('[data-manage=system]').click()
  await expect(page.locator('.meter-page')).toContainText('应用数据目录')
  await expect(page.locator('.meter-page select[aria-label=Language]')).toHaveCount(0)
  await page.keyboard.press('Escape')
  await openSettingsSection(page, 'window')
  await page.locator('[data-manage=pets]').click()
  await expect(page.getByTitle('新增实例')).toBeVisible()
  await page.getByTitle('新增实例').click()
  await page.getByText('关闭全部桌宠').click()
  await expect(page.getByText('关闭全部桌宠')).toHaveCount(0)
  await page.keyboard.press('Escape')
  await openSettingsSection(page, 'tools')
  await expect(page.locator('[data-settings-section=tools]')).toContainText('本机用量')
  await page.locator('.roots summary').click()
  await expect(page.locator('.roots button')).toHaveAttribute('title', 'C:/example')
  await expect(page.locator('[data-manage=collection], [data-settings-section=limits]')).toHaveCount(0)
  await expect(page.locator('#settingsPanel [data-manage=platforms]')).toBeHidden()
  await page.locator('#settingsPageBack').click()
  await page.locator('#settingsPanel [data-manage=platforms]').click()
  await expect(page.locator('#meter-title')).toHaveText('额度账户')
  await expect(page.locator('.picker .provider-entry')).toHaveCount(5)
  await expect(page.locator('.picker .provider-entry.add')).toHaveCount(0)
  await page.getByText('刷新与提醒', { exact: true }).click()
  await expect(page.locator('.meter-page .checkin-schedule, .meter-page .roots')).toHaveCount(0)
  await expect(page.locator('.meter-page')).not.toContainText('分时图表样式')
  await expect(page.locator('.meter-page')).not.toContainText('分时统计间隔')
  await expect(page.locator('.meter-page').getByLabel(/刷新间隔/)).toHaveValue('60')
  await page.getByText('低额度提醒', { exact: true }).click()
  await expect(page.getByText('剩余额度阈值', { exact: false })).toBeVisible()
  await page.keyboard.press('Escape')
  await page.getByText('添加账户', { exact: true }).click()
  await expect(page.locator('#meter-title')).toHaveText('选择平台')
  await expect(page.locator('.picker input[type=checkbox], .picker .grip, .picker [data-entry=codex]')).toHaveCount(0)
  await page.getByText('管理多账户').click()
  await expect(page.locator('#meter-title')).toHaveText('多账户')
  for (const title of ['选择平台', '额度账户']) {
    await page.keyboard.press('Escape')
    await expect(page.locator('#meter-title')).toHaveText(title)
  }
  await page.keyboard.press('Escape')
  await expect(page.locator('[data-settings-section=tools]')).toBeVisible()
  await expect(page.locator('.roots')).toBeHidden()
  await page.screenshot({ path: info.outputPath('settings.png') })
  await page.locator('#settingsButton').click()
  await expect(page.locator('#homePanel')).toBeVisible()
  expect(issues).toEqual([])
})

test('OpenAI 授权与手填切换后只验证当前输入，浏览器确认不走手填保存', async ({ page }) => {
  const issues = await launch(page)
  await page.evaluate(() => {
    const w = window as any
    const original = w.__TAURI_INTERNALS__.invoke
    w.loginCalls = []
    w.__TAURI_INTERNALS__.invoke = async (command: string, args: any) => {
      if (['start_login', 'cancel_login', 'finish_login', 'test_connection', 'save_connection'].includes(command)) {
        w.loginCalls.push([command, args.provider, args.fields?.ORGANIZATION ?? ''])
        return
      }
      return original(command, args)
    }
  })
  const form = page.locator('form.connection')
  const login = form.getByText('浏览器授权…', { exact: true })
  const organization = form.locator('label').filter({ hasText: 'OpenAI-Organization' }).locator('input')
  const calls = () => page.evaluate(() => (window as any).loginCalls)
  for (const browser of [false, true]) {
    await navigate(page, 'connect:openai')
    await login.click()
    await expect(organization).toBeDisabled()
    if (!browser) {
      await form.getByText('手动填写', { exact: true }).click()
      for (const id of ['one', 'two', 'three']) {
        await organization.fill(id)
        await form.getByText('测试连接', { exact: true }).click()
        await expect(form.getByText('验证通过', { exact: true })).toBeVisible()
      }
      await organization.fill('four')
    }
    await form.getByText('验证并保存', { exact: true }).click()
    await expect(form).toBeHidden()
  }
  expect(await calls()).toEqual([
    ['start_login', 'openai', ''], ['cancel_login', 'openai', ''],
    ...['one', 'two', 'three', 'four'].map(id => ['test_connection', 'openai', id]),
    ['save_connection', 'openai', 'four'], ['start_login', 'openai', ''], ['finish_login', 'openai', ''],
  ])
  expect(issues).toEqual([])
})

test('connection verification and isolated sign in', async ({ page }, info) => {
  const issues = await launch(page)
  await page.keyboard.press('Control+k')
  await page.getByRole('button', { name: '添加账户', exact: true }).click()
  await page.locator('.provider-entry.add').filter({ hasText: 'MiMo' }).click()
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
test('M15 球与托盘分别保存主读数，缺少周额度不替换为其他窗口',async({page},info)=>{
  const issues=await launch(page)
  await expect.poll(()=>page.evaluate(()=>(window as any).trayTitles)).toContain('仪表盘')
  const tray=()=>page.evaluate(()=>(window as any).trayReading)
  await expect.poll(tray).toEqual({tooltip:'TokenMeter',pixels:null})
  await openSettingsSection(page, 'window')
  await page.locator('#display-tab-floatingBubble').click()
  await widgetSelect(page, 'meterBallReading', 'weekly')
  await page.locator('#display-tab-tray').click()
  await widgetSelect(page, 'meterTrayReading', 'lowest')
  await expect.poll(async()=>(await tray()).tooltip).toContain('53%')
  expect((await tray()).pixels).toHaveLength(4096)
  await page.screenshot({path:info.outputPath('presets.png')})
  await page.locator('#display-tab-edgeDock').click()
  await page.locator('#meterRingEnabled').check()
  await page.locator('#meterRingRecent').check()
  await page.locator('#display-tab-floatingBubble').click()
  await page.locator('#meterBallEnabled').check()
  await expect(page.locator('#meterBallReading')).toHaveValue('weekly')
  await page.locator('#display-tab-tray').click()
  await widgetSelect(page, 'meterTrayReading', 'icon')
  await expect.poll(tray).toEqual({tooltip:'TokenMeter',pixels:null})
  await page.goto('/?fixture=preset#floating')
  await page.setViewportSize({width:88,height:88})
  await expect(page.locator('.water .labels').first()).toContainText('53%')
  await page.screenshot({path:info.outputPath('weekly-ball.png'),omitBackground:true})
  await page.locator('.ball').hover()
  await page.mouse.wheel(0,-100)
  await expect.poll(()=>page.evaluate(()=>(window as any).bounds.width)).toBe(92)
  await page.evaluate(()=>window.dispatchEvent(new CustomEvent('fixture-prefs',{detail:{active:'cursor'}})))
  await expect(page.locator('.water .labels').first()).toContainText('--')
  await page.evaluate(()=>window.dispatchEvent(new CustomEvent('fixture-prefs',{detail:{active:'deepseek',ball_reading:'balance'}})))
  await expect(page.locator('.money-ball')).toContainText('¥99.92')
  await expect(page.locator('.money-ball')).toContainText('¥1.34')
  expect(await page.evaluate(()=>JSON.parse(sessionStorage.getItem('saved-prefs')!))).toMatchObject({
    floating:'ball',ring_recent:true,ball_reading:'weekly',tray_reading:'icon',size:92,
  })
  expect(issues).toEqual([])
})

test('M15 本地跨日后球和托盘清除昨日金额，新快照为零仍显示零', async ({ page }, info) => {
  await page.clock.install({ time: new Date(2026, 11, 31, 23, 59, 30) })
  const issues = await launch(page)
  const tooltip = () => page.evaluate(() => (window as any).trayReading?.tooltip)
  await expect.poll(tooltip).toBe('TokenMeter')
  const select = (mode: string) => page.evaluate(mode => {
    window.dispatchEvent(new CustomEvent('fixture-prefs', {
      detail: { active: 'deepseek', tray_reading: 'primary', ball_reading: mode },
    }))
  }, mode)
  const sample = (cost: number, yesterday = false, month = 45.67) => page.evaluate(({ cost, yesterday, month }) => {
    const at = new Date()
    if (yesterday) at.setDate(at.getDate() - 1)
    window.dispatchEvent(new CustomEvent('fixture-reading', { detail: ['deepseek', {
      revision: 'deepseek', error: yesterday ? 'NETWORK_ERROR' : '',
      data: { at: at.getTime() / 1000, currency: 'CNY', balance: 99.92, windows: [],
        metrics: { today_cost: cost, month_cost: month, today_tokens: 67000, month_tokens: 156000 } },
    }] }))
  }, { cost, yesterday, month })
  await select('primary')
  await sample(12.34)
  await expect.poll(tooltip).toContain('今日使用 · ¥12.34')
  await page.clock.fastForward(45000)
  await expect.poll(tooltip).toContain('今日使用 · --')
  await sample(12.34, true)
  await expect.poll(tooltip).toContain('今日使用 · -- · 缓存数据')
  await sample(0)
  await expect.poll(tooltip).toContain('今日使用 · ¥0.00')

  await page.goto('/?fixture=midnight#floating')
  await expect(page.locator('.ball')).toBeVisible()
  await page.setViewportSize({ width: 88, height: 88 })
  await select('primary')
  await sample(12.34, true)
  const labels = page.locator('.money-ball text')
  await expect(labels).toHaveText(['今日使用', '--', '余额', '¥99.92'])
  await expect(page.locator('.money-ball')).toHaveCSS('width', '88px')
  await page.screenshot({ path: info.outputPath('midnight-ball.png'), omitBackground: true })
  await select('balance')
  await expect(labels).toHaveText(['余额', '¥99.92', '今日使用', '--'])
  await sample(0)
  await expect(labels).toHaveText(['余额', '¥99.92', '今日使用', '¥0.00'])

  await page.setViewportSize({ width: detailsWidth, height: 600 })
  await page.goto('/?fixture=midnight-card#ring-details')
  await page.waitForFunction(() => !!(window as any).ringReady)
  await sample(12.34, true)
  await page.evaluate(() => window.dispatchEvent(new CustomEvent('fixture-hover', { detail: { id: 'deepseek', top: 20 } })))
  const card = page.locator('.hover-card')
  await expect(card).toContainText('¥99.92')
  await expect(card.locator('.usage')).toHaveCount(0)
  for (const month of [0, 1.25, 101.99]) {
    await sample(0, false, month)
    await expect(card.locator('.usage > div').filter({ hasText: '本月' })).toContainText('¥' + month.toFixed(2))
    await sample(0, true, month)
    await expect(card.locator('.usage')).toHaveCount(0)
    await expect(card).toContainText('¥99.92')
  }
  await sample(0)
  await expect(card.locator('.usage')).toContainText('¥0.00')
  await expect(card.locator('.usage')).toContainText('¥45.67')
  await card.screenshot({ path: info.outputPath('money-card.png') })
  await page.clock.fastForward(86400000)
  await expect(card.locator('.usage')).not.toContainText('今日')
  await expect(card.locator('.usage')).toContainText('¥45.67')
  expect(issues).toEqual([])
})

test('M15 桌宠显示时遵守共存开关，恢复后保留细环位置', async ({page})=>{
  await page.setViewportSize({width:58,height:422})
  const issues=await launch(page,true)
  await expect(page.locator('.ball')).toBeVisible()
  await page.evaluate(()=>window.dispatchEvent(new CustomEvent('fixture-prefs',{
    detail:{floating:'light_ring',pet_show_ball:false,ball_reading:'weekly',tray_reading:'lowest'},
  })))
  const box=()=>page.evaluate(()=>(window as any).bounds)
  await expect.poll(box).toMatchObject({width:58,height:422})
  const initial=await box()
  const hidden=()=>page.evaluate(()=>(window as any).petHidden)
  await page.evaluate(()=>window.dispatchEvent(new CustomEvent('fixture-pet-active',{detail:true})))
  await expect.poll(hidden).toBe(true)
  await page.evaluate(()=>window.dispatchEvent(new CustomEvent('fixture-prefs',{detail:{pet_show_ball:true}})))
  await expect.poll(hidden).toBe(false)
  expect(await box()).toEqual(initial)
  await page.evaluate(()=>window.dispatchEvent(new CustomEvent('fixture-pet-active',{detail:false})))
  await expect.poll(box).toEqual(initial)
  expect(issues).toEqual([])
})

test('悬浮球短拖保留首帧位移，轻点仍打开主面板', async ({ page }) => {
  await page.setViewportSize({ width: 88, height: 88 })
  const issues = await launch(page, true)
  const box = () => page.evaluate(() => (window as any).bounds)
  const opened = () => page.evaluate(() => (window as any).opened || [])
  await expect.poll(box).toMatchObject({ x: 1796, width: 88 })
  const start = await box()
  await page.mouse.move(44, 44)
  await page.mouse.down()
  await page.mouse.move(26, 52)
  await page.mouse.up()
  await expect.poll(box).toMatchObject({ x: start.x - 18, y: start.y + 8 })
  expect(await opened()).toEqual([])
  await page.mouse.down()
  await page.mouse.move(28, 52)
  await page.mouse.up()
  await expect.poll(opened).toEqual(['codex'])
  expect(await page.evaluate(() => (window as any).panelTarget)).toBe('overview')
  expect(issues).toEqual([])
})
test('细环自动收起只保留图标，悬停展开，详情关闭后原位收回', async ({page}, info) => {
  await page.setViewportSize({width:58,height:422})
  const issues = await launch(page, true)
  await expect(page.locator('.ball')).toBeVisible()
  const send = (type:string,detail?:unknown) => page.evaluate(({type,detail}) =>
    window.dispatchEvent(new CustomEvent('fixture-'+type,{detail})),{type,detail})
  await page.evaluate(() => {
    const w = window as any
    const bridge = w.__TAURI_INTERNALS__
    const invoke = bridge.invoke
    w.previews = []
    bridge.invoke = (cmd:string,args:any) => {
      if (cmd === 'apply_surface') w.clip = args.outline
      if (cmd === 'prepare_details') window.dispatchEvent(new Event('fixture-ring-ready'))
      if (cmd === 'plugin:event|emit_to' && args.event === 'ring-target' && args.payload?.id) {
        w.previews.push(args.payload)
        window.dispatchEvent(new CustomEvent('fixture-ring-shown',{detail:args.payload.id}))
      }
      return invoke(cmd,args)
    }
  })
  await send('prefs',{floating:'light_ring',ring_auto_fold:true,reduce_motion:'off'})
  const rail = page.locator('.rail.right')
  const rings = rail.locator('.rings').first()
  const label = rail.locator('b').first()
  const resting = () => page.evaluate(() => (window as any).clip?.[0]?.[1] > .2)
  const previews = () => page.evaluate(() => (window as any).previews)
  const position = () => page.evaluate(() => localStorage.getItem('tokenmeter.window.rail'))
  await expect.poll(resting).toBe(true)
  const start = await position()
  await expect(rail.locator('.logo')).toHaveCount(5)
  await expect(rings).toHaveCSS('opacity','0')
  await expect(label).toHaveCSS('opacity','0')
  await page.screenshot({path:info.outputPath('folded.png'),omitBackground:true})
  await page.mouse.move(10,211)
  await expect(rail).toHaveClass(/folded/)
  await page.mouse.move(44,211)
  await expect(rail).toHaveClass(/folding/)
  await expect(rail).not.toHaveClass(/folded/)
  expect(await previews()).toEqual([])
  await page.mouse.move(29,211)
  await expect(rings).toHaveCSS('opacity','1')
  await expect(label).toHaveCSS('opacity','1')
  await expect.poll(previews).toEqual([{id:'cursor',top:211}])
  await page.screenshot({path:info.outputPath('unfolded.png'),omitBackground:true})
  await page.mouse.move(0,0)
  await page.waitForTimeout(350)
  await expect(rail).not.toHaveClass(/folded/)
  await send('ring-closed')
  await expect.poll(resting).toBe(true)
  await expect(rail).toHaveClass(/folded/)
  expect(await position()).toBe(start)
  // 快速穿过不应唤起详情，收回途中折返仍能再次展开。
  await page.mouse.move(44,211)
  await expect(rail).not.toHaveClass(/folded/)
  await page.mouse.move(0,0)
  await expect(rail).toHaveClass(/folded/)
  await page.mouse.move(44,211)
  await expect(rail).not.toHaveClass(/folded/)
  await page.mouse.move(0,0)
  await expect.poll(resting).toBe(true)
  expect(await previews()).toHaveLength(1)
  await send('prefs',{ring_fold_quota:true,ring_colors:{codex:'#AE80FF'}})
  await expect(rings).toHaveCSS('opacity','1')
  await expect(rings).toHaveCSS('width','34px')
  await expect(rings.locator('.ring-progress')).toHaveCount(2)
  await expect(rings.locator('.ring-progress').first()).toHaveAttribute('stroke','#AE80FF')
  await expect(label).toHaveCSS('opacity','0')
  await page.screenshot({path:info.outputPath('quota.png'),omitBackground:true})
  await page.mouse.move(57,211)
  await expect(label).toHaveCSS('opacity','1')
  await page.mouse.move(0,0)
  await expect.poll(resting).toBe(true)
  await expect(label).toHaveCSS('opacity','0')
  await send('prefs',{ring_auto_fold:false})
  await expect(rail).not.toHaveClass(/folded/)
  await expect(rings).toHaveCSS('opacity','1')
  await expect(label).toHaveCSS('opacity','1')
  expect(issues).toEqual([])
})

test('贴边图标随停靠方向排列，减少动态效果时立即展开，自由悬浮保持完整', async ({page},info) => {
  const issues = await launch(page,true)
  await expect(page.locator('.ball')).toBeVisible()
  const send = (type:string,detail:unknown) => page.evaluate(({type,detail}) =>
    window.dispatchEvent(new CustomEvent('fixture-'+type,{detail})),{type,detail})
  await send('prefs',{floating:'light_ring',ring_auto_fold:true,reduce_motion:'on'})
  await expect(page.locator('.rail.right.folded')).toBeVisible()
  for (const edge of ['left','top','bottom']) {
    const across = edge !== 'left'
    await page.setViewportSize(across ? {width:366,height:78} : {width:58,height:422})
    await send('dock',edge)
    const rail = page.locator('.rail.'+edge)
    await expect(rail).toHaveClass(/folded/)
    await expect(rail.locator('.rail-bot canvas')).toHaveCount(5)
    const logos = await rail.locator('.logo').evaluateAll(items => items.map(el=>{
      const {x,y,width,height}=el.getBoundingClientRect()
      return [x+width/2,y+height/2]
    }))
    expect(logos).toHaveLength(5)
    for (const [i,[x,y]] of logos.entries()) {
      expect(across ? y : x).toBeCloseTo(edge==='bottom'?59.5:18.5)
      expect(across ? x : y).toBeCloseTo((across?183:211)+(i-2)*32)
    }
    await page.screenshot({path:info.outputPath(edge+'.png'),omitBackground:true})
    await page.mouse.move(logos[2][0],logos[2][1])
    await expect(rail).not.toHaveClass(/folded|folding/)
    await expect(rail.locator('b').first()).toHaveCSS('opacity','1')
    await page.mouse.move(edge === 'left' ? 57 : 1, edge === 'top' ? 77 : 1)
    await expect(rail).toHaveClass(/folded/)
  }
  await send('dock','')
  await expect(page.locator('.rail')).not.toHaveClass(/folded|bottom/)
  await expect(page.locator('.rail b').first()).toHaveCSS('opacity','1')
  expect(issues).toEqual([])
})

test('细环角色按平台活动更新，收起时余额显示水位，展开看数字', async ({page},info) => {
  const errors = await launch(page,true)
  await expect(page.locator('.ball')).toBeVisible()
  let release!: () => void
  const delayed = new Promise<void>(resolve => { release = resolve })
  await page.route(/\/RailBot\.vue(?:\?.*)?$/, async route => {
    await delayed
    await route.continue()
  })
  const send = (type:string,detail?:unknown) => page.evaluate(({type,detail}) =>
    window.dispatchEvent(new CustomEvent('fixture-'+type,{detail})),{type,detail})
  await page.setViewportSize({ width:58,height:782 })
  await send('all')
  await send('prefs',{floating:'light_ring',ring_auto_fold:true,ring_fold_quota:true,reduce_motion:'off'})
  const bot = (id:string) => page.locator('.rail-bot.'+id)
  const water = (id:string) => page.locator('.emblem').filter({has:bot(id)}).locator('.balance-water')
  const sources = () => page.evaluate(()=>(window as any).ringSources)
  await expect.poll(sources).toEqual(['claude','codex','deepseek','workbuddy'])
  try {
    await expect(page.locator('.rail img.logo.codex')).toBeVisible()
  } finally {
    release()
  }
  await expect(bot('codex').locator('canvas')).toHaveCount(1)
  await expect(bot('deepseek')).toHaveAttribute('data-state','unknown')
  await send('activity',{codex:'running',claude:'waiting',workbuddy:'idle'})
  await expect(bot('codex').locator('.typing')).toBeVisible()
  const actor = bot('codex').locator('canvas')
  const offset = () => actor.evaluate(el => getComputedStyle(el).translate)
  const initial = await offset()
  await expect.poll(offset).not.toBe(initial)
  await expect(bot('workbuddy').locator('canvas')).toHaveCSS('animation-name','none')
  await expect(bot('claude')).toContainText('!')
  await expect(bot('workbuddy')).toContainText('z')
  await expect(water('deepseek')).toHaveCSS('opacity','1')
  await expect(water('workbuddy')).toHaveClass(/credits/)
  await expect(water('workbuddy').locator('svg')).toHaveCSS('transform',/matrix\(1, 0, 0, 1, 0, 4.59/)
  await expect(page.locator('.rail .float-items > button > b').first()).toHaveCSS('opacity','0')
  const pixels = () => bot('codex').locator('canvas').evaluate((el:HTMLCanvasElement) => el.toDataURL())
  const frame = await pixels()
  await expect.poll(pixels).not.toBe(frame)
  await page.screenshot({path:info.outputPath('bots.png'),omitBackground:true})
  await page.mouse.move(42,391)
  await expect(page.locator('.rail .float-items > button > b').first()).toHaveCSS('opacity','1')
  await expect(water('deepseek')).toHaveCSS('opacity','0')
  await page.screenshot({path:info.outputPath('open.png'),omitBackground:true})
  await page.mouse.move(0,0)
  await send('prefs',{reduce_motion:'on',theme:'light'})
  await expect(page.locator('.rail.folded')).toBeVisible()
  await expect(actor).toHaveCSS('animation-name','none')
  await expect(bot('codex').locator('canvas')).toHaveCount(1)
  const still = await pixels()
  await page.waitForTimeout(360)
  expect(await pixels()).toBe(still)
  await page.screenshot({path:info.outputPath('light.png'),omitBackground:true})
  await send('reading',['workbuddy',{revision:'workbuddy',data:{
    at:Date.now()/1000,windows:[],currency:'credits',balance:1100,balance_level:{full:1000,official:true},
    metrics:{plan_base:990,plan_base_total:1000,benefit:110,benefit_total:200},
  }}])
  await expect(water('workbuddy').locator('svg')).toHaveCSS('transform',/matrix\(1, 0, 0, 1, 0, -2.72/)
  await expect(page.locator('.rail button').filter({has:bot('workbuddy')}).locator('> b')).toHaveText('1,100')
  await send('prefs',{ring_levels:{workbuddy:{currency:'credits',maximum:2200,hour:8}}})
  await expect(water('workbuddy').locator('svg')).toHaveCSS('transform','matrix(1, 0, 0, 1, 0, 17)')
  await send('prefs',{disabled_clients:['codex','dsh']})
  await expect.poll(sources).toEqual(['claude','workbuddy'])
  await expect(bot('codex')).toHaveAttribute('data-state','unknown')
  await send('expanded',true)
  await expect.poll(sources).toEqual([])
  await send('expanded',false)
  await expect.poll(sources).toEqual(['claude','workbuddy'])
  await send('prefs',{ring_fold_quota:false})
  await expect(water('deepseek')).toHaveCount(0)
  await page.screenshot({path:info.outputPath('icons.png'),omitBackground:true})
  await send('prefs',{ring_auto_fold:false})
  await expect.poll(sources).toEqual([])
  await expect(page.locator('.rail-bot')).toHaveCount(0)
  await expect(page.locator('img.logo.codex')).toBeVisible()
  expect(errors).toEqual([])
})

test('细环详情只对参考水位提供手动重置，平台总量不可修改',async({page},info)=>{
  const errors=await launch(page,true)
  await page.setViewportSize({width:detailsWidth,height:460})
  await page.goto('/?fixture=water#ring-details')
  await page.waitForFunction(()=>!!(window as any).ringReady)
  const send = (type:string,detail?:unknown) => page.evaluate(({type,detail}) =>
    window.dispatchEvent(new CustomEvent('fixture-'+type,{detail})),{type,detail})
  await send('all')
  await send('prefs',{floating:'light_ring',ring_auto_fold:true,ring_fold_quota:true,reduce_motion:'on'})
  await send('hover',{id:'deepseek',top:60})
  const reference=page.locator('.water-reference')
  const reset=reference.getByRole('button',{name:'重置水位'})
  await expect(reference).toContainText('¥300.00')
  await page.screenshot({path:info.outputPath('level.png'),omitBackground:true})
  await reset.click()
  await expect(reference).toContainText('¥128.64')
  await expect(page.locator('.hover-card')).not.toHaveClass(/pinned/)
  await send('hover',{id:'workbuddy',top:60})
  await expect(reference).toContainText('套餐基础积分总量')
  await expect(reference).toContainText('1,000')
  await expect(reset).toHaveCount(0)
  await send('prefs',{ring_levels:{workbuddy:{currency:'credits',hour:8,maximum:1200}}})
  await expect(reference).toContainText('自定义上限')
  await expect(reference).toContainText('1,200')
  await expect(reset).toHaveCount(0)
  await send('prefs',{ring_levels:{workbuddy:{currency:'USD',hour:8,maximum:35}}})
  await expect(reference).toContainText('套餐基础积分总量')
  expect(errors).toEqual([])
})

test('细环水位可按账户选择动态基准或自定义上限，零和负数不能保存',async({page},info)=>{
  const errors = await launch(page)
  await page.evaluate(() => {
    window.dispatchEvent(new Event('fixture-all'))
    window.dispatchEvent(new CustomEvent('fixture-prefs',{detail:{
      floating:'light_ring',ring_auto_fold:true,ring_fold_quota:true,
    }}))
  })
  await openPanelPage(page,'rings')
  const label = 'DeepSeek 水位上限'
  const target = page.getByRole('combobox',{name:label})
  const saved=()=>page.evaluate(()=>JSON.parse(sessionStorage.getItem('saved-prefs') || '{}').ring_levels)
  await expect(target).toContainText('08:00')
  await pickValue(page,label,'7')
  await expect.poll(saved).toMatchObject({deepseek:{hour:7}})
  await pickValue(page,label,'custom')
  const input=page.getByLabel('DeepSeek 自定义上限')
  const confirm=page.getByRole('button',{name:'保存上限'})
  for (const n of ['0','-1','']) {
    await input.fill(n)
    await expect(confirm).toBeDisabled()
  }
  await input.fill('200.25')
  await confirm.click()
  await expect.poll(saved).toMatchObject({deepseek:{hour:7,maximum:200.25,currency:'CNY'}})
  await expect(page.getByRole('combobox',{name:'WorkBuddy 水位上限'})).toContainText('套餐基础积分总量')
  await expect(page.getByText('签到奖励计入余额，不增加套餐上限。')).toBeVisible()
  await target.scrollIntoViewIfNeeded()
  await page.screenshot({path:info.outputPath('levels.png')})
  await pickValue(page,label,'0')
  await expect.poll(saved).toEqual({deepseek:{hour:0,currency:'CNY'}})
  expect(errors).toEqual([])
})

test('floating views', async ({ page }, info) => {
  await page.setViewportSize({ width: 88, height: 88 })
  const issues = await launch(page, true)
  await expect(page.locator('.water')).toBeVisible()
  await expect(page.locator('.water .labels').first()).toContainText('82%')
  await expect(page.locator('.secondary-ring')).toHaveCount(1)
  await page.screenshot({ path: info.outputPath('float-ball.png'), omitBackground: true })
  await page.setViewportSize({ width: 58, height: 422 })
  await page.evaluate(() =>
    window.dispatchEvent(new CustomEvent('fixture-style', { detail: 'light_ring' })),
  )
  await expect(page.locator('.rail button')).toHaveCount(5)
  const box = () => page.evaluate(() => (window as any).bounds)
  await expect.poll(box).toMatchObject({ x: 1862, height: 422 })
  const start = await box()
  await page.mouse.move(27, 36)
  await page.mouse.down()
  // 一帧移到距屏幕右边 18px 的位置，松手前不吸附，松手后仅修正横坐标。
  await page.mouse.move(9, 36 + 230 - start.y)
  await expect.poll(box).toMatchObject({ x: 1844, y: 230 })
  await page.mouse.up()
  await expect(page.locator('.rail.right button')).toHaveCount(5)
  await expect(page.locator('.rail button').first().locator('circle')).toHaveCount(4)
  await expect.poll(box).toMatchObject({ x: 1862, y: 230, width: 58, height: 422 })
  await expect(page.locator('.rail')).toHaveCSS('clip-path', /^polygon/)
  await page.screenshot({ path: info.outputPath('float-rings.png'), omitBackground: true })
  const now = Date.now()
  await page.clock.install({ time: now })
  await page.clock.pauseAt(now + 1000)
  // 首次读坐标在吸附定时器之前、同时或之后返回，松手后的落点都必须持久化。
  for (const delay of [1, 31, 32, 33, 100]) {
    const y = (await box()).y
    const dy = y === 230 ? 64 : -64
    await page.evaluate(ms => { (window as any).delayPosition = ms }, delay)
    await page.mouse.move(28, 140)
    await page.mouse.down()
    await page.mouse.move(28, 140 + dy)
    await page.mouse.up()
    await page.clock.runFor(200)
    await expect.poll(box).toMatchObject({ x: 1862, y: y + dy })
    expect(await page.evaluate(() => localStorage.getItem('tokenmeter.window.rail'))).toBe(JSON.stringify([1862, y + dy]))
  }
  await page.clock.resume()
  await page.locator('.rail').dispatchEvent('pointerleave')
  await page.clock.fastForward(1000)
  expect(await box()).toMatchObject({ x: 1862 })
  await page.evaluate(() => window.dispatchEvent(new CustomEvent('fixture-pins', { detail: 2 })))
  await expect.poll(box).toMatchObject({ x: 1862, height: 206 })
  await page.evaluate(() =>
    window.dispatchEvent(new CustomEvent('fixture-move', { detail: { x: 19, y: 100 } })),
  )
  await expect(page.locator('.rail.left')).toBeVisible()
  await expect.poll(box).toMatchObject({ x: 0, height: 206 })
  await page.evaluate(() =>
    window.dispatchEvent(new CustomEvent('fixture-move', { detail: { x: 21, y: 100 } })),
  )
  await expect.poll(box).toMatchObject({ x: 21, height: 148 })
  expect(issues).toEqual([])
})
test('细环的 WorkBuddy 和 TRAE CN 图案随主题切换，始终保留透明轮廓', async ({ page }) => {
  const issues = await launch(page, true)
  await page.evaluate(() => window.dispatchEvent(new CustomEvent('fixture-all')))
  for (const theme of ['light', 'dark', 'light']) {
    for (const ring_width of [42, 58, 64]) {
      await page.setViewportSize({ width: ring_width, height: 900 })
      await page.evaluate(detail => window.dispatchEvent(new CustomEvent('fixture-prefs', { detail })),
        { floating: 'light_ring', theme, ring_width, reduce_motion: 'on' })
      for (const id of ['workbuddy', 'trae']) {
        const mark = page.locator('.rail .logo.' + id)
        await expect(mark).toBeVisible()
        await expect(mark).toHaveCSS('filter', theme === 'dark' ? /invert\(0\.92\)/ : /invert\(0\.12\)/)
        await expect(mark).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)')
        const coverage = await mark.evaluate(async (el: HTMLImageElement) => {
          await el.decode()
          const canvas = document.createElement('canvas')
          canvas.width = canvas.height = 64
          const ctx = canvas.getContext('2d')!
          ctx.drawImage(el, 0, 0, 64, 64)
          return ctx.getImageData(0, 0, 64, 64).data.filter((alpha, i) => i % 4 === 3 && alpha > 128).length / 4096
        })
        expect(coverage).toBeGreaterThan(0.05)
        expect(coverage).toBeLessThan(0.75)
      }
    }
  }
  expect(issues).toEqual([])
})

test('贴边细环与 Edge Dock 的间距一致，窄栏保留金额和账户配色', async ({ page }, info) => {
  await page.setViewportSize({ width: 64, height: 206 })
  const issues = await launch(page, true)
  await expect(page.locator('.ball')).toBeVisible()
  const send = (type: string, detail: unknown) => page.evaluate(
    ({ type, detail }) => window.dispatchEvent(new CustomEvent('fixture-' + type, { detail })),
    { type, detail },
  )
  await send('pins', 2)
  await send('prefs', {
    floating: 'light_ring', theme: 'light', sync_accent: false, light_accent: '#1F1E1C',
    ring_width: 64, reduce_motion: 'on',
  })
  const rail = page.locator('.rail.right')
  const buttons = rail.locator('.float-items button')
  await expect(rail.locator('.rail-rim polyline')).toHaveCount(1)
  await expect.poll(() => page.evaluate(() => (window as any).bounds))
    .toMatchObject({ x: 1856, width: 64, height: 206 })
  expect(await buttons.evaluateAll(items => items.map(item => {
    const rect = item.getBoundingClientRect()
    return [rect.x, rect.y, rect.width, rect.height]
  }))).toEqual([[4, 32, 56, 70], [4, 104, 56, 70]])
  const codex = buttons.first()
  const progress = codex.locator('.ring-progress').first()
  await expect(progress).toHaveCSS('stroke', 'rgb(73, 163, 176)')
  await expect(codex.locator('.emblem')).toHaveCSS('width', '42px')
  await expect(codex.locator('.logo')).toHaveCSS('width', '17px')
  await expect(codex.locator('b')).toHaveCSS('font-size', '12px')
  await page.screenshot({ path: info.outputPath('rail-light.png'), omitBackground: true })
  await send('prefs', { light_accent: '#114477' })
  await expect(progress).toHaveCSS('stroke', 'rgb(17, 68, 119)')
  await send('prefs', { ring_width: 42, ring_colors: { codex: '#AE80FF' } })
  await page.setViewportSize({ width: 42, height: 206 })
  await expect(progress).toHaveCSS('stroke', 'rgb(174, 128, 255)')
  await send('reading', ['claude', { revision: 'claude', data: {
    at: Date.now() / 1000, windows: [], metrics: {}, currency: 'USD', balance: 75.39,
  } }])
  const label = buttons.last().locator('b')
  await expect(label).toHaveText('$75.39')
  expect(await label.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true)
  expect(issues).toEqual([])
})

test('细环图标可选角色或原图，上传后跨窗口保留，损坏文件不覆盖', async ({page},info)=>{
  const errors = await launch(page)
  await page.evaluate(()=>window.dispatchEvent(new CustomEvent('fixture-prefs',{detail:{
    floating:'light_ring',ring_auto_fold:true,ring_fold_quota:true,
  }})))
  await openPanelPage(page,'rings')
  const picker = page.getByRole('group',{name:'Codex 额度条图标'})
  const edit = page.getByRole('button',{name:'Codex 更换图标'})
  const saved = () => page.evaluate(()=>JSON.parse(sessionStorage.getItem('saved-prefs') || '{}').ring_icons)
  await edit.click()
  await expect(picker.locator('canvas')).toHaveCount(7)
  await expect.poll(()=>picker.locator('canvas').evaluateAll(nodes=>nodes.every(node=>{
    const canvas=node as HTMLCanvasElement
    return canvas.getContext('2d')!.getImageData(0,0,canvas.width,canvas.height).data.some((v,i)=>i%4===3&&v>0)
  }))).toBe(true)
  await expect(picker.getByLabel('Codex · Q 版')).toHaveAttribute('aria-pressed','true')
  await picker.getByLabel('平台原图').click()
  await expect.poll(saved).toEqual({codex:'logo'})
  await picker.getByLabel('DeepSeek · Q 版').click()
  await expect.poll(saved).toEqual({codex:'deepseek'})
  await page.screenshot({path:info.outputPath('choose-icon.png')})
  const upload = async (buffer:Buffer)=>{
    const chooser=page.waitForEvent('filechooser')
    await picker.getByRole('button',{name:'上传图标'}).click()
    await (await chooser).setFiles({name:'profile.png',mimeType:'image/png',buffer})
  }
  const sample = await page.evaluate(()=>{
    const canvas = document.createElement('canvas')
    canvas.width=360
    canvas.height=180
    const ctx=canvas.getContext('2d')!
    ctx.fillStyle='#f03358'
    ctx.fillRect(60,0,240,180)
    return canvas.toDataURL().split(',')[1]
  })
  await upload(Buffer.from(sample,'base64'))
  const preview = page.locator('.emblem img.uploaded-icon')
  await expect(preview).toHaveCount(1)
  expect(await preview.evaluate(async (image:HTMLImageElement)=>{
    await image.decode()
    return [image.naturalWidth,image.naturalHeight]
  })).toEqual([72,36])
  const first = await saved()
  expect(first.codex).toMatch(/^data:image\/png;base64,iVBORw0KGgo/)
  await upload(Buffer.from('invalid'))
  await expect(picker.getByRole('alert')).toContainText('图片无效')
  expect(await saved()).toEqual(first)
  await page.evaluate(()=>sessionStorage.setItem('fail-appearance','1'))
  await picker.getByLabel('平台原图').click()
  await expect(picker.getByRole('alert')).toHaveText('保存失败，请重试')
  expect(await saved()).toEqual(first)
  await page.evaluate(()=>sessionStorage.removeItem('fail-appearance'))
  await page.locator('.meter-page').getByRole('button',{name:'额度条排序'}).click()
  await expect(page.locator('[data-entry="codex"] img')).toHaveAttribute('src',first.codex)
  await page.goto('/#floating')
  await page.reload()
  await expect(preview).toHaveCSS('filter','none')
  await expect(preview).toHaveAttribute('src',first.codex)
  await page.evaluate(()=>window.dispatchEvent(new CustomEvent('fixture-activity',{detail:{codex:'running'}})))
  await expect(page.locator('.rail-bot.codex .typing')).toBeVisible()
  await expect(page.locator('.rail-bot.codex img')).toHaveAttribute('src',first.codex)
  await expect(page.locator('.rail-bot.claude canvas')).toBeVisible()
  await page.goto('/?fixture=icon#ring-details')
  await page.waitForFunction(()=>!!(window as any).ringReady)
  await page.evaluate(()=>window.dispatchEvent(new CustomEvent('fixture-hover',{detail:{id:'codex',top:60}})))
  await expect(page.locator('.heading img.uploaded-icon')).toHaveAttribute('src',first.codex)
  await page.goto('/')
  await expect(page.locator('#homePanel')).toBeVisible()
  await openPanelPage(page,'rings')
  await edit.click()
  await picker.getByRole('button',{name:'恢复默认值'}).click()
  await expect.poll(saved).toEqual({})
  await expect(picker.getByLabel('Codex · Q 版')).toHaveAttribute('aria-pressed','true')
  expect(errors).toEqual([])
})

test('同平台两个账户互不覆盖图标，单独恢复默认', async ({page})=>{
  const errors=await launch(page)
  await page.evaluate(()=>window.dispatchEvent(new Event('fixture-ring-profiles')))
  await openPanelPage(page,'rings')
  const saved = () => page.evaluate(()=>JSON.parse(sessionStorage.getItem('saved-prefs') || '{}').ring_icons)
  await page.getByRole('button',{name:'个人 更换图标'}).click()
  await page.getByLabel('DeepSeek · Q 版').click()
  await page.getByRole('button',{name:'工作 更换图标'}).click()
  await page.getByLabel('Cursor · Q 版').click()
  await expect.poll(saved).toEqual({'buddy-0':'deepseek','buddy-1':'cursor'})
  await page.getByRole('button',{name:'恢复默认值'}).click()
  await expect.poll(saved).toEqual({'buddy-0':'deepseek'})
  expect(errors).toEqual([])
})

test('余额水面在满格和部分余额时持续流动，空余额及减少动态效果时停止',async({page},info)=>{
  const errors=await launch(page,true)
  await page.setViewportSize({width:58,height:422})
  await expect(page.locator('.ball')).toBeVisible()
  const send = (type:string,detail:unknown)=>page.evaluate(({type,detail})=>
    window.dispatchEvent(new CustomEvent('fixture-'+type,{detail})),{type,detail})
  const balance = (amount:number)=>send('reading',['deepseek',{revision:'deepseek',data:{
    balance:amount,balance_level:{full:30,official:false},at:Date.now()/1000,windows:[],metrics:{},currency:'CNY',
  }}])
  await send('prefs',{floating:'light_ring',ring_auto_fold:true,ring_fold_quota:true,reduce_motion:'off'})
  await balance(30)
  const wave = page.locator('.balance-water .front-wave')
  const offset=()=>wave.evaluate(el=>getComputedStyle(el).transform)
  await expect(wave).toHaveCSS('animation-name',/water-flow/)
  const initial=await offset()
  await expect.poll(offset).not.toBe(initial)
  await page.screenshot({path:info.outputPath('full-level.png'),omitBackground:true})
  await balance(15)
  await expect(page.locator('.balance-water svg')).toHaveCSS('transform','matrix(1, 0, 0, 1, 0, 17)')
  const half=await offset()
  await expect.poll(offset).not.toBe(half)
  await balance(0)
  await expect(wave).toHaveCSS('animation-name','none')
  await balance(20)
  await send('prefs',{reduce_motion:'on'})
  await expect(wave).toHaveCSS('animation-name','none')
  await send('prefs',{reduce_motion:'off'})
  await expect(wave).toHaveCSS('animation-name',/water-flow/)
  await page.mouse.move(44,211)
  await expect(wave).toHaveCSS('animation-name','none')
  expect(errors).toEqual([])
})

test('细环调色盘按账户保存自定义颜色，支持色板、HEX 和切回预设', async ({ page }, info) => {
  const issues = await launch(page)
  await openSettingsSection(page, 'window')
  await page.locator('#display-tab-edgeDock').click()
  await page.locator('#meterRingEnabled').check()
  await page.getByRole('button', { name: '额度条图标、颜色与排序' }).click()
  const codex = page.getByRole('group', { name: 'Codex 圆环颜色' })
  const deepseek = page.getByRole('group', { name: 'DeepSeek 圆环颜色' })
  const custom = codex.getByRole('button', { name: '圆环自定义颜色' })
  const picker = page.getByRole('dialog', { name: 'Codex 圆环颜色' })
  const hex = picker.getByLabel('HEX')
  const saved = () => page.evaluate(() => JSON.parse(sessionStorage.getItem('saved-prefs')!).ring_colors)
  await deepseek.getByLabel('#AE80FF').click()
  await custom.click()
  await picker.locator('.appearance-color-plane').click({ position: { x: 80, y: 40 } })
  await expect(custom).toHaveAttribute('aria-pressed', 'true')
  await hex.fill('#1dc482')
  await expect.poll(saved).toEqual({ codex: '#1DC482', deepseek: '#AE80FF' })
  await expect(codex.locator('..').locator('.ring-progress').first()).toHaveAttribute('stroke', '#1DC482')
  await page.screenshot({ path: info.outputPath('ring-picker.png') })
  await page.keyboard.press('Escape')
  await expect(custom).toBeFocused()
  await custom.press('Enter')
  await expect(hex).toHaveValue('#1DC482')
  await page.evaluate(() => sessionStorage.setItem('fail-appearance', 'true'))
  await hex.fill('#000000')
  await expect(hex).toHaveValue('#1DC482')
  await page.evaluate(() => sessionStorage.removeItem('fail-appearance'))
  await hex.fill('#ae80ff')
  await expect(codex.getByLabel('#AE80FF')).toHaveAttribute('aria-pressed', 'true')
  await expect(custom).toHaveAttribute('aria-pressed', 'false')
  await codex.getByRole('button', { name: '默认' }).click()
  await expect.poll(saved).toEqual({ deepseek: '#AE80FF' })
  await deepseek.getByRole('button', { name: '圆环自定义颜色' }).click()
  await page.getByRole('dialog', { name: 'DeepSeek 圆环颜色' }).getByLabel('HEX').fill('#073fea')
  await page.keyboard.press('Escape')
  await expect.poll(saved).toEqual({ deepseek: '#073FEA' })
  await page.goto('/#floating')
  await page.reload()
  await expect(page.locator('.rail button').last().locator('.track')).toHaveCSS('stroke', 'rgb(7, 63, 234)')
  expect(issues).toEqual([])
})

test('细环设置可调整停靠、宽度、进度条和单个账户的颜色与显示', async ({ page }, info) => {
  const issues = await launch(page)
  await openSettingsSection(page, 'window')
  await page.locator('#display-tab-edgeDock').click()
  await page.locator('#meterRingEnabled').check()
  await widgetSelect(page, 'meterRailDock', 'bottom')
  expect(await page.evaluate(() => (window as any).dock)).toBe('bottom')
  await page.locator('#meterRingWidth').press('Home')
  for (let i = 0; i < 4; i++) await page.locator('#meterRingWidth').press('ArrowRight')
  const ring = page.locator('#display-page-edgeDock .meter-surface')
  await ring.getByRole('combobox', { name: '详情进度条' }).click()
  await page.getByRole('option', { name: '连续', exact: true }).click()
  await ring.getByLabel('圆环颜色跟随主题').uncheck()
  await ring.locator('input[type=color]').fill('#778899')
  await page.screenshot({ path: info.outputPath('ring-settings.png') })
  await ring.getByRole('button', { name: '额度条图标、颜色与排序' }).click()
  const settings = page.locator('.meter-page .settings-page')
  const colors = settings.getByRole('group', { name: 'Codex 圆环颜色' })
  await colors.getByRole('button', { name: '按额度' }).click()
  await settings.getByRole('group', { name: 'Claude Code 圆环颜色' }).getByLabel('#AE80FF').click()
  const saved = () => page.evaluate(() => JSON.parse(sessionStorage.getItem('saved-prefs')!))
  await expect.poll(saved).toMatchObject({
    ring_width: 44,
    ring_segmented: false, ring_follow_theme: false, ring_color: '#778899',
    ring_colors: { codex: 'auto', claude: '#AE80FF' },
  })
  await expect(settings.getByLabel('Cursor 显示')).toHaveCount(0)
  await page.keyboard.press('Escape')
  await page.keyboard.press('Control+k')
  await page.getByRole('checkbox', { name: 'Cursor 显示' }).uncheck()
  await page.keyboard.press('Escape')
  await ring.getByRole('button', { name: '额度条图标、颜色与排序' }).click()
  await expect(settings.getByRole('group', { name: 'Cursor 圆环颜色' })).toHaveCount(0)
  await page.screenshot({ path: info.outputPath('ring-accounts.png') })
  await settings.getByRole('button', { name: '额度条排序' }).click()
  const order = page.locator('.meter-page .ring-order')
  await expect(page.locator('#meter-title')).toHaveText('额度条排序')
  await expect(page.locator('dialog[open]')).toHaveCount(0)
  await expect(settings).toBeHidden()
  await expect(order.locator('[data-entry]')).toHaveCount(4)
  await expect(order.locator('[data-entry="cursor"]')).toHaveCount(0)
  await order.getByLabel('上移 DeepSeek').click()
  await expect(order.locator('[data-entry]').nth(2)).toHaveAttribute('data-entry', 'deepseek')
  await page.keyboard.press('Escape')
  await expect(order).toHaveCount(0)
  await expect(page.locator('#meter-title')).toHaveText('额度条图标、颜色与排序')
  await expect(settings.getByRole('button', { name: '额度条排序' })).toBeFocused()
  expect(await page.evaluate(() => !!(window as any).collapsed)).toBe(false)
  await expect(settings.getByLabel('Cursor 显示')).toHaveCount(0)
  await colors.getByRole('button', { name: '默认' }).click()
  expect((await saved()).ring_colors).toEqual({ claude: '#AE80FF' })
  for (const language of ['en', 'zh-tw', 'ja', 'ko', 'zh-cn']) {
    await page.evaluate((language) => {
      window.dispatchEvent(new CustomEvent('fixture-prefs', { detail: { language, theme: 'light' } }))
    }, language)
    await expect(page.locator('html')).toHaveAttribute('lang', new RegExp('^' + language + '$','i'))
    expect(await settings.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
  }
  await page.locator('.meter-heading button').first().click()
  await expect(ring).toBeVisible()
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
  await expect.poll(box).toMatchObject({ x: 777, y: 954, width: 366, height: 78 })
  await page.setViewportSize({ width: 366, height: 78 })
  await expect(page.locator('.rail.bottom button b').last()).toBeInViewport({ ratio: 1 })
  await page.screenshot({ path: info.outputPath('ring-bottom.png'), omitBackground: true })
  await send('dock', '')
  await expect.poll(box).toMatchObject({ x: 931, y: 337, width: 58, height: 358 })
  expect(issues).toEqual([])
})

test('细环贴顶和拖离时，即使长按后拖动也只移动窗口', async ({ page }, info) => {
  await page.setViewportSize({ width: 58, height: 422 })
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
    // 切换样式会重建按钮。时钟冻结时，Vue 会跳过与监听器注册同一毫秒的冒泡事件。
    await page.clock.runFor(1)
    const start = await box()
    const first = (await buttons.first().boundingBox())!
    const x0 = Math.round(first.x + first.width / 2)
    const y0 = Math.round(first.y + first.height / 2)
    await page.mouse.move(x0, y0)
    await page.mouse.down()
    if (hold) await page.clock.fastForward(hold)
    // 鼠标离开原来的窄窗口后，仍应按按下时的抓取点移动。
    await page.mouse.move(x0 + 700 - start.x, y0 + y - start.y, { steps: 3 })
    await page.mouse.up()
    await page.clock.fastForward(100)
  }
  await expect(page.locator('.ball')).toBeVisible()
  await style('light_ring')
  await expect.poll(box).toMatchObject({ width: 58, height: 422 })
  await dragTo(18)
  await expect(page.locator('.rail.top .float-items button')).toHaveCount(5)
  await expect(page.locator('.rail.top .task-trigger')).toHaveCount(0)
  await expect.poll(box).toMatchObject({ y: 0, width: 366, height: 78 })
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
  await page.addInitScript(() => sessionStorage.setItem('saved-prefs', JSON.stringify({ reduce_motion: 'system' })))
  const issues = await launch(page, true, false, true)
  const box = () => page.evaluate(() => (window as any).bounds)
  const move = (x: number, y: number) =>
    page.evaluate((detail) => window.dispatchEvent(new CustomEvent('fixture-move', { detail })), { x, y })
  await expect(page.locator('.ball')).toBeVisible()
  await page.evaluate(() =>
    window.dispatchEvent(new CustomEvent('fixture-style', { detail: 'light_ring' })),
  )
  await expect.poll(box).toMatchObject({ width: 58, height: 422 })
  await page.setViewportSize({ width: 428, height: 432 })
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
  await expect(page.locator('html')).toHaveAttribute('data-reduced', '')
  await move(700, 8)
  await expect.poll(box).toMatchObject({ y: 0, width: 428, height: 78 })
  await expect(rail.locator('.task-slot')).toHaveCSS('opacity', '1')
  // 转向时仅开始和结束各一次，关闭动效时只发最终定位。
  expect(await page.evaluate(() => (window as any).framesApplied.length)).toBe(3)
  expect(issues).toEqual([])
})
test('rail outline, pinned width and scaled work area', () => {
  const area = { position: { x: -1920, y: -100 }, size: { width: 1920, height: 1080 } }
  const place = (x: number, width = 58, count = 5) =>
    railPlacement(area, 1.5, { x, y: 900 }, 87, width, count)
  expect(place(-117)).toEqual({ edge: 'right', x: -87, y: 347, width: 87, height: 633 })
  expect(place(-118).edge).toBe('')
  expect(place(-99, 40)).toMatchObject({ edge: 'right', x: -60, width: 60 })
  expect(place(-87, 40)).toMatchObject({ edge: 'right', x: -60, width: 60 })
  expect(place(-1890, 58, 20)).toMatchObject({ edge: 'left', x: -1920, y: -52, height: 1032 })
  const right = railOutline(58, 422, 'right')
  const left = railOutline(58, 422, 'left')
  expect(right[0]).toEqual([1, 0])
  expect(right.at(-1)).toEqual([1, 1])
  expect(left).toEqual(right.map(([x, y]) => [1 - x, y]))
  expect(railOutline(58, 358, '').every(([x, y]) => x > 0 && x < 1 && y > 0 && y < 1)).toBe(true)
})
// 外观、玻璃、字体和背景统一由主面板管理。常规操作与回退另见 widget.spec.ts。
test('新面板接受 TM1 和 TM2，明细沿用选中的主题，错误代码不改设置', async ({ page }, info) => {
  const issues = await launch(page)
  await openSettingsSection(page, 'appearance')
  const chip = (theme: string) => page.locator('#themePresetChips [data-preset-id="' + theme + '"]')
  await chip('light').click()
  await page.locator('#themeAdvancedToggle').click()
  const code = page.locator('#themeCodeInput')
  const settings = () => page.evaluate(() => JSON.parse(sessionStorage.getItem('saved-prefs') || '{}'))
  await code.fill('TM1-112233-EEEEEE-111111-556677')
  await code.press('Enter')
  await expect.poll(settings).toMatchObject({ light_accent: '#112233', theme: 'light' })
  const before = await settings()
  await code.fill('TM2-no-color')
  await code.press('Enter')
  await expect(page.locator('#themeCodeStatus')).toHaveClass(/error/)
  expect(await settings()).toEqual(before)
  await chip('dark').click()
  await code.fill('TM2-123ABC-172127-EEEEEE-AAAAAA-8899AA')
  await code.press('Enter')
  await expect.poll(settings).toMatchObject({ light_accent: '#112233', dark_accent: '#123abc', theme: 'dark' })
  await page.keyboard.press('Control+k')
  await expect(page.locator('.meter-page')).toHaveAttribute('data-theme','dark')
  await page.screenshot({path:info.outputPath('platform-theme.png')})
  await page.keyboard.press('Escape')
  // 应用自定义色板后不再选中内置预设，以当前主题代码判断持久化结果。
  await expect(code).toHaveValue('TM2-123ABC-172127-EEEEEE-AAAAAA-8899AA')
  await page.reload()
  await openSettingsSection(page, 'appearance')
  await expect(code).toHaveValue('TM2-123ABC-172127-EEEEEE-AAAAAA-8899AA')
  await chip('default').click()
  await expect.poll(settings).toMatchObject({ theme: 'classic', light_accent: '#112233', dark_accent: '#123abc' })
  expect(issues).toEqual([])
})

test('切换系统材质保留主窗口和管理子页的同一张背景，损坏图片不会覆盖', async ({ page }, info) => {
  const issues = await launch(page)
  await openSettingsSection(page, 'appearance')
  const upload = async (buffer: Buffer) => {
    const chooser = page.waitForEvent('filechooser')
    await page.locator('#chooseBackgroundImageButton').click()
    await (await chooser).setFiles({ name: 'sample.png', mimeType: 'image/png', buffer })
  }
  const png = await page.evaluate(() => {
    const canvas = document.createElement('canvas')
    canvas.width = 2500
    canvas.height = 1500
    const context = canvas.getContext('2d')!
    context.fillStyle = '#11355a'
    context.fillRect(0, 0, canvas.width, canvas.height)
    return canvas.toDataURL().split(',')[1]
  })
  const shell = page.locator('.shell')
  await upload(Buffer.from(png, 'base64'))
  await expect(shell).toHaveClass(/has-custom-background/)
  expect(await page.evaluate(async () => {
    const saved = await caches.match('/fixture-background')
    const img = await createImageBitmap(await saved!.blob())
    return [img.width, img.height]
  })).toEqual([2000, 1200])
  const url = () => shell.evaluate(el => el.style.getPropertyValue('--custom-background-image'))
  const previous = await url()
  await upload(Buffer.from('not an image'))
  await expect(page.locator('#backgroundImageStatus')).toHaveText('无法加载图片')
  expect(await url()).toEqual(previous)
  await widgetSelect(page, 'windowsBackdropInput', 'frosted')
  await expect(page.locator('html')).toHaveAttribute('data-frosted')
  await page.keyboard.press('Control+k')
  await expect(page.locator('.picker.inline')).toBeVisible()
  expect(await url()).toEqual(previous)
  await page.screenshot({ path: info.outputPath('shared-background.png') })
  await page.keyboard.press('Escape')
  await page.reload()
  await expect(shell).toHaveClass(/has-custom-background/)
  await openSettingsSection(page, 'appearance')
  await page.locator('#clearBackgroundImageButton').click()
  await expect(shell).not.toHaveClass(/has-custom-background/)
  expect(issues).toEqual([])
})

test('新设置保存加大字体和减少动画，子页在小工作区内仍可操作', async ({ page }, info) => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  const issues = await launch(page)
  await openSettingsSection(page, 'appearance')
  await expect(page.locator('html')).toHaveAttribute('data-reduce-motion', 'off')
  await expect(page.locator('input[name=reduceMotionOption][value=off]')).toBeChecked()
  await widgetSelect(page, 'textSizeInput', 'largest')
  await page.locator('input[name=reduceMotionOption][value=on]').locator('..').click()
  await expect(page.locator('html')).toHaveAttribute('data-reduce-motion', 'on')
  await page.reload()
  await expect(page.locator('html')).toHaveAttribute('data-text-size','largest')
  await expect(page.locator('html')).toHaveAttribute('data-reduce-motion','on')
  await waitPanelLayout(page)
  await page.setViewportSize({width:320,height:470})
  for (const target of ['add', 'multi', 'platforms', 'system', 'collection', 'pets']) {
    await openPanelPage(page, target)
    await expect(page.locator('.meter-page > *').first()).toBeVisible()
    const overflow = await page.locator('.meter-page').evaluate(el => [el, ...el.querySelectorAll('.settings-page, .settings-content, .provider-list')]
      .filter(node => node.scrollWidth > node.clientWidth + 1).map(node => node.className))
    expect.soft(overflow, target).toEqual([])
    await page.screenshot({ path: info.outputPath('large-' + target + '.png') })
    await page.keyboard.press('Escape')
  }
  await expect(page.locator('#homePanel')).toBeVisible()
  expect(issues).toEqual([])
})

async function holdEdgeMotion(page: Page) {
  await page.evaluate(() => {
    const play = Animation.prototype.play
    Animation.prototype.play = function () {
      play.call(this)
      if (/^(rail-unfurl|rail-sweep|rail-figure|edge-fade-in|edge-card-switch)$/.test(this.id)) {
        this.pause()
        const { delay, duration } = this.effect!.getTiming()
        this.currentTime = Number(delay) + Number(duration) * .3
      }
    }
    const animate = Element.prototype.animate
    Element.prototype.animate = function (frames, timing) {
      const run = animate.call(this, frames, timing)
      if (run.id === 'edge-fade-out') {
        run.pause()
        run.currentTime = 55
      }
      return run
    }
  })
}

test('侧栏动效：中心展开、弧线波次、托盘打断及减少动画', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.setViewportSize({ width: 58, height: 422 })
  const issues = await launch(page, true)
  await expect(page.locator('.ball')).toBeVisible()
  await holdEdgeMotion(page)
  const send = (type: string, detail?: unknown) => page.evaluate(({ type, detail }) =>
    window.dispatchEvent(new CustomEvent('fixture-' + type, { detail })), { type, detail })
  const runs = () => page.evaluate(() => document.getAnimations().map(a => a.id))
  await send('prefs', { floating: 'light_ring', reduce_motion: 'off' })
  await expect.poll(runs).toContain('rail-unfurl')
  const sample = await page.locator('.rail').evaluate(root => {
    const arcs = Array.from(root.querySelectorAll('.ring-progress'))
    const delays = arcs.map(el => el.getAnimations().find(run => run.id === 'rail-sweep')?.effect?.getTiming().delay)
    const first = root.querySelector('button')!
    const box = first.getBoundingClientRect()
    return {
      mask: getComputedStyle(root).maskSize, delays,
      offset: parseFloat(getComputedStyle(arcs[0]).strokeDashoffset),
      opacity: Number(getComputedStyle(first.querySelector('b')!).opacity),
      hit: document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2)?.closest('button') === first,
    }
  })
  expect(sample.mask).not.toBe('auto')
  expect(sample.offset).toBeGreaterThan(0)
  expect(sample.offset).toBeLessThan(82)
  expect(sample.delays[4]).toBeLessThan(sample.delays[0]!)
  expect(sample.opacity).toBeGreaterThan(0)
  expect(sample.opacity).toBeLessThan(1)
  expect(sample.hit).toBe(true)
  await send('toggle-float')
  await expect.poll(runs).toContain('edge-fade-out')
  await send('toggle-float')
  await expect.poll(runs).toContain('rail-unfurl')
  await send('prefs', { reduce_motion: 'system' })
  await expect.poll(runs).not.toContain('rail-sweep')
  await expect(page.locator('.rail')).toHaveCSS('mask-size', 'auto')
  await send('expanded', true)
  await expect.poll(() => page.evaluate(() => (window as any).petHidden)).toBe(true)
  await send('expanded', false)
  await expect.poll(() => page.evaluate(() => (window as any).petHidden)).toBe(false)
  expect(await runs()).not.toContain('rail-unfurl')
  await send('style', 'ball')
  await expect(page.locator('.water')).toBeVisible()
  expect(issues).toEqual([])
})

test('细环丢失首次就绪通知后补发当前目标，已显示和已离开的目标不再重试', async ({page}) => {
  await page.setViewportSize({width:58,height:422})
  const issues = await launch(page, true)
  await expect(page.locator('.ball')).toBeVisible()
  await page.evaluate(() => {
    const w = window as any
    const bridge = w.__TAURI_INTERNALS__
    const invoke = bridge.invoke
    w.opens = 0
    w.previews = []
    bridge.invoke = (cmd:string,args:any) => {
      if (cmd === 'prepare_details' && ++w.opens === 2) window.dispatchEvent(new Event('fixture-ring-ready'))
      if (cmd === 'plugin:event|emit_to' && args.event === 'ring-target' && args.payload?.id) {
        w.previews.push(args.payload.id)
        window.dispatchEvent(new CustomEvent('fixture-ring-shown',{detail:args.payload.id}))
      }
      return invoke(cmd,args)
    }
    window.dispatchEvent(new CustomEvent('fixture-prefs',{detail:{floating:'light_ring',reduce_motion:'on'}}))
  })
  const buttons = page.locator('.rail.right .float-items button')
  const calls = () => page.evaluate(() => [(window as any).opens,(window as any).previews])
  await expect(buttons).toHaveCount(5)
  await buttons.first().hover()
  await expect.poll(calls).toEqual([1,[]])
  await expect.poll(calls).toEqual([2,['codex']])
  await buttons.nth(1).hover()
  await expect.poll(calls).toEqual([2,['codex','claude']])
  await page.waitForTimeout(1050)
  expect(await calls()).toEqual([2,['codex','claude']])
  await page.mouse.move(0,0)
  await page.evaluate(() => window.dispatchEvent(new Event('fixture-ring-closed')))
  await buttons.nth(2).hover()
  await expect.poll(calls).toEqual([3,['codex','claude']])
  await page.mouse.move(0,0)
  await page.evaluate(() => window.dispatchEvent(new Event('fixture-ring-ready')))
  await page.waitForTimeout(1050)
  expect(await calls()).toEqual([3,['codex','claude']])
  // 转向中错过最初的进入事件，鼠标在同一按钮上继续移动也只补发一次。
  for (let i=0; i<3; i++) await buttons.nth(2).dispatchEvent('pointermove',{buttons:0})
  await expect.poll(calls).toEqual([3,['codex','claude','cursor']])
  expect(issues).toEqual([])
})

test('详情卡基础背景直接显示，动画不可用时也能切换账户和收起', async ({page}) => {
  const issues = await launch(page,true)
  await page.setViewportSize({width:detailsWidth,height:500})
  await page.goto('/?fixture=basic#ring-details')
  await page.waitForFunction(() => !!(window as any).ringReady)
  await page.evaluate(() => {
    sessionStorage.setItem('basic-surface','1')
    const element = document.querySelector<HTMLElement>('.hover-card')!
    element.animate = () => {
      ;(window as any).triedAnimation = true
      throw new Error('animation unavailable')
    }
  })
  const target = (id:string) => page.evaluate(id => window.dispatchEvent(
    new CustomEvent('fixture-hover',{detail:id ? {id,top:70} : null})),id)
  const card = page.locator('.hover-card')
  await target('codex')
  await expect(page.locator('html')).toHaveAttribute('data-backdrop','basic')
  await expect.poll(()=>page.evaluate(()=>(window as any).cardVisible)).toBe(true)
  await expect(card.locator('.heading')).toContainText('Codex')
  await expect(card).toHaveCSS('opacity','1')
  await target('claude')
  await expect(card.locator('.heading')).toContainText('Claude')
  expect(await page.evaluate(()=>(window as any).triedAnimation)).toBeUndefined()
  await target('')
  await expect.poll(()=>page.evaluate(()=>(window as any).cardVisible)).toBe(false)
  await page.evaluate(()=>sessionStorage.removeItem('basic-surface'))
  await target('codex')
  await expect.poll(()=>page.evaluate(()=>(window as any).triedAnimation)).toBe(true)
  await expect.poll(()=>page.evaluate(()=>(window as any).cardVisible)).toBe(true)
  await page.keyboard.press('Escape')
  await expect.poll(()=>page.evaluate(()=>(window as any).cardVisible)).toBe(false)
  expect(issues).toEqual([])
})

test('详情卡动效：换账户、固定、退场打断和关闭动态效果', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  const issues = await launch(page, true)
  await page.setViewportSize({ width: detailsWidth, height: 610 })
  await page.goto('/?fixture=details#ring-details')
  await page.waitForFunction(() => !!(window as any).ringReady)
  await holdEdgeMotion(page)
  const target = (id: string | null) => page.evaluate(id =>
    window.dispatchEvent(new CustomEvent('fixture-hover', { detail: id == null ? null : { id, top: 15 } })), id)
  const card = page.locator('.hover-card')
  const motion = () => card.evaluate(el => el.getAnimations().map(a => a.id))
  await target('codex')
  await expect.poll(motion).toContain('edge-fade-in')
  const mid = await card.evaluate(el => Number(getComputedStyle(el).opacity))
  expect(mid).toBeGreaterThan(0)
  expect(mid).toBeLessThan(1)
  await target('claude')
  await expect.poll(motion).toContain('edge-card-switch')
  await expect(card.locator('.heading')).toContainText('Claude')
  const y = await card.evaluate(el => new DOMMatrix(getComputedStyle(el).transform).m42)
  expect(y).toBeGreaterThan(0)
  expect(y).toBeLessThan(3)
  await card.locator('.fix').click()
  await target('codex')
  await expect(card.locator('.heading')).toContainText('Claude')
  expect(await motion()).toEqual([])
  await page.keyboard.press('Escape')
  await expect.poll(motion).toContain('edge-fade-out')
  await target('cursor')
  await expect(card.locator('.heading')).toContainText('Cursor')
  await expect.poll(motion).toContain('edge-card-switch')
  await page.evaluate(() => window.dispatchEvent(new CustomEvent('fixture-prefs', { detail: { reduce_motion: 'on' } })))
  await expect.poll(motion).toEqual([])
  await target('codex')
  await expect(card.locator('.heading')).toContainText('Codex')
  expect(await motion()).toEqual([])
  await target(null)
  await expect(card.locator('.heading')).toHaveCount(0)
  expect(issues).toEqual([])
})

test('详情卡位移只在非固定的可见卡片换目标时请求一次，重排和关闭动效直接定位', async ({ page }) => {
  const issues = await launch(page, true)
  await page.setViewportSize({ width: detailsWidth, height: 610 })
  await page.goto('/?fixture=spring#ring-details')
  await page.waitForFunction(() => !!(window as any).ringReady)
  await page.evaluate(() => {
    const bridge = (window as any).__TAURI_INTERNALS__
    const invoke = bridge.invoke
    const moves: boolean[] = []
    Object.assign(window, { moves })
    bridge.invoke = (cmd: string, args: any) => {
      if (cmd === 'place_details') moves.push(args.animate)
      return invoke(cmd, args)
    }
    window.dispatchEvent(new CustomEvent('fixture-prefs', { detail: { reduce_motion: 'off' } }))
  })
  const target = (id: string, top: number) => page.evaluate(async detail => {
    window.dispatchEvent(new CustomEvent('fixture-hover', { detail }))
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
  }, { id, top })
  const moves = () => page.evaluate(() => (window as any).moves as boolean[])
  await target('codex', 20)
  await target('claude', 90)
  await target('claude', 95)
  expect(await moves()).toEqual([false, true, false])
  await page.locator('.details-body').evaluate(el => (el as HTMLElement).style.paddingBottom = '53px')
  await expect.poll(moves).toEqual([false, true, false, false])
  await target('cursor', 160)
  await page.evaluate(() => window.dispatchEvent(new CustomEvent('fixture-prefs', { detail: { reduce_motion: 'on' } })))
  await expect.poll(moves).toEqual([false, true, false, false, true, false])
  await target('codex', 20)
  await page.locator('.hover-card .fix').click()
  const pinned = await moves()
  expect(pinned.at(-1)).toBe(false)
  await target('claude', 90)
  expect(await moves()).toEqual(pinned)
  await expect(page.locator('.hover-card .heading')).toContainText('Codex')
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
