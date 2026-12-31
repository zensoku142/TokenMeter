import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { basename, join, resolve } from 'node:path'

function run(exe, args, options = {}) {
  const result = spawnSync(exe, args, { stdio: 'inherit', windowsHide: true, ...options })
  if (result.error) throw result.error
  if (result.status !== 0) throw new Error(basename(exe) + ' exited with ' + result.status)
}

function smoke(exe) {
  // Release 使用 Windows 子系统，显式等待进程退出，超时也视为失败。
  run(resolve(exe), ['--smoke-test'], {
    timeout: 45000,
    env: { ...process.env, TOKENMETER_E2E_DISABLE_CREDENTIALS: '1' },
  })
}

if (process.argv[2] === '--smoke') {
  smoke(process.argv[3])
} else {
  const { version } = JSON.parse(readFileSync('package.json', 'utf8'))
  const cargoVersion = readFileSync('src-tauri/Cargo.toml', 'utf8').match(/^version = "(.+)"$/m)?.[1]
  if (cargoVersion !== version) throw new Error('Version mismatch between Cargo and npm')
  const dir = 'dist/TokenMeter'
  mkdirSync(dir, { recursive: true })
  const exe = join(dir, 'TokenMeter.exe')
  copyFileSync('src-tauri/target/release/TokenMeter.exe', exe)
  copyFileSync('third_party/tokscale/LICENSE', join(dir, 'tokscale-LICENSE.txt'))
  smoke(exe)
  const compiler =
    [
      process.env.ISCC,
      join(process.env['ProgramFiles(x86)'] || '', 'Inno Setup 6', 'ISCC.exe'),
      join(process.env.LOCALAPPDATA || '', 'Programs', 'Inno Setup 6', 'ISCC.exe'),
    ].find((file) => file && existsSync(file)) || 'ISCC.exe'
  run(compiler, ['/DMyAppVersion=' + version, 'packaging/installer/TokenMeter.iss'])
  const name = 'TokenMeter-Setup-v' + version + '-x64.exe'
  const hash = createHash('sha256')
    .update(readFileSync(join('dist-installer', name)))
    .digest('hex')
  writeFileSync('dist-installer/SHA256SUMS.txt', hash + ' *' + name + '\n')
}
