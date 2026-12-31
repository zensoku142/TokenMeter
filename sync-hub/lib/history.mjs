import { dictionary, entries, add, historyClient, number, count, record, validDay, utcDay, dayOffset } from './values.mjs'

// 日明细只保留滑动窗口，日历与月汇总仍可包含更早的时间。
export function historyInput(raw, available) {
  if (raw === null) return null
  const result = {
    daily: Array.isArray(raw?.daily) ? raw.daily : [],
    monthly: Array.isArray(raw?.monthly) ? raw.monthly : [],
    summary: raw?.summary && typeof raw.summary === 'object' ? raw.summary : {},
  }
  if (Array.isArray(raw?.dailyTotals)) result.dailyTotals = raw.dailyTotals
  if (Number.isFinite(raw?.dailyTotalsOmitted)) result.dailyTotalsOmitted = raw.dailyTotalsOmitted
  if (typeof raw?.dailyTotalsRevision === 'string' && /^[a-f0-9]{64}$/.test(raw.dailyTotalsRevision)) {
    result.dailyTotalsRevision = raw.dailyTotalsRevision
  }
  if (available === false) result.summary = { ...result.summary, activeDaysComplete: false }
  return result
}

export function expired(device, span, now) {
  if (span === 'allTime') return false
  const end = Date.parse(device.periodWindows?.[span]?.endsAt)
  if (end > 0) return now >= end
  const sent = new Date(device.updatedAt || device.receivedAt || '')
  const width = span === 'month' ? 7 : 10
  return Number.isFinite(sent.getTime()) && utcDay(sent).slice(0, width) !== utcDay(now).slice(0, width)
}

function missing(row) {
  return count(row?.unpricedTokens, Math.max(0, number(row?.tokens)))
}

const components = ['cacheReadTokens', 'cacheWriteTokens', 'outputTokens']
const dated = row => typeof row?.date === 'string' && validDay(row.date.slice(0, 10))

function accumulate(group, row, daily, detail = false) {
  group.tokens += number(row.tokens)
  group.cost += number(row.cost)
  if (daily || detail) {
    if ('messages' in group) group.messages += number(row.messages)
  } else {
    // 新设备直接报月消息数，旧设备只报各工具小计。合并前逐设备择一，显式零也有效。
    const messages = number(row.messages, NaN)
    add(group, 'messages', Number.isFinite(messages) ? messages :
      entries(row.perClient).reduce((sum, [, part]) => sum + number(part?.messages), 0))
  }
  if ('activeTimeMs' in group) group.activeTimeMs += number(row.activeTimeMs)
  const unpaid = missing(row)
  if (unpaid) add(group, 'unpricedTokens', unpaid)
  if (daily) {
    for (const field of components) {
      const n = number(row[field])
      if (!detail || n > 0) add(group, field, n)
    }
    // v0.115 的每一层独立声明分量。工具和模型不能从日总数推断已知的普通输入。
    const tokens = Math.max(0, number(row.tokens))
    const unknown = Object.hasOwn(row, 'unclassifiedTokens') ? number(row.unclassifiedTokens)
      : row.tokenComponentsAvailable === true ? 0 : tokens
    add(group, 'unclassifiedTokens', Math.max(0, Math.min(tokens, unknown)))
    if (!detail && row.tokenComponentsAvailable !== true) group.tokenComponentsAvailable = false
  }
  if (detail) return
  for (const [id, values] of entries(row.perClient)) {
    if (!record(values)) continue
    const key = historyClient(id) || id
    const part = group.perClient[key] ??= { tokens: 0, cost: 0, messages: 0 }
    accumulate(part, values, daily, true)
  }
  for (const [id, values] of entries(row.perModel)) {
    if (!record(values)) continue
    const part = group.perModel[id] ??= { tokens: 0, cost: 0 }
    accumulate(part, values, daily, true)
  }
}

