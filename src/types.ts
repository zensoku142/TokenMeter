export interface Preferences {
  active: string
  theme: 'dark' | 'light' | 'system'
  language: string
  accent: string
  opacity: number
  floating: 'ball' | 'pill' | 'light_ring' | 'hidden'
  size: number
  edge_hide: boolean
  counterclockwise: boolean
  auto_collapse: boolean
  autostart: boolean
  interval: number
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
  pricing: { enabled: boolean; periods: string[][]; weekdays: number[]; holidays: string }
  preview: boolean
  skipped: string
  pet_preview: boolean
  pets: string[]
  pet_show_ball: boolean
  roots: Record<string, string>
}
export interface Account {
  id: string
  provider: string
  name: string
  revision: string
  fields: Record<string, string>
  pinned: boolean
  background: boolean
  profile: boolean
  legacy: boolean
}
export interface Config {
  prefs: Preferences
  accounts: Account[]
}
export interface Quota {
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
}
export interface Status {
  revision: string
  loading: boolean
  error: string
  data?: Reading
  forecast?: number
  remaining_tokens?: number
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
export interface Report {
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
}
