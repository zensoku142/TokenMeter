export interface Appearance {
  text_size?: 'standard' | 'larger' | 'largest'
  reduce_motion?: 'system' | 'on' | 'off'
  background_opacity?: number
  windows_backdrop?: 'acrylic' | 'accent' | 'frosted' | 'mica' | 'mica-alt'
  glass_strength?: number
  glass_depth?: number
  transparent?: boolean
  palettes?: import('./appearance').Palettes
}
export type DesktopReading = 'primary' | 'weekly' | 'lowest' | 'balance'
export interface Preferences extends Appearance {
  active: string
  widget_view: string
  widget_window: 'normal' | 'desktop' | 'floating'
  theme: 'dark' | 'light' | 'system' | 'classic'
  language: string
  accent: string
  opacity: number
  light_opacity?: number | null
  dark_opacity?: number | null
  light_transparency?: number
  dark_transparency?: number
  classic_opacity?: number
  classic_transparency?: number
  classic_accent?: string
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
  ring_icons?: Record<string, string>
  ring_segmented?: boolean
  ring_recent?: boolean
  ring_auto_fold?: boolean
  ring_fold_quota?: boolean
  ring_levels?: Record<string, { hour: number; currency: string; maximum?: number | null }>
  ring_width: number
  floating: 'ball' | 'light_ring' | 'hidden'
  ball_reading?: DesktopReading
  tray_reading?: DesktopReading | 'icon'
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
  codex_archive?: boolean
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
  disabled_clients: string[]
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
  balance_level?: { full: number; official: boolean }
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
export interface DashboardDay {
  total: number
  calls: number
  sources: Record<string, number>
}
export interface DashboardOptions {
  show_velocity: boolean
  periods: import('./overview').DashboardPeriod[]
  follow_periods: boolean
  show_quotas: boolean
  hidden_cards: string[]
  highlight_low: boolean
  ribbon: 'tokens' | 'tools'
  flow_animation: boolean
  flow_mode: 'sync' | 'stagger'
  flow_tooltips: boolean
  window: 'normal' | 'floating' | 'desktop'
  backdrop: 'inherit' | 'solid' | NonNullable<Appearance['windows_backdrop']>
  stage?: 'flow' | '3d' | '2d'
  heatmap_metric?: 'tokens' | 'cost'
  rate_mode?: 'burn' | 'speed'
  quota_order?: string
  theme?: 'inherit' | 'light' | 'dark'
}
export type WorkBuddyUsage = [credits: number | null, stale: boolean]
export interface DashboardState extends Appearance {
  platform?: 'win32' | 'darwin'
  workbuddyUsage?: Record<string, WorkBuddyUsage>
  minute_interval?: number
  minute_chart?: 'line' | 'bar'
  visible: boolean
  device_name: string
  device_kind: string
  windows_build: string
  options: DashboardOptions
  glass: boolean
  light_opacity: number
  dark_opacity: number
  light_transparency: number
  dark_transparency: number
  theme: Preferences['theme']
  language: string
  light: string
  dark: string
  threshold: number
  accounts: {
    id?: string
    key: string
    provider: string
    alias: string
    interval: number
    loading: boolean
    error: string
    data: Reading | null
  }[]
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
  priced_usd?: number
  unpriced_tokens?: number
  free_tokens?: number
  reasoning?: number | null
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
export interface UsageRelation {
  provider: string
  project_key: string
  project: string
  session_key: string
  total: number
  models?: Record<string, { total: number; calls: number; day: string; at: number | null }>
}
export interface Report {
  collectors?: Record<string, string>
  detail_calls?: number
  relations?: UsageRelation[]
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
