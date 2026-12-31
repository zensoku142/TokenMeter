import assert from 'node:assert/strict'
import { test } from 'node:test'
import { DatabaseSync } from 'node:sqlite'
import { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { createHub } from '../server.mjs'
import { fixture, sample, temp } from './fixture.mjs'

test('prepare only loads local modules and startup rejects unsafe configuration before opening storage', t => {
  const file = join(temp(t), 'unused.sqlite')
  const start = fileURLToPath(new URL('../start.mjs', import.meta.url))
  const run = (secret, port, ...args) => spawnSync(process.execPath, [start, ...args], {
    encoding: 'utf8', timeout: 8000,
    env: { ...process.env, TOKEN_MONITOR_HOST: '127.0.0.1', TOKEN_MONITOR_PORT: port, TOKEN_MONITOR_SECRET: secret,
      TOKEN_MONITOR_DATA_FILE: file },
  })
  assert.equal(run('', '0', '--prepare').status, 0)
  for (const secret of ['', 'bad key', '非 ASCII', 'x'.repeat(513)]) {
    const result = run(secret, '0')
    assert.equal(result.status, 1)
    assert.match(result.stderr, /TOKEN_MONITOR_SECRET/)
  }
  for (const port of ['0', '-1', '65536', '1.1']) assert.match(run('test', port).stderr, /TOKEN_MONITOR_PORT/)
  assert.equal(existsSync(file), false)
})

test('health, authentication precedence, CORS, encoding and exact byte limit', async t => {
  const { request, secret, post, get } = await fixture(t)
  const bad = { authorization: 'Bearer incorrect', 'x-token-monitor-secret': secret }
  const health = await (await request('health', 'GET', undefined, bad)).json()
  assert.equal(health.secretRequired, true)
  assert.equal(health.role, 'hub')
  assert.equal(health.deviceCount, 0)
  assert.match(health.hubBuild.coreBuildId, /^sha256:[0-9a-f]{64}$/)
  assert.equal((await request('devices', 'GET', undefined, bad)).status, 401)
  assert.equal((await request('devices', 'GET', undefined, { ...bad, authorization: '' })).status, 200)
  assert.equal((await request('ingest', 'OPTIONS', undefined, bad)).status, 204)
  assert.deepEqual(await get('unknown'), { error: 'not_found' })
  assert.equal((await post('{bad')).status, 400)
  assert.equal((await post({})).status, 400)
  const json = JSON.stringify(sample('本地', 7))
  const exact = json + ' '.repeat(2 * 1024 * 1024 - Buffer.byteLength(json))
  assert.deepEqual(await (await post(exact)).json(), { ok: true, deviceId: '本地' })
  assert.equal((await post(exact + ' ')).status, 413)
  assert.equal((await request('stats', 'GET', undefined, { 'accept-encoding': 'gzip' })).headers.get('content-encoding'), 'gzip')
  assert.equal((await request('stats', 'GET', undefined, { 'accept-encoding': '*, gzip;q=0' })).headers.get('content-encoding'), null)
})

for (const file of ['hub.sqlite', 'hub.json']) {
  test(file + ' persists replacements, deletions and concurrent uploads through restart', async t => {
    const { post, get, request, restart, dataFile, secret } = await fixture(t, file)
    const at = new Date()
    const id = 'laptop/一'
    const values = await Promise.all(Array.from({ length: 16 }, (_, i) => post(sample('peer-' + i, i + 1))))
    assert(values.every(response => response.status === 200))
    for (const tokens of [20, 20, 35]) await post(sample(id, tokens))
    const older = sample(id, 12, new Date(at.valueOf() - 20000).toISOString())
    older.allTime = { ...older.allTime, sessions: [{ client: 'codex', sessionId: 'id', totalTokens: 12,
      title: 'not-for-storage', preview: 'not-for-storage' }] }
    await post(older)
    await post({ deviceId: id, limitsOnly: true, limits: { providers: [{ provider: 'codex', status: 'ok' }] } })
    await restart()
    assert.equal((await get('stats')).periods.allTime.totalTokens, 148)
    const published = (await get('devices?sessions=0')).devices.find(item => item.deviceId === id)
    assert(!Object.hasOwn(published.periods.allTime, 'sessions'))
    assert(!Object.hasOwn(published, 'fixedRangeObservedAt'))
    assert.equal(published.updatedAt, older.updatedAt)
    const raw = JSON.stringify(await get('devices'))
    assert(!raw.includes('not-for-storage') && !raw.includes(secret))
    assert.deepEqual(await (await request('devices/' + encodeURIComponent(id), 'DELETE')).json(), { ok: true, deviceId: id })
    await restart()
    assert.equal((await get('stats')).periods.allTime.totalTokens, 136)
    assert.equal((await get('health')).deviceCount, 16)
    if (process.platform !== 'win32') assert.equal(statSync(dataFile).mode & 0o077, 0)
  })
}

test('a failed database transaction cannot advance the visible state', async t => {
  const { post, get, restart, dataFile } = await fixture(t)
  await post(sample('desktop', 33))
  const db = new DatabaseSync(dataFile)
  try {
    db.exec("CREATE TRIGGER fail_update BEFORE UPDATE ON hub_records BEGIN SELECT RAISE(ABORT,'test failure'); END")
    assert.equal((await post(sample('desktop', 55))).status, 500)
    assert.equal((await get('stats')).periods.allTime.totalTokens, 33)
    db.exec('DROP TRIGGER fail_update')
  } finally {
    db.close()
  }
  await restart()
  assert.equal((await get('stats')).periods.allTime.totalTokens, 33)
  assert.equal((await post(sample('desktop', 66))).status, 200)
  assert.equal((await get('stats')).periods.allTime.totalTokens, 66)
})

test('invalid stores are not silently overwritten', async t => {
  const dir = temp(t)
  for (const file of ['broken.json', 'broken.sqlite']) {
    const dataFile = join(dir, file)
    writeFileSync(dataFile, 'invalid snapshot')
    const hub = createHub({ dataFile, port: 0, secret: 'test' })
    await assert.rejects(hub.start())
    assert.equal(readFileSync(dataFile, 'utf8'), 'invalid snapshot')
  }
})


test('settings and subscriptions reject stale writes and keep their own revision schemes', async t => {
  const { get, put, restart } = await fixture(t)
  const key = 'sync/settings/customPricing'
  const update = inputPerM => ({ baseRevision: 0, value: [{ modelId: 'model-a', inputPerM }] })
  const pair = await Promise.all([put(key, update(2)), put(key, update(3))])
  assert.deepEqual(pair.map(result => result.status).sort(), [200, 409])
  assert.equal((await get(key)).revision, 1)
  assert.equal((await put('sync/titles/one', { enabled: true })).status, 403)
  assert.equal((await put('subscriptions', { subscriptions: [] })).status, 426)
  const plan = { id: 'a', provider: 'custom', startDate: '2026-01-01', currency: 'CNY', amountMinor: 130 }
  const saved = await (await put('v2/subscriptions', { subscriptions: [plan] })).json()
  assert.equal(saved.subscriptions[0].periods[0].amountMinor, 130)
  assert.equal((await put('v2/subscriptions', { subscriptions: [] })).status, 409)
  assert.equal((await put('v2/subscriptions', { baseUpdatedAt: saved.updatedAt, subscriptions: [{ currency: 'BAD' }] })).status, 400)
  await restart()
  assert.deepEqual(await get('subscriptions'), saved)
  assert.equal((await get('stats')).syncSettingsRevisions.customPricing, 1)
  assert.equal((await get('stats')).subscriptionsUpdatedAt, saved.updatedAt)
})

test('upload patches validate ownership, size and revision and are discarded after a restart', async t => {
  const { post, get, request, restart } = await fixture(t)
  const payload = sample('one', 24)
  const base = await (await post(payload, { 'x-token-monitor-upload': '1' })).json()
  const edit = (patch, baseRevision = base.upload.revision) =>
    request('ingest/delta', 'POST', { deviceId: 'one', baseRevision, patch })
  assert.equal((await edit([{ op: 'replace', path: '/deviceId', value: 'two' }])).status, 400)
  assert.equal((await edit([{ op: 'add', path: '/__proto__/x', value: 'invalid' }])).status, 400)
  assert.equal((await edit([{ op: 'add', path: '/x', value: 'a'.repeat(2097000) }])).status, 413)
  assert.equal((await edit([], 'stale')).status, 409)
  const change = [{ op: 'replace', path: '/allTime/totalTokens', value: 36 }]
  const updated = await (await edit(change)).json()
  assert.notEqual(updated.upload.revision, base.upload.revision)
  assert.equal((await edit(change)).status, 409)
  await restart()
  assert.equal((await edit([], updated.upload.revision)).status, 409)
  assert.equal((await get('stats')).periods.allTime.totalTokens, 36)
})
