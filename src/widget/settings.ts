import { invoke } from '@tauri-apps/api/core'
import type { DashboardState, Preferences } from '../types'
import type { Palette, Preset } from '../appearance'
import { version as applicationVersion } from '../../package.json'
import { appearanceSettings, systemTheme } from '../dashboard/appearance'
import { prefs, nativeMaterial, local } from '../state'

import { readView, saveView, type WidgetSettings } from './display'
export type View = { period: string; breakdown: string }
function clientsFor(p: Preferences) {
  return Object.keys(local).filter(id => p.roots[id] || id === 'gemini' && p.roots.antigravity)
}

export function initialView(): View {
  const last = readView().lastViewState as View | undefined
  // 保留用户的统计时段。旧额度入口和临时打开的服务状态页都回到本地主页。
  return { period: last?.period || 'today', breakdown: 'home' }
}

export function settingsFor(state: DashboardState) {
  const p = prefs.value
  const ui = readView()
  const lang = p.language === 'system' ? 'auto' : p.language
  const locale = window.TokenMonitorI18n.resolveLocale(lang, navigator.languages)
  const providers = [...new Set(state.accounts.map(a => a.provider))]
  const hidden = new Set(Array.isArray(ui.hiddenLimitProviders) ? ui.hiddenLimitProviders : [])
  const enabled = providers.filter(id => !hidden.has(id))
  const nativeClients = clientsFor(p)
  const appearance = appearanceSettings(p, nativeMaterial.value)
  return {
    language: lang, locale, calendarLocale: 'zh-CN', fontContext: { platform: 'win32', locale },
    version: applicationVersion, themeBase: p.theme === 'classic' ? 'default' : p.theme,
    textSize: p.text_size || 'standard', backgroundImageOpacity: p.background_opacity ?? 28,
    windowsAppliedBackdrop: nativeMaterial.value === 'glass' ? (appearance.frosted ? 'frosted' : 'acrylic') : nativeMaterial.value,
    windowsBackdropFallback: p.glass && nativeMaterial.value === 'glass' && !appearance.frosted && p.windows_backdrop !== 'acrylic',
    ...appearance,
    showLiveTokenRate: false, showToolIcons: true, titleIconOnly: true, tokenNumberAnimation: 'roll',
    showCompactTotalTokens: false, compactTokenUnits: 'localized',
    displayFontFamily: '-apple-system, BlinkMacSystemFont, "SF Pro Display", "Segoe UI", sans-serif',
    interfaceFontFamily: '', zoomFactor: 1, periodTabOrder: [], periodMonthMode: 'month',
    currency: 'USD', currencyRates: {}, refreshMs: 15000, hubMode: 'local', deviceId: 'local',
    limitsEnabled: enabled.length > 0, showLimitUsed: false,
    showHomeLimitProviderNames: true, maskLimitAccountEmails: true, showCodexAdditionalLimits: true,
    showHomeLimitBars: false, homeLimitAccountCount: 3,
    // 合并后优先保留主页自己的排序，未单独设置时沿用额度账户列表顺序。
    homeLimitProviderOrder: ui.limitProviderOrder || providers.join(','),
    tokenRateMode: 'burn',
    nativeLimitProviders: providers, limitAccountForms: [], limitProviderOrder: providers.join(','), limitProviders: enabled.join(','),
    nativeClients, clients: nativeClients.filter(id => !p.disabled_clients?.includes(id)).join(','),
    startAtLogin: p.autostart, automaticAppUpdates: p.updates,
    ...ui, currencyRatesEffective: ui.currencyRates ?? {}, windowBehavior: p.widget_window || 'normal', alwaysOnTop: p.widget_window === 'floating',
  }
}

// themeColors 是手选主题，macGlassLightColors / DarkColors 是上游跨平台的跟随系统色板。
export function themePatch(p: Preferences, patch: WidgetSettings) {
  const next: Partial<Preferences> = {}
  if (patch.macGlassFollowSystem === true) next.theme = 'system'
  else if (patch.macGlassFollowSystem === false || patch.themeBase) {
    next.theme = patch.themeBase === 'default' ? 'classic' :
      patch.themeBase === 'dark' || patch.themeBase === 'light' ? patch.themeBase :
        p.theme === 'system' ? (systemTheme.matches ? 'dark' : 'light') : p.theme
  }
  const base = next.theme || p.theme
  const palettes = { ...p.palettes }
  function setColors(name: Preset, override: unknown) {
    if (override == null || typeof override !== 'object') return
    const preset = window.TokenMonitorThemePresets.THEME_PRESETS.find(x => x.id === (name === 'classic' ? 'default' : name))!
    const colors: Palette = { ...preset.colors, ...override }
    if (name === 'classic') next.classic_accent = colors.accent
    else {
      next.sync_accent = false
      if (name === 'light') next.light_accent = colors.accent
      else next.dark_accent = colors.accent
    }
    const { bg, text, muted, chart } = colors
    if (bg === preset.colors.bg && text === preset.colors.text && muted === preset.colors.muted && chart === preset.colors.chart)
      delete palettes[name]
    else palettes[name] = { bg, text, muted, chart }
    next.palettes = palettes
  }
  if (base !== 'system') setColors(base, patch.themeColors)
  setColors('light', patch.macGlassLightColors)
  setColors('dark', patch.macGlassDarkColors)
  return next
}

const nativeFields = {
  glassOpacity: 'glass_strength', glassBlur: 'glass_depth', windowsBackdrop: 'windows_backdrop',
  backgroundImageOpacity: 'background_opacity', textSize: 'text_size', reduceMotion: 'reduce_motion',
  windowBehavior: 'widget_window', startAtLogin: 'autostart', automaticAppUpdates: 'updates',
} as const

export async function saveSettings(patch: WidgetSettings) {
  const next = themePatch(prefs.value, patch)
  if (typeof patch.clients === 'string') {
    const selected = new Set(patch.clients.split(','))
    const available = clientsFor(prefs.value)
    const unavailable = (prefs.value.disabled_clients ?? []).filter(id => !available.includes(id))
    next.disabled_clients = [...unavailable, ...available.filter(id => !selected.has(id))]
  }
  for (const [key, field] of Object.entries(nativeFields))
    if (Object.hasOwn(patch, key)) Object.assign(next, { [field]: patch[key] })
  // 外观表单会连隐藏滑块一起提交。基础背景的染色值不能覆盖原来的玻璃强度。
  if (nativeMaterial.value === 'basic') delete next.glass_strength
  if (typeof patch.systemGlass === 'boolean') {
    next.glass = patch.systemGlass
    next.transparent = !patch.systemGlass
  }
  if (typeof patch.language === 'string') next.language = patch.language === 'auto' ? 'system' : patch.language.toLowerCase()
  if (Object.keys(next).length) await invoke('save_preferences', { patch: next })
  saveView(patch)
  return next
}

