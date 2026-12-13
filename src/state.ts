import { t, locale } from './i18n'
import { computed, ref, shallowRef, watchEffect } from 'vue'
import { invoke } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'
import type { Account, Config, Preferences, Reading, Status } from './types'

export const providers: Record<string, string> = {
  codex: 'Codex',
  claude: 'Claude Code',
  cursor: 'Cursor',
  antigravity: 'Gemini',
  deepseek: 'DeepSeek',
  mimo: '小米 MiMo',
  nayuto: 'NayutoAI',
  openai: 'OpenAI API',
  workbuddy: 'WorkBuddy',
}
export const local: Record<string, string> = {
  codex: 'Codex',
  claude: 'Claude Code',
  gemini: 'Gemini CLI',
  antigravity: 'Antigravity',
  zcode: 'ZCode',
}
const logos = import.meta.glob('../assets/providers/*.svg', {
  eager: true,
  import: 'default',
  query: '?url',
})
const files: Record<string, string> = {
  codex: 'openai',
  openai: 'openai',
  claude: 'claude-color',
  cursor: 'cursor',
  deepseek: 'deepseek-color',
  antigravity: 'gemini-color',
  gemini: 'gemini-color',
  workbuddy: 'workbuddy',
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
export const active = computed(() => accounts.value.find((a) => a.id === prefs.value.active))
export const pinned = computed(() => accounts.value.filter((a) => a.pinned))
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
  announced?: number
  expires?: number
}
export const notices = ref<Notices>({})
export const message = ref('')
export const now = ref(Date.now())
export const page = ref('overview')
export const analyticalDate = ref<{ day: string; provider: string }>()
export const dark = ref(true)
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
export async function start() {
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
    dark.value = p.theme === 'system' ? osDark.value : p.theme === 'dark'
    root.dataset.theme = dark.value ? 'dark' : 'light'
    root.style.setProperty('--accent', p.accent)
    root.style.setProperty('--opacity', p.opacity + '%')
  })
  setInterval(() => {
    now.value = Date.now()
  }, 15000)
}
export function save(patch: Partial<Preferences>) {
  return invoke('save_preferences', { patch }).catch(notify)
}
export function choose(a: Account) {
  page.value = 'overview'
  return save({ active: a.id })
}
export function refresh(id?: string) {
  return invoke('refresh', { id }).catch(notify)
}
export function option(
  a: Account,
  options: { pinned?: boolean; background?: boolean; position?: number },
) {
  return invoke('account_options', { id: a.id, ...options }).catch(notify)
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
export function amount(data?: Reading, short = false) {
  if (data?.windows.length) return Math.round(data.windows[0].remaining) + '%'
  if (data?.unlimited) return short ? '∞' : t('不限量')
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
        INVALID_RESPONSE: t('平台返回的数据格式异常'),
        ACCOUNT_INACTIVE: t('账户暂不可用'),
        SERVER_ERROR: t('平台服务暂不可用'),
      } as Record<string, string>
    )[code] || t('获取失败，请检查账户连接')
  )
}
