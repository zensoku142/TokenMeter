import { test } from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { service } from '../lib/service.mjs'
import { historyFields, historyOf, revision } from '../lib/history.mjs'
import { sample, temp } from './fixture.mjs'

const midnight = Date.parse('2024-03-01T00:00:00+08:00')
const stamp = ms => new Date(ms).toISOString()
const minimal = { 'x-token-monitor-response': 'minimal' }

test('legacy revision bytes survive JSON escapes, numeric boundaries and reordered keys', () => {
  const data = [undefined, null, 123, -0, 1e-10, 1e25, NaN, Infinity, 1.2345678901234567]
  const inner = { '原始😀': true, 123: 'x\ny', 3: false }
  const reversed = row => Object.fromEntries(Object.entries(row).reverse())
  // 版本值由修改前的服务生成，数字键按字符串排序。
  for (const fields of [inner, reversed(inner)]) {
    const value = { data, 'quote"key': fields, gone: undefined }
    for (const v of [value, reversed(value), JSON.parse(JSON.stringify(value))]) {
      assert.equal(revision(v), 'a014ce518449656d')
    }
  }
  const wide = Object.fromEntries(Array.from({ length: 192 }, (_, i) => ['key-' + i, i]))
  assert.equal(revision([wide, wide]), revision([reversed(wide), wide]))
})

test('explicit zero and missing classification stay distinct at each level of the legacy protocol', () => {
  for (const available of [true, false, undefined]) for (const cache of [0, 7]) {
    for (const output of [0, 3]) for (const unknown of [undefined, 0, 1]) {
      const usage = { tokens: 12, cacheReadTokens: cache, outputTokens: output }
      if (unknown !== undefined) usage.unclassifiedTokens = unknown
      const row = { ...usage, date: '2024-02-29', perClient: { 'antigravity-cli': usage }, perModel: { m: usage } }
      if (available !== undefined) row.tokenComponentsAvailable = available
      const device = { history: { daily: [row] }, periodWindows: { today: { key: row.date, endsAt: stamp(midnight) } } }
      const [day] = historyOf([device, device], midnight - 1).daily
      for (const part of [day, day.perClient.antigravity, day.perModel.m]) {
        const expected = unknown ?? (part === day && available ? 0 : usage.tokens)
        assert.equal(part.tokens, 24)
        assert.equal(part.unclassifiedTokens, 2 * expected, JSON.stringify(row))
        if (unknown !== undefined) {
          assert.ok((part.cacheReadTokens || 0) + (part.outputTokens || 0) + part.unclassifiedTokens <= part.tokens)
        }
      }
    }
  }
})

test('monthly summaries use legacy client counts or an explicit total once per device', () => {
  for (const parts of [true, false]) for (const explicit of [true, false]) {
    const month = { month: '2024-02', tokens: 11, perClient: { codex: { tokens: 11 } } }
    if (parts) month.perClient.codex.messages = 7
    if (explicit) month.messages = 7
    const device = { history: { monthly: [month] } }
    const { summary } = historyOf([device, device], midnight)
    assert.equal(summary.messages, parts || explicit ? 14 : 0)
  }
  const item = messages => ({ history: { monthly: [{ month: '2024-02', messages, perClient: { a: { messages: 7 } } }] } })
  for (const counts of [[0, 3, undefined], [3, undefined, 0], [undefined, 0, 3]]) {
    assert.equal(historyOf(counts.map(item), midnight).summary.messages, 10)
  }
})

test('one invalid historical row cannot hide other dates or break the next stats request', () => {
  const good = { date: '2024-02-29', tokens: 8, perModel: { missing: null, m: { tokens: 8 } } }
  for (const bad of [null, 0, {}, { date: 123 }, { month: false }, { date: '2024-02-30', month: '2024-13' },
    { date: '!', tokens: 1 }]) {
    const d = { history: { daily: [bad, good, bad], monthly: [bad, { month: '2024-02', tokens: 8 }],
      dailyTotals: [bad, good], summary: { activeDaysComplete: true } } }
    const result = historyOf([d], midnight)
    assert.deepEqual(result.daily.map(row => row.tokens), [8])
    assert.equal(result.summary.totalTokens, 8)
    assert.equal(result.summary.favoriteModel, 'm')
    assert.equal(result.summary.activeDays, 1)
    assert.equal(result.summary.activeDaysComplete, false)
  }
})

// 大小相同、时间相同的替换也要失效。跨日、过期、回拨不能沿用上一轮的窗口和在线状态。
test('stats and history match a cold read through publication, clock changes and deletion', t => {
  let now = midnight - 1
  t.mock.method(Date, 'now', () => now)
  const hub = service(join(temp(t), 'clock.json'), 1)
  t.after(() => hub.close())
  function check() {
    const records = hub.devices(true).devices
    const full = historyOf(records, now)
    const fields = historyFields(records, now)
    for (let i = 0; i < 2; i++) {
      const stats = hub.stats()
      assert.deepEqual(hub.history(), full)
      assert.equal(stats.updatedAt, stamp(now))
      for (const key of Object.keys(fields)) assert.deepEqual(stats[key], fields[key])
      for (const item of stats.devices) {
        assert.equal(item.ageMs, now - Date.parse(item.receivedAt))
        assert.equal(item.stale, item.ageMs > 600000)
      }
      assert.equal(stats.periods.today.totalTokens, now >= midnight ? 0 : full.summary.totalTokens)
    }
  }
  for (const [id, n] of [['a', 3], ['b', 9], ['a', 7], ['a', 7]]) {
    const value = sample(id, n, stamp(midnight - 1000))
    value.periodWindows = { today: { key: '2024-02-29', endsAt: stamp(midnight) } }
    value.history.monthly = [{ month: '2024-02', tokens: n }]
    hub.ingest(value, '', minimal)
    const received = Date.parse(hub.stats().devices[0].receivedAt)
    for (now of [midnight - 1, midnight, midnight + 1, received + 600000, received + 600001, midnight - 1]) check()
  }
  for (const id of ['a', 'b']) {
    hub.remove(id)
    check()
  }
})
