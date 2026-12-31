import type { DesktopReading, Reading } from './types'
import { amount, compact, creditProviders } from './state'
import { currentMetrics, money, quotaName, quotaPercent } from './metrics'
import { overviewDay } from './overview'
import { t } from './i18n'

export const readingOptions: Record<DesktopReading, string> = {
  primary: '默认读数', weekly: '每周额度', lowest: '最低剩余', balance: '余额或积分',
}

const subscriptions = new Set(['codex', 'claude', 'cursor', 'antigravity', ...creditProviders])

function selectQuota(windows: Reading['windows'], weekly: boolean, now: number) {
  let lowest: Reading['windows'][number] | undefined
  for (const item of windows) {
    if (item.reset && item.reset * 1000 <= now) continue
    if (weekly) {
      // 明确标为 7d 的主窗口优先，同周期的模型窗口只在没有主窗口时参与比较。
      if (item.title === '7d') return item
      if (item.minutes !== 10080 && !item.title.endsWith('7d')) continue
    }
    if (!lowest || item.remaining < lowest.remaining) lowest = item
  }
  return lowest
}

export function desktopReading(mode: DesktopReading, provider: string, data: Reading | undefined, now: number) {
  const windows = data?.windows ?? []
  if (mode === 'weekly' || mode === 'lowest') {
    const quota = selectQuota(windows, mode === 'weekly', now)
    if (!quota) return { value: '--', label: t(readingOptions[mode]), windows: [] }
    return { value: quotaPercent(quota.remaining), label: quotaName(quota.title), windows: [quota] }
  }

  if (mode === 'balance') {
    const credits = data?.metrics.Credits
    const label = t(data?.currency === 'credits' || credits != null ? '积分' : '余额')
    // 余额模式的短读数不能让首个订阅周期覆盖余额。零余额也要如实展示。
    if (data?.balance != null) return { value: amount({ ...data, windows: [] }, true, provider), label, windows: [] }
    return { value: credits == null || data?.unlimited ? '--' : compact(credits), label, windows: [] }
  }

  if (subscriptions.has(provider)) {
    const label = windows.length ? quotaName(windows[0].title) : t(readingOptions.primary)
    return { value: amount(data, true, provider).replace('—', '--'), label, windows }
  }
  const { today_cost } = currentMetrics(data, overviewDay(new Date(now)))
  return { value: money(today_cost, data?.currency), label: t('今日使用'), windows }
}

// Windows 托盘没有可见的标题区域。图标只画简短读数，悬停提示保留完整单位。
export function trayPixels(value: string, stale: boolean, low: boolean) {
  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = 32
  const ctx = canvas.getContext('2d')
  if (!ctx) return null
  ctx.fillStyle = stale || value === '--' ? '#515966' : low ? '#b43e28' : '#1559ba'
  ctx.beginPath()
  ctx.roundRect(0, 0, 32, 32, 6)
  ctx.fill()
  const text = value.endsWith('%') ? value.slice(0, -1) : value
  ctx.fillStyle = 'white'
  ctx.font = 'bold ' + (text.length <= 2 ? 25 : 19) + 'px "Segoe UI"'
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  ctx.fillText(text, 16, 15, 30)
  return Array.from(ctx.getImageData(0, 0, 32, 32).data)
}
