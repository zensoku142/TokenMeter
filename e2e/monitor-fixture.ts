// 仅用于浏览器回归。日期跟随测试时钟，账户和会话都是合成数据。
export function monitorFixture() {
  const host = window as any
  const now = Date.now()
  const day = (n: number) => {
    const d = new Date(now)
    d.setDate(d.getDate() - n)
    return d.toLocaleDateString('sv-SE')
  }
  const state = host.sample = {
    visible: true, language: 'zh-cn', device_name: 'dd', device_kind: 'laptop', windows_build: '26300', theme: 'dark',
    light: '#3478f6', dark: '#b7ead4', threshold: 10, glass: true, windows_backdrop: 'acrylic',
    glass_strength: 35, glass_depth: 0, light_opacity: 70, dark_opacity: 70, dark_transparency: 16,
    light_transparency: 12, text_size: 'standard', reduce_motion: 'system', background_opacity: 28,
    options: JSON.parse(sessionStorage.getItem('monitor-options') ?? 'null') ?? {
      periods: ['today', 'yesterday', 'week', 'last7', 'last30', 'month', 'all'],
      follow_periods: false, show_velocity: true, show_quotas: true, hidden_cards: [], highlight_low: true,
      ribbon: 'tools', window: 'normal', backdrop: 'inherit', flow_animation: true, flow_mode: 'sync',
      flow_tooltips: true, stage: 'flow', rate_mode: 'burn', heatmap_metric: 'cost', theme: 'light',
      quota_order: '',
    },
    accounts: ['codex', 'antigravity'].map((provider, i) => ({
      provider, key: i.toString().repeat(64), alias: '', error: '', loading: false, interval: 900,
      data: {
        at: Math.floor(now / 1000), plan: i ? '' : 'Pro 100', metrics: {}, warning: '', unlimited: false,
        balance: null, currency: 'USD',
        windows: [{
          title: i ? 'Gemini Weekly' : 'Weekly', minutes: 10080, remaining: i ? 100 : 95,
          reset: Math.floor(now / 1000) + (i ? 51 : 164) * 3600 - 60,
        }],
      },
    })),
  }
  const groups: any[] = []
  const titles: Record<string, string> = {}
  const live: Record<string, unknown> = {}
  const activity: Record<string, number[]> = {}
  const session = (id: number, project: string, title: string, total: number, usd: number, parent?: number) => {
    const key = String(id).repeat(64)
    const input = Math.round(total * .01366)
    const output = Math.round(total * .001055)
    const review = id === 2 || id === 6 || id === 7
    groups.push({ day: day(0), provider: 'codex', project, session: key, model: review ? 'codex-auto-review' : 'gpt-6.3-astra',
      at: now - id * 7000, input, output, read: total - input - output, write: 0, unknown: 0, priced_usd: usd, unpriced_tokens: 0 })
    titles[key] = title
    live[key] = {
      turnEnded: true, reasoningEffort: review ? null : id === 1 ? 'ultra' : 'medium',
      sessionKind: review ? 'background-review' : null,
      contextTokens: id === 1 ? 40000 : 0, contextWindow: id === 1 ? 100000 : 0,
      parentSessionId: parent ? String(parent).repeat(64) : null,
    }
  }
  session(1, 'TokenSpider', '读取 docs/iteration-plan 进度', 102845564, 51.5)
  session(2, 'TokenSpider', '', 2480000, 2.3)
  session(3, 'joy-specs', '重新创建定时任务', 211000, .42)
  session(4, 'TokenSpider', '检查测试', 1080000, .8, 1)
  session(5, 'TokenSpider', '核对工作区', 964000, .65, 1)
  session(6, 'TokenSpider', '', 1043000, .3)
  session(7, 'joy-specs', '', 26000, 0)
  activity[day(0)] = [387, 6540000]
  for (let i = 1; i <= 173; i++) {
    if (i === 21 || i === 85) continue
    const total = i === 6 ? 980000000 : (i === 1 ? 55000000 : 56585000) + (i * 7423891 % 94000000)
    groups.push({
      day: day(i), provider: i % 3 ? 'codex' : 'claude', project: 'Example', session: '', model: i % 3 ? 'gpt-6.3-astra' : 'claude-sonnet-4-5',
      at: 0, input: total, output: 0, read: 0, write: 0, unknown: 0, priced_usd: i % 5 + 65.6, unpriced_tokens: 0,
    })
    activity[day(i)] = [618, i === 1 ? 15146000 : 15206000]
  }
  host.snapshot = { last_scan: Math.floor(now / 1000), groups, titles, live, activity }
  const events = new Map()
  const callbacks = new Map()
  let id = 0
  host.calls = []
  host.send = (event: string, payload?: unknown) => callbacks.get(events.get(event))?.({ event, payload })
  host.rate = (tokens: number, age = 0) => host.send('dashboard-rate', [{
    provider: 'codex', model: 'gpt-6.3-astra', at: Date.now() - age, timedTokens: tokens, timedOutputTokens: 240,
    timedDurationMs: 10000, recent: true,
  }])
  host.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} }
  host.__TAURI_INTERNALS__ = {
    metadata: { currentWindow: { label: 'dashboard' }, currentWebview: { label: 'dashboard' } },
    transformCallback(fn: Function) { callbacks.set(++id, fn); return id },
    unregisterCallback(key: number) { callbacks.delete(key) },
    async invoke(command: string, args: any) {
      host.calls.push({ command, args })
      if (command === 'plugin:event|listen') {
        events.set(args.event, args.handler)
        return args.handler
      }
      if (command === 'plugin:event|unlisten') return events.delete(args.event)
      if (command.startsWith('plugin:window|') || command === 'dashboard_open_settings' || command === 'dashboard_ready') return
      if (command === 'read_background') return new ArrayBuffer(0)
      if (command === 'dashboard_state') return structuredClone(state)
      if (command === 'dashboard_background')
        return host.material ?? (args.glass ? args.backdrop.style === 'acrylic' ? 'glass' : args.backdrop.style : 'solid')
      if (command === 'dashboard_snapshot') {
        if (host.failScan) throw new Error('unavailable')
        return structuredClone(host.snapshot)
      }
      if (command === 'save_motion_preference') {
        if (host.failSave) { host.failSave = false; throw new Error('unwritable') }
        state.reduce_motion = args.reduction
        host.send('dashboard-state')
        return
      }
      if (command === 'save_dashboard_settings') {
        if (host.failSave) { host.failSave = false; throw new Error('unwritable') }
        state.options = { ...structuredClone(args.options), bounds: state.options.bounds }
        sessionStorage.setItem('monitor-options', JSON.stringify(state.options))
        return
      }
      if (command === 'dashboard_session') {
        return { totals: { total: 10000, output: 500 }, breakdown: { uncached: 1500, read: 8000, write: 0 } }
      }
      if (command === 'dashboard_report') return {
        totals: { total: 108649564, calls: 387 }, parts: { input: 108649564 }, first_day: day(0), last_day: day(0),
        last_scan: host.snapshot.last_scan, daily: {}, tools: {}, models: {}, projects: {}, sessions: {}, relations: [],
      }
      throw new Error('Unexpected command ' + command)
    },
  }
  // 模拟透明 WebView 下的中性桌面，保留原 CSS 的玻璃混色。
  document.addEventListener('DOMContentLoaded', () => { document.documentElement.style.background = 'rgb(173,173,173)' })
}
