<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, shallowRef, watch } from 'vue'
import { ChevronLeft, ChevronRight, Folder, MessagesSquare, X } from '@lucide/vue'
import { languageTag, t } from '../i18n'
import { dark, icon, local } from '../state'
import { reducedMotion as reduced } from '../appearance'
import { quotaPercent, tokens } from '../metrics'
import { sourceColors } from '../overview'
import { buildTopologyGraph, relatedRows, topologyLineage, type FlowNode } from '../usageFlow'
import type { DashboardOptions, UsageRelation } from '../types'
import { canInspect, type SessionSelection } from '../sessions'
import { createTopologyBeamRenderer } from '../../third_party/token-monitor/topologyBeams.js'

const props = defineProps<{ relations: UsageRelation[]; options: DashboardOptions; shown: boolean; list: boolean }>()
const emit = defineEmits<{ inspect: [value: SessionSelection] }>()
const labels = { device: 'AI 工具', hub: '项目', endpoint: '会话' }
const unknown = { device: '未知工具', hub: '未知项目', endpoint: '未知会话' }
const pin = shallowRef<FlowNode>()
const hover = shallowRef<FlowNode>()
const list = computed(() => props.list)
const page = ref(0)
const pageSize = 8
const rows = computed(() => pin.value ? relatedRows(props.relations, pin.value) : props.relations)
const sorted = computed(() => [...rows.value].sort((a, b) => b.total - a.total))
const graph = computed(() => buildTopologyGraph(rows.value))
const focus = computed(() => hover.value && topologyLineage(graph.value, hover.value))
const toolName = (id: string) => local[id] || id || t(unknown.device)
const exact = (value: number) => value.toLocaleString(languageTag.value)
const compact = (value: number) => value >= 10000 ? tokens(value) : exact(value)
const percent = (value: number) => quotaPercent(value * 100 / graph.value.total)
function name(node: FlowNode) {
  if (node.others) return t('其他') + ' · ' + node.others.size
  if (!node.id) return t(unknown[node.kind])
  if (node.kind === 'device') return toolName(node.id)
  return node.name || t(labels[node.kind]) + ' · ' + node.id.slice(0, 8)
}

const tip = ref<{ left: string; top: string }>()
let tipTimer: number
function leave() {
  clearTimeout(tipTimer)
  hover.value = undefined
  tip.value = undefined
}
function preview(event: Event, node: FlowNode) {
  leave()
  hover.value = node
  if (!props.options.flow_tooltips) return
  const el = event.currentTarget as HTMLElement
  tipTimer = window.setTimeout(() => {
    const r = el.getBoundingClientRect()
    tip.value = {
      left: Math.max(6, Math.min(innerWidth - 226, r.left + r.width / 2 - 110)) + 'px',
      top: (r.bottom + 94 < innerHeight ? r.bottom + 5 : r.top - 88) + 'px',
    }
  }, event.type === 'focus' ? 0 : 350)
}
function selected(node: FlowNode) {
  return pin.value?.kind === node.kind && pin.value.id === node.id
}
function choose(node: FlowNode) {
  if (node.kind === 'endpoint' && !node.others && node.id) {
    const row = relatedRows(rows.value, node)[0]
    if (row && canInspect(row)) {
      leave()
      // 已选工作区时保留这一段边的范围。未限定项目时查整场会话。
      emit('inspect', pin.value?.kind === 'hub' && !pin.value.others ? row :
        { provider: row.provider, session_key: row.session_key })
      return
    }
  }
  pin.value = selected(node) ? undefined : node
}
function escape(event: KeyboardEvent) {
  if (event.key !== 'Escape' || document.querySelector('dialog[open], :popover-open')) return
  leave()
  pin.value = undefined
}

