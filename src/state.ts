import { t, locale } from './i18n'
import { readView } from './widget/display'
import { offsetDay, overviewDay } from './overview'
import { applyPalette, frostedLevel, isFrosted, materialKind, surfaceAlpha, type NativeMaterial } from './appearance'
import { computed, onUnmounted, ref, shallowRef, watchEffect } from 'vue'
import { invoke } from '@tauri-apps/api/core'
import { emitTo, listen } from '@tauri-apps/api/event'
import type { Edge } from './railGeometry'
import type { Account, Config, Preferences, Reading, Status } from './types'

export { surfaceAlpha } from './appearance'

export const providers: Record<string, string> = {
  codex: 'Codex',
  claude: 'Claude Code',
  cursor: 'Cursor',
  antigravity: 'Gemini',
  deepseek: 'DeepSeek',
  mimo: '小米 MiMo',
  openai: 'OpenAI API',
  workbuddy: 'WorkBuddy',
  trae: 'TRAE CN',
  qoder: 'Qoder CN',
}
export const creditProviders = ['workbuddy', 'trae', 'qoder']
export const local: Record<string, string> = {
  codex: 'Codex',
  opencode: 'OpenCode',
  dsh: 'DeepSeek Harness',
  claude: 'Claude Code',
  gemini: 'Gemini CLI',
  antigravity: 'Antigravity',
  zcode: 'ZCode',
  workbuddy: 'WorkBuddy',
}
const logos = import.meta.glob('../assets/providers/*.svg', {
  eager: true,
  import: 'default',
  query: '?url',
})
const files: Record<string, string> = {
  dsh: 'deepseek-color',
  'qoder-cn': 'qoder',
  'trae-cn': 'trae-color',
  codex: 'openai',
  openai: 'openai',
  claude: 'claude-color',
  cursor: 'cursor',
  deepseek: 'deepseek-color',
  antigravity: 'gemini-color',
  gemini: 'gemini-color',
  workbuddy: 'workbuddy',
  trae: 'trae-color',
  qoder: 'qoder',
  mimo: 'xiaomimimo',
}
export function icon(provider: string) {
  return logos['../assets/providers/' + (files[provider] || 'generic') + '.svg'] as string
}
export const config = shallowRef<Config>()
export const prefs = computed(() => config.value!.prefs)
export const accounts = computed(() =>
  config.value!.accounts.filter(
    (a) =>
      (!a.profile || prefs.value.multi) && (!a.fields.CC_SWITCH_ACCOUNT_ID || prefs.value.cc_switch),
  ),
)
export const active = computed(() => accounts.value.find((a) => a.pinned && a.id === prefs.value.active))
export const readings = ref<Record<string, Status>>({})
export function status(a?: Account) {
  const item = a && readings.value[a.id]
  // 连接编辑完成后旧请求仍可能到达，只有当前这一版配置能展示读数。
  return item && item.revision === a?.revision ? item : undefined
}
export const current = computed(() => status(active.value))
interface Notices {
  peak?: boolean
  reference?: number
  estimate?: [number, number]
  post?: { text: string; translation: string; id: string } | null
  announced?: number
  expires?: number
}
export const notices = ref<Notices>({})
export const message = ref('')
export const now = ref(Date.now())
export const dark = ref(true)
export const classicDefaults = {
  classic_accent: '#B7EAD4',
  classic_opacity: 90,
  classic_transparency: 12,
}
export const accent = computed(() => {
  const p = prefs.value
  if (p.theme === 'classic') return p.classic_accent ?? classicDefaults.classic_accent
  if (p.sync_accent !== false) return p.accent
  return (dark.value ? p.dark_accent : p.light_accent) ?? p.accent
})
export const nativeMaterial = ref<NativeMaterial>('basic')
export const material = computed(() => materialKind(nativeMaterial.value))
const mainSurface = !location.hash
const frosted = computed(() => mainSurface && isFrosted(prefs.value))
export const backdrop = computed(() => ({
  style: !mainSurface && prefs.value.windows_backdrop === 'frosted' ? 'accent' : prefs.value.windows_backdrop || 'accent',
  dark: dark.value,
  transparent: !!prefs.value.transparent,
}))
export const surfaceLevel = computed(() => {
  const p = prefs.value
  if (p.theme === 'classic' && !frosted.value)
    return material.value === 'basic'
      ? (p.classic_transparency ?? classicDefaults.classic_transparency)
      : (p.classic_opacity ?? classicDefaults.classic_opacity)
  return frostedLevel(p, dark.value, material.value === 'basic')
})

