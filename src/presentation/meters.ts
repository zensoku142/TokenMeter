import * as values from './numbers'

type Data = Record<string, unknown>
const clean = (value: unknown) => String(value || '').trim()
const lower = (value: unknown) => clean(value).toLowerCase()

// 仅用于 DOM 复用。保留已有 FNV-1a 标识，不把邮箱、目录或账户名写进 DOM。
function rowId(parts: string[]) {
  const key = parts.join('\0')
  let id = 0x811c9dc5
  for (let i = 0; i < key.length; i++) id = Math.imul(id ^ key.charCodeAt(i), 0x01000193)
  return (id >>> 0).toString(36)
}
export function providerKey(row: Data = {}) {
  const kind = lower(row?.provider)
  const id = [row?.accountKey, row?.webAccountKey, lower(row?.accountEmail), row?.accountName,
    row?.accountLabel, row?.profileId].map(clean).find(Boolean) || 'default'
  const parts = [kind, id]
  if (kind === 'alibaba') parts.push(clean(row.region) || 'cn')
  if (kind === 'muse') parts.push(lower(row.source))
  return rowId(parts)
}
export function windowKey(label: string, row: Data = {}) {
  const key = [row?.limitId, row?.id, row?.quotaId, row?.model, row?.group].map(clean).find(Boolean)
  return rowId([lower(row?.kind), key || '', lower(row?.label || label), row?.additional === true ? 'additional' : 'canonical'])
}
function numeric(input: unknown) {
  return input == null || input === '' || !Number.isFinite(Number(input)) ? null : Number(input)
}
export function displayPercent(input: unknown) {
  const n = numeric(input)
  return n === null ? null : Math.min(100, Math.max(0, n))
}
export function remainingPercent(row?: Data) {
  const remaining = displayPercent(row?.remainingPercent)
  if (remaining != null) return remaining
  const used = displayPercent(row?.usedPercent)
  return used == null ? null : 100 - used
}

type Level = { remaining?: string; reset?: string; fill: number | null }
type Motion = { from: number; to: number; at: number; duration: number; refill: boolean; ghost?: number }
type Reading = Level & {
  live: number | null
  lastGhost: number
  motion?: Motion
  label?: string
  percent: number | null
  digits: ReturnType<typeof values.capture>
}
type Preferences = {
  numberMode: () => string
  prefersReducedMotion: () => boolean
  formatPercent: (value: number) => string
}
export const EASING = 'cubic-bezier(0.333, 0.667, 0.667, 1)'
const ease = 'cubic-bezier(0.22, 0.9, 0.24, 1)'
const rows = (root: HTMLElement) => root.querySelectorAll<HTMLElement>('.home-limit-window[data-limit-motion-key]')
function parts(row: HTMLElement) {
  const track = row.querySelector<HTMLElement>('.home-limit-track')
  const value = row.querySelector<HTMLElement>('[data-limit-motion-value]')
  const level = { remaining: row.dataset.limitRemainingPercent, reset: row.dataset.limitResetAt,
    fill: numeric(track?.dataset.limitFill) }
  return { track, value, level }
}

// 重置按剩余额度判断，不随“显示已用量”开关反转。相同周期的纠正读数只做普通过渡。
function transition(old: Reading, level: Level, at: number): Motion | undefined {
  const from = old.live ?? old.fill
  const to = level.fill
  if (from == null || to == null) return
  const previous = displayPercent(old.remaining)
  const now = displayPercent(level.remaining)
  const start = Date.parse(old.reset || '')
  const end = Date.parse(level.reset || '')
  if (previous != null && previous < 99.5 && now != null && now >= 99.5 && !(end <= start)) {
    const duration = Math.round(900 + 7 * Math.abs(displayPercent(from)! - displayPercent(to)!))
    return { at, duration, from, to, refill: true }
  }
  if (old.fill === to || Math.abs(to - from) < .05) return
  return { at, duration: 500, from, to, refill: false, ghost: from > to ? Math.max(old.lastGhost, from) : undefined }
}
function play(track: HTMLElement, change: Motion) {
  const { from, to, ghost, at, duration, refill } = change
  function animate(node: Element | null, frames: Keyframe[], timing: KeyframeAnimationOptions) {
    if (node) node.animate(frames, { fill: 'backwards', ...timing }).startTime = at
  }
  animate(track, [from, to].map(n => ({ '--home-limit-fill': n + '%' })), { duration, easing: refill ? EASING : ease })
  if (refill) {
    animate(track.querySelector('.home-limit-fill'), [{ backgroundPosition: '-100% 0' }, { backgroundPosition: '200% 0' }],
      { duration, easing: 'ease-in-out', pseudoElement: '::before' })
    return
  }
  if (ghost != null) {
    animate(track.querySelector('.home-limit-ghost'), [{ width: ghost + '%', opacity: 1 }, { width: to + '%', opacity: 0 }],
      { delay: 350, duration: 700, easing: 'cubic-bezier(0.5, 0, 0.2, 1)' })
  }
  animate(track.querySelector('.home-limit-tip'), [{ opacity: 0 }, { offset: .3, opacity: 1 }, { opacity: 0 }],
    { duration: 900, easing: 'ease-out', pseudoElement: '::after' })
}

