import { add, client, count, dictionary, entries, model, number, record } from './values.mjs'
import { addProject, includeSession, projectsFromSessions, sessionRows } from './sessions.mjs'

const axes = { client, model }
const metrics = { CacheReads: 'cacheReadTokens', CacheWrites: 'cacheWriteTokens', Outputs: 'outputTokens' }
const timed = ['timedTokens', 'timedOutputTokens', 'timedDurationMs']
const snake = name => name.replace(/[A-Z]/g, ch => '_' + ch.toLowerCase())
const timer = () => ({ timedTokens: 0, timedOutputTokens: 0, timedDurationMs: 0 })
const sum = obj => Object.values(obj || {}).reduce((s, v) => s + v, 0)

function blank() {
  const period = {
    capabilities: { tokenComponents: true, throughput: true },
    totalTokens: 0, costUsd: 0, unclassifiedTokens: 0, ...timer(),
    modelThroughput: dictionary(), clientModels: dictionary(), clientModelCosts: dictionary(),
    projects: dictionary(), sessions: dictionary(),
  }
  for (const name of Object.values(metrics)) period[name] = 0
  for (const axis in axes) {
    for (const suffix of ['s', 'Costs', ...Object.keys(metrics), 'UnclassifiedTokens']) {
      period[axis + suffix] = dictionary()
    }
  }
  return period
}

function distributeMissing(period, input) {
  const n = count(input.unpricedTokens, period.totalTokens)
  if (n) add(period, 'unpricedTokens', n)
  if (!period.unpricedTokens) return
  // 工具、模型、联合明细是同一份未计价量的三种拆分，不能彼此相加。
  for (const [prefix, normalize] of entries(axes)) {
    const field = prefix + 'UnpricedTokens'
    let left = period.unpricedTokens - sum(period[field])
    for (const [key, value] of entries(input[field])) {
      const id = normalize(key)
      const used = count(value, left)
      if (id && used > 0) {
        add(period[field] ??= dictionary(), id, used)
        left -= used
      }
    }
  }
  const cross = period.clientModelUnpricedTokens ?? dictionary()
  let left = period.unpricedTokens - Object.values(cross).reduce((n, v) => n + sum(v), 0)
  for (const [key, rows] of entries(input.clientModelUnpricedTokens)) {
    const id = client(key)
    if (!id) continue
    let quota = (period.clientUnpricedTokens?.[id] ?? Infinity) - sum(cross[id])
    for (const [raw, value] of entries(rows)) {
      const name = model(raw, id)
      const used = count(value, Math.min(left, quota))
      if (!name || used <= 0) continue
      add(cross[id] ??= dictionary(), name, used)
      left -= used
      quota -= used
    }
  }
  if (Object.keys(cross).length) period.clientModelUnpricedTokens = cross
}

function normalizeTotals(out, input) {
  for (const name of ['totalTokens', ...Object.values(metrics), ...timed]) {
    out[name] = count(input[name] ?? input[snake(name)])
  }
  out.costUsd = number(input.costUsd ?? input.cost_usd ?? input.cost)
  out.timedOutputTokens = Math.min(out.timedOutputTokens, out.outputTokens)
  const supplied = key => Object.hasOwn(input, key) || Object.hasOwn(input, snake(key))
  const legacy = !out.totalTokens || Object.values(metrics).some(supplied)
  const caps = input.capabilities || {}
  out.capabilities.tokenComponents = caps.tokenComponents === true || (caps.tokenComponents !== false && legacy)
  out.capabilities.throughput = caps.throughput === true || (caps.throughput !== false && timed.every(supplied))
  const rest = Math.max(0, out.totalTokens - out.cacheReadTokens - out.cacheWriteTokens - out.outputTokens)
  const missing = out.capabilities.tokenComponents ? 0 : rest
  out.unclassifiedTokens = count(input.unclassifiedTokens ?? input.unclassified_tokens ?? missing, rest)
}

