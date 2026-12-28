import type { UsageRelation } from './types'

// 移植 Token Monitor v0.111.0 dashboardModel.js 的 buildTopologyGraph。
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

function column(rows: UsageRelation[], kind: Kind, limit: number) {
  const nodes = new Map<string, FlowNode>()
  for (const row of rows) {
    const id = nodeId(row, kind)
    let node = nodes.get(id)
    if (!node) {
      const name = kind === 'hub' ? row.project : kind === 'endpoint' ? row.session_key.slice(0, 12) : row.provider
      node = { kind, id, name, tokens: 0, provider: kind === 'hub' ? '' : row.provider }
      nodes.set(id, node)
    }
    node.tokens += row.total
  }

  // 未知没有可核实的身份，不参与已知项排名，也不合入超出上限的「其他」。
  const unknown = nodes.get('')
  nodes.delete('')
  const ranked = [...nodes.values()].sort((a, b) => b.tokens - a.tokens || a.id.localeCompare(b.id))
  const shown = ranked.slice(0, limit)
  const others = ranked.slice(limit)
  const folded = new Set(others.map(n => n.id))
  if (others.length) shown.push({
    kind, id: '*', name: '', provider: '', others: folded,
    tokens: others.reduce((sum, n) => sum + n.tokens, 0),
  })
  if (unknown) shown.push({ ...unknown, provider: '' })
  return { kind, nodes: shown, count: ranked.length, resolve: (id: string) => folded.has(id) ? '*' : id }
}

export function buildTopologyGraph(input: UsageRelation[]) {
  const rows = input.filter(r => r.total > 0)
  const columns = kinds.map((kind, i) => column(rows, kind, [32, 32, 40][i]))
  const [devices, hubs, endpoints] = columns
  const devToHub = new Map<string, Edge>()
  const hubToEnd = new Map<string, Edge>()
  function addEdge(map: Map<string, Edge>, id: string, from: string, to: string, device: string, tokens: number) {
    let edge = map.get(id)
    if (!edge) {
      edge = { id, from, to, tokens: 0, deviceIds: [] }
      map.set(id, edge)
    }
    edge.tokens += tokens
    if (!edge.deviceIds.includes(device)) edge.deviceIds.push(device)
  }
  let total = 0
  for (const row of rows) {
    const device = devices.resolve(row.provider)
    const hub = hubs.resolve(row.project_key)
    const end = endpoints.resolve(nodeId(row, 'endpoint'))
    addEdge(devToHub, `d2h:${device}->${hub}`, device, hub, device, row.total)
    addEdge(hubToEnd, `h2e:${hub}->${end}`, hub, end, device, row.total)
    total += row.total
  }
  return { columns, total, devToHub: [...devToHub.values()], hubToEnd: [...hubToEnd.values()] }
}

// dashboard.js 的 topologyLineage。项目可能同时来自多个工具，要按第二段边上的工具筛选。
export function topologyLineage(graph: ReturnType<typeof buildTopologyGraph>, { kind, id }: FlowNode) {
  const relatedNodes = new Set([`${kind}:${id}`])
  const relatedEdges = new Set<string>()
  if (kind === 'device') {
    for (const edge of graph.devToHub) {
      if (edge.from !== id) continue
      relatedEdges.add(edge.id)
      relatedNodes.add(`hub:${edge.to}`)
    }
    for (const edge of graph.hubToEnd) {
      if (edge.deviceIds.includes(id) && relatedNodes.has(`hub:${edge.from}`)) {
        relatedEdges.add(edge.id)
        relatedNodes.add(`endpoint:${edge.to}`)
      }
    }
  } else if (kind === 'hub') {
    for (const edge of graph.devToHub) {
      if (edge.to !== id) continue
      relatedEdges.add(edge.id)
      relatedNodes.add(`device:${edge.from}`)
    }
    for (const edge of graph.hubToEnd) {
      if (edge.from !== id) continue
      relatedEdges.add(edge.id)
      relatedNodes.add(`endpoint:${edge.to}`)
    }
  } else {
    const matchedHubs = new Map<string, string[]>()
    for (const edge of graph.hubToEnd) {
      if (edge.to !== id) continue
      relatedEdges.add(edge.id)
      relatedNodes.add(`hub:${edge.from}`)
      matchedHubs.set(edge.from, edge.deviceIds)
    }
    for (const edge of graph.devToHub) {
      if (matchedHubs.get(edge.to)?.includes(edge.from)) {
        relatedEdges.add(edge.id)
        relatedNodes.add(`device:${edge.from}`)
      }
    }
  }
  return { relatedNodes, relatedEdges }
}
