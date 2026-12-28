// Token Monitor v0.111.0 scripts/vendor/tokscale.json (override, Windows x64).
// https://github.com/Javis603/tokscale/commit/6e969ad0347b04d5c3e7ea3a17a162f284e0e00c
import { createHash } from 'node:crypto'
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'

const tag = 'token-monitor-6e969ad0'
const dir = 'build/tokscale'
const file = dir + '/tokscale.exe'
const expected = readFileSync('third_party/tokscale/sha256', 'utf8').trim()
const valid = (data) => createHash('sha256').update(data).digest('hex') === expected
const distribute = process.argv.includes('--distribute')

try {
  if (process.platform !== 'win32' || process.arch !== 'x64') throw Error('Windows x64 required')
  if (!existsSync(file) || !valid(readFileSync(file))) {
    const url = 'https://github.com/Javis603/tokscale/releases/download/' + tag + '/tokscale-win32-x64.exe'
    const res = await fetch(url, { signal: AbortSignal.timeout(90000) })
    if (!res.ok) throw Error('HTTP ' + res.status)
    const data = Buffer.from(await res.arrayBuffer())
    if (!valid(data)) throw Error('tokscale SHA-256 mismatch')
    mkdirSync(dir, { recursive: true })
    writeFileSync(file, data)
  }
  if (distribute) {
    mkdirSync('dist/TokenMeter', { recursive: true })
    copyFileSync(file, 'dist/TokenMeter/tokscale.exe')
    copyFileSync('third_party/tokscale/LICENSE', 'dist/TokenMeter/tokscale-LICENSE.txt')
  }
} catch (error) {
  if (distribute) throw error
  console.warn('定制版 tokscale 不可用，开发环境将使用原采集方式。', error.message)
}
