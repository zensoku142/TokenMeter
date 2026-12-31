import { providers, accountText } from './accounts.mjs'
import { text } from './values.mjs'

const asArray = value => Array.isArray(value) ? value : []
const lower = value => text(value).toLowerCase()
const match = (value, options, fallback = '') => options.includes(value) ? value : fallback
const money = value => text(value).slice(0, 8).toUpperCase() || null
const present = obj => Object.values(obj).some(v => v != null && v !== '')
const control = /[\x00-\x1f\x7f]/g

// 不同客户端用两种字段拼写。限定读取键，保留 0、false 与未上报的区别。
function read(row, key) {
  return row[key] ?? row[key.replace(/[A-Z]/g, ch => '_' + ch.toLowerCase())]
}

function numeric(raw) {
  if (typeof raw === 'string' && raw.trim()) raw = Number(raw.replace(/[$%,]/g, ''))
  return Number.isFinite(raw) ? raw : null
}

function integer(value) {
  const n = numeric(value)
  return n === null ? null : Math.max(0, Math.floor(n))
}

function instant(value) {
  if (value == null || value === '') return null
  const ms = typeof value === 'number' ? value * (value < 2e10 ? 1000 : 1) : String(value)
  const d = new Date(ms)
  return Number.isFinite(d.valueOf()) ? d.toISOString() : null
}

function dateText(value) {
  const day = text(value)
  if (/^\d{4}-\d\d-\d\d$/.test(day)) return day
  return instant(day)?.slice(0, 10) || (day.length <= 32 ? day : '')
}

export const order = ['session', 'daily', 'weekly', 'billing']

export function limitWindow(row) {
  if (!row || typeof row !== 'object') return null
  const key = lower(row.kind || row.type || row.name || row.window || row.windowKind).replace(/[\s_-]/g, '')
  const kind = ['monthly', 'billingcycle'].includes(key) ? 'billing' : key
  if (!order.includes(kind)) return null
  const label = text(row.label || row.displayLabel || row.title)
  const used = numeric(row.used)
  const limit = numeric(row.limit)
  let percent = numeric(read(row, 'usedPercent') ?? row.utilization ?? row.percent)
  if (percent === null && used !== null && limit > 0) percent = used / limit * 100
  const usedPercent = percent === null ? null : Math.max(0, Math.min(100, percent))
  const detail = String(row.detail ?? read(row, 'detailText') ?? '').replace(control, ' ').replace(/\s+/g, ' ').trim()
  const out = {
    kind, label: label.length > 32 ? '' : label.replace(/[^a-z0-9 +._/-]/gi, '').replace(/ +/g, ' ').trim(),
    used, limit, remaining: numeric(row.remaining), usedPercent,
    remainingPercent: usedPercent === null ? null : Number((100 - usedPercent).toFixed(3)),
    resetsAt: instant(read(row, 'resetsAt') ?? read(row, 'resetAt')),
    windowMinutes: numeric(read(row, 'windowMinutes') ?? row.windowDurationMins),
    resetDescription: String(row.resetDescription || ''), detail: detail.slice(0, 96), currency: money(row.currency),
    showMeter: row.showMeter !== false && row.meter !== false,
  }
  const id = String(read(row, 'limitId') || '').replace(control, '').trim()
  const product = typeof row.productId === 'string' && lower(row.productId)
  if (['credits', 'spend'].includes(lower(row.metric))) out.metric = lower(row.metric)
  if (['local', 'web'].includes(lower(row.source))) out.source = lower(row.source)
  if (id && id.length <= 128) out.limitId = id
  if (product && /^[a-z][a-z0-9-]{0,63}$/.test(product)) out.productId = product
  const boundary = lower(read(row, 'boundaryKind'))
  if (['reset', 'expiry', 'mixed'].includes(boundary)) out.boundaryKind = boundary
  if (row.additional === true) out.additional = true
  return out
}