function breakdown(out, input, prefix, normalize) {
  const totals = out[prefix + 's']
  const unknown = prefix + 'UnclassifiedTokens'
  for (const [key, value] of entries(input[prefix + 's'])) {
    const id = normalize(key)
    if (!id) continue
    add(totals, id, count(value))
    let rest = totals[id]
    for (const suffix in metrics) {
      const field = prefix + suffix
      const v = input[field]?.[key]
      if (v) add(out[field], id, count(v))
      rest -= out[field][id] || 0
    }
    const extra = Object.hasOwn(input, unknown) ? count(input[unknown]?.[key], rest)
      : out.capabilities.tokenComponents ? 0 : rest
    if (extra > 0) out[unknown][id] = extra
  }
  for (const [key, value] of entries(input[prefix + 'Costs'])) {
    const id = normalize(key)
    if (id) add(out[prefix + 'Costs'], id, number(value))
  }
}

function modelRates(out, raw) {
  if (record(raw)) {
    for (const [name, values] of entries(raw)) {
      const id = model(name)
      if (!id || !record(values) || !timed.every(field => Object.hasOwn(values, field))) continue
      const row = out.modelThroughput[id] ??= timer()
      row.timedTokens += count(values.timedTokens)
      row.timedDurationMs += count(values.timedDurationMs)
      if (count(values.timedDurationMs)) row.timedOutputTokens += count(values.timedOutputTokens, out.timedOutputTokens)
    }
    for (const [id, row] of entries(out.modelThroughput)) {
      for (const key of timed) row[key] = Math.min(row[key], out[key])
      const ceiling = out.modelOutputs[id] ?? out.outputTokens
      row.timedOutputTokens = row.timedDurationMs ? Math.min(ceiling, row.timedOutputTokens) : 0
    }
    if (!Object.keys(raw).length || Object.keys(out.modelThroughput).length) return
  }
  delete out.modelThroughput
}

// 部分来源的短模型名只在该工具下有意义，不能把其他来源的同名用量一并改掉。
function aliases(input, field) {
  const changes = new Map()
  for (const [provider, rows] of entries(input[field])) {
    const id = client(provider)
    if (id !== 'cursor' && id !== 'antigravity') continue
    for (const [key, value] of entries(rows)) {
      const before = model(key)
      const after = model(key, id)
      if (before === after) continue
      const amount = field === 'clientModelCosts' ? Math.max(0, number(value)) : count(value)
      changes.set(before, { after, amount: (changes.get(before)?.amount ?? 0) + amount })
    }
  }
  return changes
}

function transfer(map, from, to, n) {
  const remainder = map[from] - n
  if (remainder) map[from] = remainder
  else delete map[from]
  add(map, to, n)
}

function reconcileNames(out, input) {
  const unpaid = aliases(input, 'clientModelUnpricedTokens')
  for (const [from, { after, amount }] of aliases(input, 'clientModels')) {
    const n = out.models[from] || 0
    if (!amount || amount > n) continue
    transfer(out.models, from, after, amount)
    if (out.modelThroughput?.[from]) {
      if (amount < n) delete out.modelThroughput
      else {
        const next = out.modelThroughput[after] ??= timer()
        for (const field of timed) next[field] += out.modelThroughput[from][field]
        delete out.modelThroughput[from]
      }
    }
    const componentKeys = ['modelCacheWrites', 'modelCacheReads', 'modelOutputs']
    if (n === amount) {
      for (const field of [...componentKeys, 'modelUnclassifiedTokens', 'modelUnpricedTokens']) {
        if (out[field]?.[from]) transfer(out[field], from, after, out[field][from])
      }
      continue
    }
    const missing = Math.min(n, out.modelUnpricedTokens?.[from] || 0)
    if (missing) {
      let capacity = n - amount
      for (const [tool, rows] of entries(out.clientModelUnpricedTokens)) {
        if (sum(rows) === out.clientUnpricedTokens?.[tool]) {
          capacity -= Math.max(0, (out.clientModels[tool]?.[from] || 0) - (rows[from] || 0))
        }
      }
      const move = Math.min(missing, amount, Math.max(unpaid.get(from)?.amount || 0, missing - capacity))
      out.modelUnpricedTokens[from] = missing
      if (move) transfer(out.modelUnpricedTokens, from, after, move)
    }
    for (const field of componentKeys) delete out[field][from]
    out.modelUnclassifiedTokens[from] = n - amount
    out.modelUnclassifiedTokens[after] = Math.min(out.models[after], amount + (out.modelUnclassifiedTokens[after] || 0))
  }
  for (const [from, { after, amount }] of aliases(input, 'clientModelCosts')) {
    const available = Math.max(0, out.modelCosts[from] || 0)
    if (amount && amount <= available + 1e-9) transfer(out.modelCosts, from, after, Math.min(amount, available))
  }
}

