import { createHash, timingSafeEqual } from 'node:crypto'
import { readdirSync, readFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { gzipSync } from 'node:zlib'
import { capabilities } from './lib/settings.mjs'
import { service } from './lib/service.mjs'
import { failure, maxBytes } from './lib/values.mjs'

const cors = {
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'GET,POST,PUT,DELETE,OPTIONS',
  'access-control-allow-headers': ['authorization', 'content-type', 'x-token-monitor-secret',
    'x-token-monitor-response', 'x-token-monitor-stream', 'x-token-monitor-upload', 'x-token-monitor-fixed-ranges'].join(','),
  'cache-control': 'no-store',
}

function buildId(files) {
  const hash = createHash('sha256')
  for (const path of files) {
    const content = readFileSync(new URL(path, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
    hash.update(path).update('\0').update(content).update('\0')
  }
  return 'sha256:' + hash.digest('hex')
}

// 构建标识来自本服务的文件，版本号独立于旧服务，保留旧客户端识别的健康检查字段。
const modules = readdirSync(new URL('./lib/', import.meta.url)).filter(f => f.endsWith('.mjs')).sort()
const hubBuild = {
  schemaVersion: 1, runtime: 'node-hub',
  coreRevision: 1, coreBuildId: buildId(modules.map(file => './lib/' + file)),
  runtimeRevision: 1, runtimeBuildId: buildId(['./server.mjs', './start.mjs']),
}

function acceptsGzip(header = '') {
  let wildcard = false
  for (const value of header.toLowerCase().split(',')) {
    const [name, ...params] = value.split(';').map(x => x.trim())
    const weight = params.find(s => s.startsWith('q='))
    const quality = weight === undefined ? 1 : Number(weight.slice(2))
    const accepted = quality > 0 && quality <= 1
    if (name === 'gzip') return accepted
    if (name === '*') wildcard = accepted
  }
  return wildcard
}

function json(res, status, value, close = false) {
  const headers = { ...cors, 'content-type': 'application/json; charset=utf-8' }
  let data = Buffer.from(JSON.stringify(value))
  if (data.length >= 1024 && acceptsGzip(res.req.headers['accept-encoding'])) {
    data = gzipSync(data, { level: 1 })
    headers['content-encoding'] = 'gzip'
    headers.vary = 'accept-encoding'
  }
  if (close) {
    res.shouldKeepAlive = false
    headers.connection = 'close'
  }
  res.writeHead(status, { ...headers, 'content-length': data.length })
  res.end(data)
}

async function body(req, kind) {
  let size = 0
  const parts = []
  // 超限后仍需发出 413，不能由迭代器提前销毁连接。
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    size += chunk.length
    if (size > maxBytes) {
      req.resume()
      const message = ['ingest', 'subscriptions'].includes(kind) ? { message: 'Request body too large' } : {}
      throw failure(413, 'payload_too_large', message)
    }
    parts.push(chunk)
  }
  const raw = Buffer.concat(parts, size).toString('utf8')
  if (!raw.trim()) return {}
  try {
    return JSON.parse(raw)
  } catch (error) {
    if (kind === 'projects') throw failure(400, 'invalid_json')
    if (kind === 'ranges') throw failure(400, 'bad_fixed_range_page')
    throw failure(400, 'bad_request', { message: 'Invalid JSON body: ' + error.message })
  }
}

const digest = value => createHash('sha256').update(value).digest()

function authorized(headers, expected) {
  const auth = headers.authorization || ''
  const token = /^bearer /i.test(auth) ? auth.slice(7) : headers['x-token-monitor-secret'] || ''
  return timingSafeEqual(expected, digest(token.trim()))
}

async function dispatch(req, res, hub, expected, deployment) {
  const { method, headers } = req
  if (method === 'OPTIONS') {
    res.writeHead(204, { ...cors, 'content-type': 'text/plain; charset=utf-8' })
    return res.end()
  }
  const { pathname, searchParams } = new URL(req.url, 'http://localhost')
  if (pathname === '/api/health') return json(res, 200, {
    ok: true, role: 'hub', runtime: 'node-hub', deployment, version: 1, hubBuild,
    deviceCount: hub.count(), secretRequired: true, now: new Date().toISOString(),
  })
  if (!authorized(headers, expected)) throw failure(401, 'unauthorized')

  const ok = value => json(res, 200, value)
  const projects = pathname === '/api/all-time-projects'
  if (projects || pathname === '/api/fixed-ranges') {
    const id = searchParams.get('deviceId')
    if (!id) throw failure(400, 'deviceId_required')
    if (method === 'GET') return ok(hub.getPage(id, searchParams, projects))
    if (method === 'PUT') {
      const input = await body(req, projects ? 'projects' : 'ranges')
      return ok(hub.putPage(id, input, projects))
    }
  }
  const settings = /^\/api\/sync\/settings\/(customPricing|modelAliases|limitAccountPresentation)$/.exec(pathname)
  if (method === 'GET') {
    if (settings) return ok(hub.settings(settings[1]))
    switch (pathname) {
      case '/api/stats': return ok(hub.stats())
      case '/api/history': return ok(hub.history())
      case '/api/devices': return ok(hub.devices(searchParams.get('sessions') !== '0'))
      case '/api/stats/stream': return hub.stream.connect(res, headers['x-token-monitor-stream']?.trim())
      case '/api/subscriptions': return ok(hub.subscriptions())
      case '/api/sync/content': return ok(capabilities)
    }
  } else if (method === 'POST') {
    const upload = /^\/api\/ingest(?:\/(delta|compact))?$/.exec(pathname)
    if (upload) return ok(hub.ingest(await body(req, 'ingest'), upload[1], headers))
  } else if (method === 'PUT') {
    if (settings) return ok(hub.settings(settings[1], await body(req, 'settings')))
    const titles = /^\/api\/sync\/titles\/([^/]+)$/.exec(pathname)
    if (titles) return ok(hub.titles(decodeURIComponent(titles[1]), await body(req, 'settings')))
    if (pathname === '/api/v2/subscriptions') return ok(hub.subscriptions(await body(req, 'subscriptions')))
    if (pathname === '/api/subscriptions') {
      throw failure(426, 'client_outdated', { message: 'update Token Monitor on this device to edit subscriptions' })
    }
  } else if (method === 'DELETE' && pathname.startsWith('/api/devices/')) {
    return ok(hub.remove(decodeURIComponent(pathname.slice('/api/devices/'.length))))
  }
  throw failure(404, 'not_found')
}


export function createHub({ dataFile, secret, host = '127.0.0.1', port = 17321, deployment = 'standalone', broadcastDelayMs = 100 }) {
  if (typeof secret !== 'string' || !/^[!-~]{1,512}$/.test(secret)) throw Error('请先设置 TOKEN_MONITOR_SECRET，使用无空格的可打印 ASCII 字符')
  const expected = digest(secret)
  let hub
  let stopping
  const server = createServer((req, res) => {
    if (stopping) return json(res, 503, { error: 'hub_stopping' }, true)
    res.once('finish', () => { if (stopping) server.closeIdleConnections() })
    dispatch(req, res, hub, expected, deployment).catch(error => {
      if (res.headersSent || res.destroyed) return
      if (error.status && error.body) json(res, error.status, error.body, error.status === 413)
      else if (error instanceof URIError) json(res, 400, { error: 'bad_request', message: error.message })
      else json(res, 500, { error: 'internal_error' })
    })
  })

  async function start() {
    if (stopping) throw Error('Hub is stopping')
    if (hub) throw Error('Hub already started')
    hub = service(dataFile, broadcastDelayMs)
    try {
      server.listen(port, host)
      await once(server, 'listening')
    } catch (error) {
      hub.close()
      hub = undefined
      throw error
    }
  }

  function stop() {
    if (stopping) return stopping
    if (!hub) return Promise.resolve()
    hub.stream.close()
    // 已开始读取的请求仍可提交。超时只断开未完成的请求，最后关闭数据库。
    const deadline = setTimeout(() => server.closeAllConnections(), 5000)
    deadline.unref()
    stopping = new Promise((resolve, reject) => {
      server.close(error => error && error.code !== 'ERR_SERVER_NOT_RUNNING' ? reject(error) : resolve())
    }).finally(() => {
      clearTimeout(deadline)
      const current = hub
      hub = undefined
      stopping = undefined
      current.close()
    })
    return stopping
  }

  return { start, stop, server }
}
