// Token Monitor v0.111.0 (MIT)。只读取界面依赖，不安装或运行上游 Electron 包及其安装脚本。
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'

const commit = 'b260a6546c6abc75343c4a231e85f17b01216620'
const tarHash = '223c2d57e0a5607e83b3a81b6621725f31bc01b10b4591da9ac86cbe99adb8f8'
const sourceHash = '1ac5927c414909cabc1d7bf000d7aae5279bacb4b196121ab3587662fa404217'
const vendor = resolve('third_party/token-monitor')
const patches = join(vendor, 'patches')
const cache = resolve('build/token-monitor')
const originals = join(cache, commit)
const renderer = join(cache, 'src')
const upstream = (file: string) => file.replace('/widget.html', '/index.html')

// 标准 diff -n (RCS) 的行号基于固定原文。删除段只记起点、长度，新增行保持可读。
export function applyChanges(source: string, patch: string) {
  const original = source.match(/[^\n]*\n|[^\n]+$/g) ?? []
  const edits = patch.replaceAll('\r\n', '\n').match(/[^\n]*\n|[^\n]+$/g) ?? []
  const result: string[] = []
  let offset = 0
  for (let i = 0; i < edits.length;) {
    const command = /^([ad])(\d+) ([1-9]\d*)\n$/.exec(edits[i++])
    if (!command) throw Error('Invalid renderer patch')
    const add = command[1] === 'a'
    const start = Number(command[2]) - (add ? 0 : 1)
    const count = Number(command[3])
    if (start < offset || start > original.length || (add ? i + count > edits.length : start + count > original.length))
      throw Error('Renderer patch out of range')
    result.push(...original.slice(offset, start))
    offset = start
    if (add) {
      result.push(...edits.slice(i, i + count))
      i += count
    } else offset += count
  }
  return result.concat(original.slice(offset)).join('')
}

function checkedSources(dir: string, files: string[]) {
  const hash = createHash('sha256')
  const sources = files.map(file => {
    const data = readFileSync(join(dir, upstream(file)))
    hash.update(file).update('\0').update(data).update('\0')
    return data.toString('utf8')
  })
  if (hash.digest('hex') !== sourceHash) throw Error('Token Monitor renderer SHA-256 mismatch')
  return sources
}

async function download() {
  const res = await fetch(`https://codeload.github.com/Javis603/token-monitor/tar.gz/${commit}`,
    { signal: AbortSignal.timeout(180_000) })
  if (!res.ok) throw Error('Token Monitor download failed, HTTP ' + res.status)
  return Buffer.from(await res.arrayBuffer())
}

async function install(files: string[]) {
  const archive = process.env.TOKENMETER_MONITOR_TGZ
  const input = archive ? readFileSync(archive) : await download()
  if (createHash('sha256').update(input).digest('hex') !== tarHash)
    throw Error('Token Monitor archive SHA-256 mismatch')
  mkdirSync(cache, { recursive: true })
  const stage = mkdtempSync(join(cache, 'unpack-'))
  try {
    const paths = files.map(file => `token-monitor-${commit}/src/${upstream(file)}`)
    execFileSync('tar', ['-xzf', '-', '-C', stage, '--strip-components', '2', ...paths], { input, windowsHide: true })
    const sources = checkedSources(stage, files)
    if (!existsSync(originals)) renameSync(stage, originals)
    return sources
  } finally {
    rmSync(stage, { recursive: true, force: true })
  }
}

export async function prepareRenderer() {
  const files = readFileSync(join(patches, 'files.txt'), 'utf8').trim().split(/\r?\n/)
  const sources = existsSync(originals) ? checkedSources(originals, files) : await install(files)
  for (const [i, file] of files.entries()) {
    const patch = join(patches, file + '.rcs')
    let code = existsSync(patch) ? applyChanges(sources[i], readFileSync(patch, 'utf8')) : sources[i]
    // 小窗模板以原始字符串嵌入。保留 Windows 旧工作区的换行，避免发布包产生整段无效差异。
    if (process.platform === 'win32' && file.endsWith('/widget.html')) code = code.replaceAll('\n', '\r\n')
    const output = join(renderer, file)
    if (existsSync(output) && readFileSync(output, 'utf8') === code) continue
    mkdirSync(dirname(output), { recursive: true })
    writeFileSync(output, code)
  }
  // 样式表里的相对 URL 和本地组件共用随仓库分发的图标。
  for (const icons of ['src/electron/renderer/icons', 'assets/icons'])
    cpSync(join(vendor, icons), join(cache, icons), { recursive: true })
  return renderer
}
