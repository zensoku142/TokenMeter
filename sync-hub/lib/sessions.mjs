import { add, client, count, dictionary, entries, iso, model, number, record, text } from './values.mjs'

const parts = {
  inputTokens: ['input', 'inputTokens', 'input_tokens', 'promptTokens', 'prompt_tokens', 'totalInput'],
  outputTokens: ['output', 'outputTokens', 'output_tokens', 'completionTokens', 'completion_tokens', 'totalOutput'],
  cacheReadTokens: ['cacheRead', 'cacheReadTokens', 'cache_read_tokens', 'cachedTokens', 'cached_tokens', 'cacheReadInputTokens', 'totalCacheRead'],
  cacheWriteTokens: ['cacheWrite', 'cacheWriteTokens', 'cache_write_tokens', 'cacheCreationInputTokens', 'totalCacheWrite'],
  reasoningTokens: ['reasoning', 'reasoningTokens', 'reasoning_tokens'],
  messageCount: ['messageCount', 'message_count', 'messages', 'totalMessages', 'total_messages'],
}
const units = ['inputTokens', 'cacheReadTokens', 'cacheWriteTokens', 'outputTokens']
const componentNames = ['totalTokens', ...units]
const begin = ['startedAt', 'started_at', 'createdAt', 'created_at']
const finish = ['lastUsedAt', 'last_used_at', 'updatedAt', 'updated_at', 'lastActivityAt', 'last_activity_at', 'timestamp']
const sessionIds = ['sessionId', 'session_id', 'session', 'conversationId', 'conversation_id', 'threadId', 'thread_id']
const identityConflict = new WeakMap()

function uniqueIdentity(item, field, id) {
  if (!id || identityConflict.get(item)?.has(field)) return
  if (!item[field] || item[field] === id) {
    item[field] = id
    return
  }
  if (!identityConflict.has(item)) identityConflict.set(item, new Set())
  identityConflict.get(item).add(field)
  delete item[field]
}

function normalizeComponents(raw, result) {
  if (!record(raw)) return
  const totals = dictionary()
  const amounts = dictionary()
  for (const [key, item] of entries(raw)) {
    const id = model(key, result.client)
    if (!id || !item) return
    const data = totals[id] ??= dictionary()
    for (const field of componentNames) {
      const n = item[field]
      if (!Number.isSafeInteger(n) || n < 0) return
      add(data, field, n)
      add(amounts, field, n)
      if (!Number.isSafeInteger(data[field]) || amounts[field] > result[field]) return
    }
    if (data.totalTokens > (result.models[id] || 0)) return
    if (units.reduce((sum, field) => sum + item[field], 0) > item.totalTokens) return
  }
  if (Object.keys(totals).length) result.modelTokenComponents = totals
}

function activity(source) {
  if (!['idle', 'waiting', 'running', 'unknown'].includes(source?.state)) return
  const observedAt = iso(source.observedAt)
  if (observedAt && Date.parse(observedAt) <= Date.now()) return { state: source.state, observedAt }
}

function promptCache(source) {
  const observedAt = iso(source?.observedAt)
  return observedAt && [300, 1800, 3600].includes(source.ttlSeconds) ? { observedAt, ttlSeconds: source.ttlSeconds } : null
}

