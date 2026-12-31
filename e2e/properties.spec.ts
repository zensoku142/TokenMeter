import { test, expect } from '@playwright/test'
import { activitySeries } from '../src/activity'
import { activitySummary, dashboardRange, heatmapIntensity, overviewCalendar, overviewCells, overviewSources } from '../src/overview'
import { railDock, railOutline, railPlacement } from '../src/railGeometry'
import { buildTopologyGraph, relatedRows, topologyLineage } from '../src/usageFlow'
import { liveTokenRateChart, rateSample } from '../src/tokenRate'
import { dailyChanges, quotaCurve, type QuotaRun } from '../src/quotaHistory'
import { costTrend, dailyModels, periodDates, trendLedger, type Cost } from '../src/trends'
import { visibleQuota } from '../src/widget/display'
import { configureRates, formatCompactCurrencyFromUsd, formatCompactTokens, formatCurrencyFromUsd } from '../src/presentation/amounts'
import { decodeThemeCode, encodeThemeCode, palettes, themeCssVarEntries } from '../src/presentation/palette'
import { interfaceLocale } from '../src/presentation/language'
import { amounts, dailyHistory, periodTotals, validDay } from '../src/dashboard/periods'
import { projectActivity } from '../src/dashboard/activity'
import { historyRows } from '../src/dashboard/series'

test('日历按真实日期和零用量中断连续记录，缺失活动与实测零分开', () => {
  expect(validDay('2024-02-29')).toBe(true)
  expect(validDay('2025-02-29')).toBe(false)
  expect(validDay('2024-03-01T00:00:00')).toBe(false)
  const day = (date: string, tokens: number) => ({
    ...amounts(), tokens, date, messages:null, activeTimeMs:0, perClient:{}, perModel:{}, tokenComponentsAvailable:true,
  })
  const rows = [day('2024-02-26', 20), day('2024-02-28', 10), day('2024-02-29', 5)]
  const history = dailyHistory(rows, '2024-02-29')
  expect(history.summary).toMatchObject({totalTokens:35, peakDayTokens:20, currentStreak:2, messages:null, activeTimeMs:0})
  expect(history.daily.map(row => row.tokenIntensity)).toEqual([4, 3, 2])
  expect(dailyHistory(rows, '2024-03-01').summary.currentStreak).toBe(0)
  expect(dailyHistory([...rows, day('2024-03-01', 0)], '2024-03-01').summary.currentStreak).toBe(0)
})

test('周期费用在汇总以后取六位，别名只合并平台，不改模型名称', () => {
  const values = { ...amounts(), tokens:10, cost:0.0000004, unpricedTokens:15, unclassifiedTokens:3 }
  const days = ['2024-02-29', '2024-03-01'].map((date, i) => ({
    ...values, date, messages:null, activeTimeMs:null, tokenComponentsAvailable:false,
    perClient:{ [i ? 'antigravity-cli' : 'antigravity']:values }, perModel:{ 'antigravity-cli':values },
  }))
  const total = periodTotals(days, { start:'2024-02-29', end:'2024-03-01' })
  expect(total).toMatchObject({ totalTokens:20, costUsd:0.000001, unpricedTokens:20, unclassifiedTokens:6,
    clients:{antigravity:20}, models:{'antigravity-cli':20}, capabilities:{tokenComponents:false} })
  expect(Object.keys(total.clients)).toEqual(['antigravity'])
})

