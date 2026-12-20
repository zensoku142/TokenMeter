export interface Overview {
  codex_billing?: boolean
  days: Record<string, Record<string, number>>
  issues: number
  at: number
}

export const periods = [1, 7, 30, 365] as const
export type ActivityMode = 'day' | 'week' | 'total'

export function overviewDay(date: Date) {
  return [
    date.getFullYear(),
    String(date.getMonth() + 1).padStart(2, '0'),
    String(date.getDate()).padStart(2, '0'),
  ].join('-')
}

export function overviewSources(days: Overview['days']) {
  if (!days.dsh) return days
  // 同一账户只有一份余额。先用 Harness 补缺，再用同日账单覆盖，所有视图共用这份数据。
  const { dsh, ...platforms } = days
  platforms.deepseek = { ...dsh, ...platforms.deepseek }
  return platforms
}

// 两个年历都从周一开始排，首尾补位不参与统计或跳转。
export function yearDays(today: string) {
  const date = new Date(today + 'T12:00:00')
  const last = 364 + ((date.getDay() + 6) % 7)
  date.setDate(date.getDate() - last)
  return Array.from({ length: 53 * 7 }, (_, i) => {
    const key = overviewDay(date)
    date.setDate(date.getDate() + 1)
    const offset = last - i
    return { key, offset, padding: offset < 0 || offset >= 365 }
  })
}

export function overviewCalendar(today: string, sources: Overview['days'], selected = '') {
  // 已选来源可能没有任何记录。只有明确切到总览时才能合计全部来源。
  const entries = Object.entries(sources).filter(([id]) => !selected || selected === id)
  const totals = periods.map(() => new Map<string, number>())
  const days = yearDays(today).map(({ key, offset, padding }) => {
    let value: number | undefined
    if (!padding) {
      for (const [provider, counts] of entries) {
        const count = counts[key]
        if (!Number.isFinite(count) || count < 0) continue
        value = (value ?? 0) + count
        periods.forEach((span, index) => {
          if (offset < span) {
            const sums = totals[index]
            sums.set(provider, (sums.get(provider) ?? 0) + count)
          }
        })
      }
    }
    return { key, value, padding }
  })
  return {
    days,
    totals: totals.map((sources, index) => ({
      span: periods[index],
      sources,
      total: sources.size ? [...sources.values()].reduce((sum, count) => sum + count, 0) : undefined,
    })),
  }
}

export function overviewCells(days: ReturnType<typeof overviewCalendar>['days'], mode: ActivityMode) {
  if (mode === 'day') {
    const max = Math.max(1, ...days.map((day) => day.value ?? 0))
    return days.map(({ key, value, padding }) => ({
      key,
      value,
      padding,
      intensity: value == null ? 0 : Math.sqrt(value / max),
    }))
  }
  let running = 0
  const weeks = Array.from({ length: 53 }, (_, i) => {
    const group = days.slice(i * 7, i * 7 + 7).filter((day) => !day.padding)
    const total = group.reduce((sum, day) => sum + (day.value ?? 0), 0)
    running += total
    return {
      key: group[0].key + ' – ' + group[group.length - 1].key,
      value: group.some((day) => day.value != null) ? (mode === 'week' ? total : running) : undefined,
    }
  })
  const max = Math.max(1, ...weeks.map((week) => week.value ?? 0))
  // 有消耗的周至少点亮一格，避免峰值过大时其余周全部消失。
  return weeks.flatMap(({ key, value }) =>
    Array.from({ length: 7 }, (_, row) => ({
      key,
      value,
      padding: false,
      intensity: value && row >= 7 - Math.ceil((value / max) * 7) ? 1 : 0,
    })),
  )
}