// 移植 dashboard.js 的 layoutTopologyLinks。按实际端点定位，列内滚动只重排连线。
const canvas = ref<HTMLElement>()
type Port = { x: number; y: number; vis: number }
interface Link {
  id: string
  d: string
  color: string
  weight: number
  vis: number
  tokens: number
  grouped: boolean
  p1: Port
  p2: Port
  hop: number
  hub: string
}
const links = shallowRef<Link[]>([])
const colors = computed(() => {
  // 过滤前按各工具总量固定颜色，选中节点后保持不变。
  const totals = new Map<string, number>()
  for (const row of props.relations) totals.set(row.provider, (totals.get(row.provider) || 0) + row.total)
  return new Map([...totals].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([id], i) => [id, sourceColors[i % sourceColors.length]]))
})
function layoutTopologyLinks() {
  const root = canvas.value
  if (!root || list.value) return
  const rect = root.getBoundingClientRect()
  if (rect.width <= 0 || rect.height <= 0) return
  const ports = new Map<string, Port>()
  root.querySelectorAll('.dash-topo-col-scroll').forEach(scroller => {
    const bounds = scroller.getBoundingClientRect()
    scroller.querySelectorAll<HTMLElement>('[data-port]').forEach(el => {
      const pr = el.getBoundingClientRect()
      const x = pr.left + pr.width / 2 - rect.left
      const center = pr.top + pr.height / 2
      const dist = Math.min(center - bounds.top, bounds.bottom - center)
      const vis = dist < 0 ? 0 : Math.min(1, (dist + 16) / 30)
      ports.set(el.dataset.port!, { x, y: center - rect.top, vis })
    })
  })
  const specs = [
    ...graph.value.devToHub.map(edge => ({ edge, hop: 1, from: 'dev:' + edge.from, to: 'hub-in:' + edge.to })),
    ...graph.value.hubToEnd.map(edge => ({ edge, hop: 2, from: 'hub-out:' + edge.from, to: 'end:' + edge.to })),
  ]
  const paths: Link[] = []
  const maxD2H = graph.value.devToHub.reduce((max, edge) => Math.max(max, edge.tokens), 0) || 1
  for (const { edge, hop, from, to } of specs) {
    const p1 = ports.get(from)
    const p2 = ports.get(to)
    if (!p1 || !p2) continue
    const dx = Math.max(24, (p2.x - p1.x) * 0.48)
    const d = `M${p1.x},${p1.y} C${p1.x + dx},${p1.y} ${p2.x - dx},${p2.y} ${p2.x},${p2.y}`
    const grouped = !edge.from || !edge.to || edge.from === '*' || edge.to === '*'
    paths.push({
      id: edge.id, p1, p2, d, hop, grouped, hub: hop === 1 ? edge.to : edge.from,
      color: grouped ? 'var(--muted)' : colors.value.get(edge.deviceIds[0]) || 'var(--blue)',
      weight: 1.15 + Math.min(1, edge.tokens / (hop === 1 ? maxD2H : graph.value.total)) * 0.85,
      tokens: edge.tokens, vis: Math.min(p1.vis, p2.vis),
    })
  }
  links.value = paths
}

