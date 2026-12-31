import { client, count, dictionary, entries, iso, number, periods, staleAfter, text, utcDay, validDay } from './values.mjs'
import { historyFields, historyInput, expired } from './history.mjs'
import { periodOf, combinePeriods, carryClients } from './periods.mjs'
import { limits } from './quota-fields.mjs'
import { combinedLimits, mergeLimits } from './quotas.mjs'
import { health } from './client-health.mjs'

const categories = ['computer', 'server', 'cloud', 'linux', 'desktop', 'laptop', 'mini', 'workstation']
const shortPeriods = ['today', 'month']
const omissions = ['sessionDetailsOmitted', 'periodProjectsOmitted']
const sessionText = ['title', 'sessionTitle', 'session_title', 'name', 'preview', 'firstUserMessage',
  'first_user_message', 'customTitle', 'custom_title', 'aiTitle', 'ai_title']

// 旧文件、上传增量基准都可能带会话标题。只能对刚读出的副本原地脱敏。
export function clearText(raw) {
  let changed = false
  for (const source of [raw, raw?.periods]) {
    for (const key of periods) {
      for (const [, item] of entries(source?.[key]?.sessions)) {
        if (!item || typeof item !== 'object') continue
        for (const field of sessionText) {
          if (Object.hasOwn(item, field)) {
            delete item[field]
            changed = true
          }
        }
      }
    }
  }
  return changed
}

function windows(input) {
  const result = {}
  for (const key of shortPeriods) {
    const row = input?.[key]
    const endsAt = iso(row?.endsAt)
    if (!endsAt) continue
    result[key] = { endsAt }
    if (row.key) result[key].key = String(row.key)
  }
  if (!Object.keys(result).length) return
  const timeZone = text(input.timeZone).slice(0, 128)
  if (timeZone) {
    try {
      new Intl.DateTimeFormat('en', { timeZone })
      result.timeZone = timeZone
    } catch {
      // 老设备可能用本地化时区名，仍可按它给出的结束时间换日。
    }
  }
  return result
}

function wsl(value) {
  if (!['active', 'no-data', 'not-running', 'not-installed', 'disabled'].includes(value?.state)) return null
  const names = rows => Array.isArray(rows) ? rows.map(client).filter(Boolean) : []
  return { state: value.state, detected: names(value.detected), withData: names(value.withData) }
}

export function device(raw) {
  const now = new Date().toISOString()
  const row = {
    deviceId: String(raw.deviceId || raw.id || 'unknown'),
    hostname: String(raw.hostname || ''), platform: String(raw.platform || ''),
    updatedAt: raw.updatedAt || now, receivedAt: raw.receivedAt || now,
    agentVersion: raw.agentVersion || '', agentRuntime: String(raw.agentRuntime || ''),
    periods: {}, limits: limits(raw.limits),
  }
  const has = key => Object.hasOwn(raw, key)
  if (has('deviceKind')) row.deviceKind = categories.includes(raw.deviceKind) ? raw.deviceKind : 'computer'
  if (has('osName')) row.osName = text(raw.osName).slice(0, 64)
  if (has('osVersion')) row.osVersion = text(raw.osVersion).slice(0, 128)
  if (has('trackedClients')) {
    const names = raw.trackedClients
    row.trackedClients = [...new Set((Array.isArray(names) ? names : String(names ?? '').split(',')).map(client).filter(Boolean))]
  }
  if (has('clientStatus')) {
    row.clientStatus = dictionary()
    for (const [name, status] of entries(raw.clientStatus)) {
      const id = client(name)
      if (id && ['active', 'waiting', 'missing'].includes(status)) row.clientStatus[id] = status
    }
  }
  const clientHealth = health(raw.clientHealth)
  if (clientHealth) row.clientHealth = clientHealth
  if (has('wslStatus')) row.wslStatus = wsl(raw.wslStatus)
  if (has('projectsEnabled')) row.projectsEnabled = raw.projectsEnabled !== false
  for (const flag of ['allTimeProjectsOmitted', 'allTimeProjectsIncomplete', 'historyAvailable']) {
    if (has(flag)) row[flag] = raw[flag] === true
  }
  const projectHash = raw.allTimeProjectsRevision
  if (row.allTimeProjectsOmitted && row.projectsEnabled !== false
    && typeof projectHash === 'string' && /^[a-f\d]{64}$/.test(projectHash)) row.allTimeProjectsRevision = projectHash
  for (const group of omissions) {
    for (const key of shortPeriods) {
      const value = count(raw[group]?.[key])
      if (value) (row[group] ??= {})[key] = value
    }
  }
  if (has('syncUploadIntervalMs')) {
    const ms = Number(raw.syncUploadIntervalMs)
    row.syncUploadIntervalMs = [600000, 1200000, 1800000].includes(ms) ? ms : 0
  }
  if (has('history')) row.history = historyInput(raw.history, raw.historyAvailable)
  const calendar = windows(raw.periodWindows)
  if (calendar) row.periodWindows = calendar
  for (const key of periods) {
    const data = raw[key] || raw.periods?.[key]
    if (key === 'allTime' && (raw.allTimeTokensUnavailable === true
      || !Number.isFinite(number(data?.totalTokens ?? data?.total_tokens, NaN)))) row.allTimeTokensUnavailable = true
    row.periods[key] = periodOf(data, row.projectsEnabled !== false)
  }
  return row
}

