// 让主窗、大窗和额度卡共用一套可中断的数字过渡。调用方仍控制何时结算或隐藏。
const flight = 650
export const duration = flight + 250
export const normalize = (mode: unknown) => mode === 'count' ? 'count' : 'roll'
const running = new WeakMap<HTMLElement, { finish: () => void; value?: number; letters?: Letter[] }>()
export const currentCountValue = (node: HTMLElement) => running.get(node)?.value

export function beginCount(node: HTMLElement, from: number, to: number, format: (n: number) => string,
  { toText = format(to), milliseconds = duration } = {}) {
  running.get(node)?.finish()
  const start = performance.now()
  let frame = 0
  const record = { value: from, finish() {
    if (running.get(node) !== record) return
    running.delete(node)
    cancelAnimationFrame(frame)
    node.textContent = toText
  } }
  const tick = (now: number) => {
    const t = Math.max(0, (now - start) / milliseconds)
    if (t >= 1) return record.finish()
    record.value = to - (to - from) * (1 - t) ** 4
    node.textContent = format(record.value)
    frame = requestAnimationFrame(tick)
  }
  running.set(node, record)
  node.textContent = format(from)
  frame = requestAnimationFrame(tick)
  return record.finish
}

type Letter = { node: HTMLElement; char: string; slot: number; digit: boolean; gone?: number; way?: number }
type Sample = Letter & { rect: DOMRect; alpha: number; blur: string; size: number }

export function capture(node: HTMLElement): Sample[] | null {
  const current = running.get(node)?.letters
  if (!current) return null
  const visible: Sample[] = []
  for (const part of current) {
    const style = getComputedStyle(part.node)
    const alpha = Number(style.opacity)
    if (alpha <= 0.001) continue
    const rect = part.node.getBoundingClientRect()
    const line = parseFloat(style.lineHeight) || part.node.offsetHeight || rect.height
    visible.push({ ...part, rect, alpha, blur: style.filter, size: parseFloat(style.fontSize) * rect.height / line })
  }
  return visible
}

function measureInk(el: HTMLElement) {
  const ctx = document.createElement('canvas').getContext('2d')
  if (!ctx) return 0.72
  const font = getComputedStyle(el)
  ctx.font = `${font.fontWeight} 100px ${font.fontFamily}`
  const zero = ctx.measureText('0')
  return (zero.actualBoundingBoxAscent + zero.actualBoundingBoxDescent) / 100 || 0.72
}

// 二阶系统的阶跃响应。位移允许回弹，透明度单调增加，模糊独立收敛。
function spring(s: number, ratio: number, period: number) {
  const x = s * (2 * Math.PI / period)
  if (ratio === 1) return 1 - (1 + x) * Math.exp(-x)
  const k = Math.sqrt(1 - ratio * ratio)
  return 1 - (Math.cos(k * x) + ratio / k * Math.sin(k * x)) * Math.exp(-ratio * x)
}
function curve(ms: number) {
  const t = ms / 1000
  return [spring(t, .55, .353), spring(t, 1, .278), Math.min(1, spring(t, .91, .398)), spring(t, 1, .22)]
}
const samples = Array.from({ length: 49 }, (_, i) => i / 48)
function trajectory(elapsed: number) {
  const [origin, solid, , fade] = curve(elapsed)
  const points = samples.map(fraction => {
    const [y, alpha, clear, blur] = fraction === 1 ? [1, 1, 1, 1] : curve(elapsed + fraction * (flight - elapsed))
    return [y, (alpha - solid) / (1 - solid), clear, fraction === 0 ? 0 : (blur - fade) / (1 - fade)]
  })
  // 保留足以表现回弹拐点的关键帧，其余由浏览器插值，避免每帧读取布局。
  const indices = [0]
  function refine(lo: number, hi: number) {
    let max = 0.002
    let middle = -1
    for (let i = lo + 1; i < hi; i++) {
      const f = (i - lo) / (hi - lo)
      points[i].forEach((v, j) => {
        const diff = Math.abs(v - (points[lo][j] + (points[hi][j] - points[lo][j]) * f))
        if (diff > max) { middle = i; max = diff }
      })
    }
    if (middle >= 0) { refine(lo, middle); refine(middle, hi) }
    else indices.push(hi)
  }
  refine(0, samples.length - 1)
  return indices.map(i => {
    const [y, f, clear, smear] = points[i]
    return { offset: samples[i], y, exit: origin - y, opacity: f, clear, smear, alpha: solid + f * (1 - solid), solid }
  })
}
const initial = trajectory(0)
function frames(ink: number, sign: number, digit: boolean, prior?: Sample, elapsed = 0, kept = false) {
  const distance = kept ? 0 : sign * ink * 0.59375
  const blur = ink * .16
  const previous = prior?.blur || 'blur(0px)'
  const radius = Math.hypot(...Array.from(previous.matchAll(/blur\(([\d.]+)px\)/g), m => Number(m[1])))
  const leaving = prior && !kept
  const shrink = digit && !kept ? 0.6015625 : 0
  return (elapsed ? trajectory(elapsed) : initial).map(({ offset, y, exit, opacity, clear, smear, alpha, solid }) => {
    const scale = leaving ? (1 - shrink * alpha) / (1 - shrink * solid) : 1 - shrink * (1 - alpha)
    const position = distance * (leaving ? exit : 1 - y)
    const filter = leaving ? (offset ? `blur(${radius * (1 - smear)}px) blur(${blur * smear}em)` : previous)
      : kept ? `blur(${radius * (1 - clear)}px)` : `blur(${blur * (1 - clear)}em)`
    return { offset, transform: `translate(0px, 0px) translateY(${position}em) scale(${scale})`, filter,
      opacity: leaving ? prior.alpha * (1 - opacity) : alpha + (kept ? (prior?.alpha ?? 0) * (1 - alpha) : 0) }
  })
}

