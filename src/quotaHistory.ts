import { offsetDay } from './overview'

// Token Monitor v0.111.0 historyModel.js 的 sameCycle、trendBounds 和 segments。
// 时间单位沿用 TokenMeter 的 Unix 秒。剩余量已经是 0～100，无需再反转一次。
export interface QuotaRun {
  first: number
  last: number
  day: string
  remaining: number
  reset: number | null
  minutes: number
  unit: string
  cadence: number
  interrupted: boolean
}

function sameDeadline(a: number | null, b: number | null) {
  return a === b || (a != null && b != null && Math.abs(a - b) <= 1)
}

export function boundary(a: QuotaRun, b: QuotaRun) {
  if (a.unit !== b.unit) return 'unit'
  if (!sameDeadline(a.reset, b.reset) || a.minutes !== b.minutes ||
    (a.reset != null && b.first >= a.reset) || (b.reset != null && b.first >= b.reset)) return 'reset'
  // 参考方允许跨一部分断档计算净差。这里按主线约束，曲线与日变化都跳过断档。
  if (a.interrupted || b.first <= a.last || b.first - a.last > Math.max(a.cadence, b.cadence) * 2.5) return 'gap'
  if (b.remaining > a.remaining) return a.unit === '%' ? 'release' : 'refill'
  return null
}

export function quotaCurve(runs: QuotaRun[], window: { title: string; reset?: number; minutes: number; unit?: string }, now: number) {
  const mins = window.minutes || (window.title === '5h' ? 300 : window.title === '7d' ? 10080 : 0)
  const cycle = !!window.reset && mins > 0
  const end = cycle ? window.reset! : now
  const start = end - (cycle ? mins * 60 : 14 * 86400)
  const segments: { at: number; remaining: number }[][] = []
  let previous: QuotaRun | undefined
  for (const r of runs) {
    if (r.first < start || r.last > Math.min(now, end) || r.unit !== (window.unit ?? '%') ||
      (cycle && !sameDeadline(r.reset, end))) {
      // 单位或重置周期切回原值时，中间被排除的读数仍然是一次中断。
      previous = undefined
      continue
    }
    if (!previous || boundary(previous, r)) segments.push([])
    const line = segments[segments.length - 1]
    line.push({ at: r.first, remaining: r.remaining })
    if (r.last > r.first) line.push({ at: r.last, remaining: r.remaining })
    previous = r
  }
  return { start, end, cycle, segments }
}

type Reason = NonNullable<ReturnType<typeof boundary>> | 'midnight'

// 移植 distribution：日期固定为采样时的本机日期，跨日的差值不能分配给任一天。
export function dailyChanges(runs: QuotaRun[], today: string, unit: string) {
  const days = Array.from({ length: 14 }, (_, i) => ({
    date: offsetDay(today, i - 13), value: null as number | null, reasons: new Set<Reason>(),
  }))
  const lookup = new Map(days.map(d => [d.date, d]))
  for (const [i, r] of runs.entries()) {
    const day = lookup.get(r.day)
    if (!day) continue
    if (r.interrupted) day.reasons.add('gap')
    if (r.unit !== unit) {
      day.reasons.add('unit')
      continue
    }
    // 同一段内有至少两次真实观测，即使数值相同也要与未知区分。
    if (r.last > r.first) day.value ??= 0
    const previous = runs[i - 1]
    if (!previous) continue
    const reason = boundary(previous, r)
    if (reason) {
      day.reasons.add(reason)
    } else if (previous.day !== r.day) {
      if (previous.remaining !== r.remaining) day.reasons.add('midnight')
    } else {
      day.value = (day.value ?? 0) + (previous.remaining - r.remaining)
    }
  }
  return days
}