// Token Monitor 的 Canvas 只负责光带，静态连线一直由 SVG 保留。
// 本地没有实时速率证据，使用固定节奏，不给未知归属和折叠小计加动画。
const beamCanvas = ref<HTMLCanvasElement>()
const visible = ref(!document.hidden)
const animate = computed(() => props.options.flow_animation && props.shown && visible.value && !reduced.value && !list.value)
let renderer: ReturnType<typeof createTopologyBeamRenderer> | undefined
function stop() {
  renderer?.destroy()
  renderer = undefined
}
function visibility() {
  visible.value = !document.hidden
  if (!animate.value) stop()
}
function layoutTopologyBeams() {
  const el = beamCanvas.value
  if (!el || !animate.value) return stop()
  renderer ??= createTopologyBeamRenderer(el, {
    paused: () => document.hidden || !animate.value,
    edgeAlpha: id => !focus.value || focus.value.relatedEdges.has(id) ? 1 : .12,
  })
  const rect = el.getBoundingClientRect()
  const css = getComputedStyle(el)
  const accent = css.getPropertyValue('--chart-color').trim() || css.getPropertyValue('--accent').trim()
  // 沿用 assignWorkspaceFlowPhases 的初始槽位。快照内项目不变，两段共用同一偏移。
  const hubs = graph.value.columns[1].nodes.filter(n => n.id && !n.others).map(n => n.id).sort()
  const slots = Math.max(4, hubs.length)
  const beams = links.value.filter(l => !l.grouped && l.vis > .01).map(l => ({
    id: l.id, p1: l.p1, p2: l.p2, width: l.weight, vis: l.vis, rate: 0,
    color: l.color === sourceColors[0] ? accent : l.color,
    delay: (l.hop === 1 ? .16 : .62) - (props.options.flow_mode === 'stagger' ? hubs.indexOf(l.hub) / slots : 0),
  }))
  renderer.update(beams, {
    width: rect.width, height: rect.height, dpr: window.devicePixelRatio, durationMs: 2900, dark: dark.value,
  })
}
watch([beamCanvas, links, dark, () => props.options.flow_mode], layoutTopologyBeams, { flush: 'post' })
const observer = new ResizeObserver(layoutTopologyLinks)
watch([pin, list], () => {
  leave()
  page.value = 0
  canvas.value?.querySelectorAll('.dash-topo-col-scroll').forEach(el => { el.scrollTop = 0 })
  layoutTopologyLinks()
}, { flush: 'post' })
onMounted(() => {
  if (canvas.value) observer.observe(canvas.value)
  window.addEventListener('keydown', escape)
  window.addEventListener('scroll', leave, true)
  document.addEventListener('visibilitychange', visibility)
  window.addEventListener('pagehide', stop)
})
onUnmounted(() => {
  leave()
  stop()
  document.removeEventListener('visibilitychange', visibility)
  window.removeEventListener('pagehide', stop)
  observer.disconnect()
  window.removeEventListener('keydown', escape)
  window.removeEventListener('scroll', leave, true)
})
</script>

