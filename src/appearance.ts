import type { Appearance, DashboardState, Preferences } from './types'
import { ref } from 'vue'

export type Palette = Record<'accent' | 'bg' | 'text' | 'muted' | 'chart', string>
export type Preset = Exclude<Preferences['theme'], 'system'>
export type Palettes = Partial<Record<Preset, Omit<Palette, 'accent'>>>

export function paletteKey(theme: Preferences['theme'], dark: boolean): Preset {
  return theme === 'classic' ? 'classic' : dark ? 'dark' : 'light'
}
export const glassDefaults = { glass_strength: 35, glass_depth: 0 }
// 和原生端一致。关闭“减少动态效果”即开启动画。
export const defaultMotionReduction = 'off'
// 同上游 shared/fontSettings.js，仅调整文字，不改变细环的物理尺寸。
const textScales = { standard: 1, larger: 1.1, largest: 1.2 }
const motion = typeof window === 'undefined' ? null : window.matchMedia('(prefers-reduced-motion: reduce)')
let preference: Appearance['reduce_motion']
export const reducedMotion = ref(false)
function syncMotion() {
  reducedMotion.value = preference === 'on' || (preference !== 'off' && !!motion?.matches)
  document.documentElement.toggleAttribute('data-reduced', reducedMotion.value)
}
motion?.addEventListener('change', syncMotion)
export type NativeMaterial = 'glass' | 'solid' | 'basic' | 'transparent' | 'mica' | 'mica-alt' | 'accent'
export function materialKind(actual: NativeMaterial) {
  if (actual === 'transparent' || actual === 'basic') return 'basic'
  return actual === 'solid' ? 'solid' : 'glass'
}

export function isFrosted(p: Appearance & { glass: boolean }, backdrop = 'inherit') {
  return backdrop === 'inherit' ? p.glass && p.windows_backdrop === 'frosted' : backdrop === 'frosted'
}

// 旧版蓝色只替代内置的黑、白和薄荷色，切换材质不写入用户色板。
function frostedAccent(color: string) {
  return !color || ['#1f1e1c', '#ecebe8', '#b7ead4'].includes(color.toLowerCase()) ? '#3478F6' : color
}

export function frostedLevel(p: Preferences | DashboardState, dark: boolean, basic: boolean) {
  if (basic) return dark ? p.dark_transparency ?? 16 : p.light_transparency ?? 12
  return (dark ? p.dark_opacity : p.light_opacity) ?? ('opacity' in p ? p.opacity : undefined) ?? 70
}

// 2.1 的 70% 到 100% 只控制背景染色，深、浅色使用各自的透明度区间。
export function surfaceAlpha(kind: ReturnType<typeof materialKind>, level: number, classic: boolean, isDark: boolean) {
  if (kind === 'basic') return 1 - level / 100
  if (kind !== 'glass') return 1
  if (classic) return level / 100
  const minimum = isDark ? 143 : 163
  const maximum = isDark ? 204 : 214
  return (minimum + ((maximum - minimum) * (level - 70)) / 30) / 255
}

export function applyPalette(p: Appearance & Pick<Preferences, 'theme'>, dark: boolean, accent: string, frosted = false) {
  const root = document.documentElement
  const colors = p.palettes?.[paletteKey(p.theme, dark)]
  root.toggleAttribute('data-frosted', frosted)
  root.dataset.preset = frosted && p.theme === 'classic' ? 'dark' : p.theme
  preference = p.reduce_motion ?? defaultMotionReduction
  syncMotion()
  root.style.setProperty('--ui-scale', String(textScales[p.text_size ?? 'standard'] ?? 1))
  let light = !dark
  const tint = colors?.bg.slice(1)
  const rgb = tint && [0, 2, 4].map(i => parseInt(tint.slice(i, i + 2), 16))
  if (rgb) light = (0.299 * rgb[0] + 0.587 * rgb[1] + 0.114 * rgb[2]) / 255 > 0.6
  // 自定义浅底使用深色分隔线和控件；原来的主题归属不随背景亮度变化。
  root.dataset.theme = light ? 'light' : 'dark'
  root.toggleAttribute('data-palette', !!colors)
  root.style.setProperty('--accent', frosted ? frostedAccent(accent) : accent)
  root.style.setProperty('--glass_strength', String(p.glass_strength ?? glassDefaults.glass_strength))
  root.style.setProperty('--glass_depth', String(p.glass_depth ?? glassDefaults.glass_depth))
  root.style.setProperty('--background_opacity', String(p.background_opacity ?? 28))
  for (const [key, value] of Object.entries({
    '--bg': colors?.bg, '--surface-tint': rgb ? rgb.join(' ') : undefined,
    '--text': colors?.text, '--sub': colors?.text, '--value': colors?.text,
    '--muted': colors?.muted, '--chart-color': colors?.chart,
  })) {
    if (value) root.style.setProperty(key, value)
    else root.style.removeProperty(key)
  }
}