function sortIndex(provider, window) {
  const position = order.indexOf(window.kind)
  if (provider === 'cursor') {
    if (window.metric === 'spend') return 4
    const priority = new Map([['Requests', 0], ['Cursor Models', 0], ['Other Models', 1], ['Grok Bot', 2]])
    return priority.get(window.label) ?? 3
  }
  if (provider === 'codex' && window.additional) return position + 4
  if (provider !== 'antigravity') return position
  const label = lower(window.label)
  const pool = /^(.+) (5-hour|weekly)$/.exec(label)
  if (pool) {
    const group = ['gemini', 'gemini 4 argon', 'claude/gpt'].indexOf(pool[1])
    return group === -1 ? 12 : group * 4 + position
  }
  return position + (label.includes('gemini') ? 0 : /claude|gpt/.test(label) ? 4 : 8)
}

function balanceOf(row) {
  if (!row || typeof row !== 'object') return null
  const result = {
    amount: numeric(row.amount ?? row.balance ?? read(row, 'accountBalance')),
    currency: money(row.currency || row.balanceCurrency || row.balance_currency || row.accountCurrency || row.account_currency),
    requestCount: integer(read(row, 'requestCount')),
    planStatus: match(lower(read(row, 'planStatus')), ['active', 'expired'], null),
    snapshotDate: dateText(read(row, 'snapshotDate') ?? row.date),
  }
  for (const key of ['todaySpend', 'weekSpend', 'monthSpend', 'allTimeSpend', 'giftBalance', 'cashBalance',
    'planUsed', 'planLimit', 'planPercent', 'todayTokenTotal']) result[key] = numeric(read(row, key))
  for (const key of ['searchSpend', 'fetchSpend']) {
    const n = numeric(read(row, key))
    if (n !== null) result[key] = n
  }
  for (const key of ['quotaGroup', 'todayUsageBasis']) result[key] = String(read(row, key) ?? '').trim().slice(0, 64)
  for (const key of ['expiresAt', 'trackingSince']) result[key] = instant(read(row, key))
  for (const key of ['todayUsageDate', 'latestModelUsageDate']) result[key] = dateText(read(row, key))
  const tranches = []
  for (const item of asArray(row.tranches)) {
    const amount = numeric(item?.amount)
    if (amount !== null) tranches.push({ amount, currency: money(item.currency), expiresAt: instant(read(item, 'expiresAt')) })
  }
  const expiry = entry => entry.expiresAt ? Date.parse(entry.expiresAt) : Infinity
  if (tranches.length) result.tranches = tranches.sort((a, b) => expiry(a) - expiry(b))
  const tracking = read(row, 'monthSinceTracking')
  return tracking === undefined && !present(result) ? null : { ...result, monthSinceTracking: Boolean(tracking) }
}

function grantOf(row) {
  const item = {}
  for (const key of ['id', 'label']) if (row[key]) item[key] = String(row[key])
  for (const key of ['resetsLeft', 'resetsTotal', 'startsAt', 'endsAt']) {
    const result = key.startsWith('resets') ? integer(read(row, key)) : instant(read(row, key))
    if (result !== null) item[key] = result
  }
  for (const key of ['usableNow', 'useRequiresLimit', 'paused']) {
    const value = read(row, key)
    if (value !== undefined) item[key] = Boolean(value)
  }
  const clears = new Set(asArray(row.clears).map(text).filter(Boolean))
  if (clears.size) item.clears = Array.from(clears)
  return item
}

function credits(row) {
  if (!row || typeof row !== 'object') return null
  const availableCount = integer(read(row, 'availableCount') ?? row.available ?? read(row, 'remainingCount'))
  const dates = new Set()
  for (const item of asArray(row.expirations ?? row.expirationTimes ?? read(row, 'expiresAtList') ?? row.credits)) {
    if (item?.status && String(item.status).toLowerCase() !== 'available') continue
    const expiry = instant(item && typeof item === 'object' ? read(item, 'expiresAt') ?? read(item, 'nextExpiresAt') : item)
    if (expiry) dates.add(expiry)
  }
  const grants = asArray(row.grants).filter(it => it && typeof it === 'object').map(grantOf)
  const expiry = instant(read(row, 'nextExpiresAt') ?? read(row, 'nextExpirationAt') ?? read(row, 'expiresAt'))
  const expirations = Array.from(dates).sort()
  const result = { availableCount, nextExpiresAt: [expiry, expirations[0]].filter(Boolean).sort()[0] || null }
  if (grants.length) result.grants = grants
  if (expirations.length) result.expirations = expirations
  return present(result) ? result : null
}