function parseSession(key, data, projects, lease) {
  if (!record(data)) return
  const tool = client(data.client || data.source || data.platform || data.agent || data.tool)
  const id = text(sessionIds.map(k => data[k]).find(Boolean) || key)
  if (!tool || !id || tool === 'reasonix' || /^reasonix(?:-stats)?:/i.test(id)
      || /^reasonix:/i.test(key.trim()) || /reasonix-stats:/i.test(key)) return

  const time = fields => iso(fields.map(k => text(data[k])).find(Boolean))
  // 独立服务从不允许同步标题、正文和输入提示。只解析可统计的字段。
  const item = {
    client: tool, sessionId: id, costUsd: number(data.costUsd ?? data.cost_usd ?? data.cost),
    startedAt: time(begin), lastUsedAt: time(finish), title: '',
    sessionKind: text(data.sessionKind || data.session_kind) === 'background-review' ? 'background-review' : '',
    projectId: projects ? text(data.projectId || data.project_id) : '',
    projectLabel: projects ? text(data.projectLabel || data.project_label) : '',
    models: dictionary(), modelCosts: dictionary(), providers: dictionary(),
  }
  for (const [field, names] of entries(parts)) {
    item[field] = count(names.map(name => number(data[name])).find(Boolean))
  }
  const sum = units.reduce((total, name) => total + item[name], 0)
  item.totalTokens = count(data.totalTokens ?? data.total_tokens ?? data.tokens ?? sum)
  const missing = count(data.unpricedTokens, item.totalTokens)
  if (missing) item.unpricedTokens = missing
  item.timedDurationMs = count(data.timedDurationMs ?? data.timed_duration_ms)
  item.timedOutputTokens = item.timedDurationMs ? count(data.timedOutputTokens ?? data.timed_output_tokens, item.outputTokens) : 0
  item.contextWindow = count(data.contextWindow ?? data.context_window)
  item.contextTokens = item.contextWindow ? count(data.contextTokens ?? data.context_tokens) : 0
  if (Object.hasOwn(data, 'latestModel')) {
    const value = data.latestModel
    item.latestModel = typeof value === 'string' && value.length <= 256 ? model(value, tool) || null : null
  }
  if (Object.hasOwn(data, 'promptCache')) item.promptCache = promptCache(data.promptCache)
  if (['claude', 'codex'].includes(tool) && Object.hasOwn(data, 'reasoningEffort')) {
    const level = typeof data.reasoningEffort === 'string' ? data.reasoningEffort.trim() : ''
    item.reasoningEffort = /^[a-z][\w-]{0,31}$/i.test(level) && !/^unknown$/i.test(level) ? level : null
  }
  if (data.turnEnded === true || (item.lastUsedAt && data.turnEnded === false)) item.turnEnded = data.turnEnded
  if (tool === 'codex') {
    if (typeof data.waitingForInput === 'boolean') item.waitingForInput = data.waitingForInput
    if (data.usageSource === 'codex-dots-local') {
      item.usageSource = data.usageSource
      item.usageCoverage = 'observed-only'
    }
    if (data.client === 'codex' && typeof data.nativeSessionId === 'string'
        && /^[\da-f]{8}(-[\da-f]{4}){3}-[\da-f]{12}$/i.test(data.nativeSessionId)) {
      item.nativeSessionId = data.nativeSessionId.toLowerCase()
    }
  }
  if (typeof data.t3ThreadId === 'string' && /^[a-z0-9][\w:%.-]{0,1023}$/i.test(data.t3ThreadId)) item.t3ThreadId = data.t3ThreadId
  const parent = text(data.parentSessionId ?? data.parent_session_id)
  const origin = client(data.parentClient ?? data.parent_client) || tool
  if (parent && (origin !== tool || parent !== id)) {
    item.parentSessionId = parent
    if (origin !== tool) item.parentClient = origin
    if (data.t3ParentLink === true) item.t3ParentLink = true
  }
  if ([data.archived, data.deleted, data.sourceDeleted].includes(true)) item.archived = true
  if (['codex', 'claude', 'antigravity'].includes(tool)) {
    const a = activity(data.liveActivity)
    const b = !item.archived && activity(lease)
    const current = b && (!a || b.observedAt >= a.observedAt) ? b : a
    if (current) item.liveActivity = current
  }
  for (const field of ['models', 'modelCosts', 'providers']) {
    for (const [key, value] of entries(data[field])) {
      const name = field === 'providers' ? model(key).replace(/[^a-z0-9_-]+/g, '-') : model(key, tool)
      if (name) add(item[field], name, field === 'modelCosts' ? number(value) : count(value))
    }
  }
  normalizeComponents(data.modelTokenComponents, item)
  return item
}