test('工具别名在周期和分时使用同一口径，切换到模型维度仍按原名筛选', () => {
  const date = '2024-02-29'
  const providers = ['antigravity', 'antigravity-cli', 'codex']
  const readings = providers.map((name, i) => ({
    at: i, minute: i * 5, model: name, read: 5, miss: 15, output: 200 + i, duration: 1000,
  }))
  for (let mask = 0; mask < 8; mask++) {
    const names = providers.filter((_, i) => mask & (1 << i))
    const rows = Object.fromEntries(names.map(name => [name, [readings[providers.indexOf(name)]]]))
    const parts = Object.fromEntries(names.map(name => [name, { ...amounts(), tokens: 220 + providers.indexOf(name) }]))
    const day = { ...amounts(), date, perClient: parts, perModel: parts, tokenComponentsAvailable: true,
      activeTimeMs: null, messages: null, tokens: Object.values(parts).reduce((sum, item) => sum + item.tokens, 0) }
    const totals = periodTotals([day], { start: date, end: date })
    const legacy = projectActivity({ [date]: rows }, 5, 'client', new Set(['antigravity-cli']))
    expect(legacy.days.get(date)?.total).toBe(mask & 2 ? 221 : 0)
    for (const [axis, table] of [['client', totals.clients], ['model', totals.models]] as const) {
      const [trend] = historyRows([{ ...day, intensity: 0, tokenIntensity: 0, costIntensity: 0 }], axis)
      expect(Object.fromEntries(Object.entries(trend.series).map(([key, item]) => [key, item.tokens]))).toEqual(table)
      for (const key of Object.keys(table)) for (const interval of [1, 5, 60]) {
        const result = projectActivity({ [date]: rows }, interval, axis, new Set([key]))
        const actual = result.days.get(date)!
        expect(actual.total).toBe(table[key])
        expect(actual.points.reduce((sum, point) => sum + point.total, 0)).toBe(table[key])
        expect(result.models.reduce((sum, model) => sum + model.output, 0)).toBe(table[key] - result.models.length * 20)
      }
    }
  }
})

test('小窗和仪表盘的金额、单位进位与界面语言保持兼容', () => {
  expect(interfaceLocale('auto', ['fr', 'zh_HK'])).toBe('zh-TW')
  expect(interfaceLocale('zh', ['zh-CN'])).toBe('zh-TW')
  expect(interfaceLocale('pt-PT', [])).toBe('pt-BR')
  expect(formatCompactTokens(999960)).toBe('1M')
  expect(formatCompactTokens(10000, 'localized', 'zh-CN')).toBe('1万')
  expect(formatCompactTokens(100000000, 'localized', 'ko')).toBe('1억')
  expect(formatCurrencyFromUsd(0)).toBe('$0.00')
  try {
    configureRates({ CNY: 7.25, JPY: 160 })
    expect(formatCurrencyFromUsd(100, 'JPY')).toBe('JP¥16,000')
    expect(formatCompactCurrencyFromUsd(2000, 'CNY', 'localized', 'zh-CN')).toBe('¥1.45万')
  } finally { configureRates() }
})

test('主题码保留旧字段顺序，默认图表色不产生自定义热力色', () => {
  const code = 'TM1-112233-445566-AABBCC-778899'
  const theme = decodeThemeCode(code)
  expect(theme.ok && encodeThemeCode(theme.colors)).toBe(code)
  expect(theme.ok && encodeThemeCode({ ...theme.colors, chart: '#228811' })).toBe(code.replace('TM1', 'TM2') + '-228811')
  expect(decodeThemeCode('TM3-112233-445566-AABBCC-778899')).toEqual({ ok: false, reason: 'unsupportedVersion' })
  const css = new Map(themeCssVarEntries(palettes.light).map(item => [item.name, item.value]))
  expect(css.get('--chart-heat-4-rgb')).toBeNull()
  expect(css.get('--glass-rgb')).toBe('255, 255, 255')
})

test('额度隐藏键按平台和原始周期匹配，去重后最多读取 64 项', () => {
  const weekly = { kind: 'weekly', label: '7d' }
  const key = '["weekly","7d","",false]'
  const other = Array.from({length:63}, (_, i) => JSON.stringify(['id', String(i), 'weekly', '', false, 10080]))
  const filters = { codex: ['bad', null, 'credits', 'credits', ...other, key] }
  expect(visibleQuota(filters, 'codex')(weekly)).toBe(true)
  expect(visibleQuota({codex:[...other, ' [ "weekly", "7d", "", false ] ']}, 'codex')(weekly)).toBe(false)
  expect(visibleQuota({codex:[key]}, 'codex')({kind:'session', label:'7d'})).toBe(true)
  expect(visibleQuota({codex:[key]}, 'claude')(weekly)).toBe(true)
  expect(visibleQuota({claude:['spend']}, 'claude')({kind:'billing', label:'Usage credits'})).toBe(false)
  const balance = visibleQuota({openai:['credits']}, 'OpenAI')
  expect(balance({kind:'balance', metric:'credits', label:'账户余额'})).toBe(false)
  expect(balance({kind:'credits', label:'剩余积分'})).toBe(true)
})

