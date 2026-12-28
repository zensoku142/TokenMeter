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

// 移植 Token Monitor v0.111.0 fixedPeriodRanges.js 的 rangeForSelection（MIT）。
// 与小面板年历统一从周一开始，今日、本月和全部直接传给本机报表。
export function dashboardRange(selection: DashboardPeriod, todayKey: string) {
  if (selection === 'yesterday') {
    const yesterday = offsetDay(todayKey, -1)
    return { start: yesterday, end: yesterday }
  }
  if (selection === 'week') {
    const weekday = new Date(todayKey + 'T00:00:00Z').getUTCDay()
    const offset = (weekday - 1 + 7) % 7
    return { start: offsetDay(todayKey, -offset), end: todayKey }
  }
  if (selection === 'last7') return { start: offsetDay(todayKey, -6), end: todayKey }
  if (selection === 'last30') return { start: offsetDay(todayKey, -29), end: todayKey }
  if (selection === 'year') return { start: offsetDay(todayKey, -364), end: todayKey }
  if (selection === 'month') return { start: todayKey.slice(0, 8) + '01', end: todayKey }
  return { start: selection === 'all' ? '' : todayKey, end: todayKey }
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

// Token Monitor v0.111.0 usageCharts.js 的 heatmapIntensity。缺失值由年历单独标记。
export function heatmapIntensity(value: number, max: number) {
  if (max <= 0) return 0
  const ratio = value / max
  return ratio >= 0.75 ? 4 : ratio >= 0.5 ? 3 : ratio >= 0.25 ? 2 : ratio > 0 ? 1 : 0
}

// 移植 Token Monitor v0.111.0 的 summarizeDaily 和 summaryForDaily。
// 以筛选结束日为连续日终点。缺失会中断连续，不能将两个相邻的记录当作相邻日期。
export function activitySummary(
  daily: Record<string, { total: number }>,
  models: Record<string, { total: number }>,
  end: string,
) {
  const dates = Object.keys(daily).sort()
  let activeDays = 0
  let peakDayTokens = 0
  const peakDates: string[] = []
  for (const date of dates) {
    const value = daily[date].total
    if (value > 0) activeDays++
    if (value > peakDayTokens) {
      peakDayTokens = value
      peakDates.length = 0
    }
    if (value === peakDayTokens) peakDates.push(date)
  }
  let currentStreak = 0
  for (let day = end; daily[day]?.total > 0; day = offsetDay(day, -1)) currentStreak++
  const favoriteModel = Object.entries(models)
    .filter(([model, item]) => model.trim() && model.toLowerCase() !== 'unknown' && item.total > 0)
    .sort(([a, x], [b, y]) => y.total - x.total || a.localeCompare(b))[0]?.[0]
  return {
    activeDays: dates.length ? activeDays : undefined,
    currentStreak: daily[end] ? currentStreak : undefined,
    peakDayTokens: dates.length ? peakDayTokens : undefined,
    peakDates,
    favoriteModel,
  }
}
