// 这里处理旧设备上报的数字和标识，未知字段由各接口自己的白名单决定。
export const periods = ['today', 'month', 'allTime']
export const maxBytes = 2 * 1024 * 1024
export const dictionary = () => Object.create(null)
export const record = value => !!value && typeof value === 'object' && !Array.isArray(value)
export const entries = value => value && typeof value === 'object' ? Object.entries(value) : []
export const text = value => String(value || '').trim()
export const bytes = value => Buffer.byteLength(JSON.stringify(value))

export function number(value, fallback = 0) {
  if (typeof value === 'string' && value.trim()) value = Number(value.replace(/[$,]/g, ''))
  return Number.isFinite(value) ? value : fallback
}

export function count(value, ceiling = Infinity) {
  return Math.min(ceiling, Math.max(0, Math.round(number(value))))
}

export function add(map, key, value) {
  map[key] = (map[key] ?? 0) + value
}

export function iso(value) {
  const ms = value && new Date(value).getTime()
  return ms > 0 ? new Date(ms).toISOString() : ''
}

export function validDay(key) {
  if (typeof key !== 'string' || !/^\d{4}-\d\d-\d\d$/.test(key)) return false
  const timestamp = Date.parse(key)
  return Number.isFinite(timestamp) && utcDay(timestamp) === key
}

export const utcDay = ms => new Date(ms).toISOString().slice(0, 10)
export const dayOffset = (date, days) => utcDay(Date.parse(date) + days * 86400000)
export const staleAfter = interval => Math.max(600000, 2 * (interval || 0))

const aliases = new Map([
  ['antigravity-cli', 'antigravity'], ['antigravity-extension', 'antigravity'],
  ['devin-cli', 'devin'], ['devin-desktop', 'devin'], ['vibe', 'mistral'],
  ['micode', 'mimo'], ['micode-desktop', 'mimo'], ['kilocode', 'kilo'],
])

// 日期表只约定少数来源的别名。周期表还接受不同年代的桌面端显示名称。
export function historyClient(value) {
  const name = text(value).toLowerCase()
  return aliases.get(name) || name
}

const known = ['claude', 'codex', 'hermes', 'gemini', 'cursor', 'antigravity', 'kimi', 'qwen', 'grok', 'copilot']
const otherTools = ['zcode', 'kiro', 'codebuddy', 'workbuddy', 'proma']
const alternatives = new Map([
  ['augmentcode', 'augment'], ['omonative', 'senpi'], ['ohmypi', 'omp'], ['kilocode', 'kilo'],
  ['musecode', 'muse'], ['qodercn', 'qodercn'], ['unslothstudio', 'unsloth'], ['unslothapi', 'unsloth'],
  ['primeagent', 'prime-agent'], ['jcode', 'jcode'], ['mistralvibe', 'mistral'],
  ['minimaxcode', 'mcode'], ['opencodereview', 'opencodereview'],
])

export function client(value) {
  const name = historyClient(value)
  const direct = known.find(tool => name.includes(tool))
  if (direct) return direct
  const short = name.replace(/[\s_-]/g, '')
  if (alternatives.has(short)) return alternatives.get(short)
  if (/^senpi[\s_-]*\([^)]*\)$/.test(name)) return 'senpi'
  if (/\bpi\b/.test(name)) return 'pi'
  if (name.includes('zed')) return 'zed'
  if (short.includes('commandcode')) return 'commandcode'
  if (name.includes('micode') || name.includes('mimo')) return 'mimo'
  const tool = otherTools.find(id => name.includes(id))
  if (tool) return tool
  if (name.includes('qodercn')) return 'qodercn'
  if (name.includes('reasonix')) return 'reasonix'
  if (short.includes('cherrystudio')) return 'cherrystudio'
  if (short.includes('lmstudio')) return 'lmstudio'
  for (const id of ['dsh', 'devin', 'opencode']) if (name.includes(id)) return id
  if (/openclaw|clawd|moltbot|moldbot/.test(name)) return 'openclaw'
  return name.replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '')
}

const gemini = {
  hydrogen: ['gemini-flash-worker-agy', 'm669', 'm525', 'm526', 'm527', 'm528'],
  neon: ['gemini-pro-orchestrator-neon', 'm537', 'm532', 'm533', 'm534', 'm535'],
  argon: ['gemini-pro-orchestrator-g1-pro', 'gemini-pro-orchestrator-argon', 'm668', 'm417', 'm418', 'm419'],
  carbon: ['gemini-pro-orchestrator', 'm681', 'm667', 'm427', 'm437', 'm438'],
}
const modelAliases = new Map(Object.entries(gemini).flatMap(([name, keys]) =>
  keys.map(key => [key.startsWith('m') ? 'model_placeholder_' + key : key, 'gemini-4-' + name])))

export function model(value, provider) {
  const key = text(value).toLowerCase()
  switch (provider) {
    case 'cursor': return key === 'default' || key === 'auto' ? 'cursor-auto' : key
    case 'antigravity': return modelAliases.get(key) ?? key
    case 'reasonix': return key.replace(/^deepseek(?:-flash)?\/(?=.)/, '')
    default: return key
  }
}

export function failure(status, error, extra = {}) {
  return Object.assign(new Error(error), { status, body: { error, ...extra } })
}