const quotaPoint = (first: number, remaining: number, changes: Partial<QuotaRun> = {}): QuotaRun => ({
  first, last: first, remaining, day: '2024-02-29', reset: 19000, minutes: 300, cadence: 60, unit: '%',
  interrupted: false, ...changes,
})

test('额度周期允许一秒抖动，间隔恰好为上限时连线，跳过的观测不能被跨过', () => {
  const runs = [
    quotaPoint(1100, 99), quotaPoint(1250, 94, { reset: 19001 }),
    quotaPoint(1401, 84), quotaPoint(1461, 64, { unit: 'USD' }), quotaPoint(1521, 41),
    quotaPoint(1581, 40, { reset: 19002 }), quotaPoint(1641, 34),
  ]
  const view = quotaCurve(runs, { title: '5h', minutes: 0, reset: 19000 }, 1700)
  expect(view.start).toBe(1000)
  expect(view.segments.map(line => line.map(point => point.at))).toEqual([[1100, 1250], [1401], [1521], [1641]])
  const last = dailyChanges(runs, '2024-02-29', '%').at(-1)!
  expect(last.value).toBe(5)
  expect([...last.reasons]).toEqual(['gap', 'unit', 'reset'])
})

test('历史摘要区分零与未知，峰值日期按日排序，最常用模型同量时按名称排序', () => {
  const daily = { '2024-03-02': { total: 5 }, '2024-02-29': { total: 5 }, '2024-03-01': { total: 0 } }
  const models = { Z: { total: 5 }, Unknown: { total: 10 }, ' ': { total: 20 }, A: { total: 5 } }
  expect(activitySummary(daily, models, '2024-03-02')).toEqual({
    activeDays: 2, currentStreak: 1, peakDayTokens: 5, peakDates: ['2024-02-29', '2024-03-02'], favoriteModel: 'A',
  })
  expect(activitySummary(daily, models, '2024-03-01').currentStreak).toBe(0)
  expect(activitySummary(daily, models, '2024-03-03').currentStreak).toBeUndefined()
})

test('M13 只显示当前额度周期，失败、回升和采集断档分段，不填充未来读数', () => {
  const runs = [
    quotaPoint(960, 3, { reset: 1000 }), quotaPoint(1060, 70), quotaPoint(1120, 60, { interrupted: true }),
    quotaPoint(1180, 58), quotaPoint(1240, 65, { last: 1300 }), quotaPoint(1720, 50),
    quotaPoint(1800, 43), quotaPoint(1900, 35, { reset: 20000 }),
  ]
  const result = quotaCurve(runs, { title: '5h', minutes: 300, reset: 19000 }, 1950)
  expect([result.start, result.end]).toEqual([1000, 19000])
  expect(result.segments.map(s => s.map(p => p.at))).toEqual([[1060,1120],[1180],[1240,1300],[1720,1800]])
  expect(quotaCurve([], { title: 'other', minutes: 0 }, 1950).cycle).toBe(false)
})

test('M13 日净下降只算连续同日，零值、跨日、失败、重置和回升可区分', () => {
  const runs = [
    quotaPoint(900, 82, { day: '2024-02-28', last: 960 }),
    quotaPoint(1020, 70), quotaPoint(1080, 60, { interrupted: true }),
    quotaPoint(1140, 55), quotaPoint(1200, 59), quotaPoint(1260, 100, { reset: 30000 }),
  ]
  const days = dailyChanges(runs, '2024-03-01', '%')
  expect(days).toHaveLength(14)
  expect(days.slice(-3).map(d => d.value)).toEqual([0, 10, null])
  expect(days[12].reasons).toEqual(new Set(['midnight', 'gap', 'release', 'reset']))
  expect(dailyChanges([quotaPoint(60, 99), quotaPoint(900, 12)], '2024-02-29', '%')[13].value).toBeNull()
})

test('M13 余额增加单独标明，切换币种不相加', () => {
  const runs = [
    quotaPoint(60, 32, { unit: 'USD' }), quotaPoint(120, 30, { unit: 'USD' }),
    quotaPoint(180, 45, { unit: 'EUR' }), quotaPoint(240, 80, { unit: 'EUR' }),
    quotaPoint(300, 75, { unit: 'EUR' }),
  ]
  const day = dailyChanges(runs, '2024-02-29', 'EUR')[13]
  expect(day.value).toBe(5)
  expect(day.reasons).toEqual(new Set(['unit','refill']))
})

