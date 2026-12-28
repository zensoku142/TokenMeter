import type { DesktopReading, Reading } from './types'
import { amount, compact, creditProviders } from './state'
import { currentMetrics, money, quotaName, quotaPercent } from './metrics'
import { overviewDay } from './overview'
import { t } from './i18n'

export const readingOptions: Record<DesktopReading, string> = {
  primary: '默认读数', weekly: '每周额度', lowest: '最低剩余', balance: '余额或积分',
}

// 移植 Token Monitor v0.111.0 trayLayout.js 的 selectWindow 和 formatSelectionHeadline。
// 固定当前账户。指定周期不可用时不借其他周期或其他账户的数字。
export function desktopReading(mode: DesktopReading, provider: string, data: Reading | undefined, now: number) {
  const windows = data?.windows ?? []
  const subscription = ['codex', 'claude', 'cursor', 'antigravity', ...creditProviders].includes(provider)
  if (mode === 'balance') {
    const credits = data?.metrics.Credits
    const value = data?.balance != null
      ? amount({ ...data, windows: [] }, true, provider)
      : credits != null && !data?.unlimited ? compact(credits) : '--'
    return { value, label: t(credits != null || data?.currency === 'credits' ? '积分' : '余额'), windows: [] }
  }
  if (mode === 'primary') {
    const value = subscription
      ? amount(data, true, provider).replace('—', '--')
      : money(currentMetrics(data, overviewDay(new Date(now))).today_cost, data?.currency)
    const label = subscription ? (windows.length ? quotaName(windows[0].title) : t('默认读数')) : t('今日使用')
    return { value, label, windows }
  }
  const eligible = windows.filter(w => (!w.reset || w.reset * 1000 > now) &&
    (mode === 'lowest' || w.minutes === 10080 || w.title.endsWith('7d')))
  const chosen = (mode === 'weekly' && eligible.find(w => w.title === '7d')) ||
    eligible.sort((a, b) => a.remaining - b.remaining)[0]
  return {
    value: chosen ? quotaPercent(chosen.remaining) : '--',
    label: chosen ? quotaName(chosen.title) : t(readingOptions[mode]),
    windows: chosen ? [chosen] : [],
  }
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
