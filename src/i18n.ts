import { computed, ref } from 'vue'
import messages from './messages.json' with { type: 'json' }

export const locale = ref('system')
export const languageTag = computed(() =>
  locale.value === 'system' ? navigator.language : locale.value,
)
export const column = computed(() => {
  const code = languageTag.value.toLowerCase()
  if (code.startsWith('zh')) return /tw|hk|hant|mo/.test(code) ? 1 : -1
  if (code.startsWith('ja')) return 2
  if (code.startsWith('ko')) return 3
  return 0
})

// 同一页可见数百个数值，按当前语言复用格式器，保留未知值与零的区别。
const numbers = computed(() => new Intl.NumberFormat(languageTag.value))
export function formatNumber(value: number | null) {
  return value == null ? '—' : numbers.value.format(value)
}

export function weekday(index: number) {
  // 与客户端设置一致，周一的索引为 0。
  return new Date(2024, 0, 1 + index).toLocaleDateString(languageTag.value, { weekday: 'short' })
}

export function t(source: string) {
  if (!source || column.value < 0) return source
  const key = source.trim()
  const value = (messages as Record<string, string[]>)[key]?.[column.value]
  return value ? source.replace(key, value) : source
}