let surfaceRevision = 0
export async function applySurface(outline: number[][] = [], bounds?: number[]) {
  const revision = ++surfaceRevision
  const result = await invoke<NativeMaterial>('apply_surface', {
    glass: prefs.value.glass,
    backdrop: backdrop.value,
    outline,
    bounds,
  }).catch((error) => {
    // 定位失败时让悬浮窗按常规窗口 API 落位，不能把临时动画区域当作最终尺寸。
    if (bounds) throw error
    return 'basic' as const
  })
  // 快速换样式或主题时较早的回调可能晚到，不能覆盖正在显示的材质。
  if (revision === surfaceRevision) {
    nativeMaterial.value = result || 'basic'
    document.documentElement.dataset.backdrop = nativeMaterial.value
  }
}
let timer: number
export function notify(text: unknown) {
  message.value = t(String(text))
  clearTimeout(timer)
  timer = window.setTimeout(() => {
    message.value = ''
  }, 4200)
}
export async function rendered(selector: string) {
  const ready = () => {
    const box = document.querySelector(selector)?.getBoundingClientRect()
    return !!box && box.width > 0 && box.height > 0
  }
  const off = await listen('render-check', () => {
    off()
    void invoke('rendered', { ok: ready(), echoed: true })
  })
  const smoke = await invoke<boolean>('rendered', { ok: ready(), echoed: false })
  if (!smoke) off()
  return smoke
}
export let tasksAvailable = false
export async function start() {
  if (mainSurface || location.hash === '#floating') {
    tasksAvailable = await invoke<boolean>('tasks_available')
  }
  await listen<Config>('configuration', (e) => (config.value = e.payload))
  await listen<[string, Status]>('reading', (e) => {
    const [id, item] = e.payload
    // 已切号的旧任务可能在新快照之后回调，丢弃它以免有效的新值被挤掉。
    if (config.value && !config.value.accounts.some((a) => a.id === id && a.revision === item.revision))
      return
    readings.value[id] = item
  })
  await listen<Notices>('notices', (e) => (notices.value = e.payload))
  notices.value = await invoke<Notices>('notices')
  config.value = await invoke<Config>('configuration')
  readings.value = { ...(await invoke<Record<string, Status>>('snapshots')), ...readings.value }
  const media = matchMedia('(prefers-color-scheme: dark)')
  const osDark = ref(media.matches)
  media.onchange = (e) => (osDark.value = e.matches)
  watchEffect(() => {
    const p = prefs.value
    locale.value = p.language || 'system'
    const root = document.documentElement
    root.lang = locale.value === 'system' ? navigator.language : locale.value
    // 经典沿用深色图标和原生控件，但独立保存配色，不改写用户的深浅预设。
    dark.value = p.theme === 'system' ? osDark.value : p.theme !== 'light'
    // 主面板在拿到原生材质后统一计算色板和透明度。
    if (mainSurface) return
    applyPalette(p, dark.value, accent.value, frosted.value)
    const alpha = surfaceAlpha(material.value, surfaceLevel.value, p.theme === 'classic' && !frosted.value, dark.value)
    root.dataset.material = material.value
    root.style.setProperty('--surface-alpha', String(alpha))
  })
  setInterval(() => {
    now.value = Date.now()
  }, 15000)
}
// 两个设置入口都由浮窗按实际屏幕计算位置，直接拖动也要同步到仍挂载的设置页。
export function useRailDock() {
  const key = 'tokenmeter.window.rail.edge'
  const edge = ref(localStorage.getItem(key) ?? 'right')
  function sync(event: StorageEvent) {
    if (event.key === key) edge.value = event.newValue ?? 'right'
  }
  window.addEventListener('storage', sync)
  onUnmounted(() => window.removeEventListener('storage', sync))
  async function dock(target: Edge) {
    try {
      // 仅托盘启动时可能还没有悬浮窗，首次创建时按保存的边和实际屏幕恢复位置。
      if (prefs.value.floating === 'hidden') localStorage.setItem(key, target)
      await emitTo('floating', 'rail-dock', target)
      edge.value = target
      return true
    } catch (error) {
      notify(error)
      return false
    }
  }
  return { edge, dock }
}