function span(name: string, content = '') {
  const el = document.createElement('span')
  if (name) el.className = 'token-number-' + name
  el.textContent = content
  return el
}

function letters(text: string, whole = false) {
  const chars = whole ? [text] : Array.from(text)
  let last = chars.length - 1
  while (last >= 0 && !/\d/.test(chars[last])) last--
  // 数字按左侧位置匹配，单位从末尾对齐，跨位数变化也能保留单位。
  return chars.map((char, i) => ({
    char, digit: !whole && /\d/.test(char), slot: whole || last < 0 || i <= last ? i : i - chars.length,
  }))
}

function startingPositions(node: HTMLElement, text: string, size: number, whole: boolean) {
  const row = span('glyphs')
  const parts = letters(text, whole).map(item => ({ ...item, node: span('', item.char) }))
  row.append(...parts.map(item => item.node))
  node.replaceChildren(row)
  return parts.map((item): Sample => ({ ...item, alpha: 1, blur: 'blur(0px)', size, rect: item.node.getBoundingClientRect() }))
}

// 每一轮开始前冻结可见字形，下一次刷新从中断位置接管。
export function beginRoll(node: HTMLElement, from: string, to: string, increasing: boolean,
  prepare?: (() => void) | null, snapshot?: Sample[] | null, { period = false, whole = false } = {}) {
  const initialSize = parseFloat(getComputedStyle(node).fontSize)
  const companion = prepare && node.nextElementSibling
  const left = companion?.getBoundingClientRect().left
  const interrupted = snapshot || capture(node)
  running.get(node)?.finish()
  let previous = interrupted || startingPositions(node, from, initialSize, whole)
  if (period && interrupted) {
    // 密集切换周期时只保留每个位置最清晰的两层，避免叠字。
    const count = new Map<string, number>()
    previous = [...previous].sort((a, b) => b.alpha - a.alpha).filter(p => {
      const key = p.slot + ':' + (p.digit ? '' : p.char)
      const total = count.get(key) ?? 0
      count.set(key, total + 1)
      return !total || (total === 1 && p.alpha >= .25)
    })
  }
  prepare?.()
  const root = span('glyphs')
  root.setAttribute('aria-hidden', 'true')
  const next = letters(to, whole).map(item => {
    const place = span('place')
    const letter = span('glyph', item.char)
    place.append(letter)
    root.append(place)
    return { ...item, place, node: letter }
  })
  node.dataset.tokenNumberAnimation = 'roll'
  node.replaceChildren(span('reading', to), root)
  const rects = next.map(item => item.place.getBoundingClientRect())
  const box = root.getBoundingClientRect()
  const move = companion && left !== undefined ? left - companion.getBoundingClientRect().left : 0
  const ink = measureInk(node)
  const size = parseFloat(getComputedStyle(node).fontSize)
  const direction = increasing ? 1 : -1
  const origin = Math.min(box.left, ...previous.map(item => item.rect.left))
  const end = Math.max(box.right, ...previous.map(item => item.rect.right))
  if (origin < box.left) root.style.setProperty('--token-number-overhang-left', box.left - origin + 'px')
  if (end > box.right) root.style.setProperty('--token-number-overhang-right', end - box.right + 'px')

  const before = letters(from, whole)
  let same = 0
  while (same < next.length && before[same]?.char === next[same].char) same++
  const middle = (r: DOMRect) => r.left + r.width / 2
  const changed = previous.filter(p => p.slot >= same).map(p => middle(p.rect))
    .concat(rects.filter((_, n) => n >= same && next[n].slot >= 0).map(middle))
  const first = Math.min(...changed)
  const width = Math.max(...changed) - first
  const wait = (r: DOMRect) => {
    if (whole) return 0
    const distance = Math.max(0, middle(r) - first)
    if (period) return Math.min(250, distance * 32 / (size || initialSize || 16))
    return !interrupted && width > 0 ? Math.min(150, distance * 150 / width) : 0
  }

  const clock = Number(document.timeline.currentTime ?? performance.now())
  const motions: Animation[] = []
  const retained: Letter[] = []
  function play(el: Element, keyframes: Keyframe[], delay = 0, ms = flight, ease = 'linear') {
    const animation = el.animate(keyframes, { duration: ms, easing: ease, delay, fill: 'both' })
    if (document.timeline.currentTime != null) animation.startTime = clock
    motions.push(animation)
  }
  function shift(el: Element, transform: string) {
    play(el, [{ transform }, { transform: 'none' }], 0, 250, 'cubic-bezier(0,0,0.58,1)')
  }
  const used = new Set<Sample>()
  for (const [i, part] of next.entries()) {
    const rect = rects[i]
    let match: Sample | undefined
    if (part.slot < 0 || i < same) {
      for (const p of previous) {
        if (p.slot === part.slot && p.char === part.char && (!match || p.alpha > match.alpha)) match = p
      }
    }
    if (match) {
      used.add(match)
      const dx = match.rect.left - rect.left
      const dy = match.rect.top - rect.top
      const scale = rect.height ? match.rect.height / rect.height : initialSize / size
      if (dx || dy || scale !== 1) shift(part.place, `translate(${dx}px,${dy}px) scale(${scale})`)
    }
    if (!match || match.alpha < .999 || match.blur !== 'blur(0px)')
      play(part.node, frames(ink, direction, part.digit, match, 0, !!match), match ? 0 : wait(rect))
    retained.push(part)
  }

  // 先画有对应新位置的离场字，再画多出的旧字。缩位时重叠区域的前后顺序会影响混色。
  const order = (old: Sample) => {
    const index = next.findIndex(item => item.slot === old.slot && (item.digit && old.digit || item.char === old.char))
    return index < 0 ? next.length : index
  }
  for (const part of previous.sort((a, b) => order(a) - order(b))) {
    if (used.has(part)) continue
    const old = span('glyph', part.char)
    old.classList.add('token-number-previous')
    const { rect, slot, digit, char } = part
    Object.assign(old.style, { left: rect.left - origin + 'px', top: rect.top - box.top + 'px',
      width: rect.width + 'px', height: rect.height + 'px', fontSize: part.size + 'px' })
    root.append(old)
    const start = clock + wait(rect)
    const gone = part.gone == null ? start : period ? Math.min(start, part.gone) : part.gone
    const way = part.way ?? direction
    const age = Math.min(flight - 1, Math.max(0, clock - gone))
    play(old, frames(ink, way, digit, part, age), Math.max(0, gone - clock), flight - age)
    retained.push({ node: old, slot, digit, char, gone, way })
  }
  if (companion && move) shift(companion, 'translateX(' + move + 'px)')
  function finish() {
    if (running.get(node)?.finish !== finish) return
    running.delete(node)
    for (const animation of motions) animation.cancel()
    node.textContent = to
    delete node.dataset.tokenNumberAnimation
  }
  running.set(node, { letters: retained, finish })
  return finish
}

export function beginDigitRoll(el: HTMLElement, from: string, to: string, increasing: boolean) {
  const ink = measureInk(el)
  const animations: Animation[] = []
  let first = 0
  while (first < to.length && to[first] === from[first]) first++
  for (let i = first; i < to.length; i++) {
    const pair = el.children[i + 1] as HTMLElement
    pair.style.setProperty('--prior', from[i])
    const delay = (i - first) * 150 / Math.max(1, to.length - first - 1)
    for (const glyph of pair.children) {
      const outgoing = glyph === pair.firstElementChild
      const points = initial.map(({ offset, y, alpha }) => {
        const dy = (increasing ? 1 : -1) * .59375 * ink * ((outgoing ? 0 : 1) - y)
        const opacity = outgoing ? 1 - alpha : alpha
        return { offset, opacity, transform: `translateY(${dy}em) scale(${.3984375 + .6015625 * opacity})` }
      })
      animations.push(glyph.animate(points, { delay, duration: flight, fill: 'both' }))
    }
  }
  return () => animations.forEach(a => a.cancel())
}