export function periodOf(input, projects = true) {
  const out = blank()
  if (!input || typeof input !== 'object') {
    delete out.modelThroughput
    out.capabilities.throughput = false
    return out
  }
  normalizeTotals(out, input)
  distributeMissing(out, input)
  for (const [axis, id] of entries(axes)) breakdown(out, input, axis, id)
  modelRates(out, input.modelThroughput)
  for (const field of ['clientModels', 'clientModelCosts']) {
    for (const [key, bucket] of entries(input[field])) {
      const provider = client(key)
      if (!provider) continue
      for (const [name, n] of entries(bucket)) {
        const id = model(name, provider)
        if (id) add(out[field][provider] ??= dictionary(), id, field === 'clientModels' ? count(n) : number(n))
      }
    }
  }
  reconcileNames(out, input)
  out.sessions = sessionRows(input, projects)
  if (projects) {
    if (Object.hasOwn(input, 'projects')) {
      for (const [id, row] of entries(input.projects)) addProject(out.projects, id, row)
    } else out.projects = projectsFromSessions(Object.values(out.sessions))
  }
  if (out.unclassifiedTokens || Object.keys(out.clientUnclassifiedTokens).length || Object.keys(out.modelUnclassifiedTokens).length) {
    out.capabilities.tokenComponents = false
  }
  return out
}

function copySession(row) {
  const clone = { ...row }
  for (const field of ['models', 'modelCosts', 'providers']) clone[field] = Object.assign(dictionary(), row[field])
  if (row.modelTokenComponents) {
    clone.modelTokenComponents = dictionary()
    for (const [id, values] of entries(row.modelTokenComponents)) clone.modelTokenComponents[id] = { ...values }
  }
  return clone
}

function roundCosts(values) {
  for (const k of Object.keys(values)) values[k] = Number(values[k].toFixed(6))
}

export function combinePeriods(periods, round = false) {
  const total = blank()
  const scalars = ['totalTokens', 'costUsd', 'unclassifiedTokens', ...Object.values(metrics), ...timed]
  for (const row of periods) {
    for (const key of scalars) total[key] += row[key]
    for (const flag of Object.keys(total.capabilities)) total.capabilities[flag] &&= row.capabilities[flag]
    distributeMissing(total, row)
    if (!row.modelThroughput) delete total.modelThroughput
    if (total.modelThroughput) {
      for (const [id, values] of entries(row.modelThroughput)) {
        const target = total.modelThroughput[id] ??= timer()
        for (const field of timed) target[field] += values[field]
      }
    }
    for (const axis in axes) {
      for (const suffix of ['s', 'Costs', ...Object.keys(metrics), 'UnclassifiedTokens']) {
        const key = axis + suffix
        for (const [id, value] of entries(row[key])) {
          if (value || suffix === 's' || suffix === 'Costs') add(total[key], id, value)
        }
      }
    }
    for (const key of ['clientModels', 'clientModelCosts']) {
      for (const [provider, byModel] of entries(row[key])) {
        const bucket = total[key][provider] ??= dictionary()
        for (const [id, value] of entries(byModel)) add(bucket, id, value)
      }
    }
    for (const [id, project] of entries(row.projects)) addProject(total.projects, id, project)
    for (const session of Object.values(row.sessions)) includeSession(total.sessions, copySession(session))
  }
  if (round) {
    total.totalTokens = Math.round(total.totalTokens)
    total.costUsd = Number(total.costUsd.toFixed(6))
    for (const map of [total.clientCosts, total.modelCosts, ...Object.values(total.clientModelCosts)]) roundCosts(map)
    for (const row of [...Object.values(total.projects), ...Object.values(total.sessions)]) {
      row.costUsd = Number(row.costUsd.toFixed(6))
      if (row.modelCosts) roundCosts(row.modelCosts)
    }
  }
  return total
}