test('速率曲线只使用窗口内最后六十点，过期、未来和被淘汰的峰值都不影响比例', () => {
  const now = 600_000
  const point = (age: number, speed: number) => ({ at: now - age, speed })
  const live = Array.from({ length: 59 }, (_, i) => point(60 - i, i === 58 ? 40 : 20))
  const history = [point(200_000, 800), point(300_000, 10), ...live, point(300_001, 900), point(-1, 900)]
  const line = liveTokenRateChart(history, now)
  expect(line).toHaveLength(60)
  expect(line[0]).toEqual({ x: 0, y: 46 })
  expect(line.at(-1)).toEqual({ x: 144, y: 10 })
})


test('速率使用匹配计时的分子、分母，重复快照不续期，只有最新模型样本参与', () => {
  // Token Monitor v0.111.0 tests/electron/tokenRate.test.js 的 30 秒、1.2 秒样例。
  const first = { provider: 'codex', model: 'a', at: 1000, recent: true,
    timedTokens: 4500, timedOutputTokens: 600, timedDurationMs: 30000 }
  const next = { ...first, at: 2500, timedTokens: 600, timedOutputTokens: 48, timedDurationMs: 1200 }
  expect(rateSample([first], 1000)).toMatchObject({ speed: 20, burn: 9000 })
  expect(rateSample([first, next, next], 5000)).toMatchObject({
    speed: 40, burn: 30000, sampledAt: 2500, expiresAt: 10500, idle: false,
  })
  const combined = rateSample([first, { ...next, model: 'b' }], 3000)!
  expect(combined.speed).toBeCloseTo(648000 / 31200)
  expect(combined.burn).toBeCloseTo(5100 * 60000 / 31200)
  expect(rateSample(combined.parts, 9000)?.speed).toBe(40)
  expect(rateSample([next], 10500)?.idle).toBe(true)
  expect(rateSample([{ ...next, recent: false }], 3000)?.idle).toBe(true)
  expect(rateSample([next], 182500)).toBeNull()
  expect(rateSample([next], 2499)).toBeNull()
  expect(rateSample([{ ...first, timedDurationMs: 0 }], 1000)).toBeNull()
  expect(rateSample([{ ...first, timedDurationMs: NaN }], 1000)).toBeNull()
  expect(rateSample([{ ...first, timedOutputTokens: 0 }], 1000)).toBeNull()
  expect(liveTokenRateChart([{ at: 1, speed: 20 }], 100)).toEqual([{ x: 144, y: 10 }])
})

test('flow keeps totals at both hops, separates unknown rows and never connects sibling sessions', () => {
  const rows = [
    { provider: 'codex', project_key: 'a', project: 'app', session_key: '1', total: 5200 },
    { provider: 'claude', project_key: 'a', project: 'app', session_key: '1', total: 500 },
    { provider: 'codex', project_key: 'b', project: 'app', session_key: '2', total: 100 },
  ]
  const graph = buildTopologyGraph(rows)
  const [tools, projects, sessions] = graph.columns
  expect(graph.total).toBe(5800)
  expect(projects.nodes.map(n => n.tokens)).toEqual([5700, 100])
  expect(sessions.nodes.map(n => n.tokens)).toEqual([5200, 500, 100])
  expect(relatedRows(rows, projects.nodes[0])).toEqual(rows.slice(0, 2))
  expect(topologyLineage(graph, tools.nodes[0]).relatedNodes.has('endpoint:claude:1')).toBe(false)
  expect(topologyLineage(graph, sessions.nodes[1]).relatedNodes.has('device:codex')).toBe(false)
  const many = Array.from({ length: 5000 }, (_, i) => ({
    provider: 'codex', project_key: 'p' + i, project: 'app', session_key: 's' + i, total: i + 1,
  }))
  many.push({ provider: 'gemini', project_key: '', project: '', session_key: '', total: 57 })
  const large = buildTopologyGraph(many)
  expect(large.columns[1].nodes).toHaveLength(34)
  expect(large.columns[2].nodes).toHaveLength(42)
  expect(large.columns[1].nodes.at(-1)?.tokens).toBe(57)
  expect(relatedRows(many, large.columns[2].nodes.at(-2)!)).toHaveLength(4960)
  for (const sample of [graph, large]) {
    for (const items of [sample.devToHub, sample.hubToEnd, ...sample.columns.map(col => col.nodes)])
      expect(items.reduce((value, item) => value + item.tokens, 0)).toBe(sample.total)
  }
  expect(buildTopologyGraph([]).devToHub).toEqual([])
})

