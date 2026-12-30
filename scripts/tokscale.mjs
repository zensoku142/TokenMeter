// Token Monitor v0.111.0 scripts/vendor/tokscale.json (override).
// https://github.com/Javis603/tokscale/commit/6e969ad0347b04d5c3e7ea3a17a162f284e0e00c
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { accessSync, chmodSync, constants, copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'

const tag = 'token-monitor-6e969ad0'
const dir = 'build/tokscale'
const mac = process.platform === 'darwin'
const file = dir + (mac ? '/tokscale' : '/tokscale.exe')
if (mac && !['aarch64', 'arm64'].includes(process.env.TAURI_ENV_ARCH || process.arch)) {
  throw Error('TokenMeter for Mac requires Apple Silicon (arm64)')
}
const target = mac ? 'darwin-arm64' : 'win32-x64.exe'
const expected = readFileSync('third_party/tokscale/sha256' + (mac ? '-' + target : ''), 'utf8').trim()
const valid = (data) => createHash('sha256').update(data).digest('hex') === expected
const distribute = process.argv.includes('--distribute')

if (process.argv.includes('--check-mac-app')) {
  const contents = 'src-tauri/target/release/bundle/macos/TokenMeter.app/Contents'
  const cli = contents + '/Resources/tokscale'
  accessSync(contents + '/MacOS/TokenMeter', constants.X_OK)
  accessSync(cli, constants.X_OK)
  if (!mac || !valid(readFileSync(cli))) throw Error('Bundled macOS tokscale SHA-256 mismatch')
  execFileSync(cli, ['--version'], { stdio: 'inherit', timeout: 15000 })
  process.exit(0)
}

try {
  if (!mac && (process.platform !== 'win32' || process.arch !== 'x64')) throw Error('Windows x64 or macOS arm64 required')
  if (!existsSync(file) || !valid(readFileSync(file))) {
    const url = 'https://github.com/Javis603/tokscale/releases/download/' + tag + '/tokscale-' + target
    const res = await fetch(url, { signal: AbortSignal.timeout(90000) })
    if (!res.ok) throw Error('HTTP ' + res.status)
    const data = Buffer.from(await res.arrayBuffer())
    if (!valid(data)) throw Error('tokscale SHA-256 mismatch')
    mkdirSync(dir, { recursive: true })
    writeFileSync(file, data)
  }
  if (mac) chmodSync(file, 0o755)
  else if (distribute) {
    mkdirSync('dist/TokenMeter', { recursive: true })
    copyFileSync(file, 'dist/TokenMeter/tokscale.exe')
    copyFileSync('third_party/tokscale/LICENSE', 'dist/TokenMeter/tokscale-LICENSE.txt')
  }
} catch (error) {
  if (distribute || mac) throw error
  console.warn('定制版 tokscale 不可用，开发环境将使用原采集方式。', error.message)
}
