import { limits, order, otherKeys } from './quota-fields.mjs'
import { text, staleAfter } from './values.mjs'

const byAccount = new Set([
  'claude', 'codex', 'opencode', 'hermes', 'cursor', 'cline', 'factory', 'mimo', 'zaiteam', 'deepseek',
  'openrouter', 'volcengine', 'alibaba', 'notion', 'manus', 'hark', 'opendesign', 'thirdparty',
])

// 老版本用固定的默认槽位标识。在不同机器上它们不能证明两条观测属于同一账号。
const qoderSlot = 'sha256:c325fbf2f2b9a182e7edbdf6f2163efde2b6b8c460a7c93bcc607c8cf31a5b52'
const workbuddySlots = new Set([
  'sha256:6ff2121c4f5c0196427ef836a66871994d1208557ff71d282c5ada1964378185',
  'sha256:89611f6e433217c45827d1bc99bcabe93a3dc58ff826efd996601ca74349348b',
])
const emptySlot = r => r.provider === 'workbuddy' && r.status !== 'ok' && !r.accountName
  && !r.accountEmail && workbuddySlots.has(r.accountKey)
const setup = r => r.status === 'disabled' || r.status === 'notConfigured'
const identified = r => Boolean(r.accountKey && !setup(r) && !emptySlot(r))
const reading = r => r.balanceUsd !== null || r.windows.length !== 0
const time = r => Date.parse(r.updatedAt) || 0
const quality = r => r.status === 'ok' ? 3 : r.status === 'rateLimited' ? 2 : setup(r) ? 0 : 1
const identity = r => [r.provider, r.accountKey || r.status].join(':')
const machine = r => ':device:' + r.sourceDeviceId

export function mergeLimits(old, incoming) {
  const source = limits(incoming.limits)
  if (!source.providers.length) return source
  const covered = new Set(source.providers.filter(row => row.accountKey).map(identity))
  const kept = new Set()
  const multiple = new Set(source.multiAccountProviders)
  const rows = []
  // 无界面的采集进程可能看不到桌面密钥。收到“未配置”时，只继承其他运行环境已有的账号。
  for (const row of source.providers) {
    const id = row.provider
    if (row.status === 'notConfigured' && ['copilot', 'deepseek', 'factory', 'minimax'].includes(id)) {
      if (kept.has(id)) continue
      const before = text(old.agentRuntime)
      const now = text(incoming.agentRuntime)
      const retained = old.limits.providers.filter(r => {
        if (r.provider !== id || !identified(r) || covered.has(identity(r))) return false
        if (id === 'copilot' && r.sourceDetail === 'managed') return now === 'headless-agent'
        return before && now && before !== now
      })
      if (retained.length) {
        kept.add(id)
        if (old.limits.multiAccountProviders?.includes(id)) multiple.add(id)
        rows.push(...retained)
        continue
      }
    }
    rows.push(row)
  }
  return limits({ ...source, providers: rows, multiAccountProviders: [...multiple] })
}

function accountId(row) {
  const key = identity(row)
  switch (row.provider) {
    case 'alibaba': return key + ':' + row.region
    case 'muse': return key + ':source:' + row.source + (row.source === 'web' ? '' : machine(row))
    case 'qoder': return key + ':site:' + row.region + (row.accountKey === qoderSlot ? machine(row) : '')
    case 'antigravity':
      if (row.accountEmail && identified(row)) return key
      if (row.status === 'notConfigured' && !row.accountKey && !row.windows.length) return key
      return key + machine(row)
    default: return key
  }
}

function displayId(row, multiple) {
  const id = row.provider
  if (row.accountKey && (multiple || ['copilot', 'minimax', 'workbuddy'].includes(id))) return accountId(row)
  if (id === 'muse' && row.source === 'web') return 'muse:source:web'
  if (id === 'antigravity' || id === 'muse' || ((byAccount.has(id) || id === 'qoder') && identified(row))) {
    return accountId(row)
  }
  return id
}

function channel(row, perAccount = true) {
  if (row.provider === 'muse' || row.provider === 'minimax') return row.source
  if (row.provider === 'opendesign' && perAccount) return row.accountKey
  return ''
}

function windowScore(row) {
  if (row.provider === 'opencode') return row.windows.length
  if (row.provider === 'codex') return Number(row.windows.length > 0)
  return 0
}

function compare(a, b) {
  return Number(b.stale) - Number(a.stale) || quality(a) - quality(b)
}

