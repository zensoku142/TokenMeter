import { activitySeries } from '../activity'
import type { ActivityRow } from '../types'
import { clientId } from './periods'

export type ActivityDays = Record<string, Record<string, ActivityRow[]>>
type Series = ReturnType<typeof activitySeries>

// 筛选先于分组。每天复用旧版分时算法，保证 K 线的首尾和高低都能在当天找到。
export function projectActivity(data: ActivityDays, interval: number, axis: string, selection: Set<string>) {
  const days = new Map<string, Series>()
  const totals = new Map<string, { name: string; output: number; ms: number }>()
  for (const [day, providers] of Object.entries(data)) {
    const rows = Object.entries(providers).flatMap(([provider, items]) => {
      if (!selection.size) return items
      if (axis === 'model') return items.filter(row => selection.has(row.model))
      return selection.has(provider) || selection.has(clientId(provider)) ? items : []
    })
    const series = activitySeries(rows, interval)
    days.set(day, series)
    for (const { name, output, ms } of series.models) {
      const model = totals.get(name) ?? { name, output: 0, ms: 0 }
      model.output += output
      model.ms += ms
      totals.set(name, model)
    }
  }
  // 跨日比较固定同一个模型，默认按有效输出量排序，避免把每天不同的模型拼成一条趋势。
  const models = [...totals.values()].sort((a, b) => b.output - a.output || a.name.localeCompare(b.name))
  return { days, models }
}
