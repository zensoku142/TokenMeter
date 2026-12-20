export interface Preferences {
  active: string
  theme: 'dark' | 'light' | 'system'
  language: string
  accent: string
  opacity: number
  light_opacity?: number | null
  dark_opacity?: number | null
  light_transparency?: number
  dark_transparency?: number
  glass: boolean
  sync_accent: boolean
  dark_accent: string
  light_accent: string
  minute_interval: number
  minute_chart: 'line' | 'bar'
  provider_order?: string[]
  ring_order?: string[]
  extra_pins?: string[] | null
  ring_follow_theme: boolean
  ring_color: string
  ring_colors?: Record<string, string>
  ring_segmented?: boolean
  ring_width: number
  floating: 'ball' | 'light_ring' | 'hidden'
  size: number
  edge_hide: boolean
  counterclockwise: boolean
  auto_collapse: boolean
  autostart: boolean
  interval: number
  auto_checkin: boolean
  checkin_time: string
  checkin_weekdays: number[]
  multi: boolean
  cc_switch: boolean
  alerts: boolean
  threshold: number
  recovery: boolean
  quiet: boolean
  quiet_start: string
  quiet_end: string
  forecast: boolean
  updates: boolean
  reset_news: boolean
  task_monitor?: {
    codex: { enabled: boolean; approval: boolean; completion: boolean; auto_enable?: boolean }
    sources?: Record<string, { enabled: boolean; approval: boolean; completion: boolean }>
  }
  pricing: { enabled: boolean; periods: string[][]; weekdays: number[]; holidays: string }
  preview: boolean
  skipped: string
  pet_preview: boolean
  pets: string[]
  pet_show_ball: boolean
  roots: Record<string, string>
}
export interface Task {
  provider?: string
  platform?: string
  id: string
  session_key?: string
  request?: string | null
  title?: string
  model?: string
  effort?: string
  total?: number | null
  turn_total?: number | null
  plan?: [number, number] | null
  speed?: number | null
  tool?: string
  operation?: string
  can_open?: boolean
  project: string
  state: 'running' | 'approval' | 'reviewing' | 'completed' | 'failed' | 'interrupted' | 'stale'
  started: number
  updated: number
}
export type CheckinReceipt =
  | { state: 'claimed'; credits: number | null }
  | { state: 'already' | 'unavailable' | 'pending' }
  | { state: 'failed'; code: string }
export interface Account {
  id: string
  provider: string
  name: string
  revision: string
  fields: Record<string, string>
  pinned: boolean
  profile: boolean
  legacy: boolean
  checkin?: CheckinReceipt & { period: number; auto_attempted: boolean }
}
export interface Config {
  prefs: Preferences
  accounts: Account[]
}
export interface Quota {
  remaining_history?: number[]
  title: string
  remaining: number
  reset?: number
  minutes: number
}
export interface Reading {
  at: number
  plan: string
  unlimited: boolean
  windows: Quota[]
  balance?: number | null
  currency: string
  metrics: Record<string, number>
  warning: string
  quota_source?: string
}
export interface Status {
  revision: string
  loading: boolean
  error: string
  data?: Reading
  forecast?: number
  remaining_tokens?: number
  forecast_window?: string
  forecast_note?: 'sampling' | 'low_spend' | 'local_usage' | 'unavailable'
  history: [number, number][]
}
export interface Totals {
  total: number
  input: number
  output: number
  read: number
  write: number
  calls: number
  timed_output: number
  duration: number
  first: number
  first_count: number
  usd: number | null
}
export interface ActivityRow {
  at: number
  minute: number
  model: string
  read: number
  miss: number
  output: number
  duration?: number | null
  first?: number | null
  cost?: number | null
}
export interface Report {
  activity?: ActivityRow[]
  last_scan: number
  files: number
  issues: number
  projects: string[]
  models: string[]
  totals: Totals
  by_model: Record<string, Totals>
  by_project: Record<string, Totals>
  daily: Record<string, Totals>
  minutes: Record<string, Totals>
  records?: {
    at: number
    provider: string
    model: string
    total: number
    duration: number | null
    output: number
  }[]
  grouped?: Record<string, Record<string, Totals>>
  eligible_input?: number
  eligible_read?: number
}
