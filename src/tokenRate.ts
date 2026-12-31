export interface RatePoint {
  provider: string
  model: string
  at: number
  timedTokens: number
  timedOutputTokens: number
  timedDurationMs: number
  recent: boolean
}

export const activeMs = 8000
const clearMs = 180000

// 每个工具与模型只贡献最后一次有效采样。相同时间重发时，以第一次收到的读数为准。
function latestPoints(points: RatePoint[], now: number) {
  const newest = new Map<string, RatePoint>()
  for (const point of points) {
    const { at, timedDurationMs: ms, timedOutputTokens: output, timedTokens: total } = point
    if (!Number.isFinite(at) || at > now || at + clearMs <= now) continue
    if (!Number.isFinite(ms) || !Number.isFinite(output) || !Number.isFinite(total)) continue
    if (ms <= 0 || output <= 0 || output > total) continue
    const id = point.provider + ':' + point.model
    const saved = newest.get(id)
    if (!saved || saved.at < at) newest.set(id, point)
  }
  return Array.from(newest.values()).sort((a, b) => b.at - a.at)
}

export function rateSample(points: RatePoint[], now: number) {
  return reading(latestPoints(points, now), now)
}

function reading(valid: RatePoint[], now: number) {
  if (!valid.length) return null
  // 同一时间段内按实际计时加权。全部空闲时只展示最近的单笔，沿用它的过期时间。
  const parts: RatePoint[] = []
  for (const entry of valid) {
    if (now >= entry.at + activeMs) break
    if (entry.recent) parts.push(entry)
  }
  const idle = parts.length === 0
  if (idle) parts.push(valid[0])

  let milliseconds = 0
  let tokens = 0
  let generated = 0
  for (const { timedDurationMs, timedTokens, timedOutputTokens } of parts) {
    milliseconds += timedDurationMs
    tokens += timedTokens
    generated += timedOutputTokens
  }
  return {
    speed: generated * 1000 / milliseconds,
    burn: tokens * 60000 / milliseconds,
    sampledAt: parts[0].at,
    expiresAt: parts.at(-1)!.at + (idle ? clearMs : activeMs),
    idle,
    parts,
  }
}

// 取最近五分钟里最后 60 次有效采样，按原始上报顺序绘图。
// 从尾部向前收集，历史再长也无需为已淘汰的点分配数组。
export function liveTokenRateChart(samples: { at: number; speed: number }[], now: number) {
  const speeds: number[] = []
  const since = now - 5 * 60_000
  let peak = 1
  for (let i = samples.length - 1; i >= 0 && speeds.length < 60; i--) {
    const { at, speed } = samples[i]
    if (at >= since && at <= now) {
      speeds.push(speed)
      peak = Math.max(peak, speed)
    }
  }
  const last = speeds.length - 1
  return Array.from({ length: speeds.length }, (_, i) => {
    // 只有一个点时锚定右端，不能在左端补零。
    const position = last ? i / last : 1
    const level = speeds[last - i] / peak
    return { x: position * 144, y: 58 - level * 48 }
  })
}

type RateValue = { at: number; speed: number; burn: number }
export interface LiveRate {
  sample: RateValue & {
    idle: boolean
    revision: number
    deviceCount: number
    devices: { id: string; speed: number; burn: number; models: { model: string; speed: number; burn: number }[] }[]
  } | null
  history: RateValue[]
}

// 两窗共用原生采样，各自维护可见期间的曲线。只在样本转为空闲或过期时唤醒。
export function rates() {
  let points: RatePoint[] = []
  let history: RateValue[] = []
  let timer: number | undefined
  let publish: (data: LiveRate) => void = () => {}
  function update(batch?: RatePoint[]) {
    clearTimeout(timer)
    const now = Date.now()
    // 同模型更早的样本一定先过期。只保留最新有效值，原生空批次重置基线。
    if (batch) points = batch.length ? [...points, ...batch] : []
    points = latestPoints(points, now)
    const sample = reading(points, now)
    if (!sample) {
      history = []
      return publish({ sample: null, history })
    }
    const { speed, burn, sampledAt: at, idle, parts } = sample
    const device = {
      id: 'local', speed, burn, models: parts.map(p => ({
        model: p.model, speed: p.timedOutputTokens * 1000 / p.timedDurationMs,
        burn: p.timedTokens * 60000 / p.timedDurationMs,
      })),
    }
    if (history.at(-1)?.at !== at) history = [...history, { at, speed, burn }].slice(-60)
    timer = window.setTimeout(() => update(), Math.max(1, sample.expiresAt - now))
    publish({ sample: { at, speed, burn, idle, revision: at, deviceCount: 1, devices: [device] }, history })
  }
  return {
    subscribe(fn: typeof publish) {
      publish = fn
      if (points.length) update()
    },
    update,
    clear() { update([]) },
  }
}