function sameWindow(old, next, key) {
  if (key === 'allTime') return true
  const left = new Date(old.updatedAt || old.receivedAt).valueOf()
  const right = new Date(next.updatedAt || next.receivedAt).valueOf()
  if (!Number.isFinite(left) || !Number.isFinite(right)) return false
  const before = old.periodWindows?.[key]
  const after = next.periodWindows?.[key]
  const end = before?.endsAt || after?.endsAt
  if (end && Math.max(left, right) >= Date.parse(end)) return false
  if (before && after) {
    if (before.endsAt !== after.endsAt) return false
    const valid = w => validDay(key === 'today' ? w.key : w.key + '-01')
    return before.key === after.key || !valid(before) || !valid(after)
  }
  const width = key === 'today' ? 10 : 7
  return utcDay(left).slice(0, width) === utcDay(right).slice(0, width)
}

function inheritUsage(old, row) {
  for (const key of ['periods', 'updatedAt', 'periodWindows', 'allTimeTokensUnavailable', 'allTimeProjectsRevision']) {
    if (Object.hasOwn(old, key)) row[key] = old[key]
    else delete row[key]
  }
  for (const key of ['projectsEnabled', 'allTimeProjectsOmitted', 'allTimeProjectsIncomplete', ...omissions]) {
    if (Object.hasOwn(old, key)) row[key] = old[key]
  }
  for (const key of ['trackedClients', 'clientStatus', 'clientHealth', 'wslStatus', 'historyAvailable',
    'syncUploadIntervalMs', 'osName', 'osVersion']) {
    if (!Object.hasOwn(row, key) && Object.hasOwn(old, key)) row[key] = old[key]
  }
}

function retainHistory(old, row) {
  if (!Object.hasOwn(row, 'history') && Object.hasOwn(old, 'history')) row.history = old.history
  const recent = row.history
  const previous = old.history
  if (!recent) return
  if (row.historyAvailable === false) {
    row.history = { ...recent, summary: { ...recent.summary, activeDaysComplete: false } }
  } else if (recent.dailyTotalsOmitted > 0 && !recent.dailyTotals && recent.dailyTotalsRevision
    && recent.dailyTotalsRevision === previous?.dailyTotalsRevision && previous.summary?.activeDaysComplete === true
    && previous.dailyTotals?.length === recent.dailyTotalsOmitted) {
    // 省略日历时，版本和长度同时匹配才可复用已有完整日历。
    const { dailyTotalsOmitted, ...history } = recent
    row.history = { ...history, dailyTotals: previous.dailyTotals, summary: { ...history.summary, activeDaysComplete: true } }
  }
}

