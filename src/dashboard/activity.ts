import { defineAsyncComponent, h, render } from 'vue'
import { activitySeries } from '../activity'
import type { ActivityRow } from '../types'

export type ActivityDays = Record<string, Record<string, ActivityRow[]>>
type Series = ReturnType<typeof activitySeries>
const ActivityChart = defineAsyncComponent(() => import('../components/ActivityChart.vue'))

// 筛选先于分组。每天复用旧版分时算法，保证 K 线的首尾和高低都能在当天找到。
export function projectActivity(data: ActivityDays, interval: number, axis: string, selection: Set<string>) {
  const days = new Map<string, Series>()
  const totals = new Map<string, { name: string; output: number; ms: number }>()
  for (const [day, providers] of Object.entries(data)) {
    const rows = Object.entries(providers).flatMap(([provider, items]) => {
      if (!selection.size) return items
      if (axis === 'model') return items.filter(row => selection.has(row.model))
      return selection.has(provider) ? items : []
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

export function showActivity(container: HTMLElement, view?: {
  day: string; prepared: Series; speed: boolean; intervalMinutes: number
  chartStyle: 'bar' | 'line'; modelName: string; onSelectModel: (name: string) => void
}) {
  render(view ? h(ActivityChart, {
    key: view.day, prepared: view.prepared, intervalMinutes: view.intervalMinutes,
    chartStyle: view.chartStyle, speed: view.speed, modelName: view.modelName, onSelectModel: view.onSelectModel,
    local: true, estimated: false, loading: false, failed: false, currency: 'USD',
  }) : null, container)
}