test('关键指标按筛选结束日算连续，跨年和闰日不中断，缺失不等于零，并列顺序固定', () => {
  // Token Monitor v0.111.0 usageCharts.test.js 的 100 与 25 样例及分档边界。
  expect([100, 25, 0, 10, 49, 50, 75].map(v => heatmapIntensity(v, 100))).toEqual([4, 2, 0, 1, 2, 3, 4])
  const daily = {
    '2024-01-01': { total: 50 }, '2023-12-31': { total: 50 }, '2023-12-29': { total: 5 },
  }
  const models = { zeta: { total: 50 }, alpha: { total: 50 }, '': { total: 5 } }
  expect(activitySummary(daily, models, '2024-01-01')).toEqual({
    activeDays: 3, currentStreak: 2, peakDayTokens: 50, peakDates: ['2023-12-31', '2024-01-01'], favoriteModel: 'alpha',
  })
  expect(activitySummary(daily, models, '2024-01-02').currentStreak).toBeUndefined()
  const leap = {
    '2024-02-27': { total: 100 }, '2024-02-28': { total: 0 },
    '2024-02-29': { total: 25 }, '2024-03-01': { total: 10 },
  }
  expect(activitySummary(leap, {}, '2024-03-01').currentStreak).toBe(2)
  expect(activitySummary({}, {}, '2024-02-29')).toEqual({
    activeDays: undefined, currentStreak: undefined, peakDayTokens: undefined, peakDates: [], favoriteModel: undefined,
  })
  expect(activitySummary({ '2024-02-29': { total: 0 } }, {}, '2024-02-29')).toEqual({
    activeDays: 0, currentStreak: 0, peakDayTokens: 0, peakDates: ['2024-02-29'], favoriteModel: undefined,
  })
})

test('仪表盘按本地日历从周一统计，七种范围支持闰日与跨年', () => {
  const day = '2024-03-01'
  expect(dashboardRange('today', day)).toEqual({ start: day, end: day })
  expect(dashboardRange('yesterday', day)).toEqual({ start: '2024-02-29', end: '2024-02-29' })
  expect(dashboardRange('week', '2024-03-03').start).toBe('2024-02-26')
  expect(dashboardRange('week', '2024-03-04').start).toBe('2024-03-04')
  expect(dashboardRange('last7', '2025-01-01').start).toBe('2024-12-26')
  expect(dashboardRange('last30', day).start).toBe('2024-02-01')
  expect(dashboardRange('year', '2024-12-31')).toEqual({ start: '2024-01-02', end: '2024-12-31' })
  expect(dashboardRange('month', day).start).toBe(day)
  expect(dashboardRange('all', day)).toEqual({ start: '', end: day })
})

test('年历覆盖连续 365 个本地日期，跨年、闰日和首尾补位不改变各周期用量', () => {
  // 用 UTC 日期算术生成独立的公历序列，避开本地夏令时的长短日。
  for (const end of ['2024-02-29', '2025-01-01', '2026-03-10']) {
    for (let weekday = 0; weekday < 7; weekday++) {
      const key = (i: number) =>
        new Date(Date.parse(end) + (weekday + i) * 86400000).toISOString().slice(0, 10)
      const counts = Object.fromEntries(Array.from({ length: 377 }, (_, i) => [key(6 - i), i]))
      const { days, totals } = overviewCalendar(key(0), { codex: counts })
      expect(days).toHaveLength(371)
      expect(new Date(days[0].key).getUTCDay()).toBe(1)
      expect(days.filter((d) => !d.padding).map((d) => d.key)).toEqual(
        Array.from({ length: 365 }, (_, i) => key(i - 364)),
      )
      expect(days.filter((d) => d.padding).every((d) => d.value == null)).toBe(true)
      for (const { span, total } of totals) expect(total).toBe(6 * span + (span * (span - 1)) / 2)
      const weeks = overviewCells(days, 'week').filter((_, i) => i % 7 === 0)
      const year = totals[3].total
      expect(weeks.reduce((sum, week) => sum + week.value!, 0)).toBe(year)
      expect(overviewCells(days, 'total').at(-1)?.value).toBe(year)
    }
  }
})

