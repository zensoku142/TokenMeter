import { t, column, languageTag } from './i18n'
import { dark, dayKey, now, prefs } from './state'
import { overviewDay } from './overview'
import type { Quota, Reading } from './types'

export function tokens(value?: number, precision = 2) {
  if (value == null) return '--'
  // Codex 账号统计保留 1 位，趋势与本机统计最多 2 位。必须从原始数值换算，不能翻译已舍入的数字。
  const n = Math.abs(value)
  if (column.value === 0) {
    const unit =
      n >= 1e9
        ? ([1e9, 'B'] as const)
        : n >= 1e6
          ? ([1e6, 'M'] as const)
          : n >= 1e3
            ? ([1e3, 'K'] as const)
            : null
    return unit ? Number((value / unit[0]).toFixed(precision)) + unit[1] : String(Math.round(value))
  }
  const units =
    column.value === 1 ? '萬億' : column.value === 2 ? '万億' : column.value === 3 ? '만억' : '万亿'
  const big = n >= 1e8
  return Number((value / (big ? 1e8 : 1e4)).toFixed(precision)) + units[big ? 1 : 0]
}
export function taskDuration(value?: number) {
  if (value == null) return '--'
  const seconds = Math.max(0, Math.floor(value))
  const hours = Math.floor(seconds / 3600)
  const minutes = Math.floor((seconds % 3600) / 60)
  return t(hours ? '{hours}时 {minutes}分' : '{minutes}分 {seconds}秒')
    .replace('{hours}', String(hours))
    .replace('{minutes}', String(minutes))
    .replace('{seconds}', String(seconds % 60))
}
export function resetCountdown(seconds: number, compact = false) {
  if (seconds <= 0) return t('未更新')
  const count = Math.ceil(seconds / 60)
  const days = Math.floor(count / 1440),
    hours = Math.floor((count % 1440) / 60),
    minutes = count % 60
  const label = days
    ? compact
      ? '{days}天后重置'
      : '{days} 天 {hours} 小时后重置'
    : hours
      ? compact
        ? '{hours}小时后重置'
        : '{hours} 小时 {minutes} 分钟后重置'
      : compact
        ? '{minutes}分后重置'
        : '{minutes} 分钟后重置'
  return t(label)
    .replace('{days}', String(days))
    .replace('{hours}', String(hours))
    .replace('{minutes}', String(minutes))
}
// 断网或刷新中仍可使用缓存余额，但“今日”和“本月”必须与采样时的本地日历相符。
export function currentMetrics(data?: Reading, today = dayKey()): Reading['metrics'] {
  if (!data?.metrics) return {}
  const sampled = data.at ? overviewDay(new Date(data.at * 1000)) : ''
  if (sampled === today) return data.metrics
  const metrics = { ...data.metrics }
  delete metrics.today_cost
  delete metrics.today_tokens
  if (sampled.slice(0, 7) !== today.slice(0, 7)) {
    delete metrics.month_cost
    delete metrics.month_tokens
  }
  return metrics
}
export function money(value?: number | null, currency = 'CNY') {
  if (value == null) return '--'
  if (currency === 'credits') return value.toLocaleString(languageTag.value)
  return (currency === 'USD' ? '$' : '¥') + value.toFixed(value !== 0 && Math.abs(value) < 0.01 ? 4 : 2)
}

// 自定义上限只影响细环展示，不改平台返回的额度，也不跨币种借用。
export function ringLevel(id: string, data?: Reading) {
  if (!data || data.balance == null || data.windows.length || data.unlimited) return
  const choice = prefs.value.ring_levels?.[id]
  if (choice?.currency === data.currency && choice.maximum != null && choice.maximum > 0)
    return { full: choice.maximum, official: false, custom: true }
  if (data.balance_level) return { ...data.balance_level, custom: false }
}

// 细环保留一位小数，临界值不能被四舍五入为耗尽或满额。
export function quotaPercent(value: number) {
  const rounded = Number(value.toFixed(1))
  return (value > 0 && rounded === 0 ? '<0.1' : value < 100 && rounded === 100 ? '>99.9' : rounded) + '%'
}
export function percent(value?: number) {
  return value == null ? '--' : quotaPercent(value)
}
export function clock(seconds?: number, format: 'date' | 'clock' | 'full' = 'full', beijing = false) {
  if (!seconds) return '--'
  const date = new Date(seconds * 1000)
  const zone = beijing ? 'Asia/Shanghai' : undefined
  const day = date.toLocaleDateString('zh-CN', { timeZone: zone, month: '2-digit', day: '2-digit' })
  const time = date.toLocaleTimeString('zh-CN', {
    timeZone: zone,
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  })
  return format === 'clock' ? time : format === 'date' ? day : day + ' ' + time
}
export function compactQuotas(windows: Quota[]) {
  const primary = windows[0]
  if (!primary) return []
  // 两个不同模型的短周期不能画成主额度与周额度，尤其是 Gemini 与 Claude/GPT 同时显示时。
  if (primary.minutes !== 300 && !primary.title.endsWith('5h')) return [primary]
  const group = primary.title.replace(/5h$/, '')
  const weekly = windows
    .slice(1)
    .find((w) => w.title === group + '7d' && (!w.minutes || w.minutes === 10080))
  return weekly ? [primary, weekly] : [primary]
}

export function tone(window: Quota, stale = false, threshold?: number) {
  if (stale || (window.reset && window.reset * 1000 <= now.value)) return 'stale'
  if (window.remaining === 0) return 'empty-quota'
  return window.remaining <= (threshold ?? prefs.value.threshold) ? 'low' : 'normal'
}
export function heat(value: number, maximum: number) {
  if (!value || !maximum) return dark.value ? '#ffffff12' : '#12131812'
  const alpha = [28, 45, 62, 80, 100][Math.min(4, Math.ceil((value / maximum) * 5) - 1)]
  return 'color-mix(in srgb,var(--chart-color, var(--accent)) ' + alpha + '%,transparent)'
}
export function dateLabel(key: string) {
  return key.slice(5).replace('-', '/')
}
export function quotaName(label: string, remaining = false) {
  const name = label.replace(/^Gemini · (?=5h|7d)/, '')
  if (name === '5h') return t(remaining ? '5 小时剩余额度' : '5 小时额度')
  if (name === '7d') return t(remaining ? '每周剩余额度' : '每周额度')
  if (name === 'Monthly') return t(remaining ? '每月剩余额度' : '每月额度')
  return remaining ? name + ' · ' + t('剩余') : name
}

// 细环和主页只对有独立色值的额度平台使用品牌色，黑色图标跟随主题。
export const providerColors: Record<string, string> = {
  codex: '#49a3b0', openai: '#49a3b0', claude: '#cc7c5e',
  antigravity: '#4285f4', deepseek: '#4d6bfe',
  workbuddy: '#0dc8a5', trae: '#32f08c', qoder: '#2adb5c',
}

export function ringTint(id?: string, quota?: Quota) {
  const color = id && prefs.value.ring_colors?.[id]
  if (color !== 'auto') return color
  // 颜色按剩余额度分档，余额和积分没有额度上限，不能当作百分比。
  if (!quota) return
  if (quota.remaining <= 25) return 'var(--red)'
  return quota.remaining <= 50 ? 'var(--warn)' : 'var(--green)'
}
