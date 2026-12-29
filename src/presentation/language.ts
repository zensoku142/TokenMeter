// 小窗和独立仪表盘的七种界面语言与本机明细的四列译文不同，保留各自的回退顺序。
export function interfaceLocale(language: string, preferred: readonly string[] = navigator.languages) {
  for (const value of [language, ...preferred]) {
    const tag = String(value || '').replaceAll('_', '-').trim().toLowerCase()
    if (tag === 'zh' || tag.startsWith('zh-hant') || /-(tw|hk|mo)\b/.test(tag)) return 'zh-TW'
    if (tag.startsWith('zh-hans') || /-(cn|sg|my)\b/.test(tag)) return 'zh-CN'
    const primary = tag.split('-')[0]
    if (primary === 'pt') return 'pt-BR'
    if (primary === 'ko' || tag === 'kr') return 'ko'
    if (primary === 'en' || primary === 'ja' || primary === 'es') return primary
  }
  return 'en'
}