test('账单零值覆盖 Harness 同日读数，缺失日才补齐，空来源不回退到全平台', () => {
  const today = '2024-03-01'
  const days = {
    dsh: { [today]: 7, '2024-02-29': 3 },
    deepseek: { [today]: 0 },
    codex: { [today]: 5 },
  }
  const sources = overviewSources(days)
  expect(overviewSources(sources)).toEqual(sources)
  expect(days.dsh[today]).toBe(7)
  for (const [id, sums] of [
    ['', [5, 8, 8, 8]],
    ['deepseek', [0, 3, 3, 3]],
    ['missing', [undefined, undefined, undefined, undefined]],
  ] as const) {
    expect(overviewCalendar(today, sources, id).totals.map((r) => r.total)).toEqual(sums)
  }
})

test('分时粒度和输入顺序不改变用量或单模型加权均速', () => {
  const rows = Array.from({ length: 1440 }, (_, minute) => ({
    minute,
    at: (minute - 720) * 60000,
    model: minute % 2 ? 'one' : 'two',
    read: minute % 37,
    miss: minute % 11,
    output: 199 + (minute % 101),
    cost: minute % 3 ? (minute % 19) / 100 : null,
    duration: [999, 1000, 2210, 3600000, 3600001, null, 2000][minute % 7],
    first: [0, 1000, -1, 3600001, null][minute % 5],
  }))
  const baseline = activitySeries(rows, 1)
  const total = rows.reduce((sum, r) => sum + r.read + r.miss + r.output, 0)
  const cost = rows.reduce((sum, r) => sum + (r.cost ?? 0), 0)
  const reversed = [...rows].reverse()
  for (let interval = 1; interval <= 60; interval++) {
    const data = activitySeries(reversed, interval)
    expect(data.total).toBe(total)
    expect(data.points.reduce((sum, p) => sum + p.total, 0)).toBe(total)
    expect(data.points.reduce((sum, p) => sum + (p.cost ?? 0), 0)).toBeCloseTo(cost, 9)
    expect(data.rate).toBe(baseline.rate)
    expect(data.models.map((m) => m.name).sort()).toEqual(['one', 'two'])
    for (const m of data.models) {
      const requests = rows.filter(
        (r) =>
          r.model === m.name &&
          r.output >= 200 &&
          r.duration != null &&
          r.duration >= 1000 &&
          r.duration <= 3600000,
      )
      const avg =
        (1000 * requests.reduce((sum, r) => sum + r.output, 0)) /
        requests.reduce((sum, r) => sum + r.duration!, 0)
      expect(m.avg).toBeCloseTo(avg, 10)
      expect(m.peak).toBeGreaterThanOrEqual(m.avg)
      const last = new Map(requests.map((r) => [r.minute - (r.minute % interval), r]))
      expect(m.points.map((p) => [p.minute, p.at, p.speed, p.first])).toEqual(
        [...last].map(([minute, r]) => [
          minute,
          r.at,
          (r.output * 1000) / r.duration!,
          r.first != null && r.first >= 0 && r.first <= r.duration! ? r.first : null,
        ]),
      )
    }
  }
})

test('细环贴顶后保持在工作区内，拖出阈值恢复竖排', () => {
  const area = { position: { x: -1920, y: -120 }, size: { width: 1920, height: 1080 } }
  const left = railOutline(78, 346, 'left')
  expect(railOutline(346, 78, 'top')).toEqual(left.map(([x, y]) => [y, x]))
  for (const scale of [1, 1.25, 1.5, 1.75, 2]) {
    const y = area.position.y + 20 * scale
    for (const x of [-1930, -960, -30]) {
      for (const count of [1, 5, 45]) {
        const r = railPlacement(area, scale, { x, y }, 58, 58, count)
        expect(r).toMatchObject({ edge: 'top', y: -120, height: Math.round(78 * scale) })
        expect(r.x).toBeGreaterThanOrEqual(-1920)
        expect(r.x + r.width).toBeLessThanOrEqual(0)
        expect(railPlacement(area, scale, r, r.width, 58, count)).toEqual(r)
        const free = railPlacement(area, scale, { x: -960, y: y + 1 }, r.width, 58, count, {
          fromHorizontal: true,
          x: 29,
          y: 39,
          height: r.height,
        })
        expect(free).toMatchObject({ edge: '', width: Math.round(58 * scale), y: y + 1 })
      }
    }
  }
})

