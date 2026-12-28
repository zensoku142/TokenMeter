// 移植 Token Monitor v0.111.0 tokenRatePresentation.js，MIT 许可见 third_party/token-monitor。
// Rust 已按会话和模型完成计时差分。这里只合并同一有效期内各模型的最新样本。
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

function latestPoints(points: RatePoint[], now: number) {
  const models = new Map<string, RatePoint>()
  for (const p of points) {
    if (![p.at, p.timedDurationMs, p.timedTokens, p.timedOutputTokens].every(Number.isFinite) ||
      p.at > now || p.at + clearMs <= now || p.timedDurationMs <= 0 ||
      p.timedOutputTokens <= 0 || p.timedTokens < p.timedOutputTokens) continue
    const key = p.provider + ':' + p.model
    if ((models.get(key)?.at ?? -Infinity) < p.at) models.set(key, p)
  }
  return [...models.values()].sort((a, b) => b.at - a.at)
}

export function rateSample(points: RatePoint[], now: number) {
  return reading(latestPoints(points, now), now)
}

function reading(valid: RatePoint[], now: number) {
  if (!valid.length) return null
  const live = valid.filter(p => p.recent && now < p.at + activeMs)
  const idle = live.length === 0
  const parts = idle ? [valid[0]] : live
  const delta = { timedTokens: 0, timedOutputTokens: 0, timedDurationMs: 0 }
  for (const part of parts) {
    delta.timedTokens += part.timedTokens
    delta.timedOutputTokens += part.timedOutputTokens
    delta.timedDurationMs += part.timedDurationMs
  }
  return {
    speed: delta.timedOutputTokens * 1000 / delta.timedDurationMs,
    burn: delta.timedTokens * 60000 / delta.timedDurationMs,
    sampledAt: parts[0].at,
    expiresAt: idle ? parts[0].at + clearMs : parts[parts.length - 1].at + activeMs,
    idle,
    parts,
  }
}

// 每个点都对应一次真实增量。没有第二个读数时不补一条虚构的起始线。
export function liveTokenRateChart(samples: { at: number; speed: number }[], now: number) {
  const visible = samples.filter(s => s.at >= now - 300000 && s.at <= now).slice(-60)
  const peak = Math.max(1, ...visible.map(s => s.speed))
  return visible.map((sample, index) => ({
    x: visible.length > 1 ? index / (visible.length - 1) * 144 : 144,
    y: 58 - sample.speed / peak * 48,
  }))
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
