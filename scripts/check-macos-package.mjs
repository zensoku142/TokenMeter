import { execFileSync } from 'node:child_process'
import { accessSync, constants, existsSync } from 'node:fs'
import { join } from 'node:path'

const contents = join(process.env.CARGO_TARGET_DIR || 'src-tauri/target', 'release/bundle/macos/TokenMeter.app/Contents')
const binary = join(contents, 'MacOS/TokenMeter')
accessSync(binary, constants.X_OK)
if (execFileSync('lipo', ['-archs', binary], { encoding: 'utf8' }).trim() !== 'arm64') {
  throw Error('TokenMeter for Mac requires Apple Silicon (arm64)')
}
if (existsSync(join(contents, 'Resources/tokscale'))) throw Error('Unexpected external collector in application bundle')
for (const notice of ['tokscale-LICENSE.txt', 'token-monitor-LICENSE.txt']) accessSync(join(contents, 'Resources', notice))
