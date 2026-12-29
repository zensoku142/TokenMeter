// 直接使用 Token Monitor v0.115.0 的 Node Hub 和 SQLite 存储，不在服务器上启动日志采集。
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, renameSync, rmdirSync } from 'node:fs'
import { createRequire } from 'node:module'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'

const version = '0.115.0'
const sha256 = 'f462e83f052c7b3e4b0d2ccd72bf83a86722b06041ea7e82e97f8d3067efd65f'
const root = join(import.meta.dirname, 'build')
const dir = join(root, 'token-monitor-' + version)

// 只在显式执行本命令时下载固定发行包，校验后解出 Hub 的源码与许可，不运行 npm 安装钩子。
async function prepare() {
  if (!existsSync(join(dir, 'src/hub/server.js'))) {
    const url = 'https://registry.npmjs.org/token-monitor-cli/-/token-monitor-cli-' + version + '.tgz'
    const res = await fetch(url, { signal: AbortSignal.timeout(60000) })
    if (!res.ok) throw Error('Hub download failed, HTTP ' + res.status)
    const input = Buffer.from(await res.arrayBuffer())
    if (createHash('sha256').update(input).digest('hex') !== sha256) throw Error('Hub SHA-256 mismatch')
    mkdirSync(root, { recursive: true })
    const stage = mkdtempSync(join(root, 'hub-'))
    execFileSync('tar', ['-xzf', '-', '-C', stage, 'package/src/hub', 'package/src/shared',
      'package/package.json', 'package/LICENSE'], { input, windowsHide: true })
    renameSync(join(stage, 'package'), dir)
    rmdirSync(stage)
  }
  return createRequire(import.meta.url)(join(dir, 'src/hub/server.js'))
}

async function serve() {
  const secret = process.env.TOKEN_MONITOR_SECRET?.trim()
  if (!secret || !/^[!-~]{1,512}$/.test(secret)) throw Error('请先设置 TOKEN_MONITOR_SECRET，使用无空格的可打印 ASCII 字符')
  const host = process.env.TOKEN_MONITOR_HOST || '127.0.0.1'
  const port = Number(process.env.TOKEN_MONITOR_PORT || 17321)
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw Error('TOKEN_MONITOR_PORT 无效')
  const dataFile = resolve(process.env.TOKEN_MONITOR_DATA_FILE || join(homedir(), '.tokenmeter-hub', 'devices.sqlite'))
  const { createHub } = await prepare()
  const hub = createHub({ host, port, secret, dataFile, deployment: 'standalone' })
  await hub.start()
  console.log('Token Monitor Hub  http://' + host + ':' + port)
  for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => {
    hub.stop().catch(() => { process.exitCode = 1 })
  })
}

try {
  if (process.argv.includes('--prepare')) await prepare()
  else await serve()
} catch (error) {
  console.error(error.message)
  process.exitCode = 1
}
