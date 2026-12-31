import { randomUUID } from 'node:crypto'
import { bytes, dayOffset, dictionary, entries, record, validDay } from './values.mjs'
import { combinePeriods, periodOf } from './periods.mjs'

export const pageBytes = 512 * 1024
const named = ['yesterday', 'week', 'last7', 'last30']
const nonnegative = x => Number.isInteger(x) && x >= 0
const names = value => validDay(value) || named.includes(value)
const viewCache = new WeakMap()

export function matchesDay(ranges, today) {
  if (!validDay(today) || !record(ranges)) return false
  const keys = Object.keys(ranges)
  if (keys.some(validDay)) {
    if (keys.length !== 31) return false
    return keys.sort().every((name, i) => name === dayOffset(today, i - 30)
      && ranges[name].start === name && ranges[name].end === name)
  }
  return keys.every(name => {
    const { start, end } = ranges[name]
    if (name === 'yesterday') return start === end && end === dayOffset(today, -1)
    if (end !== today) return false
    if (name === 'week') return start >= dayOffset(today, -6) && start <= today
    return start === dayOffset(today, name === 'last7' ? -6 : -29)
  })
}

export function rangeIndex(input, size) {
  if (!record(input) || !nonnegative(size)) return
  const keys = Object.keys(input)
  if (!keys.length || !keys.every(names)) return
  const daily = validDay(keys[0])
  if (daily && (size > 64 || keys.length > 31 || !keys.every(validDay))) return
  if (!daily && (size > 32 || !keys.every(key => named.includes(key)))) return
  const ranges = {}
  let next = 0
  for (const name of daily ? keys.sort() : named.filter(name => Object.hasOwn(input, name))) {
    const meta = input[name]
    if (!record(meta) || !record(meta.totals)) return
    const { start, end, firstPage, pageCount, sessions, projects } = meta
    if (!validDay(start) || !validDay(end) || start > end || firstPage !== next) return
    if (![pageCount, sessions, projects, meta.totals.totalTokens].every(nonnegative)
      || !Number.isSafeInteger(meta.totals.totalTokens) || (!!pageCount !== !!(sessions + projects))) return
    next += pageCount
    const { projects: unusedProjects, sessions: unusedSessions, ...totals } =
      periodOf({ ...meta.totals, projects: {}, sessions: {} })
    ranges[name] = { start, end, firstPage, pageCount, sessions, projects, totals }
  }
  if (size === next) return ranges
}

export function cleanPage(rows, projects = true) {
  if (!Array.isArray(rows) || !rows.length || bytes(rows) > pageBytes) return
  const result = []
  for (const row of rows) {
    if (!Array.isArray(row) || row.length !== 4) return
    const [name, group, key, data] = row
    if (!names(name) || typeof key !== 'string' || !key || !record(data)) return
    if (group !== 'sessions' && !(projects && group === 'projects')) return
    const normalized = periodOf({ [group]: { [key]: data } }, projects)[group]
    if (Object.keys(normalized).length !== 1 || !Object.hasOwn(normalized, key)) return
    result.push([name, group, key, normalized[key]])
  }
  return result
}

// 所有页凑齐才校验各分段的数量和跨页重复键。校验成功后索引与明细一起发布。
export function decode(snapshot, name) {
  const meta = snapshot.ranges[name]
  const details = { projects: dictionary(), sessions: dictionary() }
  const end = meta.firstPage + meta.pageCount
  if (end > snapshot.pages.length) return
  for (let page = meta.firstPage; page < end; page++) {
    for (const [range, group, key, value] of snapshot.pages[page]) {
      if (range !== name || !Object.hasOwn(details, group) || Object.hasOwn(details[group], key)) return
      details[group][key] = value
    }
  }
  if (Object.keys(details.projects).length !== meta.projects || Object.keys(details.sessions).length !== meta.sessions) return
  return { ...meta.totals, ...details }
}

function pack(view, name, start, end, merged) {
  const { sessions, projects, ...totals } = periodOf(merged)
  const firstPage = view.pages.length
  let page = []
  let size = 2
  for (const [group, map] of [['sessions', sessions], ['projects', projects]]) {
    for (const key of Object.keys(map).sort()) {
      const detail = [name, group, key, map[key]]
      const n = bytes(detail)
      if (n + 2 > pageBytes) throw Error('fixed range detail row exceeds page budget')
      if (size + n + Number(!!page.length) > pageBytes) {
        view.pages.push(page)
        page = []
        size = 2
      }
      size += n + Number(!!page.length)
      page.push(detail)
    }
  }
  if (page.length) view.pages.push(page)
  view.ranges[name] = {
    start, end, firstPage, totals, pageCount: view.pages.length - firstPage,
    sessions: Object.keys(sessions).length, projects: Object.keys(projects).length,
  }
}

export function legacyView(snapshot, today) {
  if (!Object.hasOwn(snapshot.ranges, today)) return snapshot
  if (viewCache.has(snapshot)) return viewCache.get(snapshot)
  const view = { ...snapshot, ranges: {}, pages: [] }
  const days = Object.keys(snapshot.ranges).sort()
  const periods = days.map(key => periodOf(decode(snapshot, key)))
  const monday = (new Date(today).getUTCDay() + 6) % 7
  pack(view, 'yesterday', days.at(-2), days.at(-2), combinePeriods(periods.slice(-2, -1)))
  for (const [name, length] of [['week', monday + 1], ['last7', 7], ['last30', 30]]) {
    pack(view, name, days.at(-length), today, combinePeriods(periods.slice(-length)))
  }
  viewCache.set(snapshot, view)
  return view
}

export function retire(snapshot) {
  return {
    observedAt: snapshot.observedAt, revision: null, pageCount: 0, pages: [],
    retiredRevisions: [...(snapshot.retiredRevisions || []), snapshot.revision],
  }
}

export function clearTitles(snapshot, today) {
  if (!today || !snapshot.ranges?.[today] || !Array.isArray(snapshot.pages)) return retire(snapshot)
  const pages = snapshot.pages.map(page => cleanPage(page))
  if (pages.some(page => !page)) return retire(snapshot)
  const { titleGeneration, ...rest } = snapshot
  return { ...rest, pages, retiredRevisions: retire(snapshot).retiredRevisions, revision: randomUUID() }
}

export function recoverSessions(old, incoming, snapshot) {
  const today = old?.periodWindows?.today?.key
  if (!old?.sessionDetailsOmitted || !old.trackedClients || !Array.isArray(incoming.trackedClients)
    || !snapshot?.ranges?.[today]) return old
  const active = new Set(incoming.trackedClients)
  const removed = new Set(old.trackedClients.filter(id => !active.has(id)))
  if (!removed.size) return old
  // 停止跟踪时，旧设备可能只在分日明细中存过这些会话。
  const periods = { ...old.periods }
  for (const span of ['today', 'month']) {
    if (!old.sessionDetailsOmitted[span]) continue
    const start = span === 'month' ? today.slice(0, 8) + '01' : today
    const slices = []
    for (const key of Object.keys(snapshot.ranges).sort()) {
      if (key < start || key > today) continue
      const sessions = entries(decode(snapshot, key)?.sessions).filter(([, row]) => removed.has(row.client))
      slices.push(periodOf({ sessions: Object.fromEntries(sessions) }))
    }
    periods[span] = { ...periods[span], sessions: { ...periods[span].sessions, ...combinePeriods(slices).sessions } }
  }
  return { ...old, periods }
}
