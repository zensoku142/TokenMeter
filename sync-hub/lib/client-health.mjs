import { client, dictionary, record, text, validDay } from './values.mjs'

// 这些是协议中允许的检查项名称，不能直接转发日志、文件路径和错误信息。
const checks = new Set(`
  amp-threads antigravity-cli-data antigravity-extension-data antigravity-ide-source augment-sessions
  catpaw-data catpaw-db cherrystudio-db cherrystudio-transcripts claude-desktop-cache claude-desktop-transcripts
  claude-projects claude-transcripts cline-cli-sessions cline-tasks codebuddy-extension-logs codebuddy-projects
  codex-sessions commandcode-projects copilot-data copilot-otel copilot-otel-exporter copilot-session-state
  copilot-session-store custom-scan-path devin-cli-db devin-cli-sessions devin-desktop-acp droid-sessions
  dsh-sessions fx-sessions gemini-sessions goose-db grok-sessions grok-unified-log hermes-home hermes-profile
  jcode-sessions junie-sessions kilo-db kilocode-tasks kimi-code-sessions kimi-sessions kiro-cli-data
  kiro-ide-globalstorage kiro-sessions lmstudio-server-logs mcode-sessions mimocode-data mimocode-orca-data
  mistral-sessions muse-sessions omp-sessions opencode-data opencodereview-sessions openclaw-agents
  pi-sessions prime-agent-artifacts prime-agent-sessions proma-sessions qoder-projects qodercn-db
  qodercn-projects qwen-projects raven-telemetry reasonix-stats senpi-omo-memory senpi-omo-sessions
  senpi-sessions senpi-task-children t3-antigravity-acp tokscale-antigravity-cache tokscale-cursor-cache
  unsloth-db vscode-empty-window-sessions vscode-workspace-storage workbuddy-projects wsl-home zcode-cli-db
  zcode-projects zed-threads
`.trim().split(/\s+/))

const stages = ['timeout', 'process-exit', 'spawn']
const reasons = ['language-server-not-found', 'rpc-failed', 'permission-denied', 'cache-write-failed',
  'invalid-response', 'network-timeout', 'network-failed', 'authentication-failed', 'sync-lock-present']
const failureCodes = new Set(['sync-lock-present', 'sync-exit-error', 'sync-timeout', 'sync-failed', 'sync-spawn-failed'])
const allowed = id => id && id.length <= 40 && !['__proto__', 'prototype', 'constructor'].includes(id)
const array = rows => Array.isArray(rows) ? rows : []
const positive = n => Number.isFinite(Number(n)) && Number(n) > 0 ? Number(n) : 0

function timestamp(raw) {
  const t = Date.parse(text(raw).slice(0, 32))
  return Number.isFinite(t) ? new Date(t).toISOString() : ''
}

function collectionState(raw = {}) {
  const state = text(raw.state)
  const result = { state: ['direct', 'idle', 'pending', 'ok', 'failed'].includes(state) ? state : 'unknown' }
  for (const field of ['lastAttemptAt', 'lastSuccessAt']) {
    const t = timestamp(raw[field])
    if (t) result[field] = t
  }
  if (state === 'failed') {
    const n = raw.syncExitCode
    if (['number', 'string'].includes(typeof n) && /^\d+$/.test(String(n).trim()) && Number(n) <= 2147483647) {
      result.syncExitCode = Number(n)
    }
    for (const [key, options] of [['syncDetailCode', reasons], ['syncFailureStage', stages]]) {
      const tag = String(raw[key] ?? '').trim().toLowerCase()
      if (tag) result[key] = options.includes(tag) ? tag : 'unknown'
    }
  }
  return result
}

function sourceState(raw) {
  const checkedCount = Math.min(12, Math.floor(positive(raw?.checkedCount)))
  const detectedCount = Math.min(checkedCount, Math.floor(positive(raw?.detectedCount)))
  const state = !checkedCount ? 'unknown' : detectedCount ? 'detected' : 'missing'
  const source = { state, checkedCount, detectedCount }
  const found = new Map()
  for (const row of array(raw?.checks)) {
    const id = text(row?.id)
    if (checks.has(id) && !found.has(id)) found.set(id, { id, exists: row.exists === true })
    if (found.size === 12) break
  }
  const items = [...found.values()]
  if (checkedCount && items.length === checkedCount && items.filter(r => r.exists).length === detectedCount) source.checks = items
  return source
}

function overall(source, collection, tokens) {
  if (source === 'unknown' || collection === 'unknown') return 'unknown'
  if (collection === 'failed') return 'attention'
  if (source === 'missing') return 'unavailable'
  return tokens ? 'healthy' : 'waiting'
}

function detail(row) {
  const source = sourceState(row.source)
  const collection = collectionState(row.collection || {})
  const data = { liveTokens: positive(row.data?.liveTokens) }
  const day = text(row.data?.lastActivityDay).slice(0, 10)
  if (validDay(day)) data.lastActivityDay = day
  const result = { source, collection, data, overall: overall(source.state, collection.state, data.liveTokens) }
  const codes = new Set()
  for (const item of array(row.diagnostics)) {
    const code = text(item?.code)
    if (code === 'wsl-detected-no-data' || (code === 'source-missing' && source.state === 'missing')
      || (code === 'no-usage-observed' && source.state === 'detected' && !data.liveTokens)
      || (failureCodes.has(code) && collection.state === 'failed')) codes.add(code)
    if (codes.size === 4) break
  }
  if (codes.size) result.diagnostics = Array.from(codes, code => ({ code }))
  return result
}

export function health(input) {
  if (!record(input?.clients)) return
  const clients = dictionary()
  let size = 0
  for (const [name, row] of Object.entries(input.clients)) {
    if (!allowed(name) || !record(row)) continue
    const id = client(name)
    if (!allowed(id) || clients[id]) continue
    clients[id] = detail(row)
    if (++size === 64) break
  }
  if (!size) return
  const observedAt = timestamp(input.observedAt)
  return { version: 1, clients, ...(observedAt ? { observedAt } : {}) }
}