export function save(patch: Partial<Preferences>) {
  return invoke('save_preferences', { patch }).then(
    () => true,
    (e) => {
      notify(e)
      return false
    },
  )
}
export function choose(a: Account) {
  return save({ active: a.id })
}
export function refresh(id?: string) {
  return invoke('refresh', { id }).catch(notify)
}
export function option(a: Account, options: { pinned?: boolean; position?: number }) {
  return invoke('account_options', { id: a.id, ...options }).then(
    () => true,
    (e) => {
      notify(e)
      return false
    },
  )
}
export function name(a: Account) {
  return a.name || t(providers[a.provider])
}
export function compact(n: number) {
  if (n >= 1e9) return (n / 1e9).toFixed(2) + 'B'
  if (n >= 1e6) return (n / 1e6).toFixed(2) + 'M'
  if (n >= 1e3) return (n / 1e3).toFixed(1) + 'K'
  return n.toLocaleString()
}
export function amount(data?: Reading, short = false, provider?: string) {
  if (data?.windows.length) return Math.round(data.windows[0].remaining) + '%'
  if (data?.unlimited) return short ? '∞' : t('不限量')
  if (provider === 'antigravity' && data?.metrics) {
    const count = Object.values(data.metrics)[0]
    if (count != null) return short ? compact(count) : count.toLocaleString()
  }
  if (data?.balance == null) return '—'
  const value = data.balance
  if (data.currency === 'credits') return short ? compact(value) : value.toLocaleString() + t(' 积分')
  return (
    (data.currency === 'USD' ? '$' : '¥') +
    (short && value >= 100 ? compact(Math.round(value)) : value.toFixed(2))
  )
}
export function duration(s: number) {
  const minutes = Math.ceil(s / 60)
  if (minutes < 1) return t('即将重置')
  if (minutes < 60) return minutes + t(' 分钟')
  if (minutes < 1440) return Math.floor(minutes / 60) + t(' 小时 ') + (minutes % 60) + t(' 分钟')
  return Math.floor(minutes / 1440) + t(' 天 ') + Math.floor((minutes % 1440) / 60) + t(' 小时')
}
export function error(code: string) {
  return (
    (
      {
        AUTH_EXPIRED: t('登录已过期，请重新连接'),
        NOT_CONFIGURED: t('未找到可用凭据，请检查连接'),
        CC_SWITCH_OFFLINE: t('CC Switch 未连接'),
        CC_SWITCH_NOT_CONFIGURED: t('未找到 CC Switch 托管账户'),
        CC_SWITCH_NOT_INSTALLED: t('未安装 CC Switch'),
        CC_SWITCH_RESTART_REQUIRED: t('请先从托盘退出 CC Switch 后重新连接'),
        RATE_LIMITED: t('请求频繁，稍后自动重试'),
        NETWORK_ERROR: t('网络连接失败'),
        NETWORK_TIMEOUT: t('连接超时'),
        PERMISSION_DENIED: t('账户没有访问权限'),
        NO_DATA: t('未返回可用额度'),
        PROJECT_REQUIRED: t('请填写 Google Cloud 项目 ID'),
        STALE_DATA: t('本机快照已过期'),
        AGY_ERROR: t('请检查 Antigravity CLI 登录和网络连接'),
        AGY_MISSING: t('未安装 agy，可选择自动识别或桌面版'),
        DESKTOP_ERROR: t('Antigravity 暂时无法读取额度'),
        INVALID_RESPONSE: t('平台返回的数据格式异常'),
        INVALID_PAT: t('请填写 Qoder CN 的个人访问令牌（pt- 开头）'),
        SERVER_ERROR: t('平台服务暂不可用'),
      } as Record<string, string>
    )[code] || t('获取失败，请检查账户连接')
  )
}