function usageOf(row) {
  if (!row || typeof row !== 'object') return
  const out = { period: match(text(row.period), ['today', 'week', 'month', 'allTime']) }
  for (const key of ['requests', 'todayTokens', 'weekTokens', 'inputTokens', 'outputTokens',
    'cacheReadTokens', 'cacheCreationTokens', 'totalTokens']) out[key] = integer(read(row, key))
  for (const key of ['standardCost', 'actualCost', 'averageDurationMs']) {
    const num = numeric(read(row, key))
    out[key] = num === null ? null : Math.max(0, num)
  }
  if (present(out)) return out
}

export function otherKeys(keys, primary) {
  const set = new Set(asArray(keys).map(text))
  set.delete(text(primary))
  return Array.from(set).filter(key => key && key.length <= 128).sort().slice(0, 8)
}

function account(row) {
  const provider = lower(row?.provider)
  if (!providers.has(provider)) return
  const balance = balanceOf(row.balance)
  const email = lower(row.accountEmail ?? row.email)
  const region = lower(row.region)
  const windows = asArray(row.windows).map(limitWindow).filter(Boolean)
  windows.sort((a, b) => sortIndex(provider, a) - sortIndex(provider, b))
  if (balance?.amount != null && !windows.some(w => w.metric === 'credits')) {
    windows.push(limitWindow({ kind: 'billing', label: 'Balance', metric: 'credits', currency: balance.currency, remaining: balance.amount }))
  }
  const item = {
    provider, accountKey: String(row.accountKey || ''),
    accountLabel: accountText(row.accountLabel), planLabel: accountText(row.planLabel),
    accountName: accountText(row.accountName ?? row.accountLogin ?? row.login, 'name'),
    accountEmail: email.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ? email : '',
    workspaceKind: match(lower(row.workspaceKind), ['personal']),
    status: match(text(row.status), ['ok', 'disabled', 'notConfigured', 'unauthorized', 'rateLimited',
      'sourceRateLimited', 'unavailable'], 'error'),
    source: match(lower(row.source), ['cli', 'api', 'local', 'rpc', 'web', 'oauth']),
    sourceDetail: match(lower(read(row, 'sourceDetail')), ['app', 'ide', 'cli', 'managed', 'unknown']),
    updatedAt: instant(row.updatedAt) || instant(row.checkedAt),
    windows, balance, balanceUsd: numeric(row.balanceUsd),
    resetCredits: credits(row.resetCredits ?? read(row, 'rateLimitResetCredits')),
    region: region.length <= 16 ? region : '',
  }
  const aliases = otherKeys(row.accountKeyAliases, item.accountKey)
  if (aliases.length) item.accountKeyAliases = aliases
  const usage = usageOf(read(row, 'usageSummary'))
  if (usage) item.usageSummary = usage
  if (['accountVerification', 'appSessionEncrypted'].includes(text(row.actionRequired))) item.actionRequired = text(row.actionRequired)
  const adapter = lower(read(row, 'adapterId'))
  if (provider === 'thirdparty' && /^[a-z0-9-]{1,32}$/.test(adapter)) item.adapterId = adapter
  if (provider === 'opencode' && row.webAccountKey) item.webAccountKey = String(row.webAccountKey)
  if (provider === 'qoder' && item.accountKey && row.accountKeyPortable === true) item.accountKeyPortable = true
  const link = row.relatedAccountKey
  if (provider === 'minimax' && item.source === 'api' && typeof link === 'string' && link !== item.accountKey
    && /^sha256:[a-f0-9]{64}$/.test(link)) item.relatedAccountKey = link
  return item
}

export function limits(input) {
  const interval = numeric(input?.refreshMs)
  const result = {
    updatedAt: instant(input?.updatedAt), refreshMs: interval > 0 ? Math.round(interval) : 300000,
    providers: asArray(input?.providers).map(account).filter(Boolean),
  }
  const ids = new Set(asArray(input?.multiAccountProviders))
  const multiple = Array.from(providers).filter(id => ids.has(id))
  if (multiple.length) result.multiAccountProviders = multiple
  return result
}
