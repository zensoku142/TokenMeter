import { offsetDay } from './overview'

// 本机观测用 Unix 秒。first、last 是同一读数连续出现的起止时间。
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

function sameReset(left: number | null, right: number | null) {
  if (left === null || right === null) return left === right
  return left === right || Math.abs(left - right) <= 1
}

export function boundary(before: QuotaRun, after: QuotaRun) {
  if (before.unit !== after.unit) return 'unit'
  const rollover = Math.min(before.reset ?? Infinity, after.reset ?? Infinity)
  if (after.first >= rollover || before.minutes !== after.minutes || !sameReset(before.reset, after.reset)) {
    return 'reset'
  }
  // 较慢一侧的采样间隔决定容许的缺口。重叠时间也不能计作连续消耗。
  const elapsed = after.first - before.last
  if (before.interrupted || elapsed <= 0 || elapsed > 2.5 * Math.max(before.cadence, after.cadence)) return 'gap'
  if (after.remaining > before.remaining) return before.unit === '%' ? 'release' : 'refill'
  return null
}

export function quotaCurve(runs: QuotaRun[], window: { title: string; reset?: number; minutes: number; unit?: string }, now: number) {
  const duration = window.minutes || (window.title === '7d' ? 7 * 1440 : window.title === '5h' ? 300 : 0)
  const cycle = duration > 0 && Boolean(window.reset)
  const end = cycle ? window.reset! : now
  const start = end - (cycle ? duration * 60 : 14 * 86400)
  const until = Math.min(end, now)
  const unit = window.unit ?? '%'
  type Point = { at: number; remaining: number }
  const segments: Point[][] = []
  let line: Point[] | undefined

  for (const [i, sample] of runs.entries()) {
    const { first, last, remaining } = sample
    if (first < start || last > until || sample.unit !== unit || cycle && !sameReset(sample.reset, end)) {
      // 中途出现不属于本窗口的读数，恢复到原单位也不能跨过它连线。
      line = undefined
      continue
    }
    if (!line || boundary(runs[i - 1], sample)) {
      line = []
      segments.push(line)
    }
    line.push({ at: first, remaining })
    if (last > first) line.push({ at: last, remaining })
  }
  return { start, end, cycle, segments }
}

type Reason = NonNullable<ReturnType<typeof boundary>> | 'midnight'
type Day = { date: string; value: number | null; reasons: Set<Reason> }

export function dailyChanges(runs: QuotaRun[], today: string, unit: string) {
  const days: Day[] = Array.from({ length: 14 }, (_, index) => ({
    date: offsetDay(today, index - 13), value: null, reasons: new Set(),
  }))
  const calendar = new Map(days.map(day => [day.date, day]))
  // 必须在原始序列上检查相邻关系，再按采样时的本地日期入账。
  for (let i = 0; i < runs.length; i++) {
    const current = runs[i]
    const slot = calendar.get(current.day)
    if (!slot) continue
    const { reasons } = slot
    if (current.interrupted) reasons.add('gap')
    if (unit !== current.unit) {
      reasons.add('unit')
      continue
    }
    // 只有一次观测时保持未知，两个相同读数才能确认零消耗。
    if (current.first < current.last && slot.value === null) slot.value = 0
    if (!i) continue
    const prior = runs[i - 1]
    const cut = boundary(prior, current)
    if (cut) reasons.add(cut)
    else if (prior.day === slot.date) slot.value = (slot.value ?? 0) + (prior.remaining - current.remaining)
    else if (prior.remaining !== current.remaining) reasons.add('midnight')
  }
  return days
}
