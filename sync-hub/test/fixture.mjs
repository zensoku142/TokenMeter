import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createHub } from '../server.mjs'

export function temp(t) {
  const dir = mkdtempSync(join(tmpdir(), 'tokenmeter-hub-'))
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 3 }))
  return dir
}

export async function fixture(t, filename = '设备 数据.sqlite') {
  const dir = mkdtempSync(join(tmpdir(), 'tokenmeter-hub-'))
  const secret = randomUUID()
  const dataFile = join(dir, filename)
  const hub = createHub({ dataFile, port: 0, secret, broadcastDelayMs: 1 })
  t.after(async () => {
    await hub.stop()
    rmSync(dir, { recursive: true, force: true, maxRetries: 3 })
  })
  await hub.start()

  async function request(path, method = 'GET', data, headers = {}) {
    const url = 'http://127.0.0.1:' + hub.server.address().port + '/api/' + path
    return fetch(url, {
      method, body: typeof data === 'string' ? data : JSON.stringify(data),
      headers: { authorization: 'Bearer ' + secret, 'x-token-monitor-response': 'minimal', ...headers },
      signal: AbortSignal.timeout(15000),
    })
  }
  const get = async path => (await request(path)).json()
  const post = (data, headers) => request('ingest', 'POST', data, headers)
  const put = (path, data) => request(path, 'PUT', data)
  const restart = async () => { await hub.stop(); await hub.start() }
  return { hub, secret, dataFile, request, get, post, put, restart }
}

export function sample(deviceId, totalTokens, updatedAt = new Date().toISOString()) {
  const period = { totalTokens, clients: { codex: totalTokens }, models: { sample: totalTokens } }
  return {
    deviceId, updatedAt, today: period, month: period, allTime: period,
    history: { daily: [{ date: updatedAt.slice(0, 10), tokens: totalTokens }], monthly: [], summary: {} },
  }
}