<template>
  <div>
    <div v-if="pin" class="selection">
      <button :title="t('清除筛选')" @click="pin = undefined"><span class="clip">{{ name(pin) }}</span><X /></button>
      <b>{{ exact(graph.total) }} Token</b> <small>Esc</small>
      <button v-if="pin.kind === 'hub' && pin.id && !pin.others && rows.some(canInspect)"
        @click="emit('inspect', { project_key: pin.id })">{{ t('会话分析') }}</button>
    </div>
    <div v-show="!list" ref="canvas" class="dash-topo-canvas" :data-focus="!!focus">
      <svg class="dash-topo-links" aria-hidden="true">
        <path v-for="l in links" :key="l.id" class="topo-edge" :d="l.d" :stroke="l.color"
          :stroke-width="l.weight" :stroke-dasharray="l.grouped ? '3 4' : undefined"
          :data-related="focus?.relatedEdges.has(l.id)" :data-hop="l.hop" :data-tokens="l.tokens"
          :style="{ '--edge-vis': l.vis }" />
      </svg>
      <canvas v-if="animate" ref="beamCanvas" class="dash-topo-beams" aria-hidden="true" />
      <div v-for="col in graph.columns" :key="col.kind" class="dash-topo-col" :data-col="col.kind">
        <div class="dash-topo-col-head">{{ t(labels[col.kind]) }}<span>{{ col.count }}</span></div>
        <div class="dash-topo-col-scroll" @scroll.passive="layoutTopologyLinks">
          <button v-for="node in col.nodes" :key="node.id" class="topo-node"
            :aria-pressed="selected(node)" :data-related="focus?.relatedNodes.has(node.kind + ':' + node.id)"
            :aria-label="name(node) + ' · ' + exact(node.tokens) + ' Token'"
            :style="{ '--color': colors.get(node.provider) }"
            @pointerenter="preview($event, node)" @pointerleave="leave"
            @focus="preview($event, node)" @blur="leave" @click="choose(node)">
            <i v-if="col.kind !== 'device'" class="topo-port in" :data-port="(col.kind === 'hub' ? 'hub-in:' : 'end:') + node.id" />
            <span class="topo-node-ident">
              <Folder v-if="col.kind === 'hub'" />
              <img v-else-if="node.provider" :class="['logo', node.provider]" :src="icon(node.provider)" alt="" />
              <MessagesSquare v-else />
              <b class="clip">{{ name(node) }}</b>
            </span>
            <span class="node-values"><b>{{ compact(node.tokens) }}</b><small>{{ percent(node.tokens) }}</small></span>
            <span class="topo-mini-bar"><i :style="{ transform: 'scaleX(' + node.tokens / graph.total + ')' }" /></span>
            <i v-if="col.kind !== 'endpoint'" class="topo-port out" :data-port="(col.kind === 'hub' ? 'hub-out:' : 'dev:') + node.id" />
          </button>
        </div>
      </div>
    </div>
    <template v-if="list">
      <table>
        <thead><tr><th>{{ t('AI 工具') }}</th><th>{{ t('项目') }}</th><th>{{ t('会话') }}</th><th>Token</th></tr></thead>
        <tbody>
          <tr v-for="(row, i) in sorted.slice(page * pageSize, (page + 1) * pageSize)" :key="i">
            <td>{{ toolName(row.provider) }}</td><td>{{ row.project_key && row.project || t('未知项目') }}</td>
            <td>
              <button v-if="canInspect(row)" class="details-link" @click="emit('inspect', row)">{{ row.session_key.slice(0, 12) }}</button>
              <template v-else>{{ row.session_key.slice(0, 12) || t('未知会话') }}</template>
            </td><td>{{ exact(row.total) }}</td>
          </tr>
        </tbody>
      </table>
      <div v-if="rows.length > pageSize" class="pages">
        <button :disabled="page === 0" :aria-label="t('上一页')" @click="page--"><ChevronLeft /></button>
        {{ page + 1 }} / {{ Math.ceil(rows.length / pageSize) }}
        <button :disabled="(page + 1) * pageSize >= rows.length" :aria-label="t('下一页')" @click="page++"><ChevronRight /></button>
      </div>
    </template>
    <div v-if="tip && hover && options.flow_tooltips" role="tooltip" class="flow-tip" :style="tip">
      <span>{{ t(labels[hover.kind]) }} · {{ name(hover) }}</span>
      <span v-if="hover.kind === 'endpoint' && hover.provider">{{ toolName(hover.provider) }}</span>
      <b>{{ exact(hover.tokens) }} Token · {{ percent(hover.tokens) }}</b>
    </div>
  </div>
</template>

<style scoped>
/* Token Monitor v0.111.0 dashboard.css，MIT 许可见 third_party/token-monitor/LICENSE。 */
.selection, .pages { display: flex; align-items: center; gap: 7px; }
svg:not(.dash-topo-links), .logo { width: 14px; height: 14px; flex: none; }
[data-theme='dark'] .logo.zcode { filter: brightness(0) invert(.89); }
.selection { margin-bottom: 10px; font-size: calc(11px * var(--ui-scale)); flex-wrap: wrap; }
.selection button { max-width: 62%; height: 23px; color: var(--link); background: var(--tint); }
.selection small { color: var(--muted); }
.details-link { padding: 0; height: auto; color: var(--link); }
.dash-topo-canvas {
  position: relative;
  z-index: 1;
  display: grid;
  grid-template-columns: minmax(0, 0.95fr) minmax(0, 0.98fr) minmax(0, 1.18fr);
  column-gap: clamp(32px, 4.2vw, 60px);
  align-items: center;
  width: 100%;
  min-height: 214px;
}

.dash-topo-links,
.dash-topo-beams {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  pointer-events: none;
  overflow: hidden;
  z-index: 1;
}

