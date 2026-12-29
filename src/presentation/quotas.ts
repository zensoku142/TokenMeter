import { formatCurrencyAmount } from './amounts'
import { homeLabel } from '../widget/labels'
import { visibleQuota } from '../widget/display'
import type { Limit } from '../widget/home'

const periods = ['session','daily','weekly','billing','monthly'] as const
function order(item: Limit['windows'][number]) {
  const index = periods.findIndex(period => period === item.kind)
  return index < 0 ? periods.length : index
}

function countdown(ms: number) {
  if (!(ms > 0)) return ''
  const total = Math.round(ms / 60000)
  const hours = Math.floor(total / 60)
  if (hours >= 24) return Math.floor(hours / 24) + 'd ' + hours % 24 + 'h'
  return hours ? hours + 'h ' + total % 60 + 'm' : total ? total + 'm' : '<1m'
}

// 隐藏项沿用原始键。过滤后再按周期排序和消歧，Antigravity 则保留模型分组顺序。
export function quotaRows(account: Limit, language: string, hidden: unknown, used: boolean, now: number) {
  const visible = visibleQuota(hidden, account.provider)
  const rows = account.windows.filter(w => visible({kind: String(w.kind), label: String(w.label), metric: w.metric}))
  if (account.provider !== 'antigravity') rows.sort((a,b) => order(a) - order(b))
  return rows.map(w => {
    const kind = String(w.kind || '')
    const name = String(w.label || '').trim()
    const cycle = periods.find(period => period === kind)
    let title = name
    if (account.provider === 'antigravity') title = name.replace(/\bweekly$/i, 'Weekly')
    else if (kind === 'billing' && name) {
      if (account.provider === 'cursor' && name === 'Included usage') title = homeLabel(language,'monthly')
    } else if (cycle) {
      const generic = homeLabel(language,cycle)
      const named = !/^(session|5-hour|5h|daily|weekly|monthly|billing)?$/i.test(name) && name.toLowerCase() !== generic.toLowerCase()
      const shared = rows.some(other => other !== w && other.kind === kind)
      title = named && shared ? name + ' ' + generic : generic
    }
    const remaining = w.remainingPercent == null || w.showMeter === false ? undefined
      : Math.min(100, Math.max(0, Number(w.remainingPercent)))
    const percent = remaining == null ? undefined : used ? 100 - remaining : remaining
    const reset = w.resetsAt ? String(w.resetsAt) : undefined
    const left = reset ? Date.parse(reset) - now : 0
    const duration = Number(w.windowMinutes) * 60000
    const pace = left > 0 && left <= duration ? (used ? 1 - left / duration : left / duration) * 100 : undefined
    const value = w.metric === 'credits' ? formatCurrencyAmount(Number(w.remaining),String(w.currency))
      : w.value != null ? String(w.value) : percent == null ? '—' : Math.round(percent) + '%'
    return {key:kind + ':' + name, kind, title, value, remaining, percent, pace, countdown:countdown(left), reset}
  })
}
