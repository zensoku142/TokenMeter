import { createHash } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { bytes, failure, record } from './values.mjs'
import { applyChanges } from './changes.mjs'
import { cleanPage, decode, legacyView, matchesDay, pageBytes, rangeIndex } from './ranges.mjs'

const projectError = status => failure(status, 'project_page_rejected')
const rangeError = (status = 400) => failure(status, status === 409 ? 'fixed_range_revision_mismatch' : 'bad_fixed_range_page')
const validPage = value => Number.isSafeInteger(value) && value >= 0
const currentDay = device => device?.periodWindows?.today?.key
const same = (a, b) => isDeepStrictEqual(a, b, true)

export function publishedProjects(state, id) {
  const device = state.devices[id]
  const snapshot = state.projectPages[id]
  if (snapshot && device?.projectsEnabled !== false && device?.allTimeProjectsOmitted
    && device.allTimeProjectsRevision === snapshot.revision) return snapshot
}

export function publishedRanges(state, id) {
  const device = state.devices[id]
  const snapshot = state.fixedRanges[id]
  if (snapshot?.revision && device && !device.fixedRangeObservedAt && device.updatedAt === snapshot.observedAt
    && matchesDay(snapshot.ranges, currentDay(device))) return snapshot
}

export function pageVersions(state) {
  function active(table, get) {
    const ids = Object.keys(table)
    return Object.fromEntries(ids.filter(id => get(state, id)).map(id => [id, table[id].revision]))
  }
  return {
    fixedRangeRevisions: active(state.fixedRanges, publishedRanges),
    allTimeProjectRevisions: active(state.projectPages, publishedProjects),
  }
}

export function getPage(state, id, query, projects) {
  const snapshot = projects ? publishedProjects(state, id) : publishedRanges(state, id)
  const missing = () => failure(404, projects ? 'project_page_unavailable' : 'not_found')
  if (!snapshot) throw missing()
  const view = projects || query.get('daily') === '1' ? snapshot : legacyView(snapshot, currentDay(state.devices[id]))
  if (!query.has('page')) {
    const { pages, retiredRevisions, ...index } = view
    return projects ? { revision: view.revision, pageCount: view.pageCount } : index
  }
  if (query.get('revision') !== view.revision) {
    throw failure(409, projects ? 'project_page_unavailable' : 'fixed_range_revision_mismatch')
  }
  const index = query.get('page')
  if (!/^(0|[1-9]\d*)$/.test(index) || !view.pages[index]) throw missing()
  return { rows: view.pages[index] }
}

function projectRows(payload, base) {
  if (!payload.baseRevision) return payload.rows
  const rows = base?.pages[payload.page]
  if (!rows || payload.baseRevision !== base.revision || !Array.isArray(payload.changes)) throw projectError(409)
  const changes = new Map()
  for (const pair of payload.changes) {
    if (!Array.isArray(pair) || pair.length !== 2 || changes.has(pair[0])) throw projectError(409)
    changes.set(pair[0], pair)
  }
  const result = rows.map(row => {
    const replacement = changes.get(row[0])
    changes.delete(row[0])
    return replacement || row
  })
  if (changes.size) throw projectError(409)
  return result
}

function batch(input) {
  if (input?.pages === undefined) return [input]
  const { firstPage, revision, sessionTitleSyncGeneration, observedAt, baseRevision, pages } = input
  if (!Array.isArray(pages) || !pages.length) throw rangeError()
  if (firstPage === undefined) {
    const first = pages[0]
    if (pages.length < 2 || !validPage(first?.page) || first.page + pages.length > 64) throw rangeError()
    for (const [index, row] of pages.entries()) {
      if (row?.page !== first.page + index || row.revision !== first.revision || row.observedAt !== first.observedAt
        || row.sessionTitleSyncGeneration !== first.sessionTitleSyncGeneration) throw rangeError()
    }
    return pages
  }
  if (!validPage(firstPage) || firstPage + pages.length > 64) throw rangeError()
  return pages.map((item, index) => {
    if (validPage(item) && typeof baseRevision === 'string') {
      item = { delta: { baseRevision, basePage: item, upsert: [], remove: [] } }
    }
    if (!record(item)) throw rangeError()
    return { ...item, page: firstPage + index, observedAt, revision, sessionTitleSyncGeneration }
  })
}

function requireBase(base, revision) {
  if (!base?.revision || base.revision !== revision || base.titleGeneration !== null) throw rangeError(409)
}

function resolveIndex(input, base) {
  const update = input.indexDelta
  if (update === undefined) return input.ranges
  if (input.page || input.ranges !== undefined || !Array.isArray(update?.patch) || update.patch.length > 20000) throw rangeError()
  requireBase(base, update.baseRevision)
  try {
    return applyChanges(structuredClone(base.ranges), update.patch)
  } catch {
    throw rangeError()
  }
}

const detailKey = row => JSON.stringify(row.slice(0, 3))
const compare = (x, y) => x === y ? 0 : x < y ? -1 : 1

function resolveRows(input, base) {
  const delta = input.delta
  if (delta === undefined) return input.rows
  if (input.rows !== undefined || typeof delta?.baseRevision !== 'string' || !validPage(delta.basePage)) throw rangeError()
  requireBase(base, delta.baseRevision)
  const before = base.pages[delta.basePage]
  if (!before) throw rangeError(409)
  if (!Array.isArray(delta.remove) || !Array.isArray(delta.upsert)) throw rangeError()
  const rows = new Map(before.map(row => [detailKey(row), row]))
  for (const key of delta.remove) if (typeof key !== 'string' || !rows.delete(key)) throw rangeError()
  const changed = new Set()
  for (const row of delta.upsert) {
    if (!Array.isArray(row) || row.length !== 4 || row.slice(0, 3).some(value => typeof value !== 'string')) throw rangeError()
    const key = detailKey(row)
    if (changed.has(key)) throw rangeError()
    changed.add(key)
    rows.set(key, row)
  }
  return Array.from(rows.values()).sort((a, b) => compare(a[0], b[0]) || compare(b[1], a[1]) || compare(a[2], b[2]))
}

