import type { ActivityRow } from './types'

export const series = ['read', 'miss', 'output'] as const

export function timeLabel(minute: number) {
  return String(Math.floor(minute / 60)).padStart(2, '0') + ':' + String(minute % 60).padStart(2, '0')
}
export function intervalLabel(minute: number, interval: number) {
  return timeLabel(minute) + (interval > 1 ? '–' + timeLabel(Math.min(1439, minute + interval - 1)) : '')
}
export function hitRate(hit: number, miss: number) {
  return hit + miss ? ((100 * hit) / (hit + miss)).toFixed(1) + '%' : '--'
}
function point(minute: number) {
  return {
    minute,
    read: 0,
    miss: 0,
    output: 0,
    total: 0,
    cost: null as number | null,
    models: new Set<string>(),
    at: -1,
    speed: 0,
    first: null as number | null,
  }
}
function bucket(points: Map<number, ReturnType<typeof point>>, minute: number) {
  let p = points.get(minute)
  if (!p) {
    p = point(minute)
    points.set(minute, p)
  }
  return p
}
function chronological(points: Map<number, ReturnType<typeof point>>) {
  return [...points.values()].sort((a, b) => a.minute - b.minute)
}

export function activitySeries(rows: ActivityRow[], interval: number) {
  const usage = new Map<number, ReturnType<typeof point>>()
  const speeds = new Map<string, { output: number; ms: number; peak: number; points: typeof usage }>()
  let read = 0,
    miss = 0,
    total = 0
  for (const r of rows) {
    if (!(r.minute >= 0 && r.minute < 1440)) continue
    const model = r.model || 'unknown'
    const sum = r.read + r.miss + r.output
    const minute = Math.floor(r.minute / interval) * interval
    const p = bucket(usage, minute)
    p.models.add(model)
    p.read += r.read
    p.miss += r.miss
    p.output += r.output
    p.total += sum
    if (r.cost != null) p.cost = (p.cost ?? 0) + r.cost
    total += sum
    read += r.read
    miss += r.miss
    // 与原版一致，未完成、计时缺失或过短的请求只统计用量。耗时含首字等待。
    if (r.output < 200 || r.duration == null || r.duration < 1000 || r.duration > 3600000) continue
    if (!speeds.has(model)) speeds.set(model, { output: 0, ms: 0, peak: 0, points: new Map() })
    const group = speeds.get(model)!
    const speed = (r.output * 1000) / r.duration
    group.output += r.output
    group.ms += r.duration
    group.peak = Math.max(group.peak, speed)
    const sample = bucket(group.points, minute)
    // 有效速度一定为正。时间戳可以为负，首个样本不能和初始时间 -1 比较。
    if (!sample.speed || r.at >= sample.at) {
      sample.at = r.at
      sample.speed = speed
      sample.first = r.first != null && r.first >= 0 && r.first <= r.duration ? r.first : null
    }
  }
  const models = [...speeds]
    .sort(([a, one], [b, two]) => two.output - one.output || a.localeCompare(b))
    .map(([name, g]) => ({
      name,
      output: g.output,
      ms: g.ms,
      avg: (g.output * 1000) / g.ms,
      peak: g.peak,
      points: chronological(g.points),
    }))
  // 横轴只占用有数据的时段，实际时间留在刻度和悬停详情中。
  return {
    points: chronological(usage).filter((p) => p.total > 0),
    models,
    total,
    rate: hitRate(read, miss),
  }
}
