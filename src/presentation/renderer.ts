// 仅供仍由旧脚本控制的窗口。两个入口都切到 Vue 后删除这些全局绑定。
import * as numbers from './amounts'
import * as animation from './numbers'
import * as meters from './meters'
import * as fonts from './fonts'
import * as selects from './selects'
import { createHelpPopover } from './help'
import * as palette from './palette'

const { palettes } = palette
declare global {
  interface Window {
    TokenMonitorVendorPresentation: { VENDOR_IDS: string[]; VENDOR_LABELS: Record<string, string> }
  }
}
const vendors = window.TokenMonitorVendorPresentation
const themes = {
  ...palette,
  DEFAULT_THEME: palettes.classic,
  INTERFACE_COLOR_KEYS: palette.fields,
  THEME_PRESETS: [
    { id: 'light', colors: palettes.light, swatch: palettes.light.bg },
    { id: 'dark', colors: palettes.dark, swatch: palettes.dark.bg },
    { id: 'default', colors: palettes.classic },
  ],
  isValidHex: (value: unknown) => palette.normalizeHex(value) !== null,
  normalizeThemeBase: (id: string) => id === 'light' || id === 'dark' ? id : 'default',
  mergeVendorColors: (brand: Record<string, string>, values: unknown) =>
    ({ ...brand, ...palette.normalizeOverrides(values, Object.keys(brand)) }),
  orderedVendorIds(brand: Record<string, string>) {
    const order = new Set([...vendors.VENDOR_IDS, ...Object.keys(brand)])
    order.delete('default')
    order.add('default')
    return [...order].filter(key => Object.hasOwn(brand, key))
  },
  vendorLabel: (id: string) => vendors.VENDOR_LABELS[id] || (id && id[0].toUpperCase() + id.slice(1)),
}
Object.assign(window, {
  // 同步表单在模块初始化时就读取帮助提示，需先于它注册。
  TokenMonitorHelpPopover: { createHelpPopover },
  TokenMonitorSelectControl: selects,
  TokenMonitorAppSelects: selects,
  TokenMonitorThemePresets: themes,
  TokenMonitorCompactTokens: numbers,
  TokenMonitorTokenNumberAnimation: animation,
  TokenMonitorLimitResetMotion: meters,
  TokenMonitorLimitResetAnimator: { EASING: meters.EASING },
  TokenMonitorHomeLimitMotion: meters,
  TokenMonitorCompactMoney: numbers,
  TokenMonitorCurrency: numbers,
  TokenMonitorFontSettings: fonts,
  TokenMonitorMotionPreference: { normalize: fonts.motionPreference, shouldReduceMotion: fonts.shouldReduceMotion },
})

// 第一次读到偏好之前也使用当前系统的底色，避免打开窗口时闪白。
const dark = document.querySelector('meta[name="color-scheme"][content="dark"]') ||
  window.matchMedia('(prefers-color-scheme: dark)').matches
for (const { name, value } of palette.themeCssVarEntries(dark ? palettes.dark : palettes.light)) {
  if (value !== null) document.documentElement.style.setProperty(name, value)
}
