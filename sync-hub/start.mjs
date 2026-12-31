import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { createHub } from './server.mjs'

async function serve() {
  const secret = process.env.TOKEN_MONITOR_SECRET?.trim()
  if (!secret || !/^[!-~]{1,512}$/.test(secret)) throw Error('请先设置 TOKEN_MONITOR_SECRET，使用无空格的可打印 ASCII 字符')
  const host = process.env.TOKEN_MONITOR_HOST || '127.0.0.1'
  const port = Number(process.env.TOKEN_MONITOR_PORT || 17321)
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw Error('TOKEN_MONITOR_PORT 无效')
  const dataFile = resolve(process.env.TOKEN_MONITOR_DATA_FILE || join(homedir(), '.tokenmeter-hub', 'devices.sqlite'))
  const hub = createHub({ host, port, secret, dataFile, deployment: 'standalone' })
  await hub.start()
  console.log('TokenMeter Hub  http://' + host + ':' + port)
  for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => {
    hub.stop().catch(() => { process.exitCode = 1 })
  })
}

try {
  // Docker 构建时只检查入口和依赖是否可加载，不打开数据库或监听端口。
  if (!process.argv.includes('--prepare')) await serve()
} catch (error) {
  console.error(error.message)
  process.exitCode = 1
}
