import { computed } from 'vue'
import { languageTag } from './i18n'
import type { Totals } from './types'

export const sessionTime = computed(() => new Intl.DateTimeFormat(languageTag.value, {
  month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false,
}).format)

export interface SessionSelection {
  provider?: string
  session_key?: string
  project_key?: string
  project?: string
  model?: string
}

export function canInspect(item: SessionSelection) {
  return !!item.session_key && (item.provider === 'codex' || item.provider === 'claude')
}

interface Breakdown {
  read: number | null
  write: number | null
  uncached: number | null
  reasoning: number | null
  hit_rate: number | null
}

export interface SessionPage {
  context: { at: number; used: number; limit: number | null } | null
  breakdown: Breakdown
  totals: Totals
  available: Totals
  partial: boolean
  first_day: string | null
  last_day: string | null
  exchange_count: number
  exchanges: {
    id: number
    prompt: number | null
    at: number
    total: number
    calls: number
    tools: string[]
  }[]
  records: (Breakdown & {
    prompt: number | null
    priced_usd: number
    unpriced_tokens: number
    free_tokens: number
    at: number
    model: string
    input: number
    output: number
    total: number
    duration: number | null
    first: number | null
    tools: string[]
  })[]
}
