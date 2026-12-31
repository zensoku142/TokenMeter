import type { UsageRelation } from './types'
import { sourceColors } from './overview'

// 总览和项目流向图共用按用量排列的工具色序，定位节点时不会重新分配颜色。
export function rankedTools(totals: Map<string, number>) {
  const entries = Array.from(totals, ([key, tokens]) => ({ key, tokens }))
  entries.sort((a, b) => b.tokens - a.tokens || a.key.localeCompare(b.key))
  return entries.map((row, i) => ({ ...row, color: sourceColors[i % sourceColors.length] }))
}

// 单机三列依次是工具、项目和会话。关联只取报表里的联合小计，不用排行或名称推测。
export const kinds = ['device', 'hub', 'endpoint'] as const
export type Kind = typeof kinds[number]
export interface FlowNode {
  kind: Kind
  id: string
  name: string
  provider: string
  tokens: number
  others?: Set<string>
}

interface Edge {
  id: string
  from: string
  to: string
  tokens: number
  deviceIds: string[]
}

export function nodeId(row: UsageRelation, kind: Kind) {
  if (kind === 'device') return row.provider
  if (kind === 'hub') return row.project_key
  // 跨项目的同一会话保留多条边，不同工具的会话不能互相替代。
  return row.session_key && row.provider + ':' + row.session_key
}

export function relatedRows(rows: UsageRelation[], node: FlowNode) {
  return rows.filter(row => {
    const id = nodeId(row, node.kind)
    return node.others ? node.others.has(id) : node.id === id
  })
}

type Column = Map<string, FlowNode>

function rank(nodes: Column, kind: Kind) {
  const limit = kind === 'endpoint' ? 40 : 32
  const rows = [...nodes.values()].filter(item => item.id)
  rows.sort((left, right) => right.tokens - left.tokens || left.id.localeCompare(right.id))
  const count = rows.length
  const folded = new Set<string>()
  let subtotal = 0
  for (const node of rows.splice(limit)) {
    folded.add(node.id)
    subtotal += node.tokens
  }
  if (folded.size) rows.push({ kind, id: '*', name: '', provider: '', others: folded, tokens: subtotal })
  // 身份缺失和超过可见上限是两个不同的类别，未知不能出现在“其他”的筛选集合中。
  const missing = nodes.get('')
  if (missing) rows.push({ ...missing, provider: '' })
  return { kind, nodes: rows, count, resolve: (key: string) => folded.has(key) ? '*' : key }
}

export function buildTopologyGraph(input: UsageRelation[]) {
  const groups: Record<Kind, Column> = { device: new Map(), hub: new Map(), endpoint: new Map() }
  const rows = input.filter(row => row.total > 0)
  let total = 0
  for (const row of rows) {
    total += row.total
    for (const kind of kinds) {
      const id = nodeId(row, kind)
      const existing = groups[kind].get(id)
      if (existing) existing.tokens += row.total
      else groups[kind].set(id, {
        kind, id, name: kind === 'device' ? row.provider : kind === 'hub' ? row.project : row.session_key.slice(0, 12),
        tokens: row.total, provider: kind === 'hub' ? '' : row.provider,
      })
    }
  }
  const columns = kinds.map(kind => rank(groups[kind], kind))
  const [tools, projects, sessions] = columns
  const left = new Map<string, Edge>()
  const right = new Map<string, Edge>()

  // 先确定每个桶，再按同一条联合记录路由两段。跨工具共享项目时要保留第二段的来源。
  function connect(edges: Map<string, Edge>, from: string, to: string, tool: string, amount: number) {
    const id = (edges === left ? 'd2h:' : 'h2e:') + from + '->' + to
    const link = edges.get(id)
    if (!link) edges.set(id, { id, from, to, tokens: amount, deviceIds: [tool] })
    else {
      link.tokens += amount
      if (!link.deviceIds.includes(tool)) link.deviceIds.push(tool)
    }
  }
  for (const row of rows) {
    const tool = tools.resolve(row.provider)
    const project = projects.resolve(row.project_key)
    const session = sessions.resolve(nodeId(row, 'endpoint'))
    connect(left, tool, project, tool, row.total)
    connect(right, project, session, tool, row.total)
  }
  return { columns, total, devToHub: Array.from(left.values()), hubToEnd: Array.from(right.values()) }
}

export function topologyLineage(graph: ReturnType<typeof buildTopologyGraph>, node: FlowNode) {
  const { kind, id } = node
  const relatedNodes = new Set([kind + ':' + id])
  const relatedEdges = new Set<string>()
  function include(link: Edge, column: Kind, key: string) {
    relatedEdges.add(link.id)
    relatedNodes.add(column + ':' + key)
  }

  if (kind === 'endpoint') {
    const sources = new Map<string, string[]>()
    for (const link of graph.hubToEnd) {
      if (link.to === id) {
        include(link, 'hub', link.from)
        sources.set(link.from, link.deviceIds)
      }
    }
    for (const link of graph.devToHub) {
      if (sources.get(link.to)?.includes(link.from)) include(link, 'device', link.from)
    }
  } else {
    for (const link of graph.devToHub) {
      if (kind === 'device' && link.from === id) include(link, 'hub', link.to)
      if (kind === 'hub' && link.to === id) include(link, 'device', link.from)
    }
    for (const link of graph.hubToEnd) {
      if (!relatedNodes.has('hub:' + link.from)) continue
      if (kind === 'hub' || link.deviceIds.includes(id)) include(link, 'endpoint', link.to)
    }
  }
  return { relatedNodes, relatedEdges }
}
