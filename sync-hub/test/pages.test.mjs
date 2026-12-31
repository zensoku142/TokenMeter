import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createHash } from 'node:crypto'
import { fixture, sample } from './fixture.mjs'

test('all-time project pages require the advertised digest and become visible together', async t => {
  const { post, put, get, restart } = await fixture(t)
  const url = 'all-time-projects?deviceId=d'
  const rows = [['a', { totalTokens: 4 }], ['b', { totalTokens: 7 }]]
  const revision = createHash('sha256').update(JSON.stringify(rows)).digest('hex')
  const device = { ...sample('d', 11), allTimeProjectsOmitted: true, allTimeProjectsRevision: revision }
  const page = index => ({ revision, pageCount: 2, page: index, rows: [rows[index]] })
  assert.equal((await put(url, page(0))).status, 409)
  await post(device)
  assert.equal((await put(url, page(1))).status, 409)
  assert.deepEqual(await (await put(url, page(0))).json(), { complete: false })
  assert.equal((await get(url)).error, 'project_page_unavailable')
  assert.equal((await put(url, { ...page(1), rows: [['b', { totalTokens: 9 }]] })).status, 400)
  assert.equal((await get(url)).error, 'project_page_unavailable')
  await put(url, page(0))
  assert.deepEqual(await (await put(url, page(1))).json(), { complete: true })
  await restart()
  assert.deepEqual(await get(url), { revision, pageCount: 2 })
  assert.deepEqual(await get(url + '&page=1&revision=' + revision), { rows: [rows[1]] })
  assert.equal((await get('stats')).allTimeProjectRevisions.d, revision)
  await post({ ...device, projectsEnabled: false })
  assert.equal((await get(url)).error, 'project_page_unavailable')
})

test('daily pages reconstruct legacy views, reject partial and retired observations, and scrub session text', async t => {
  const { post, put, get, restart, request } = await fixture(t)
  const url = 'fixed-ranges?deviceId=d'
  const day = '2026-12-30'
  const observedAt = day + 'T16:50:00Z'
  const device = {
    ...sample('d', 7, observedAt),
    periodWindows: { today: { key: day, endsAt: '2026-12-31T00:00:00Z' } },
  }
  const headers = { 'x-token-monitor-upload': '1', 'x-token-monitor-fixed-ranges': '1' }
  const first = await (await post(device, headers)).json()
  assert.equal(first.fixedRangeRevision, null)
  const revision = 'abcde12345678901'
  const ranges = {}
  for (let index = 0; index < 31; index++) {
    const date = new Date(Date.parse(day) - (30 - index) * 86400000).toISOString().slice(0, 10)
    const hasPage = index >= 29
    ranges[date] = {
      start: date, end: date, firstPage: index === 30 ? 1 : 0, pageCount: +hasPage,
      projects: 0, sessions: +hasPage, totals: { totalTokens: hasPage ? 7 : 0 },
    }
  }
  const detail = day => [day, 'sessions', 'codex:s', { client: 'codex', sessionId: 's', totalTokens: 7, title: 'private title' }]
  const batch = {
    observedAt, revision, firstPage: 0,
    pages: [{ ranges, rows: [detail('2026-12-29')], totalPages: 2 }, { rows: [detail(day)] }],
  }
  const patch = { deviceId: 'd', patch: [], baseRevision: first.upload.revision }
  assert.equal((await request('ingest/compact', 'POST', patch)).status, 409)
  const page = { ...batch.pages[0], revision, observedAt, page: 0 }
  assert.deepEqual(await (await put(url, page)).json(), { complete: false })
  assert.equal((await get(url)).error, 'not_found')
  assert.deepEqual(await (await put(url, batch)).json(), { complete: true })
  assert.equal((await request('ingest/compact', 'POST', patch)).status, 200)
  assert.equal((await get(url)).ranges.last7.totals.totalTokens, 14)
  assert.equal((await get(url + '&daily=1')).ranges[day].sessions, 1)
  const rows = await get(url + '&daily=1&revision=' + revision + '&page=1')
  assert.equal(rows.rows[0][3].title, '')
  const update = {
    revision: 'abcde12345678902', baseRevision: revision, observedAt, firstPage: 0,
    pages: [{ totalPages: 2, indexDelta: { baseRevision: revision, patch: [] },
      delta: { baseRevision: revision, basePage: 0, upsert: [], remove: [] } }, 1],
  }
  assert.equal((await put(url, update)).status, 200)
  assert.equal((await put(url, batch)).status, 409)
  await restart()
  assert.equal((await get(url)).revision, update.revision)
  assert.equal((await get(url + '&daily=1&page=1&revision=' + revision)).error, 'fixed_range_revision_mismatch')
  await post({ ...device, updatedAt: '2026-12-30T15:00:00Z' })
  assert.equal((await get(url)).error, 'not_found')
  assert.equal((await put(url, batch)).status, 409)
})