test('细环从顶部横排拖回左右两侧时按抓取点吸附', () => {
  const area = { position: { x: 0, y: 0 }, size: { width: 1920, height: 1080 } }
  const top = railPlacement(area, 1, { x: 1862, y: 10 }, 58, 58, 5)
  const drag = { fromHorizontal: true, x: top.width / 2, y: 39, height: top.height }
  const drop = (x: number) => railPlacement(area, 1, { x, y: 100 }, top.width, 58, 5, drag)
  expect(drop(30 - drag.x)).toMatchObject({ edge: 'left', x: 0, width: 58 })
  expect(drop(1890 - drag.x)).toMatchObject({ edge: 'right', x: 1862, width: 58 })
  expect(drop(top.x)).toMatchObject({ edge: '', x: top.x + drag.x - 29, width: 58 })
})

test('从设置选择停靠边后居中，重复选择和恢复位置时保持方向', () => {
  const area = { position: { x: -1920, y: -120 }, size: { width: 1920, height: 1080 } }
  for (const scale of [1, 1.25, 1.5, 1.75, 2]) {
    for (const count of [1, 5, 45]) {
      for (const edge of ['left', 'right', 'top', 'bottom', ''] as const) {
        const r = railDock(area, scale, 58, count, edge)
        expect(r.edge).toBe(edge)
        const x = edge === 'left' ? -1920 : edge === 'right' ? -r.width : -960 - r.width / 2
        const y = edge === 'top' ? -120 : edge === 'bottom' ? 960 - r.height : 420 - r.height / 2
        expect(r.x).toBe(Math.round(x))
        expect(r.y).toBe(Math.round(y))
        expect(railPlacement(area, scale, r, r.width, 58, count)).toEqual(r)
        const changed = railPlacement(area, scale, r, r.width, 120, count + 1)
        expect(changed.edge).toBe(edge)
        if (edge === 'bottom') expect(changed.y + changed.height).toBe(960)
      }
    }
  }
})

test('拖到下沿横排，拖离底边或改为贴顶时按当前窗口判断', () => {
  const area = { position: { x: -1920, y: -120 }, size: { width: 1920, height: 1080 } }
  expect(railOutline(346, 78, 'bottom')).toEqual(
    railOutline(78, 346, 'right').map(([x, y]) => [y, x]),
  )
  for (const scale of [1, 1.25, 1.5, 1.75, 2]) {
    const free = railDock(area, scale, 58, 5, '')
    const drag = { x: 29, y: 39, fromHorizontal: false, height: free.height }
    const y = 960 - drag.height - 20 * scale
    const place = (y: number) => railPlacement(area, scale, { x: -960, y }, free.width, 58, 5, drag)
    expect(place(y - 1).edge).toBe('')
    const r = place(y)
    expect(r).toMatchObject({ edge: 'bottom', height: Math.round(78 * scale), y: 960 - r.height })
    const move = (y: number) =>
      railPlacement(area, scale, { x: r.x, y }, r.width, 58, 5, {
        x: 173,
        y: 39,
        fromHorizontal: true,
        height: r.height,
      })
    expect(move(r.y - 20 * scale).edge).toBe('bottom')
    expect(move(r.y - 20 * scale - 1).edge).toBe('')
    expect(move(-120)).toEqual({ ...r, y: -120, edge: 'top' })
    const long = railDock(area, scale, 58, 45, 'left')
    const grip = { ...drag, y: long.height / (2 * scale), height: long.height }
    const drop = (y: number) =>
      railPlacement(area, scale, { x: -960, y }, long.width, 58, 45, grip)
    expect(drop(long.y).edge).toBe('')
    expect(drop(960 - long.height / 2)).toMatchObject({ edge: 'bottom', x: -1920, width: 1920 })
  }
})