function combine(sources, field) {
  const key = field === 'monthly' ? 'month' : 'date'
  const rows = new Map()
  for (const source of sources) {
    for (const item of source[field]) {
      const value = item?.[key]
      if (typeof value !== 'string' || !value) continue
      const id = field === 'dailyTotals' ? value.slice(0, 10) : value
      if (!rows.has(id)) {
        if (field === 'daily' && !dated(item) || field === 'monthly' && !validDay(id + '-01')) continue
        const base = { [key]: id, tokens: 0, cost: 0, activeTimeMs: 0 }
        if (field !== 'dailyTotals') Object.assign(base, { perClient: dictionary(), perModel: dictionary() })
        if (field === 'daily') Object.assign(base, { messages: 0, tokenComponentsAvailable: true })
        rows.set(id, base)
      }
      const group = rows.get(id)
      if (field !== 'dailyTotals') accumulate(group, item, field === 'daily')
      else for (const prop of ['tokens', 'cost', 'activeTimeMs']) group[prop] += number(item[prop])
    }
  }
  return Array.from(rows.values()).sort((a, b) => a[key].localeCompare(b[key]))
}

function summary(daily, monthly, calendar, today) {
  const info = {
    totalTokens: 0, totalCost: 0, messages: 0, activeTimeMs: 0, favoriteModel: '',
    activeDays: 0, activeDaysComplete: !!calendar, peakDayTokens: 0, currentStreak: 0, longestStreak: 0,
  }
  for (const row of monthly) {
    info.totalTokens += row.tokens
    info.totalCost += row.cost
    if (missing(row)) add(info, 'unpricedTokens', missing(row))
    info.messages += row.messages
    delete row.messages // 旧协议只在 summary 里返回跨工具的消息总数。
  }
  for (const row of monthly.length ? monthly : daily) info.activeTimeMs += row.activeTimeMs
  const models = dictionary()
  let tokenMax = 0, costMax = 0
  for (const row of daily) {
    tokenMax = Math.max(tokenMax, row.tokens)
    costMax = Math.max(costMax, row.cost)
    for (const [model, part] of entries(row.perModel)) add(models, model, part.tokens)
  }
  const level = (value, peak) => value > 0 && peak > 0 ? Math.min(4, 1 + Math.floor(4 * value / peak)) : 0
  for (const row of daily) {
    row.tokenIntensity = level(row.tokens, tokenMax)
    row.intensity = row.costIntensity = level(row.cost, costMax)
  }
  let best = -1
  for (const [model, total] of entries(models)) {
    if (total > best) {
      info.favoriteModel = model
      best = total
    }
  }
  const active = new Set()
  for (const { date, tokens } of calendar || daily) {
    info.peakDayTokens = Math.max(info.peakDayTokens, tokens)
    if (tokens > 0) active.add(String(date).slice(0, 10))
  }
  let last, streak = 0
  for (const date of active) {
    streak = last && date === dayOffset(last, 1) ? streak + 1 : 1
    info.longestStreak = Math.max(streak, info.longestStreak)
    if (date === today) info.currentStreak = streak
    last = date
  }
  info.activeDays = active.size
  return info
}