// 设备停止跟踪某个工具时只保留已有的归属，不能把共享模型的全部缓存分量归给它。
function carryComponents(to, source, axis, id, tokens) {
  let remaining = tokens
  for (const [suffix, field] of entries({ ...metrics, UnclassifiedTokens: 'unclassifiedTokens' })) {
    const map = axis + suffix
    const value = Math.min(remaining, source[map][id] || 0)
    if (!value) continue
    add(to[map], id, value)
    if (axis === 'client') to[field] += value
    if (suffix === 'UnclassifiedTokens') to.capabilities.tokenComponents = false
    remaining -= value
  }
}

export function carryClients(target, prior, active, withProjects) {
  const tools = new Set()
  for (const [id, n] of entries(prior.clients)) {
    if (active.has(id) || Object.hasOwn(target.clients, id)) continue
    tools.add(id)
    const cost = prior.clientCosts[id] || 0
    target.clients[id] = n
    target.totalTokens += n
    target.costUsd += cost
    if (cost > 0) target.clientCosts[id] = cost
    carryComponents(target, prior, 'client', id, n)

    const unpaid = count(prior.clientUnpricedTokens?.[id], n)
    const models = dictionary()
    let left = unpaid
    for (const [key, missing] of entries(prior.clientModelUnpricedTokens?.[id])) {
      const amount = Math.min(left, missing, prior.clientModels[id]?.[key] || 0)
      if (amount > 0) {
        models[key] = amount
        left -= amount
      }
    }
    distributeMissing(target, { unpricedTokens: unpaid, clientUnpricedTokens: { [id]: unpaid },
      modelUnpricedTokens: models, clientModelUnpricedTokens: { [id]: models } })
    for (const [key, value] of entries(prior.clientModels[id])) {
      add(target.models, key, value)
      add(target.clientModels[id] ??= dictionary(), key, value)
      if ((prior.models[key] || 0) === value) carryComponents(target, prior, 'model', key, value)
      else if (value) {
        add(target.modelUnclassifiedTokens, key, value)
        target.capabilities.tokenComponents = false
      }
    }
    for (const [key, value] of entries(prior.clientModelCosts[id])) {
      add(target.modelCosts, key, value)
      add(target.clientModelCosts[id] ??= dictionary(), key, value)
    }
  }
  const sessions = []
  for (const item of Object.values(prior.sessions)) {
    if (!tools.has(item.client)) continue
    includeSession(target.sessions, withProjects ? item : { ...item, projectId: '', projectLabel: '' })
    if (withProjects) sessions.push(item)
  }
  const projects = projectsFromSessions(sessions)
  for (const [name, row] of entries(projects)) addProject(target.projects, name, row)
  const incomplete = entries(prior.projects).some(([name, row]) =>
    entries(row.clients).some(([id, n]) => tools.has(id) && n > (projects[name]?.clients[id] || 0)))
  return { incomplete, retained: tools.size > 0 }
}