export function replaceDevice(previous, raw) {
  const next = device(raw)
  if (!previous) return next
  const old = device(previous)
  if (!next.deviceKind && old.deviceKind) next.deviceKind = old.deviceKind
  if (raw.limitsOnly === true) inheritUsage(old, next)
  next.limits = Object.hasOwn(raw, 'limits') ? mergeLimits(old, next) : old.limits
  retainHistory(old, next)
  if (Object.hasOwn(raw, 'trackedClients')) {
    const tracked = new Set(next.trackedClients)
    const projects = next.projectsEnabled !== false
    for (const key of periods) {
      if (!sameWindow(old, next, key)) continue
      const kept = carryClients(next.periods[key], old.periods[key], tracked, projects)
      if (key === 'allTime' && projects && kept.retained && (kept.incomplete || old.allTimeProjectsIncomplete
        || old.allTimeProjectsOmitted || old.projectsEnabled === false)) next.allTimeProjectsIncomplete = true
    }
    if (next.allTimeProjectsRevision && Object.keys(next.periods.allTime.projects).length) next.allTimeProjectsIncomplete = true
  }
  // 兼容乱序上报，但不能让过期的分页覆盖最近一次观测。
  const latest = previous.fixedRangeObservedAt ?? previous.updatedAt
  if (Number.isFinite(Date.parse(latest)) && !(Date.parse(next.updatedAt) >= Date.parse(latest))) {
    next.fixedRangeObservedAt = latest
  }
  return next
}


function planLabels(row, state, aggregate = false) {
  const map = state.syncSettings.limitAccountPresentation?.value?.antigravity?.planLabels
  if (!map || !row.limits?.providers) return row
  const providers = row.limits.providers.map(account => {
    if (account.provider !== 'antigravity' || !account.accountKey || !Object.hasOwn(map, account.accountKey)) return account
    const allowed = aggregate && account.accountEmail ? account.stale || !account.accountLabel : account.source === 'cli'
    return allowed ? { ...account, planLabel: map[account.accountKey] } : account
  })
  return { ...row, limits: { ...row.limits, providers } }
}

export function visibleDevice(row) {
  const { fixedRangeObservedAt, ...visible } = row
  return visible
}

export function deviceList(state, sessions) {
  return Object.values(state.devices).map(record => {
    const row = planLabels(visibleDevice(record), state)
    if (sessions || !row.periods) return row
    return { ...row, periods: Object.fromEntries(entries(row.periods).map(([key, { sessions, ...usage }]) => [key, usage])) }
  })
}

export function statistics(state, revisions, now = Date.now(), historyCache) {
  const records = Object.values(state.devices)
  const stats = {
    updatedAt: new Date(now).toISOString(), periods: {}, devices: [], projectsIncomplete: false,
    staleAfterMs: staleAfter(), ...historyFields(records, now, historyCache), ...revisions,
    subscriptionsUpdatedAt: state.subscriptions.updatedAt || '', syncSettingsRevisions: {},
  }
  const current = { today: [], month: [], allTime: [] }
  for (const raw of records) {
    const { allTimeTokensUnavailable, historyAvailable, allTimeProjectsRevision, history, ...item } = device(raw)
    const age = now - Date.parse(item.receivedAt || item.updatedAt || 0)
    item.ageMs = Number.isFinite(age) ? age : null
    item.stale = item.ageMs > staleAfter(item.syncUploadIntervalMs)
    stats.devices.push(item)
    if (item.allTimeProjectsIncomplete || item.allTimeProjectsOmitted
      || (item.projectsEnabled === false && item.periods.allTime.totalTokens > 0)) stats.projectsIncomplete = true
    for (const key of periods) {
      if (expired(item, key, now)) continue
      current[key].push(item.periods[key])
      for (const group of omissions) {
        if (!item[group]?.[key]) continue
        const counts = stats[group] ??= {}
        counts[key] = (counts[key] || 0) + item[group][key]
      }
    }
  }
  for (const key of periods) stats.periods[key] = combinePeriods(current[key], true)
  for (const kind of ['modelAliases', 'customPricing', 'limitAccountPresentation']) {
    stats.syncSettingsRevisions[kind] = state.syncSettings[kind]?.revision ?? 0
  }
  stats.limits = combinedLimits(stats.devices, now)
  stats.devices.sort((a, b) => a.deviceId.localeCompare(b.deviceId))
  stats.devices = stats.devices.map(row => planLabels(row, state))
  return planLabels(stats, state, true)
}
