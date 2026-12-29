// 工具、模型和额度的标记可能不同。只使用构建时已登记的本地图标，外部设备 ID 不参与拼接 URL。
const icons = import.meta.glob<string>([
  '../../third_party/token-monitor/assets/icons/*.svg',
  '!../../third_party/token-monitor/assets/icons/os-*.svg',
], { eager: true, query: '?url', import: 'default' })
const files = new Map(Object.entries(icons).map(([path, url]) => [path.slice(path.lastIndexOf('/') + 1, -4), url]))
const names = new Map(Object.entries({
  openai: 'codex', nayuto: 'thirdparty', hermes: 'hermes-agent', mimo: 'xiaomi', muse: 'meta',
  mcode: 'minimax', zcode: 'zai', zaiteam: 'zai', factory: 'droid', grok: 'xai', xai: 'grok',
}))

export function brandMark(id?: string, role: 'tool' | 'model' | 'limit' | 'settings' = 'tool') {
  if (!id) return
  if (id === 'token-monitor') return { class: 'row-icon-token-monitor' }
  const cli = id === 'gemini' && (role === 'tool' || role === 'settings')
  const name = cli ? 'gemini-cli' : id === 'grok' && role === 'limit' ? 'grok' : names.get(id) || id
  const src = files.get(name)
  if (!src) return
  const image = 'url("' + src + '")'
  return {
    class: 'row-icon-' + id,
    style: cli && role === 'tool' ? { background: image + ' center/contain no-repeat' } : { maskImage: image },
  }
}