export function historyOf(devices, now, cache) {
  const sources = []
  let latest = ''
  for (const device of devices) {
    const p = name => device[name] || device.periods?.[name]
    let total = device.allTimeTokensUnavailable ? NaN : number(p('allTime')?.totalTokens ?? p('allTime')?.total_tokens, NaN)
    if (total === 0 && ['today', 'month'].some(k => number(p(k)?.totalTokens ?? p(k)?.total_tokens) > 0)) total = NaN
    if (device.history == null) {
      if (!Number.isFinite(total) || Math.round(total) > 0) sources.push(historyInput({}, false))
      continue
    }
    const history = historyInput(device.history, device.historyAvailable)
    if (total === 0 && history.summary.activeDaysComplete !== true && !history.daily.length && !history.monthly.length
        && !history.dailyTotals?.length && !history.dailyTotalsOmitted && !number(history.summary.activeDays)
        && !number(history.summary.totalTokens)) continue
    sources.push(history)
    const day = device.periodWindows?.today?.key
    if (!history.daily.length || !validDay(day)) continue
    const key = expired(device, 'today', now) ? dayOffset(day, 1) : day
    // 设备可能已进入次日，只采信真实时区能达到的日期。
    if (key > latest && key >= utcDay(now - 43200000) && key <= utcDay(now + 50400000)) latest = key
  }
  const today = latest || new Date(now).toLocaleDateString('sv-SE')
  // 缓存只属于一次设备快照。每次先按设备窗口解析今天，跨日和时钟回拨都要重算。
  if (cache?.today === today) return cache.history
  const start = dayOffset(today, -369)
  const daily = combine(sources, 'daily').filter(d => d.date.slice(0, 10) >= start && d.date.slice(0, 10) <= today)
  const monthly = combine(sources, 'monthly')
  // 损坏的历史日历不能声称覆盖全部活跃日。仍可显示有依据的日明细。
  const complete = sources.length && sources.every(h => h.summary.activeDaysComplete === true && h.dailyTotals?.every(dated))
  const result = { daily, monthly }
  if (complete) result.dailyTotals = combine(sources, 'dailyTotals')
  result.summary = summary(daily, monthly, result.dailyTotals, today)
  if (cache) Object.assign(cache, { today, history: result, fields: undefined })
  return result
}

// 旧客户端按排序后的 JSON 和两个 32 位累加值判断是否需要取完整历史。
// 逐段更新，长历史不需要在内存里再拼一份完整的字符串。
export function revision(value) {
  let a = 2166136261, b = 2654435769
  // 只在本次计算中复用重复的 JSON 字段名，限制外部模型和项目名带来的额外内存。
  const names = new Map()
  function append(part) {
    for (let i = 0; i < part.length; i++) {
      const unit = part.charCodeAt(i)
      a = Math.imul(16777619, unit ^ a)
      b = Math.imul(2246822507, unit ^ b)
    }
  }
  function emit(data) {
    if (Number.isFinite(data)) return append(String(data))
    if (!data || typeof data !== 'object') return append(JSON.stringify(data) ?? 'null')
    const list = Array.isArray(data)
    append(list ? '[' : '{')
    let comma = false
    const keys = list ? data.keys() : Object.keys(data).sort()
    for (const key of keys) {
      if (!list && data[key] === undefined) continue
      if (comma) append(',')
      if (!list) {
        let field = names.get(key)
        if (!field) {
          field = JSON.stringify(key) + ':'
          if (names.size < 128) names.set(key, field)
        }
        append(field)
      }
      emit(data[key])
      comma = true
    }
    append(list ? ']' : '}')
  }
  emit(value)
  return [a, b].map(word => (word >>> 0).toString(16).padStart(8, '0')).join('')
}

export function historyFields(devices, now, cache) {
  const history = historyOf(devices, now, cache)
  if (cache?.fields) return cache.fields
  const recent = (rows, width) => rows.slice(-width).map(item => {
    const { date, month, tokens, cost, activeTimeMs, unpricedTokens } = item
    return { date, month, tokens, cost, activeTimeMs, ...(unpricedTokens ? { unpricedTokens: missing(item) } : {}) }
  })
  const deviceRevision = item => {
    if (!Object.hasOwn(item, 'history')) return 'missing'
    if (item.history === null) return 'unavailable'
    const previous = cache?.revisions.get(item)
    if (previous) return previous
    const id = revision(historyInput(item.history))
    cache?.revisions.set(item, id)
    return id
  }
  const identity = devices.map(item => ({
    deviceId: String(item.deviceId || item.id || '').trim(),
    historyAvailable: Object.hasOwn(item, 'historyAvailable') ? item.historyAvailable === true : 'missing',
    history: deviceRevision(item),
  })).filter(item => item.deviceId).sort((x, y) => x.deviceId.localeCompare(y.deviceId))
  const fields = {
    historyPreview: { daily: recent(history.daily, 30), monthly: recent(history.monthly, 12), summary: history.summary },
    historyRevision: revision(history),
    deviceHistoryRevision: revision(identity),
  }
  if (cache) cache.fields = fields
  return fields
}
