import { test } from 'node:test'
import { EventEmitter } from 'node:events'
import assert from 'node:assert/strict'
import { LiveStats } from '../lib/events.mjs'
import { applyChanges } from '../lib/changes.mjs'
import { fixture, sample } from './fixture.mjs'

async function events(request, version) {
  const response = await request('stats/stream', 'GET', undefined, { 'x-token-monitor-stream': version })
  assert.equal(response.headers.get('content-type'), 'text/event-stream')
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader()
  let buffer = ''
  return {
    async next() {
      while (!buffer.includes('\n\n')) {
        const { value, done } = await reader.read()
        assert.equal(done, false)
        buffer += value
      }
      const end = buffer.indexOf('\n\n')
      const data = buffer.slice(0, end).split('\ndata: ')[1]
      buffer = buffer.slice(end + 2)
      return JSON.parse(data)
    },
    close: () => reader.cancel(),
  }
}

test('legacy, v3 and v4 readers can share a stream and reconnect without a shared baseline', async t => {
  const { request, post, get } = await fixture(t)
  const current = await events(request, '4')
  const old = await events(request, '1')
  const previous = await events(request, '3')
  try {
    const start = await current.next()
    assert.equal(start.revision, 0)
    assert.equal((await old.next()).reason, 'snapshot')
    assert.equal((await previous.next()).reason, 'snapshot')
    const input = sample('one', 2)
    await post(input)
    const a = await current.next()
    assert.equal(a.revision, 1)
    assert.equal((await old.next()).type, 'stats')
    assert.equal((await previous.next()).type, 'stats')
    await post(input)
    const b = await current.next()
    assert.equal(b.type, 'freshness')
    assert.equal(b.baseRevision, a.revision)
    assert.equal((await old.next()).type, 'stats')
    assert.equal((await previous.next()).type, 'freshness')
    const another = await events(request, '4')
    try {
      assert.equal((await another.next()).revision, undefined)
      await post(sample('one', 8, input.updatedAt))
      const change = await current.next()
      assert.equal(change.type, 'delta')
      assert.equal(change.baseRevision, b.revision)
      const next = applyChanges(a.stats || applyChanges(start.stats, a.patch), change.patch)
      assert.equal(next.periods.allTime.totalTokens, 8)
      const full = await another.next()
      assert.equal(full.type, 'stats')
      assert.equal(full.revision, change.revision)
      assert.deepEqual(full.stats.periods, (await get('stats')).periods)
      await request('devices/one', 'DELETE')
      const removed = await current.next()
      assert.equal(removed.reason, 'delete')
      assert.equal(removed.stats.devices.length, 0)
    } finally {
      await another.close()
    }
  } finally {
    await Promise.all([current.close(), old.close(), previous.close()])
  }
})

test('a blocked reader skips excess frames then resumes from a complete snapshot', () => {
  let n = 0
  const stream = new LiveStats(() => ({ devices: [], periods: {}, limits: {}, n: n++ }), 1)
  const response = new EventEmitter()
  const received = []
  response.writeHead = () => {}
  response.end = () => {}
  response.writableLength = 1
  response.write = chunk => {
    received.push(JSON.parse(chunk.split('data: ')[1]))
    return received.length > 1
  }
  try {
    stream.connect(response, '4')
    response.writableLength += 1024 * 1024
    stream.publish('ingest')
    stream.publish('ingest')
    assert.equal(received.length, 1)
    response.writableLength = 0
    response.emit('drain')
    assert.equal(received.length, 2)
    assert.equal(received[1].stats.n, 2)
    assert.equal(received[1].revision, 2)
    stream.publish('ingest')
    assert.equal(received[2].revision, 3)
  } finally {
    stream.close()
  }
})
