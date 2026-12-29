import { invoke } from '@tauri-apps/api/core'
import { loadBackground } from '../background'
import type { DashboardState, Preferences } from '../types'
import { defaultMotionReduction, frostedLevel, isFrosted, surfaceAlpha, type NativeMaterial, type Palette, type Preset } from '../appearance'

declare global {
  interface Window {
    TokenMonitorThemePresets: {
      THEME_PRESETS: { id: string; colors: Palette }[]
      themePaletteKey: (settings: object, scheme: string) => string
      themePalette: (settings: object, key: string) => Palette
      themeCssVarEntries: (colors: Palette) => { name: string; value: string | null }[]
    }
  }
}

export const systemTheme = matchMedia('(prefers-color-scheme: dark)')
type AppearanceSource = DashboardState | Preferences

function preset(p: AppearanceSource): Preset {
  const override = 'options' in p && p.options.theme
  if (override && override !== 'inherit') return override
  return p.theme === 'system' ? (systemTheme.matches ? 'dark' : 'light') : p.theme
}

// 小窗与仪表盘共用旧版的背景染色曲线。保留主题编辑器里的原值，仅在绘制时替换内置色。
function frostedSurface(p: AppearanceSource, key: Preset, actual: string | undefined) {
  if (!isFrosted(p, 'options' in p ? p.options.backdrop : 'inherit')) return null
  const dark = key !== 'light'
  const basic = actual === 'basic' || actual === 'transparent'
  const level = frostedLevel(p, dark, basic)
  const alpha = actual === 'solid' ? 1 : surfaceAlpha(basic ? 'basic' : 'glass', level, false, dark)
  const colors = dark
    ? { bg: basic ? '#22252d' : '#05050b', text: '#e6e6e6', muted: basic ? '#b4b4ba' : '#c9cbd2' }
    : { bg: basic ? '#f1f3f6' : '#fcfdff', text: '#25272b', muted: '#565d69' }
  return { dark, alpha, preset: key === 'classic' ? 'default' : key, colors: { ...colors, accent: '#3478f6' } }
}

export function appearanceSettings(p: AppearanceSource, actual = document.documentElement.dataset.backdrop) {
  const key = preset(p)
  const theme = 'options' in p ? p.options.theme : 'inherit'
  const inherit = !theme || theme === 'inherit'
  function colors(id: Preset) {
    const base = window.TokenMonitorThemePresets.THEME_PRESETS.find(v => v.id === (id === 'classic' ? 'default' : id))!.colors
    if (!inherit) return base
    const accent = 'options' in p ? (id === 'light' ? p.light : p.dark)
      : id === 'classic' ? p.classic_accent
      : p.sync_accent ? p.accent : id === 'light' ? p.light_accent : p.dark_accent
    return { ...base, ...p.palettes?.[id], accent: accent || base.accent }
  }
  const frosted = frostedSurface(p, key, actual)
  // 显式透明仍由玻璃滑块控制，只有系统材质不可用时才保留旧版的可读性兜底。
  const transparency = key === 'light' ? p.light_transparency ?? 12
    : key === 'classic' && 'classic_transparency' in p ? p.classic_transparency ?? 12
    : p.dark_transparency ?? 16
  const backdrop = 'options' in p ? p.options.backdrop : 'inherit'
  return {
    macGlassFollowSystem: inherit && p.theme === 'system',
    macGlassLightColors: colors('light'), macGlassDarkColors: colors('dark'),
    themeColors: colors(key), frosted,
    systemGlass: backdrop === 'inherit' ? p.glass : backdrop !== 'solid',
    windowsBackdrop: backdrop === 'inherit' || backdrop === 'solid' ? p.windows_backdrop || 'accent' : backdrop,
    glassOpacity: actual === 'basic' && !frosted ? 100 - transparency : p.glass_strength ?? 35,
    glassBlur: p.glass_depth ?? 0,
    reduceMotion: p.reduce_motion ?? defaultMotionReduction,
  }
}

let mode = ''
let applying: Promise<NativeMaterial> | undefined
let imageEnabled: boolean | undefined
export function refreshImage() {
  return loadBackground(!!imageEnabled)
}
export async function material(p: DashboardState) {
  const target = p.options.backdrop
  const inherit = target === 'inherit'
  const dark = preset(p) !== 'light'
  const style = inherit ? p.windows_backdrop || 'accent' : target
  const glass = inherit ? p.glass : target !== 'solid'
  const transparent = inherit && !!p.transparent
  const root = document.documentElement
  if (p.platform === 'darwin') {
    root.dataset.backdrop = 'solid'
    return { type: 'opaque', colorScheme: dark ? 'dark' : 'light' }
  }
  root.style.setProperty('--ui-text-scale', String(p.text_size === 'largest' ? 1.2 : p.text_size === 'larger' ? 1.1 : 1))
  root.style.setProperty('--image-opacity', String((p.background_opacity ?? 28) / 100))
  if (imageEnabled !== inherit) {
    imageEnabled = inherit
    void refreshImage()
  }
  // 额度更新可能早于材质切换完成。相同选项共用一次原生调用，避免重绘时沿用旧底色。
  const key = [target, style, glass, transparent, dark].join(':')
  if (!applying || mode !== key) {
    mode = key
    applying = invoke<NativeMaterial>('dashboard_background', {
      inherit: target !== 'solid', glass, backdrop: { style, dark, transparent },
    })
  }
  const request = applying
  const actual = await request.catch(() => {
    if (request === applying) mode = ''
    return isFrosted(p, target) ? 'basic' as const : 'solid' as const
  })
  if (request === applying) root.dataset.backdrop = actual
  return { type: actual === 'solid' ? 'opaque' : 'transparent', colorScheme: dark ? 'dark' : 'light' }
}
