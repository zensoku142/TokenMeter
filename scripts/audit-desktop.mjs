import { spawnSync } from 'node:child_process'
import { build } from 'vite'

// Vue 的依赖树同时包含浏览器、编译器和 SSR。以实际打入 Windows 应用的模块核对告警。
const audit = spawnSync(process.execPath, [process.env.npm_execpath, 'audit', '--omit=dev', '--json'], {
  encoding: 'utf8',
  maxBuffer: 16 * 1024 * 1024,
})
const report = JSON.parse(audit.stdout)
if (!report.vulnerabilities || report.error) throw new Error('npm audit unavailable')
const output = await build({ build: { write: false }, logLevel: 'warn' })
const packages = new Set()
for (const bundle of [output].flat()) {
  for (const chunk of bundle.output) {
    if (chunk.type !== 'chunk') continue
    for (const id of Object.keys(chunk.modules)) {
      const name = id
        .replaceAll('\\', '/')
        .split('/node_modules/')
        .at(-1)
        .match(/^(@[^/]+\/)?[^/]+/)?.[0]
      if (name) packages.add(name)
    }
  }
}
if (!packages.has('@vue/runtime-dom')) throw new Error('Cannot verify frontend runtime dependencies')
for (const [name, item] of Object.entries(report.vulnerabilities)) {
  for (const issue of item.via) {
    if (typeof issue === 'string') continue
    const shipped = packages.has(name)
    console.warn(name, issue.severity, issue.url, shipped ? 'bundled' : 'absent from webview bundle')
    if (shipped && ['critical', 'high'].includes(issue.severity)) process.exitCode = 1
  }
}
