const fallbackLocales = new Map([
  ['en', 'en'], ['ja', 'ja'], ['ko', 'ko'], ['es', 'es'], ['pt', 'pt-BR'],
])

// 兼容已存的地区标签和系统偏好列表。未标地区的 zh 按既有界面使用繁体。
export function interfaceLocale(language: string, preferred: readonly string[] = navigator.languages) {
  for (const input of [language, ...preferred]) {
    const tag = String(input || '').trim().toLowerCase().replaceAll('_', '-')
    const regions = tag.match(/-\w+/g) ?? []
    if (/^zh(?:$|-hant)/.test(tag) || regions.some(v => /^(?:-tw|-mo|-hk)$/.test(v))) return 'zh-TW'
    if (/^zh-hans/.test(tag) || regions.some(v => /^(?:-cn|-my|-sg)$/.test(v))) return 'zh-CN'
    if (tag === 'kr') return 'ko'
    const supported = fallbackLocales.get(tag.split('-', 1)[0])
    if (supported) return supported
  }
  return 'en'
}