// 1.x 允许尚未连接的平台也显示快捷入口，不能为此创建空凭据或发起采集。
const pinKey = 'tokenmeter.provider.shortcuts'
function loadExtra(): string[] {
  try {
    const value = JSON.parse(localStorage.getItem(pinKey) || 'null')
    if (Array.isArray(value))
      return value.filter((id) => typeof id === 'string' && Object.hasOwn(providers, id))
  } catch {
    /* 本地布局损坏时保留已配置的平台 */
  }
  return config.value?.accounts.length ? [] : ['codex', 'claude', 'cursor']
}
// 旧版 2.0 的未连接入口存在 WebView，首次修改后统一由桌面配置广播到两个窗口。
export const extraPins = computed(() => prefs.value.extra_pins ?? loadExtra())
export function toggleExtra(id: string, on: boolean) {
  const ids = new Set(extraPins.value)
  if (on) ids.add(id)
  else ids.delete(id)
  return save({ extra_pins: [...ids] })
}

// 连接重新保存会更换 revision，未连接平台还没有账户 ID。使用平台和档案的稳定标识。
export const entryKey = (a: Account) => (a.profile ? 'profile:' + a.id : a.provider)
function sorted(entries: Account[], keys: string[] = []) {
  const rank = new Map(keys.map((key, index) => [key, index]))
  return entries.sort(
    (a, b) => (rank.get(entryKey(a)) ?? keys.length) - (rank.get(entryKey(b)) ?? keys.length),
  )
}
export const platformEntries = computed(() => {
  const connected = config.value!.accounts.filter((a) => !a.profile || prefs.value.multi)
  const available = [
    'deepseek',
    'mimo',
    'codex',
    'cursor',
    'claude',
    'openai',
    ...creditProviders,
    'antigravity',
  ]
    .filter((id) => !connected.some((a) => a.provider === id))
    .map((provider) => ({
      provider,
      id: 'add-' + provider,
      revision: '',
      pinned: extraPins.value.includes(provider),
      name: '',
      fields: {},
      profile: false,
      legacy: false,
    }))
  const entries = sorted([...connected, ...available], prefs.value.provider_order)
  // 旧版可单独拖动额度页的平台。首次在统一列表排序前沿用它，同平台内仍按账户顺序。
  const saved = readView().limitProviderOrder
  if (typeof saved !== 'string' || !saved) return entries
  const rank = new Map(saved.split(',').map((id, index) => [id, index]))
  return entries.sort((a, b) => (rank.get(a.provider) ?? rank.size) - (rank.get(b.provider) ?? rank.size))
})
export const shortcuts = computed(() =>
  platformEntries.value.filter((a) => a.pinned && (!a.revision || accounts.value.includes(a))),
)
// 快捷入口可以先固定再连接，只有已配置且开启显示的积分账户参与签到。
export const checkinAccounts = computed(() =>
  shortcuts.value.filter((a) => a.revision && creditProviders.includes(a.provider)),
)
// 顶部和细环共用每个账户的显示开关，细环排序仍独立保存。
export const railItems = computed(() => sorted([...shortcuts.value], prefs.value.ring_order))
export function reorderEntries(items: Account[], from: Account, to: Account, ring = false) {
  const key = ring ? 'ring_order' : 'provider_order'
  const ids = items.map(entryKey)
  const start = ids.indexOf(entryKey(from)),
    end = ids.indexOf(entryKey(to))
  if (start < 0 || end < 0 || start === end) return
  // 只交换当前筛选结果占用的位置，隐藏项和另一分组保留自己的顺序。
  const all = (ring ? railItems.value : platformEntries.value).map(entryKey)
  const saved = prefs.value[key] ?? []
  const order = [...new Set(!ring && readView().limitProviderOrder ? [...all, ...saved] : [...saved, ...all])]
  if (
    all.filter((id) => ids.includes(id)).some((id, i) => id !== ids[i]) ||
    ids.some((id) => !all.includes(id))
  )
    return
  ids.splice(end, 0, ...ids.splice(start, 1))
  let i = 0
  return save({ [key]: order.map((id) => (ids.includes(id) ? ids[i++] : id)) })
}
export function shortName(a: Account) {
  return (
    a.name ||
    ({ claude: 'Claude', mimo: 'MiMo' } as Record<string, string>)[a.provider] ||
    providers[a.provider]
  )
}
// 时钟每 15 秒更新，日历和日期筛选只需在本地日期变化时重新计算。
const currentDay = computed(() => overviewDay(new Date(now.value)))
export function dayKey(offset = 0, base = currentDay.value) {
  return offsetDay(base, offset)
}
export const interval = computed(() => prefs.value.minute_interval || 5)
export const chartType = computed(() => prefs.value.minute_chart || 'bar')
