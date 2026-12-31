import { heatmapIntensity } from '../overview'

type Counts = Record<string, number>
type Usage = ReturnType<typeof amounts>
export type Day = Usage & {
  date: string
  messages: number | null
  activeTimeMs: number | null
  tokenComponentsAvailable: boolean
  perClient: Record<string, Usage>
  perModel: Record<string, Usage>
}

export function validDay(day: string) {
  if (!/^\d{4}-\d\d-\d\d$/.test(day)) return false
  const instant = Date.parse(day)
  return Number.isFinite(instant) && new Date(instant).toISOString().startsWith(day)
}

function amount(n: number) {
  return Number.isFinite(n) ? n : 0
}
const count = (n: number) => Math.max(0, Math.round(n))
const cost = (n: number) => Number(n.toFixed(6))

// 只对实际有记录的日表做加总。缺价数量逐日限定，费用等整个时段累加完才取六位。
function add(total: Usage, item: Usage) {
  const n = amount(item.tokens)
  total.tokens += n
  total.cost += amount(item.cost)
  total.cacheReadTokens += amount(item.cacheReadTokens)
  total.cacheWriteTokens += amount(item.cacheWriteTokens)
  total.outputTokens += amount(item.outputTokens)
  total.unclassifiedTokens += Math.max(0, amount(item.unclassifiedTokens))
  total.unpricedTokens += Math.min(Math.max(0, n), count(amount(item.unpricedTokens)))
}

function breakdown(totals: Map<string, Usage>) {
  const result = {
    tokens: Object.create(null) as Counts,
    costs: Object.create(null) as Counts,
    reads: Object.create(null) as Counts,
    writes: Object.create(null) as Counts,
    output: Object.create(null) as Counts,
    other: Object.create(null) as Counts,
    missing: undefined as Counts | undefined,
  }
  for (const [key, v] of totals) {
    result.tokens[key] = count(v.tokens)
    result.costs[key] = cost(v.cost)
    result.reads[key] = count(v.cacheReadTokens)
    result.writes[key] = count(v.cacheWriteTokens)
    result.output[key] = count(v.outputTokens)
    result.other[key] = count(v.unclassifiedTokens)
    if (v.unpricedTokens) (result.missing ??= Object.create(null))[key] = v.unpricedTokens
  }
  return result
}

export function amounts() {
  return { tokens: 0, cost: 0, unpricedTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0,
    unclassifiedTokens: 0 }
}

// 旧设备使用 CLI 名。只合并工具标识，不能改写同名的模型。
export const clientId = (name: string) => name === 'antigravity-cli' ? 'antigravity' : name

function addRows(target: Map<string, Usage>, values: Record<string, Usage>, client: boolean) {
  for (const [name, value] of Object.entries(values)) {
    if (!name) continue
    const key = client ? clientId(name) : name
    let total = target.get(key)
    if (!total) {
      total = amounts()
      target.set(key, total)
    }
    add(total, value)
  }
}

export function periodTotals(days: Day[], range: { start: string; end: string }) {
  const totals = amounts()
  const tools = new Map<string, Usage>()
  const models = new Map<string, Usage>()
  let tokenComponents = true
  for (const day of days) {
    if (day.date < range.start || day.date > range.end) continue
    tokenComponents &&= day.tokenComponentsAvailable === true
    add(totals, day)
    addRows(tools, day.perClient, true)
    addRows(models, day.perModel, false)
  }
  const c = breakdown(tools)
  const m = breakdown(models)
  return {
    totalTokens: count(totals.tokens), costUsd: cost(totals.cost),
    clients: c.tokens, clientCosts: c.costs, clientCacheReads: c.reads, clientCacheWrites: c.writes,
    clientOutputs: c.output, clientUnclassifiedTokens: c.other,
    models: m.tokens, modelCosts: m.costs, modelCacheReads: m.reads, modelCacheWrites: m.writes,
    modelOutputs: m.output, modelUnclassifiedTokens: m.other,
    cacheReadTokens: count(totals.cacheReadTokens), cacheWriteTokens: count(totals.cacheWriteTokens),
    outputTokens: count(totals.outputTokens), unclassifiedTokens: count(totals.unclassifiedTokens),
    capabilities: { tokenComponents, attribution: true, clientModels: false }, derivedFixedRange: true,
    ...(totals.unpricedTokens ? { unpricedTokens: totals.unpricedTokens } : {}),
    ...(c.missing ? { clientUnpricedTokens: c.missing } : {}),
    ...(m.missing ? { modelUnpricedTokens: m.missing } : {}),
  }
}

// 调用方已按本地日历合并、去重、排序。用日期键算相邻日，跨夏令时也不能少一天。
export function dailyHistory(days: Day[], today: string) {
  const summary = {
    totalTokens: 0, totalCost: 0, unpricedTokens: 0, activeDays: 0, activeDaysComplete: true, currentStreak: 0,
    activeTimeMs: null as number | null, peakDayTokens: 0, favoriteModel: '', messages: null as number | null,
  }
  let maxCost = 0
  let previous = 0
  const models = new Map<string, number>()
  for (const row of days) {
    const tokens = Math.max(0, amount(row.tokens))
    const usd = Math.max(0, amount(row.cost))
    maxCost = Math.max(maxCost, usd)
    summary.peakDayTokens = Math.max(summary.peakDayTokens, tokens)
    summary.totalCost += usd
    summary.totalTokens += tokens
    summary.unpricedTokens += Math.max(0, amount(row.unpricedTokens))
    if (row.messages != null) summary.messages = (summary.messages ?? 0) + Math.max(0, amount(row.messages))
    if (row.activeTimeMs != null) summary.activeTimeMs = (summary.activeTimeMs ?? 0) + Math.max(0, amount(row.activeTimeMs))
    if (tokens) summary.activeDays++
    const date = Date.parse(row.date)
    if (date - previous !== 86400000 || !tokens) summary.currentStreak = 0
    if (tokens) summary.currentStreak++
    previous = date
    for (const [model, usage] of Object.entries(row.perModel)) {
      if (model && usage.tokens > 0) models.set(model, (models.get(model) ?? 0) + usage.tokens)
    }
  }
  if (days.at(-1)?.date !== today) summary.currentStreak = 0
  let highest = 0
  for (const [model, total] of models) {
    if (total > highest || total === highest && model.localeCompare(summary.favoriteModel) < 0) {
      summary.favoriteModel = model
      highest = total
    }
  }
  const daily = days.map(day => {
    const costIntensity = heatmapIntensity(day.cost, maxCost)
    return { ...day, intensity: costIntensity, costIntensity, tokenIntensity: heatmapIntensity(day.tokens, summary.peakDayTokens) }
  })
  return { daily, summary }
}
