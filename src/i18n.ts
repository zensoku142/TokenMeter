import { computed, ref } from 'vue'
import messages from './messages.json'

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

export function t(source: string) {
  if (!source || column.value < 0) return source
  const key = source.trim()
  const value = (messages as Record<string, string[]>)[key]?.[column.value]
  return value ? source.replace(key, value) : source
}
