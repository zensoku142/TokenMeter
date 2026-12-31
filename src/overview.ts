export interface Overview {
  collectors?: Record<string, string>
  codex_billing?: boolean
  days: Record<string, Record<string, number>>
  issues: number
  at: number
}

export function collectorNote(
  collectors: Overview['collectors'],
  names: Record<string, string>,
  translate: (s: string) => string,
) {
  return Object.entries(collectors ?? {})
    .map(([id, status]) => {
      if (id === 'detail') return translate(status)
      const label = names[id] || id
      const source = status === 'tokscale' ? status : translate('原读取器') + ' (' + translate(status) + ')'
      return label + ' · ' + source
    })
    .join(' / ')
}

export const periods = [1, 7, 30, 365] as const
export const activityModes = { day: '按日', week: '按周', total: '累计' }
export type ActivityMode = keyof typeof activityModes

export function overviewDay(date: Date) {
  return [
    date.getFullYear(),
    String(date.getMonth() + 1).padStart(2, '0'),
    String(date.getDate()).padStart(2, '0'),
  ].join('-')
}

export function offsetDay(base: string, offset: number) {
  if (!offset) return base
  const date = new Date(base + 'T12:00:00')
  date.setDate(date.getDate() + offset)
  return overviewDay(date)
}

export const dashboardPeriods = {
  today: '今日',
  yesterday: '昨日',
  week: '本周',
  last7: '近 7 天',
  last30: '近 30 天',
  month: '本月',
  all: '全部',
  year: '近一年',
}
export type DashboardPeriod = keyof typeof dashboardPeriods
// 主面板第四项是滚动一年，跟随时不能用「全部」代替。
export const overviewPeriodKeys: DashboardPeriod[] = ['today', 'last7', 'last30', 'year']
export const dashboardChoices = (Object.keys(dashboardPeriods) as DashboardPeriod[]).filter(key => key !== 'year')
export const sourceColors = ['var(--chart-color, var(--accent))', '#1eb482', '#e6a345', '#9570d6', '#d57294', '#3695a5']

const rollingDays = { last7: 7, last30: 30, year: 365 }

// 快照和本机明细使用相同的闭区间。空起点表示全部，滚动一年固定取 365 个本地日。
export function dashboardRange(selection: DashboardPeriod, todayKey: string) {
  const end = selection === 'yesterday' ? offsetDay(todayKey, -1) : todayKey
  switch (selection) {
    case 'all': return { start: '', end }
    case 'month': return { start: end.slice(0, 8) + '01', end }
    case 'week': {
      // 只需要日期的星期序号。周日是本周的最后一天。
      const weekday = new Date(end).getUTCDay() || 7
      return { start: offsetDay(end, 1 - weekday), end }
    }
    case 'year':
    case 'last30':
    case 'last7':
      return { start: offsetDay(end, 1 - rollingDays[selection]), end }
    default:
      return { start: end, end }
  }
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

export function calendarMonths(days: { key: string; padding: boolean }[], locale: string) {
  const formatter = new Intl.DateTimeFormat(locale, { month: 'short' })
  return days.flatMap(({ key, padding }, index) =>
    !padding && key.endsWith('-01') && index < 357
      ? [{ col: Math.floor(index / 7) + 1, text: formatter.format(new Date(key + 'T12:00:00')) }]
      : [],
  )
}

export function scrollPlot(event: WheelEvent) {
  const el = event.currentTarget as HTMLElement
  const delta = event.deltaX || event.deltaY
  if (
    event.ctrlKey ||
    !delta ||
    (delta < 0 ? el.scrollLeft <= 0 : el.scrollLeft + el.clientWidth >= el.scrollWidth - 1)
  )
    return
  event.preventDefault()
  el.scrollLeft += event.deltaMode === 0 ? delta : delta * 16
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

export function overviewCells(days: ReturnType<typeof overviewCalendar>['days'], mode: ActivityMode, openingTotal = 0) {
  if (mode === 'day') {
    const max = Math.max(1, ...days.map((day) => day.value ?? 0))
    return days.map(({ key, value, padding }) => ({
      key,
      value,
      padding,
      intensity: value == null ? 0 : Math.sqrt(value / max),
    }))
  }
  let running = openingTotal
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

// 零值单独一档，正值在 1/4、1/2、3/4 处进入下一档。
export function heatmapIntensity(value: number, max: number) {
  const fraction = value / max
  return max > 0 && fraction > 0 ? Math.min(4, 1 + Math.floor(4 * fraction)) : 0
}

export function activitySummary(
  daily: Record<string, { total: number }>,
  models: Record<string, { total: number }>,
  end: string,
) {
  const dates = Object.keys(daily)
  const active = dates.filter(key => daily[key].total > 0)
  const peak = active.reduce((best, key) => Math.max(best, daily[key].total), 0)
  // 空日与零用量语义不同。全是零时，这些日期仍是可查看的并列峰值。
  const peakDates = dates.filter(key => daily[key].total === peak).sort()
  let streak = 0
  for (let key = end; daily[key]?.total > 0; key = offsetDay(key, -1)) streak++

  let favoriteModel: string | undefined
  let best = 0
  for (const [name, { total }] of Object.entries(models)) {
    if (!name.trim() || name.toLowerCase() === 'unknown' || !(total > 0)) continue
    if (total > best || (total === best && favoriteModel && name.localeCompare(favoriteModel) < 0)) {
      best = total
      favoriteModel = name
    }
  }
  return {
    activeDays: dates.length ? active.length : undefined,
    currentStreak: daily[end] ? streak : undefined,
    peakDayTokens: dates.length ? peak : undefined,
    peakDates,
    favoriteModel,
  }
}
