import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as pause } from 'node:timers/promises'

assert.equal(process.env.GITHUB_ACTIONS, 'true')
assert.equal(process.env.RUNNER_OS, 'Linux')
const project = 'tm-' + randomUUID()
const override = join(process.env.RUNNER_TEMP, project + '.yaml')
const secret = randomUUID()
const env = { ...process.env, TOKEN_MONITOR_SECRET: secret, TOKEN_MONITOR_HOST: '127.0.0.1' }
const docker = (...args) => execFileSync('docker', args, { env, encoding: 'utf8', timeout: 300000 }).trim()
const compose = (...args) => docker('compose', '-p', project, '-f', 'sync-hub/compose.yaml', '-f', override, ...args)
writeFileSync(override, `services:
  hub:
    ports: !override
      - target: 17321
        host_ip: 127.0.0.1
        protocol: tcp
`, { flag: 'wx' })

let base
async function api(path, expected = 200, data, token = secret) {
  const response = await fetch(base + '/api/' + path, {
    method: data ? 'POST' : 'GET', body: JSON.stringify(data),
    headers: { authorization: 'Bearer ' + token, 'x-token-monitor-response': 'minimal' },
    signal: AbortSignal.timeout(5000),
  })
  assert.equal(response.status, expected)
  return response.json()
}

async function ready(devices) {
  const address = compose('port', 'hub', '17321')
  assert.match(address, /^127\.0\.0\.1:\d+$/)
  base = 'http://' + address
  let health
  for (let n = 0; n < 60 && !health; n++) {
    try { health = await api('health') } catch { await pause(250) }
  }
  assert.equal(health?.role, 'hub')
  assert.equal(health.deviceCount, devices)
  assert.equal(health.secretRequired, true)
  await api('devices', 401, undefined, 'invalid')
  assert.equal(compose('exec', '-T', 'hub', 'id', '-un'), 'node')
  assert.equal(compose('exec', '-T', 'hub', 'stat', '-c', '%a', '/data/devices.sqlite'), '600')
  compose('exec', '-T', 'hub', 'node', '-e', `
    const { DatabaseSync } = require('node:sqlite')
    const db = new DatabaseSync('/data/devices.sqlite',{readOnly: true})
    const check = require('node:assert/strict')
    check.equal(db.prepare('PRAGMA journal_mode').get().journal_mode, 'wal')
    check.equal(db.prepare('PRAGMA integrity_check').get().integrity_check, 'ok')
    db.close()
    for (const name of ['build','node_modules','test','.env']) check(!require('node:fs').existsSync('/app/' + name))
  `)
}

async function ingest(deviceId, tokens) {
  const payload = { deviceId, allTime: { totalTokens: tokens, clients: { codex: tokens } } }
  assert.deepEqual(await api('ingest', 200, payload), { ok: true, deviceId })
}

try {
  compose('config', '--quiet')
  compose('up', '--build', '--detach')
  await ready(0)
  const id = compose('ps', '-q', 'hub')
  assert.match(id, /^[0-9a-f]+$/)
  assert.equal(docker('inspect', '-f', '{{.HostConfig.RestartPolicy.Name}}', id), 'unless-stopped')
  await ingest('a', 123)
  compose('stop', '-t', '10', 'hub')
  assert.equal(docker('inspect', '-f', '{{.State.ExitCode}}', id), '0')
  compose('start', 'hub')
  await ready(1)
  assert.equal((await api('stats')).periods.allTime.totalTokens, 123)
  console.log('PASS: SIGTERM, non-root node, 0600, WAL, restart and authentication')
  await Promise.all([ingest('a', 222), ingest('b', 333)])
  docker('kill', '--signal=KILL', id)
  compose('up', '--detach', '--force-recreate', '--no-build')
  assert.notEqual(compose('ps', '-q', 'hub'), id)
  await ready(2)
  assert.equal((await api('stats')).periods.allTime.totalTokens, 555)
  console.log('PASS: acknowledged concurrent writes survived SIGKILL and container recreation')
  const current = compose('ps', '-q', 'hub')
  docker('kill', '--signal=INT', current)
  assert.equal(docker('wait', current), '0')
  compose('up', '--detach', '--no-build')
  await ready(2)
  assert.equal((await api('stats')).periods.allTime.totalTokens, 555)
  console.log('PASS: SIGINT, second restart, integrity and data retention')
} finally {
  compose('down', '--volumes')
}
