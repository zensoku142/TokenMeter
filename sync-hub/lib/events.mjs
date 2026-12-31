import { differences } from './changes.mjs'
import { dictionary, entries } from './values.mjs'

const frame = (type, event) => 'event: ' + type + '\ndata: ' + JSON.stringify(event) + '\n\n'
const stamp = () => new Date().toISOString()

// 只有时钟变化时，v3/v4 可沿用原数据。单独提取允许变化的字段，额度本身的更新时间仍属于业务内容。
function clocks(row) {
  const values = {}
  const periods = {}
  for (const [period, usage] of entries(row.periods)) {
    const sessions = dictionary()
    for (const [id, session] of entries(usage.sessions)) {
      const activity = session.liveActivity
      if (!activity?.observedAt) {
        sessions[id] = session
        continue
      }
      (values[period] ??= dictionary())[id] = activity.observedAt
      sessions[id] = { ...session, liveActivity: { ...activity, observedAt: true } }
    }
    periods[period] = { ...usage, sessions }
  }
  return { periods, times: Object.keys(values).length ? { sessionActivityObservedAt: values } : {} }
}

function snapshot(stats) {
  const { periods, times } = clocks(stats)
  const { updatedAt, devices, limits, ...rest } = stats
  const stable = { ...rest, periods, limits: { ...limits, updatedAt: undefined }, devices: [] }
  const refresh = { updatedAt, staleAfterMs: stats.staleAfterMs, ...times, limits: { updatedAt: limits.updatedAt }, devices: [] }
  for (const device of devices) {
    const { updatedAt, receivedAt, ageMs, ...fields } = device
    const { periods, times } = clocks(device)
    const change = { deviceId: device.deviceId, updatedAt, receivedAt, ageMs, stale: device.stale, ...times }
    if (fields.clientHealth?.observedAt) {
      change.clientHealthObservedAt = fields.clientHealth.observedAt
      fields.clientHealth = { ...fields.clientHealth, observedAt: true }
    }
    stable.devices.push({ ...fields, periods })
    refresh.devices.push(change)
  }
  return { stats, refresh, key: JSON.stringify(stable) }
}

function full(data, reason, at, revision, event = 'stats') {
  return frame(event, { type: 'stats', reason, stats: data, at, revision })
}

export class LiveStats {
  #connections = new Set()
  #timer
  #last
  #version = 0

  constructor(read, delay) {
    this.read = read
    this.delay = delay
  }

  #clear() {
    clearTimeout(this.#timer)
    this.#timer = undefined
  }

  close() {
    this.#clear()
    for (const client of this.#connections) client.end()
    this.#connections.clear()
    this.#last = undefined
  }

  queue() {
    if (this.#connections.size && !this.#timer) this.#timer = setTimeout(() => this.publish('ingest'), this.delay)
  }

  publish(reason) {
    this.#clear()
    if (!this.#connections.size) return
    const next = snapshot(this.read())
    const previous = this.#last
    const at = stamp()
    const baseRevision = this.#version
    const revision = ++this.#version
    const delta = Array.from(this.#connections).some(c => c.version === '4')
    const all = full(next.stats, reason, at, delta ? revision : undefined)
    let update
    let legacy
    if (reason === 'ingest' && previous) {
      if (previous.key === next.key) {
        const event = { type: 'freshness', reason, at, stats: next.refresh }
        legacy = frame('freshness', event)
        if (delta) update = frame('freshness', { ...event, baseRevision, revision })
      } else if (delta) {
        const patch = differences(previous.stats, next.stats)
        const change = frame('delta', { type: 'delta', reason, at, revision, baseRevision, patch })
        if (Buffer.byteLength(change) < Buffer.byteLength(all)) update = change
      }
    }
    this.#last = next
    for (const peer of this.#connections) {
      const incremental = peer.version === '4' && peer.revision === baseRevision ? update : undefined
      const message = incremental || (peer.version === '3' && legacy) || all
      if (peer.send(message) && peer.version === '4') peer.revision = revision
    }
  }

  connect(response, version) {
    const stats = this.read()
    const first = !this.#connections.size
    if (first) this.#last = snapshot(stats)
    response.writeHead(200, {
      'content-type': 'text/event-stream', 'cache-control': 'no-cache, no-transform',
      connection: 'keep-alive', 'x-accel-buffering': 'no',
    })
    // 新连接读到的快照可能晚于上一次群发。没有相同的起始版本时，先推一次全量。
    const peer = {
      version, revision: first && version === '4' ? this.#version : undefined,
      send, end: () => { cleanup(); response.end() },
    }
    let budget = 0
    let skipped = false
    const heartbeat = setInterval(() => { if (!budget) send(': hb\n\n') }, 30000)
    const cleanup = () => {
      clearInterval(heartbeat)
      response.off('drain', resume)
      this.#connections.delete(peer)
      if (!this.#connections.size) {
        this.#last = undefined
        this.#clear()
      }
    }
    const resume = () => {
      budget = 0
      if (!skipped || !this.#last) return
      skipped = false
      peer.revision = version === '4' ? this.#version : undefined
      send(full(this.#last.stats, 'snapshot', stamp(), peer.revision))
    }
    function send(message) {
      // 单个慢连接只允许再缓冲 1 MiB。超过后跳帧，等可写时发最新的完整快照。
      if (skipped || (budget && response.writableLength + Buffer.byteLength(message) > budget)) {
        skipped = true
        return false
      }
      try {
        if (!response.write(message) && !budget) {
          budget = response.writableLength + 1024 * 1024
          response.once('drain', resume)
        }
        return true
      } catch {
        cleanup()
        return false
      }
    }
    this.#connections.add(peer)
    response.once('error', cleanup)
    response.once('close', cleanup)
    send(full(stats, 'snapshot', stamp(), peer.revision, 'snapshot'))
  }
}
