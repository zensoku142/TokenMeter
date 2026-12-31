import { dictionary, entries, failure } from './values.mjs'
import { deviceList, statistics, clearText, replaceDevice } from './devices.mjs'
import { historyInput, historyOf } from './history.mjs'
import { setting, revoke } from './settings.mjs'
import { subscriptions } from './subscriptions.mjs'
import { openStore } from './storage.mjs'
import { Uploads } from './changes.mjs'
import { PageUploads, getPage, pageVersions, publishedProjects, publishedRanges } from './pages.mjs'
import { clearTitles, recoverSessions, retire } from './ranges.mjs'
import { LiveStats } from './events.mjs'

function sanitize(state) {
  let dirty = false
  for (const [key, policy] of entries(state.syncTitlePolicies)) {
    if (policy.enabled === true) {
      state.syncTitlePolicies[key] = revoke(policy).current
      dirty = true
    }
  }
  for (const row of Object.values(state.devices)) if (clearText(row)) dirty = true
  for (const [id, snapshot] of entries(state.fixedRanges)) {
    if (!snapshot.titleGeneration) continue
    state.fixedRanges[id] = clearTitles(snapshot, state.devices[id]?.periodWindows?.today?.key)
    dirty = true
  }
  return dirty
}

function calendarUpdate(previous, raw, pages) {
  const day = raw.periodWindows?.today?.key
  if (!pages || pages.observedAt !== raw.updatedAt || !Object.hasOwn(pages.ranges, day)) {
    throw failure(409, 'fixed_range_revision_mismatch')
  }
  if (previous.historyAvailable === false || !Object.hasOwn(raw, 'history')) return previous
  const history = historyInput(raw.history)
  if (!history?.summary.activeDaysComplete || !history.dailyTotals) return previous
  return { ...previous, history }
}

export function service(file, delay) {
  const db = openStore(file, sanitize)
  let state = db.state
  const pending = new PageUploads()
  const uploads = new Uploads()
  const revisions = new WeakMap()
  let historyCache = { revisions }
  const stats = () => statistics(state, pageVersions(state), Date.now(), historyCache)
  const stream = new LiveStats(stats, delay)

  // 每个写请求在读完正文后同步执行。存储提交失败时不改变读者能看到的快照和事件版本。
  function commit(id, patch, reason = 'ingest') {
    const next = { ...state, version: 1, savedAt: new Date().toISOString() }
    for (const [section, value] of entries(patch)) {
      if (section === 'subscriptions') next.subscriptions = value
      else {
        const index = Object.assign(dictionary(), state[section])
        if (value === undefined) delete index[id]
        else index[id] = value
        next[section] = index
      }
    }
    db.save(next, state)
    // 写入成功才换代。同秒替换和删除同样生效，未改动设备的历史版本按对象身份复用。
    if (next.devices !== state.devices) historyCache = { revisions }
    state = next
    if (reason === 'ingest') stream.queue()
    else stream.publish(reason)
  }

  function ingest(input, mode, headers) {
    const compact = mode === 'compact'
    const raw = mode ? uploads.expand(input) : input
    if (!raw?.deviceId && !raw?.id) throw failure(400, 'deviceId_required')
    const id = String(raw.deviceId || raw.id)
    const previous = state.devices[id]
    const fixed = publishedRanges(state, id)
    let next
    if (compact) next = calendarUpdate(previous, raw, fixed)
    else {
      clearText(raw)
      const prior = recoverSessions(previous, raw, fixed)
      next = replaceDevice(prior, { ...raw, receivedAt: new Date().toISOString() })
    }
    const change = { devices: next }
    const dayChanged = previous?.periodWindows?.today?.key !== next.periodWindows?.today?.key
    const projectSwitch = (previous?.projectsEnabled === false) !== (next.projectsEnabled === false)
    if (projectSwitch && state.fixedRanges[id]?.revision) change.fixedRanges = retire(state.fixedRanges[id])
    if (next.projectsEnabled === false) change.projectPages = undefined
    commit(id, change)
    if (dayChanged || projectSwitch || previous?.updatedAt !== next.updatedAt) pending.ranges.delete(id)
    if (previous?.allTimeProjectsRevision !== next.allTimeProjectsRevision) pending.projects.delete(id)

    const reply = { ok: true, deviceId: id }
    if (!compact) {
      uploads.forget(id)
      if (mode || headers['x-token-monitor-upload'] === '1') reply.upload = uploads.remember(id, raw)
      const h = raw.history
      if (h?.dailyTotalsOmitted > 0 && h.dailyTotalsRevision && next.history?.dailyTotalsRevision === h.dailyTotalsRevision
        && next.history.summary.activeDaysComplete === true) reply.historyCalendarRetained = true
    }
    if (headers['x-token-monitor-fixed-ranges'] === '1') Object.assign(reply, {
      fixedRanges: 1, fixedRangeDelta: 1, fixedRangeBatch: 1, fixedRangeIndexDelta: 1, dailySessionRanges: 1,
      fixedRangeRevision: publishedRanges(state, id)?.revision ?? null,
    })
    if (next.allTimeProjectsRevision) {
      reply.allTimeProjectPages = 1
      reply.allTimeProjectsRevision = publishedProjects(state, id)?.revision ?? null
    }
    if (headers['x-token-monitor-response']?.trim().toLowerCase() !== 'minimal') reply.stats = stats()
    return reply
  }

  function remove(id) {
    const policy = revoke(state.syncTitlePolicies[id], { enabled: false }).current
    commit(id, { devices: undefined, fixedRanges: undefined, projectPages: undefined, syncTitlePolicies: policy }, 'delete')
    pending.discard(id)
    uploads.forget(id)
    return { ok: true, deviceId: id }
  }

  function titles(id, input) {
    const { changed, current } = revoke(state.syncTitlePolicies[id], input)
    if (changed) {
      const patch = { syncTitlePolicies: current }
      if (state.devices[id]) {
        patch.devices = structuredClone(state.devices[id])
        clearText(patch.devices)
      }
      if (state.fixedRanges[id]?.titleGeneration) {
        patch.fixedRanges = clearTitles(state.fixedRanges[id], state.devices[id]?.periodWindows?.today?.key)
      }
      commit(id, patch, 'sync-titles')
      pending.ranges.delete(id)
      uploads.forget(id)
    }
    return { ok: true, ...current }
  }


  return {
    stream, stats, ingest, remove, titles,
    count: () => Object.keys(state.devices).length,
    devices: sessions => ({ devices: deviceList(state, sessions) }),
    history: () => historyOf(Object.values(state.devices), Date.now(), historyCache),
    getPage: (id, query, projects) => getPage(state, id, query, projects),
    putPage(id, input, projects) {
      const result = projects ? pending.acceptProjects(state, id, input) : pending.acceptRanges(state, id, input)
      if (result.snapshot) commit(id, { [projects ? 'projectPages' : 'fixedRanges']: result.snapshot })
      return { complete: result.complete }
    },
    settings(kind, input) {
      const document = setting(state, kind, input)
      if (input !== undefined) commit(kind, { syncSettings: document }, 'sync-settings')
      return { ok: true, ...document }
    },
    subscriptions(input) {
      if (input !== undefined) {
        const next = subscriptions(state.subscriptions, input)
        commit(null, { subscriptions: next }, 'subscriptions')
      }
      return { ok: true, ...state.subscriptions }
    },
    close() {
      stream.close()
      db.close()
    },
  }
}