// 与周期的汇总相互独立。同一身份跨设备出现时按时间选元数据，仅对实际用量求和。
export function includeSession(target, row) {
  const id = row.client + ':' + row.sessionId
  const current = target[id]
  if (!current) {
    target[id] = row
    return
  }
  for (const k of [...Object.keys(parts), 'totalTokens', 'costUsd', 'timedOutputTokens', 'timedDurationMs']) current[k] += row[k]
  if (row.unpricedTokens) add(current, 'unpricedTokens', row.unpricedTokens)
  for (const k of ['models', 'modelCosts', 'providers']) {
    for (const [name, value] of entries(row[k])) add(current[k], name, value)
  }
  for (const [name, amounts] of entries(row.modelTokenComponents)) {
    const next = (current.modelTokenComponents ??= dictionary())[name] ??= dictionary()
    for (const field of componentNames) add(next, field, amounts[field])
  }
  if (!row.archived) delete current.archived
  if (row.startedAt && (!current.startedAt || row.startedAt < current.startedAt)) current.startedAt = row.startedAt
  if (row.lastUsedAt >= current.lastUsedAt) {
    const more = row.lastUsedAt > current.lastUsedAt
    for (const k of ['latestModel', 'reasoningEffort']) {
      if (!Object.hasOwn(row, k) && !Object.hasOwn(current, k)) continue
      if (more || !Object.hasOwn(current, k)) current[k] = row[k] ?? null
      else if (k in row && row[k] !== current[k]) current[k] = null
    }
    if (Object.hasOwn(row, 'promptCache')) current.promptCache = row.promptCache
    if (row.turnEnded === true || (more && row.turnEnded === false)) current.turnEnded = row.turnEnded
    if ('waitingForInput' in row && (more || current.waitingForInput !== false)) current.waitingForInput = row.waitingForInput
  }
  if (row.contextWindow && (!current.contextWindow || row.lastUsedAt >= current.lastUsedAt)) {
    current.contextWindow = row.contextWindow
    current.contextTokens = row.contextTokens
  }
  if (row.lastUsedAt > current.lastUsedAt) current.lastUsedAt = row.lastUsedAt
  if (row.liveActivity && (!current.liveActivity || current.liveActivity.observedAt <= row.liveActivity.observedAt)) {
    current.liveActivity = row.liveActivity
  }
  if (!current.projectId && row.projectId) {
    current.projectId = row.projectId
    current.projectLabel = row.projectLabel
  }
  if (current.projectId === row.projectId) current.projectLabel ||= row.projectLabel
  current.sessionKind ||= row.sessionKind
  for (const name of ['nativeSessionId', 't3ThreadId']) uniqueIdentity(current, name, row[name])
  if (!current.parentSessionId && row.parentSessionId) {
    for (const name of ['parentSessionId', 'parentClient', 't3ParentLink']) if (name in row) current[name] = row[name]
  }
  if (row.usageSource) {
    current.usageSource = row.usageSource
    current.usageCoverage = row.usageCoverage
  }
}

export function sessionRows(input, projects) {
  const result = dictionary()
  for (const [name, raw] of entries(input.sessions)) {
    const item = parseSession(name, raw, projects, input.sessionActivity?.[name])
    if (item) includeSession(result, item)
  }
  return result
}

export function addProject(target, key, data) {
  if (!data || typeof data !== 'object') return
  const label = (text(data.label || key) || text(key)).normalize('NFC')
  if (!label) return
  const name = label.toLowerCase().normalize('NFC')
  const row = target[name] ??= { label, tokens: 0, costUsd: 0, clients: dictionary() }
  row.label = label < row.label ? label : row.label
  const n = count(data.tokens ?? data.totalTokens)
  row.tokens += n
  row.costUsd += number(data.costUsd ?? data.cost)
  const unpriced = count(data.unpricedTokens, n)
  if (unpriced) add(row, 'unpricedTokens', unpriced)
  for (const [tool, amount] of entries(data.clients)) {
    const id = client(tool)
    if (id) add(row.clients, id, count(amount))
  }
  if (!record(data.models)) return
  let available = n
  for (const raw of Object.keys(data.models).sort((a, b) => a.localeCompare(b))) {
    const id = model(raw)
    const used = count(data.models[raw], available)
    if (id && used) {
      add(row.models ??= dictionary(), id, used)
      available -= used
    }
  }
}

export function projectsFromSessions(sessions) {
  const result = dictionary()
  for (const item of sessions) {
    if (!item.projectLabel) continue
    addProject(result, item.projectLabel, {
      totalTokens: item.totalTokens, costUsd: item.costUsd, unpricedTokens: item.unpricedTokens,
      models: item.models, clients: item.totalTokens ? { [item.client]: item.totalTokens } : {},
    })
  }
  return result
}