function choose(a, b, multiple) {
  if (!a) return b
  const score = compare(a, b) || windowScore(a) - windowScore(b) || time(a) - time(b)
  let [best, other] = score > 0 ? [a, b] : [b, a]
  if (multiple && best.accountKey !== other.accountKey) return best
  if (!best.balance && other.balance && !other.stale) {
    best = { ...best, balance: other.balance }
    const credits = other.windows.find(w => w.metric === 'credits')
    if (credits && !best.windows.some(w => w.metric === 'credits')) best.windows = best.windows.concat(credits)
  }
  if (best.accountKey !== other.accountKey || best.region !== other.region) return best
  if (best.provider === 'minimax' && best.region && best.accountKey && !best.relatedAccountKey && other.relatedAccountKey) {
    return { ...best, relatedAccountKey: other.relatedAccountKey }
  }
  if (best.provider === 'qoder' && (best.accountKeyPortable || other.accountKeyPortable)) {
    const aliases = otherKeys([...(best.accountKeyAliases || []), ...(other.accountKeyAliases || [])], best.accountKey)
    best = { ...best, accountKeyPortable: true }
    if (aliases.length) best.accountKeyAliases = aliases
  }
  return best
}

function keys(row) {
  return [row.accountKey, row.webAccountKey, ...(row.accountKeyAliases || [])].map(text).filter(Boolean)
}

// OpenCode 可能把同一账号的本机额度、网页额度和余额分开上报，按账号别名求连通组。
function connected(rows) {
  const owners = new Map()
  const groups = new Set()
  let index = 0
  for (const row of rows) {
    const ids = keys(row)
    const hits = new Set(ids.map(id => owners.get(id)).filter(Boolean))
    const group = { rows: [row], ids: new Set(ids), index: index++ }
    for (const hit of [...hits].sort((a, b) => a.index - b.index)) {
      for (const member of hit.rows) group.rows.push(member)
      for (const id of hit.ids) group.ids.add(id)
      groups.delete(hit)
    }
    for (const id of group.ids) owners.set(id, group)
    groups.add(group)
  }
  return groups
}

const componentKey = r => JSON.stringify([r.sourceDeviceId, r.source, r.accountLabel, r.windows, r.balanceUsd])
const priority = source => source === 'web' ? 2 : source === 'local' ? 1 : 0

function preferWindow(next, previous) {
  if (!previous) return true
  const rank = priority(next.window.source)
  const diff = rank - priority(previous.window.source)
  if (diff) return diff > 0
  if (!rank && next.row === previous.row) return false
  const key = pair => JSON.stringify([pair.row.sourceDeviceId, pair.window])
  return (time(next.row) - time(previous.row) || key(next).localeCompare(key(previous))) > 0
}

function mergeOpenCode({ rows, ids }) {
  const winner = rows.reduce((a, b) => {
    const rank = compare(a, b) || time(a) - time(b) || windowScore(a) - windowScore(b)
      || componentKey(a).localeCompare(componentKey(b))
    return rank >= 0 ? a : b
  })
  const parts = new Map()
  let balance
  for (const row of rows) {
    if ((!winner.stale && row.stale) || (winner.status === 'ok' && row.status !== 'ok')) continue
    if (row.balanceUsd !== null && (!balance || (time(row) - time(balance)
      || componentKey(row).localeCompare(componentKey(balance))) > 0)) balance = row
    for (const window of row.windows) {
      const id = [window.kind, window.metric, window.label].join(':')
      const next = { row, window }
      if (preferWindow(next, parts.get(id))) parts.set(id, next)
    }
  }
  const selected = Array.from(parts.values())
  const windows = selected.map(item => item.window).sort((a, b) =>
    order.indexOf(a.kind) - order.indexOf(b.kind) || a.label.localeCompare(b.label))
  const balanceUsd = balance?.balanceUsd ?? winner.balanceUsd
  const origins = new Set(selected.map(item => item.row.source))
  let source = winner.source
  if (windows.some(w => w.source === 'local')) source = 'local'
  else if (origins.size === 1 && (origins.has('api') || origins.has('oauth'))) source = selected[0].row.source
  else if (balanceUsd !== null || windows.some(w => w.source === 'web')) source = 'web'
  const web = [...new Set(rows.map(r => text(r.webAccountKey)).filter(Boolean))].sort()
  const roots = web.filter(id => !rows.some(r => r.webAccountKey && r.webAccountKey !== id && r.accountKeyAliases?.includes(id)))
  const canonical = roots.length === 1 ? roots[0] : web[0]
  const result = { ...winner, source, windows, balanceUsd, accountKey: canonical || winner.accountKey }
  if (canonical) result.webAccountKey = canonical
  const aliases = otherKeys([...ids], result.accountKey)
  if (aliases.length) result.accountKeyAliases = aliases
  return result
}