function removeExpired(map, now) {
  for (const [id, pending] of map) if (pending.deadline <= now) map.delete(id)
}


// 临时页只放在内存。全部校验完成后才交给调用方一次性提交，未完成期间可继续读上次快照。
export class PageUploads {
  projects = new Map()
  ranges = new Map()

  discard(id) {
    this.ranges.delete(id)
    this.projects.delete(id)
  }

  acceptProjects(state, id, input) {
    if (!input) throw projectError(409)
    const { page, revision, pageCount } = input
    const rows = projectRows(input, state.projectPages[id])
    if (typeof revision !== 'string' || !/^[a-f0-9]{64}$/.test(revision) || !validPage(page)
      || !validPage(pageCount) || page >= pageCount || pageCount > 32 || !Array.isArray(rows) || !rows.length
      || bytes(rows) > pageBytes || !rows.every(r => Array.isArray(r) && r.length === 2
        && typeof r[0] === 'string' && r[0].length && record(r[1]))) throw projectError(400)
    const device = state.devices[id]
    if (!device?.allTimeProjectsOmitted || device.projectsEnabled === false
      || device.allTimeProjectsRevision !== revision) throw projectError(409)
    if (publishedProjects(state, id)) return { complete: true }
    const now = Date.now()
    removeExpired(this.projects, now)
    if (page === 0) {
      if (!this.projects.has(id) && this.projects.size >= 4) throw projectError(409)
      this.projects.set(id, { pageCount, revision, pages: [], last: '', deadline: now + 300000 })
    }
    const stage = this.projects.get(id)
    if (stage?.revision !== revision || stage.pageCount !== pageCount || page !== stage.pages.length) throw projectError(409)
    let last = stage.last
    for (const [key] of rows) {
      if (last >= key) throw projectError(400)
      last = key
    }
    stage.last = last
    stage.pages.push(rows)
    stage.deadline = now + 300000
    if (stage.pages.length < pageCount) return { complete: false }
    this.projects.delete(id)
    const hash = createHash('sha256').update(JSON.stringify(stage.pages.flat())).digest('hex')
    if (hash !== revision) throw projectError(400)
    return { complete: true, snapshot: { revision, pageCount, pages: stage.pages } }
  }

  acceptRanges(state, id, input) {
    let result
    for (const payload of batch(input)) {
      result = this.#rangePage(id, state.devices[id], state.fixedRanges[id], payload)
    }
    return result
  }

  #rangePage(id, device, base, input) {
    const { revision, observedAt, page, totalPages } = input || {}
    if (!validPage(page) || typeof revision !== 'string' || !/^[a-f0-9-]{16,64}$/.test(revision)) throw rangeError()
    if (!device?.periodWindows?.today || device.fixedRangeObservedAt || device.updatedAt !== observedAt) throw rangeError(409)
    const time = Date.parse(observedAt)
    if (!Number.isFinite(time)) throw rangeError()
    const previous = Date.parse(base?.observedAt)
    if (previous > time) throw rangeError(409)
    const projects = device.projectsEnabled !== false
    const index = resolveIndex(input, base)
    const rows = resolveRows(input, base)
    const read = length => length ? cleanPage(rows, projects) : Array.isArray(rows) && !rows.length ? [] : undefined
    const sameIndex = (size, ranges) => page > 0 || (totalPages === size && same(rangeIndex(index, totalPages), ranges))
    if (base?.revision === revision) {
      const size = base.pages.length
      const existing = !size && !page ? [] : base.pages[page]
      const normalized = read(size)
      if (base.observedAt !== observedAt || base.titleGeneration !== null || !sameIndex(size, base.ranges)
        || !normalized || !same(normalized, existing)) throw rangeError(409)
      return { complete: true }
    }
    const retiredRevisions = previous === time ? [...(base.retiredRevisions || [])] : []
    if (previous === time && base.revision) retiredRevisions.push(base.revision)
    if (retiredRevisions.includes(revision) || retiredRevisions.length > 32) throw rangeError(409)

    const now = Date.now()
    removeExpired(this.ranges, now)
    let stage = this.ranges.get(id)
    if (!page && stage?.revision !== revision) {
      const ranges = rangeIndex(index, totalPages)
      if (!matchesDay(ranges, currentDay(device))) throw rangeError()
      if (!stage && this.ranges.size >= 4) throw rangeError(429)
      stage = { observedAt, revision, ranges, totalPages, projects, pages: [] }
    }
    if (stage?.revision !== revision || stage.observedAt !== observedAt || stage.projects !== projects
      || page > stage.pages.length) throw rangeError(409)
    const items = read(stage.totalPages)
    if (page < stage.pages.length) {
      if (!items || !sameIndex(stage.totalPages, stage.ranges) || !same(items, stage.pages[page])) throw rangeError(409)
      return { complete: false }
    }
    if (!items) throw rangeError()
    const pages = stage.totalPages ? stage.pages.concat([items]) : []
    if (pages.length < stage.totalPages) {
      this.ranges.set(id, { ...stage, pages, deadline: now + 300000 })
      return { complete: false }
    }
    const snapshot = { revision, observedAt, pages, ranges: stage.ranges, titleGeneration: null, retiredRevisions }
    for (const name of Object.keys(stage.ranges)) if (!decode(snapshot, name)) throw rangeError()
    this.ranges.delete(id)
    return { complete: true, snapshot }
  }
}
