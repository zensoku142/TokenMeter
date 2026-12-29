export const DEFAULT_DASHBOARD_INTERFACE_FONT = '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif'
export const DEFAULT_DISPLAY_FONT = '-apple-system, BlinkMacSystemFont, "SF Pro Display", "Segoe UI", sans-serif'
const mono = 'ui-monospace, SFMono-Regular, Menlo, Consolas, "Liberation Mono", monospace'
const system = 'system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif'

export function normalizeFontFamily(value: unknown) {
  if (typeof value !== 'string') return ''
  const name = value.trim().replace(/\s+/g, ' ')
  // 这里只接收字体列表，不能把旧偏好中的 CSS 声明或控制字符送进样式。
  return name.length <= 160 && !/[\x00-\x1f\x7f;{}<>]/.test(name) ? name : ''
}

export function fontFamilyForPreset(preset: string, custom: string, role: string) {
  if (preset === 'mono') return mono
  if (preset === 'system') return system
  if (preset === 'app' && role === 'display') return DEFAULT_DISPLAY_FONT
  return preset === 'custom' ? normalizeFontFamily(custom) : ''
}

export function presetForFontFamily(name: string, role: string) {
  const family = normalizeFontFamily(name)
  if (role === 'display' && !family) return 'follow'
  if (!family || role === 'display' && family === DEFAULT_DISPLAY_FONT) return 'app'
  return family === mono ? 'mono' : family === system ? 'system' : 'custom'
}

type FontContext = { platform?: string; locale?: string; preferredLanguages?: string[]; interfaceDefault?: string }
function chineseFonts({ platform, locale, preferredLanguages }: FontContext) {
  if (platform !== 'win32') return ''
  if (locale === 'zh-CN') return '"Token Monitor Noto Sans SC", "Token Monitor YaHei UI", '
  if (locale !== 'zh-TW') return ''
  const variant = preferredLanguages?.find(tag => /^zh(-hant)?-(hk|tw)(-|$)/i.test(tag))
  const script = variant && /^zh(-hant)?-hk(-|$)/i.test(variant) ? 'HK' : 'TC'
  return `"Token Monitor Noto Sans ${script}", "Token Monitor JhengHei UI", `
}

export function resolveEffectiveFontSettings(settings: { interfaceFontFamily?: string; displayFontFamily?: string },
  context: FontContext = {}) {
  const chinese = chineseFonts(context)
  const interfaceFont = normalizeFontFamily(settings?.interfaceFontFamily) ||
    chinese + (normalizeFontFamily(context.interfaceDefault) || mono)
  const chosen = normalizeFontFamily(settings?.displayFontFamily)
  return { interfaceFont, displayFont: chosen === DEFAULT_DISPLAY_FONT ? chinese + chosen : chosen || interfaceFont }
}

export function normalizeTextSize(value: unknown) {
  return value === 'larger' || value === 'largest' ? value : 'standard'
}

export function textScaleForSize(value: unknown) {
  return value === 'larger' ? 1.1 : value === 'largest' ? 1.2 : 1
}

export function motionPreference(value: unknown, fallback: unknown = 'system') {
  const option = String(value ?? '').trim()
  if (option === 'on' || option === 'off' || option === 'system') return option
  return fallback === 'on' || fallback === 'off' ? fallback : 'system'
}

export function shouldReduceMotion(value: unknown, systemReduced = false) {
  const option = motionPreference(value)
  return option === 'system' ? !!systemReduced : option === 'on'
}
