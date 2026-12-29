import type { Palette, Preset } from '../appearance'

const chart = '#73bdf5'
export const palettes: Record<Preset, Palette> = {
  classic: { accent: '#b7ead4', bg: '#303438', text: '#eef5fb', muted: '#a3adbb', chart },
  light: { accent: '#1f1e1c', bg: '#ffffff', text: '#1f1e1c', muted: '#54524e', chart },
  dark: { accent: '#ecebe8', bg: '#121212', text: '#ecebe8', muted: '#a3a19f', chart },
}
export const fields = ['accent', 'chart', 'bg', 'text', 'muted'] as const
type Selection = { themeColors?: Partial<Palette>; macGlassFollowSystem?: boolean
  macGlassLightColors?: Partial<Palette>; macGlassDarkColors?: Partial<Palette> }

export function themePaletteKey(settings: Selection, scheme?: string) {
  if (!scheme || settings?.macGlassFollowSystem === false) return 'themeColors'
  return scheme === 'dark' ? 'macGlassDarkColors' : 'macGlassLightColors'
}

export function themePalette(settings: Selection, key: ReturnType<typeof themePaletteKey>) {
  if (key === 'themeColors') return settings?.themeColors
  const preset = key === 'macGlassDarkColors' ? palettes.dark : palettes.light
  return { ...preset, ...normalizeOverrides(settings?.[key], fields) }
}

export function normalizeHex(input: unknown) {
  const color = typeof input === 'string' ? input.trim() : ''
  return /^#[a-f\d]{6}$/i.test(color) ? color.toLowerCase() : null
}

export function normalizeOverrides(raw: unknown, allowed?: readonly string[]): Record<string, string> {
  if (!raw || typeof raw !== 'object') return {}
  const result: Record<string, string> = {}
  for (const [key, value] of Object.entries(raw)) {
    const color = normalizeHex(value)
    if (color && (!allowed || allowed.includes(key))) result[key] = color
  }
  return result
}

export function mergeThemeColors(input: unknown) {
  return { ...palettes.classic, ...normalizeOverrides(input, fields) }
}

// TM1 使用默认图表色，只有自定义图表色才需第五段。不能把账户或背景路径写入主题码。
export function encodeThemeCode(input: unknown) {
  const p = mergeThemeColors(input)
  const values = [p.accent, p.bg, p.text, p.muted]
  if (p.chart !== chart) values.push(p.chart)
  return [values.length === 4 ? 'TM1' : 'TM2', ...values.map(v => v.substring(1).toUpperCase())].join('-')
}

export function decodeThemeCode(input: unknown) {
  const [tag, ...values] = typeof input === 'string' ? input.trim().toUpperCase().split('-') : []
  if (tag !== 'TM1' && tag !== 'TM2')
    return { ok: false, reason: /^TM\d+$/.test(tag) ? 'unsupportedVersion' : 'invalid' } as const
  if (values.length !== (tag === 'TM1' ? 4 : 5) || values.some(x => !/^[A-F0-9]{6}$/.test(x)))
    return { ok: false, reason: 'invalid' } as const
  const [accent, bg, text, muted, custom] = values.map(x => '#' + x.toLowerCase())
  const colors: Partial<Palette> = { accent, bg, text, muted }
  if (custom) colors.chart = custom
  return { ok: true, colors, code: encodeThemeCode(colors) } as const
}

export function channels(hex: string) {
  const n = parseInt(hex.slice(1), 16)
  return [n >> 16, (n >> 8) & 255, n & 255]
}

export function isLightHex(value?: string) {
  const hex = normalizeHex(value)
  if (!hex) return false
  const [r, g, b] = channels(hex)
  return (r * 0.299 + g * 0.587 + b * 0.114) / 255 > 0.6
}

export function hexToRgbTriplet(value: string) {
  return channels(value).join(', ')
}

interface Frosted { preset: string; colors: Partial<Palette>; dark: boolean }
export function themeCssVarEntries(input: unknown, frosted?: Frosted) {
  const p = normalizeOverrides(input, fields)
  // 材质只影响绘制，不覆盖用户保存的色板。
  if (frosted) {
    const base = palettes[frosted.preset === 'default' ? 'classic' : frosted.preset as Preset]
    for (const k of fields) {
      const v = frosted.colors[k]
      if (v && (!p[k] || p[k] === base?.[k])) p[k] = v
    }
  }
  const custom = p.chart && p.chart !== chart ? p.chart : null
  const tint = custom && channels(custom)
  const number = frosted && p.text === frosted.colors.text ? (frosted.dark ? '#fafafa' : '#111318') : p.text
  const light = isLightHex(p.bg)
  const layer = p.bg === palettes.dark.bg ? ['236, 235, 232', '236, 235, 232', '30, 30, 30', '6, 6, 6']
    : p.bg === palettes.light.bg ? ['31, 30, 28', '31, 30, 28', '255, 255, 255', '191, 191, 191']
    : light ? ['15, 18, 24', '24, 28, 36', '255, 255, 255', '188, 196, 206'] : []
  // null 表示移除上一主题的覆盖值，恢复样式表默认值。
  const vars: Record<string, string | null> = {
    '--accent': p.accent, '--accent-rgb': p.accent && hexToRgbTriplet(p.accent),
    '--chart-color': custom, '--chart-rgb': tint && tint.join(', '), '--chart-bar': custom,
  }
  for (let i = 0; i < 4; i++) {
    const rgb = tint && tint.map(v => Math.round(v + (255 - v) * (i * 0.18))).join(', ')
    vars[`--chart-heat-${i + 1}-rgb`] = rgb
    vars[`--chart-heat-bright-${i + 1}-rgb`] = rgb
  }
  Object.assign(vars, {
    '--glass-rgb': p.bg && hexToRgbTriplet(p.bg), '--text': p.text, '--number': number, '--muted': p.muted,
    '--overlay-rgb': layer[0], '--line-rgb': layer[1], '--panel-rgb': layer[2], '--sunken-rgb': layer[3],
    '--success': light ? '#18794e' : null, '--success-rgb': light ? '24, 121, 78' : null,
    'color-scheme': light ? 'light' : null,
  })
  return Object.entries(vars).map(([name, value]) => ({ name, value: value ?? null }))
}