function consolidate(rows, multiple) {
  const id = rows[0].provider
  const stale = rows.filter(row => row.stale && row.sourceDeviceId && reading(row) && quality(row) >= 2)
  const configured = new Set()
  const fresh = new Set()
  const ready = new Set()
  const channels = new Set()
  const ordinary = new Map()
  const components = []
  for (const row of rows) {
    const lane = channel(row, false)
    const key = channel(row)
    // 未配置的机器不能把另一台暂时离线的机器上最后一次有效额度抹掉。
    const fallback = setup(row) && !reading(row) && row.sourceDeviceId && stale.filter(r =>
      r.sourceDeviceId !== row.sourceDeviceId && channel(r, false) === lane)
    if (fallback?.length && (!row.accountKey || fallback.some(r => accountId(r) === accountId(row)
      || displayId(r, multiple) === displayId(row, multiple)))) continue
    if (identified(row)) {
      channels.add(lane)
      configured.add(key)
    }
    if (!row.stale && !fallback?.length) {
      fresh.add(key)
      if (identified(row)) ready.add(key)
    }
    if (id === 'opencode' && identified(row)) components.push(row)
    else {
      const account = accountId(row)
      if (!ordinary.has(account)) ordinary.set(account, [])
      ordinary.get(account).push(row)
    }
  }

  const candidates = new Map()
  for (const [key, group] of ordinary) {
    let winner = group.reduce((a, b) => choose(a, b, multiple))
    if (id === 'antigravity' && winner.accountKey && winner.accountEmail) {
      const labels = group.filter(r => !r.stale && r.accountLabel && ['rpc', 'oauth'].includes(r.source))
      const plan = labels.reduce((a, b) => !a || b.updatedAt > a.updatedAt ? b : a, null)
      if (plan) winner = { ...winner, accountLabel: plan.accountLabel, planLabel: '' }
    }
    candidates.set(key, winner)
  }
  for (const group of connected(components)) {
    const account = mergeOpenCode(group)
    candidates.set(accountId(account), account)
  }

  const final = new Map()
  const accounts = Array.from(candidates.values())
  const hasAccount = accounts.some(r => r.accountKey && !emptySlot(r))
  const active = accounts.some(identified)
  const portable = accounts.filter(r => r.accountKeyPortable && identified(r))
  const sources = new Set(accounts.filter(r => r.accountKey).map(r => r.source))
  for (const row of accounts) {
    if (hasAccount && emptySlot(row)) continue
    if (id === 'minimax' && !row.accountKey && sources.size && (!row.source || sources.has(row.source))) continue
    if (id === 'opendesign' && active && setup(row) && !(multiple && row.accountKey)) continue
    if (id === 'qoder' && row.accountKey && row.accountKey !== qoderSlot && !row.accountKeyPortable) {
      const linked = portable.filter(r => r.region === row.region && r.accountKeyAliases?.includes(row.accountKey))
      if (linked.length === 1 && linked[0].status === 'ok' && (!linked[0].stale || row.stale)) continue
    }
    if (multiple && !row.accountKey && channels.has(channel(row, false))) continue
    const preserve = row.accountKey && (multiple || id === 'copilot' || id === 'minimax'
      || (id === 'qoder' && identified(row)) || (id === 'workbuddy' && !emptySlot(row)))
    if (!preserve) {
      const key = channel(row)
      const current = fresh.has(key)
      if (row.stale && current) continue
      if (!identified(row) && (current ? ready : configured).has(key)) continue
    }
    const key = displayId(row, multiple)
    final.set(key, choose(final.get(key), row, multiple))
  }
  return Array.from(final.values())
}

const label = row => row.accountEmail || row.accountName || row.accountLabel || row.accountKey

export function combinedLimits(devices, now) {
  const multiple = new Set()
  const groups = new Map()
  for (const device of devices) {
    const summary = limits(device.limits)
    for (const provider of summary.multiAccountProviders || []) multiple.add(provider)
    const ttl = Math.max(staleAfter(device.syncUploadIntervalMs), summary.refreshMs * 2)
    for (const row of summary.providers) {
      const updated = Date.parse(row.updatedAt || summary.updatedAt)
      row.sourceDeviceId = String(device.deviceId || '')
      row.stale = Boolean(device.stale || (updated && now - updated > ttl))
      if (!groups.has(row.provider)) groups.set(row.provider, [])
      groups.get(row.provider).push(row)
    }
  }
  const providers = []
  for (const [id, rows] of groups) {
    for (const row of consolidate(rows, multiple.has(id))) providers.push(row)
  }
  providers.sort((a, b) => a.provider.localeCompare(b.provider) || label(a).localeCompare(label(b)))
  return { updatedAt: new Date(now).toISOString(), providers }
}