export function createHomeLimitMotion(prefs: Preferences) {
  const motion = new WeakMap<HTMLElement, Motion>()
  const running = new Set<() => void>()
  function capture(root: HTMLElement) {
    const snapshot = new Map<string, Reading | null>()
    for (const row of rows(root)) {
      const key = row.dataset.limitMotionKey!
      // 重复键无法判断归属，禁止把前一个账户的读数带到另一个账户。
      if (snapshot.has(key)) { snapshot.set(key, null); continue }
      const { track, value, level } = parts(row)
      const live = track?.isConnected ? parseFloat(getComputedStyle(track).getPropertyValue('--home-limit-fill')) : NaN
      const ghost = track?.querySelector('.home-limit-ghost')
      let lastGhost = 0
      if (track && ghost?.getAnimations().length) {
        const width = track.getBoundingClientRect().width
        if (width) lastGhost = ghost.getBoundingClientRect().width / width * 100
      }
      snapshot.set(key, {
        ...level, lastGhost, live: numeric(live), motion: track ? motion.get(track) : undefined,
        label: value?.dataset.limitMotionText,
        digits: value && values.capture(value),
        percent: value && (values.currentCountValue(value) ?? numeric(value.dataset.limitMotionValue)),
      })
    }
    return snapshot
  }

  function updateReading(el: HTMLElement, old: Reading) {
    const label = el.dataset.limitMotionText
    const n = numeric(el.dataset.limitMotionValue)
    if (!label || n == null || !old.label) return
    let finish: () => void
    if (prefs.numberMode() === 'count') {
      if (old.percent == null || Math.round(old.percent) === Math.round(n) && values.currentCountValue(el) == null) return
      finish = values.beginCount(el, old.percent, n, prefs.formatPercent, { toText: label })
    } else {
      if (old.label === label && !old.digits) return
      finish = values.beginRoll(el, old.label, label, n > (old.percent ?? n), null, old.digits)
    }
    running.add(finish)
    setTimeout(() => { if (running.delete(finish)) finish() }, values.duration)
  }

  function animate(root: HTMLElement, previous: ReturnType<typeof capture>, { entry = false } = {}) {
    if (prefs.prefersReducedMotion() || !entry && !previous?.size) return
    const at = Number(document.timeline.currentTime ?? performance.now())
    let order = 0
    for (const row of rows(root)) {
      const old = previous?.get(row.dataset.limitMotionKey!)
      if (!old && !entry) continue
      const { track, level, value } = parts(row)
      if (value && old) updateReading(value, old)
      if (!track) continue
      if (entry) {
        if (level.fill === null) continue
        track.getAnimations({ subtree: true }).forEach(a => a.cancel())
        motion.delete(track)
        track.animate([{ '--home-limit-fill': '0%' }, { '--home-limit-fill': level.fill + '%' }],
          { duration: 420, delay: order++ * 24, easing: ease, fill: 'backwards' })
      } else if (old) {
        const animations = track.getAnimations({ subtree: true })
        const last = old.motion
        const limit = last?.refill ? last.duration : last?.ghost == null ? 900 : 1050
        // 同一目标的节点重建时沿用开始时间，未重建的节点让原过渡自然完成。
        if (last && old.fill === level.fill && at - last.at < limit) {
          if (!animations.length) { motion.set(track, last); play(track, last) }
          continue
        }
        const next = transition(old, level, at)
        if (!next && level.fill === old.fill) continue
        animations.forEach(a => a.cancel())
        motion.delete(track)
        if (next) { motion.set(track, next); play(track, next) }
      }
    }
  }
  return { capture, animate, settle() { running.forEach(finish => finish()); running.clear() } }
}
