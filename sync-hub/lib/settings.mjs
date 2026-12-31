import { accountText, providers } from './accounts.mjs'
import { failure, record } from './values.mjs'

export const capabilities = {
  ok: true, version: 1, sessionTitles: { enabled: false, scopedCleanup: true }, sharedSettings: true,
}

function check(valid, message) {
  if (!valid) throw failure(400, 'bad_request', { message })
}

function fields(input, ...names) {
  check(record(input) && Object.keys(input).every(k => names.includes(k)),
    'expected an object containing only ' + names.join(', '))
}

function modelName(value) {
  check(typeof value === 'string' && value.trim().length > 0 && value.trim().length <= 256,
    'model names must be non-empty strings of at most 256 characters')
  return value.trim()
}

function aliasId(value) {
  return value.toLowerCase().split(/[\s._-]+/).filter(Boolean).join('-')
}

function aliases(input) {
  fields(input, 'modelAliases', 'modelAliasGrouping')
  const { modelAliases, modelAliasGrouping } = input
  check(record(modelAliases) && ['off', 'duplicates', 'prefix'].includes(modelAliasGrouping),
    'modelAliases must be a map and modelAliasGrouping must be off, duplicates or prefix')
  const byId = new Map()
  check(Object.keys(modelAliases).length <= 4096, 'too many model aliases')
  for (const [key, value] of Object.entries(modelAliases)) {
    const name = modelName(key)
    const target = modelName(value)
    const id = aliasId(name)
    check(id && !byId.has(id) && aliasId(target) !== id, 'duplicate or self-referencing model alias')
    byId.set(id, [name, target])
  }
  const ordered = [...byId.values()].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)
  return { modelAliases: Object.fromEntries(ordered), modelAliasGrouping }
}

const rates = ['inputPerM', 'outputPerM', 'cacheReadPerM', 'cacheWritePerM', 'cacheWrite1hPerM']

function pricing(input) {
  check(Array.isArray(input) && input.length <= 4096, 'customPricing must be a bounded array')
  const byModel = new Map()
  for (const item of input) {
    fields(item, 'modelId', ...rates)
    const modelId = modelName(item.modelId)
    check(!byModel.has(modelId), 'duplicate custom pricing model')
    const row = { modelId }
    for (const key of rates) {
      if (item[key] == null || item[key] === '') continue
      check(Number.isFinite(item[key]) && item[key] >= 0, 'invalid ' + key)
      row[key] = item[key]
    }
    check('inputPerM' in row || 'outputPerM' in row, 'custom pricing needs an input or output rate')
    byModel.set(modelId, row)
  }
  return [...byModel.keys()].sort().map(id => byModel.get(id))
}

function accountKey(key) {
  return typeof key === 'string' && key.length && key.length <= 256 && key === key.trim()
}

function labels(map, field) {
  check(record(map) && Object.keys(map).length <= 200, 'invalid account presentation labels')
  return Object.fromEntries(Object.entries(map).map(([key, value]) => {
    check(accountKey(key) && typeof value === 'string' && value.length <= 256, 'invalid account label')
    const label = accountText(value, field)
    check(!value.trim() || label, 'invalid account label')
    return [key, label]
  }))
}

function presentation(input) {
  check(record(input) && Object.keys(input).length <= providers.size, 'invalid account presentation')
  const result = {}
  for (const id of Object.keys(input).sort()) {
    check(providers.has(id), 'unknown provider')
    const group = input[id]
    fields(group, 'labels', 'order', ...id === 'antigravity' ? ['planLabels'] : [])
    const { order } = group
    check(Array.isArray(order) && order.length <= 200 && order.every(accountKey)
      && new Set(order).size === order.length, 'invalid account presentation order')
    const row = { labels: labels(group.labels, 'display'), order: order.slice() }
    if ('planLabels' in group) {
      const plans = labels(group.planLabels, 'plan')
      if (Object.keys(plans).length) row.planLabels = plans
    }
    result[id] = row
  }
  return result
}

const normalize = { modelAliases: aliases, customPricing: pricing, limitAccountPresentation: presentation }

export function setting(state, kind, update) {
  const saved = state.syncSettings[kind] || { version: 1, revision: 0, updatedAt: '', value: null }
  if (update === undefined) return saved
  fields(update, 'baseRevision', 'value')
  const base = update.baseRevision
  check(Number.isSafeInteger(base) && base >= 0, 'baseRevision must be a non-negative integer')
  const value = normalize[kind](update.value)
  if (base !== saved.revision) throw failure(409, 'stale_write', saved)
  check(Number.isSafeInteger(base + 1), 'shared settings revision exhausted')
  return { version: 1, revision: base + 1, updatedAt: new Date().toISOString(), value }
}

const validOwner = id => typeof id === 'string' && /^[a-f\d]{8}-[a-f\d]{4}-4[a-f\d]{3}-[89ab][a-f\d]{3}-[a-f\d]{12}$/.test(id)

// 独立部署关闭标题同步。仍需处理旧客户端的撤回，并防止过期设备撤销新所有者的设置。
export function revoke(previous, input) {
  const owner = previous?.owner
  const n = previous?.generation
  const generation = Number.isSafeInteger(n) && n >= 0 ? n : 0
  if (input !== undefined) {
    fields(input, 'enabled', 'owner', 'claim')
    const { enabled, claim } = input
    check(typeof enabled === 'boolean' && (input.owner === undefined || validOwner(input.owner))
      && (claim === undefined || (claim === true && input.owner && enabled)), 'invalid title policy')
    if (enabled) throw failure(403, 'forbidden', { message: 'session title sync is disabled on the server' })
    if (input.owner && input.owner !== owner) return { current: { enabled: false, generation }, changed: false }
  }
  check(Number.isSafeInteger(generation + 1), 'session title generation exhausted')
  const current = { enabled: false, generation: generation + 1 }
  if (input === undefined && validOwner(owner)) current.owner = owner
  return { current, changed: true }
}