test('细环在负坐标屏幕、不同缩放和宽度下吸附后位置稳定，左右轮廓镜像', () => {
  for (const w of [40, 41, 58, 88, 120]) {
    const right = railOutline(w, 200, 'right')
    expect(railOutline(w, 200, 'left')).toEqual(right.map(([x, y]) => [1 - x, y]))
    for (const scale of [1, 1.25, 1.5, 1.75, 2]) {
      for (const left of [-1920, 0, 1920]) {
        const area = { position: { x: left, y: -120 }, size: { width: 1920, height: 1080 } }
        const pixels = Math.round(w * scale)
        for (const x of [
          left - 30,
          left + 20 * scale,
          left + 20 * scale + 1,
          left + 600,
          left + 1920 - pixels - 20 * scale,
          left + 1930,
        ]) {
          for (const count of [1, 5, 45]) {
            const r = railPlacement(area, scale, { x, y: 920 }, pixels, w, count)
            const end = left + 1920 - r.width
            if (r.x < left || r.x > end || r.y < -120 || r.y + r.height > 960)
              throw Error(JSON.stringify(r))
            expect(railPlacement(area, scale, r, r.width, w, count)).toEqual(r)
            expect(r.edge).toBe(x <= left + 20 * scale ? 'left' : x >= end - 20 * scale ? 'right' : '')
          }
        }
      }
    }
  }
})

test('额度曲线不会跨越被过滤掉的币种或重置周期连线', () => {
  for (const gap of [30, 60, 75]) {
    for (const change of [{ unit: 'USD' }, { reset: 19100 }, { reset: null }]) {
      const runs = [quotaPoint(1200, 78), quotaPoint(1200 + gap, 70, change), quotaPoint(1200 + 2 * gap, 60)]
      const graph = quotaCurve(runs, { title: '5h', minutes: 300, reset: 19000 }, 1500)
      expect(graph.segments.map(s => s.map(p => p.at))).toEqual([[1200], [1200 + 2 * gap]])
      expect(dailyChanges(runs, '2024-02-29', '%').at(-1)?.value).toBeNull()
    }
  }
})

test('速率只取同模型最新有效样本，时钟平移、重放和乱序不改变有效期与加权值', () => {
  for (const base of [-180000, -1, 0, 1700000000000]) {
    const sample = { provider: 'codex', model: 'm', at: base, recent: true,
      timedTokens: 1500, timedOutputTokens: 80, timedDurationMs: 2000 }
    const other = { ...sample, provider: 'claude', at: base + 1000, timedDurationMs: 6000 }
    const old = { ...sample, at: base - 1000, timedOutputTokens: 1 }
    for (const batch of [[old, sample, other, sample], [other, sample, old], [sample, other]]) {
      expect(rateSample(batch, base + 2000)).toMatchObject({
        speed: 20, burn: 22500, idle: false, sampledAt: base + 1000, expiresAt: base + 8000,
      })
      expect(rateSample(batch, base + 8000)?.parts).toEqual([other])
      expect(rateSample(batch, base + 9000)?.idle).toBe(true)
      expect(rateSample(batch, base + 181000)).toBeNull()
    }
  }
})

test('日账本在工具和模型两个方向守恒，零价与缺价、原型同名模型和闰日都可区分', () => {
  const dates = periodDates(6, '2024-03-02')
  expect(dates).toEqual(['2024-02-26', '2024-02-27', '2024-02-28', '2024-02-29', '2024-03-01', '2024-03-02'])
  const rows: Cost[] = []
  for (const [i, amount] of [null, 0, 1.25, 0.75, 2].entries()) {
    for (const provider of ['codex', 'claude']) for (const model of ['m', 'constructor', '__proto__']) {
      rows.push({ day: dates[i], provider, model, amount, tokens: 10, unit: 'USD', missing: amount == null ? 10 : 0,
        free: amount === 0 ? 10 : 0, origin: 'standard', incomplete: amount == null })
    }
  }
  for (const input of [rows, [...rows].reverse()]) {
    const series = costTrend(input)
    const byModel = trendLedger(series, 'model', dates, {})
    const byTool = trendLedger(series, 'tool', dates, {})
    expect(byModel.map(d => d.total)).toEqual([0, 0, 7.5, 4.5, 12, 0])
    expect(byModel.map(d => d.known)).toEqual([false, true, true, true, true, false])
    expect(byModel.map(d => [d.known, d.total, d.delta])).toEqual(byTool.map(d => [d.known, d.total, d.delta]))
    expect(byModel[3].delta).toBe(-40)
    expect(dailyModels(series.grouped).map(d => d.value)).toEqual([0, 2.5, 1.5, 4])
    expect(trendLedger(series, 'model', [dates[2], dates[4]], {})[1].delta).toBeNull()
  }
})