.dash-topo-col {
  position: relative;
  z-index: 2;
  display: flex;
  flex-direction: column;
  gap: 0;
  min-width: 0;
  min-height: 0;
  max-height: 318px;
}

.dash-topo-col-head {
  flex: none;
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 0 3px 6px;
  font-size: calc(10.5px * var(--ui-scale));
  font-weight: 600;
  text-transform: uppercase;
  letter-spacing: 0.08em;
  color: var(--muted);
  opacity: 0.92;
}

.dash-topo-col-scroll {
  flex: 1 1 auto;
  min-height: 0;
  max-height: 292px;
  display: flex;
  flex-direction: column;
  gap: 6px;
  overflow-y: auto;
  scrollbar-width: thin;
  scrollbar-color: var(--stroke) transparent;
  padding: 6px 8px;
  margin-inline: -8px;
}
.topo-node {
  position: relative;
  flex: none;
  height: auto;
  flex-direction: column;
  line-height: 1.25;
  gap: 3px;
  padding: 6px 10px;
  border-radius: 10px;
  border: 1px solid var(--border);
  background: var(--surface);
  min-width: 0;
  --color: var(--blue);
}
.topo-node:hover, .topo-node[aria-pressed="true"] {
  border-color: var(--color);
  background: color-mix(in srgb, var(--color) 8%, var(--surface));
}
.topo-node-ident, .node-values { display: flex; width: 100%; align-items: center; gap: 6px; font-size: calc(11.5px * var(--ui-scale)); }
.topo-node-ident b { min-width: 0; }
.node-values { font-size: calc(11px * var(--ui-scale)); justify-content: space-between; }
.node-values small { color: var(--muted); font-size: calc(10px * var(--ui-scale)); }
.topo-mini-bar, .topo-mini-bar i {
  display: block;
  height: 3px;
  width: 100%;
  background: var(--control);
  border-radius: 99px;
}
.topo-mini-bar i { transform-origin: left center; background: var(--color); }
.topo-port {
  position: absolute;
  top: 50%;
  width: 5.5px;
  height: 5.5px;
  border-radius: 50%;
  transform: translateY(-50%);
  background: var(--color);
  pointer-events: none;
}
.in { left: -3px; }
.out { right: -3px; }
.topo-edge { fill: none; opacity: var(--edge-vis); stroke-opacity: .54; }
[data-focus="true"] .topo-node:not([data-related="true"]) { opacity: .24; }
[data-focus="true"] .topo-edge:not([data-related="true"]) { opacity: calc(var(--edge-vis) * .12); }
.topo-edge[data-related="true"] { stroke-opacity: .86; stroke-width: 2.1px; }
.topo-node, .topo-edge { transition: opacity 180ms ease; }
.flow-tip {
  position: fixed;
  width: 220px;
  z-index: 5;
  display: grid;
  gap: 3px;
  padding: 9px 12px;
  background: var(--popup);
  color: var(--text);
  border: 1px solid var(--stroke);
  border-radius: 9px;
  box-shadow: 0 4px 12px var(--shadow);
  font-size: calc(11px * var(--ui-scale));
  pointer-events: none;
  overflow-wrap: anywhere;
}
table { width: 100%; table-layout: fixed; border-collapse: collapse; font-size: calc(11px * var(--ui-scale)); }
th, td { text-align: left; padding: 8px 3px; overflow-wrap: anywhere; }
th { color: var(--muted); }
td { border-top: 1px solid var(--line); }
th:last-child, td:last-child { text-align: right; }
.pages { justify-content: end; font-size: calc(11px * var(--ui-scale)); }
@media (max-width: 900px) {
  .dash-topo-canvas { column-gap: 26px; }
  .topo-node { padding: 6px; }
  .topo-node-ident, .node-values { gap: 3px; font-size: calc(10.5px * var(--ui-scale)); }
  .node-values { flex-wrap: wrap; }
}
</style>
