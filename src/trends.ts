import { offsetDay } from './overview'
import type { Report } from './types'

export type TrendAxis = 'tool' | 'model'
export interface ModelRate {
  alias: string
  input: number | null
  read: number | null
  write: number | null
  output: number | null
}

export function modelLabel(id: string, prices?: Record<string, ModelRate>) {
  const alias = prices?.[id]?.alias
  return alias && alias !== id ? alias + ' · ' + id : id
}
type Groups = Record<string, Record<string, { total: number }>>
export interface Trend {
  grouped: Groups
  sources: Record<string, Record<string, number>>
  records: (NonNullable<Report['records']>[number] & {
    priced_usd?: number; unpriced_tokens?: number; free_tokens?: number
    rate?: ModelRate; uncached: number; read: number; write: number
  })[]
  detail_calls: number
  partial: boolean
}

export interface Cost {
  day: string
  provider: string
  model: string
  unit: string
  origin: 'standard' | 'custom' | 'missing' | 'bill'
  amount: number | null
  tokens: number
  missing: number
  free: number
  incomplete: boolean
}

// 费用与 Token 共用柱图和日期对比。缺价不变成零元，日账单缺口不参与涨跌计算。
export function costTrend(rows: Cost[]): Trend {
  const grouped: Groups = Object.create(null)
  const sources: Trend['sources'] = Object.create(null)
  for (const row of rows) {
    if (row.amount == null) continue
    const tools = sources[row.day] ??= Object.create(null)
    const models = grouped[row.day] ??= Object.create(null)
    tools[row.provider] = (tools[row.provider] ?? 0) + row.amount
    const cell = models[row.model] ??= { total: 0 }
    cell.total += row.amount
  }
  return { grouped, sources, records: [], detail_calls: 0, partial: false }
}

export function costText(n: number, locale: string) {
  return n > 0 && n < 1e-12 ? n.toExponential(3)
    : n.toLocaleString(locale, { minimumFractionDigits: 2, maximumFractionDigits: 12 })
}

// 小面板用同一组每日模型绘制并排柱，仪表盘按日堆叠。
export function dailyModels(grouped: Groups) {
  return Object.entries(grouped).sort(([a], [b]) => a.localeCompare(b)).map(([label, models]) => {
    const values = Object.entries(models).map(([key, v]) => [key, v.total] as const)
    return { label, values: Object.fromEntries(values), value: values.reduce((max, [, n]) => Math.max(max, n), 0) }
  })
}

export function periodDates(days: number, end: string) {
  return Array.from({ length: days }, (_, i) => offsetDay(end, i - days + 1))
}

export function requestSpeed(record: Pick<Trend['records'][number], 'output' | 'duration'>) {
  return record.duration ? ((1000 * record.output) / record.duration).toFixed(1) : '—'
}

// 移植 Token Monitor v0.111.0 dashboardModel.js 的 filterTrendDaily / buildDailyLedger。
// 后端先按来源、项目和模型精筛。原快照有记录但未命中筛选为 0，补齐的空日仍未知。
export function trendLedger(trend: Trend, axis: TrendAxis, dates: string[], observed: Record<string, unknown>) {
  const series = axis === 'model' ? trend.grouped : trend.sources
  let previous = 0
  return dates.map((date, i) => {
    const parts = axis === 'model'
      ? Object.entries(trend.grouped[date] ?? {}).map(([name, row]): [string, number] => [name, row.total])
      : Object.entries(trend.sources[date] ?? {})
    const positive = parts.filter(([, n]) => n > 0).sort(([a, n], [b, m]) => m - n || a.localeCompare(b))
    const total = positive.reduce((n, [, value]) => n + value, 0)
    const known = Object.hasOwn(observed, date) || Object.hasOwn(series, date)
    const delta = known && previous > 0 && dates[i - 1] === offsetDay(date, -1)
      ? (total - previous) * 100 / previous : null
    previous = total
    return { date, total, known, delta, parts: positive }
  })
}
