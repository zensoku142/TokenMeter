<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, shallowRef, watch } from 'vue'
import { ChevronLeft, ChevronRight, Folder, MessagesSquare, X } from '@lucide/vue'
import { languageTag, t } from '../i18n'
import { dark, icon, local } from '../state'
import { reducedMotion as reduced } from '../appearance'
import { quotaPercent, tokens } from '../metrics'
import { buildTopologyGraph, rankedTools, relatedRows, topologyLineage, type FlowNode } from '../usageFlow'
import type { DashboardOptions, UsageRelation } from '../types'
import { canInspect, type SessionSelection } from '../sessions'
import { useLines, type Rail } from '../presentation/flow'
import { usePulses } from '../presentation/light'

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

const canvas = ref<HTMLElement>()
const beamCanvas = ref<HTMLCanvasElement>()
const colors = computed(() => {
  // 过滤前按各工具总量固定颜色，选中节点后保持不变。
  const totals = new Map<string, number>()
  for (const row of props.relations) totals.set(row.provider, (totals.get(row.provider) || 0) + row.total)
  return new Map(rankedTools(totals).map(tool => [tool.key, tool.color]))
})
const routes = computed(() => {
  const { columns, total, devToHub, hubToEnd } = graph.value
  const names = columns[1].nodes.filter(n => n.id && !n.others).map(n => n.id).sort()
  const maximum = Math.max(1, ...devToHub.map(edge => edge.tokens))
  const paths: Rail[] = []
  for (const hop of [1, 2] as const) {
    const input = hop === 1
    for (const edge of input ? devToHub : hubToEnd) {
      const grouped = [edge.from, edge.to].some(key => !key || key === '*')
      const slot = names.indexOf(input ? edge.to : edge.from)
      // 联合小计没有实时速率。折叠项和未知项只显示虚线，同一项目的两段共用相位。
      paths.push({
        ...edge, hop, grouped, active: !grouped, share: edge.tokens / (input ? maximum : total),
        shift: props.options.flow_mode === 'stagger' ? -slot / Math.max(4, names.length) : 0,
        color: grouped ? 'var(--muted)' : colors.value.get(edge.deviceIds[0]) || 'var(--blue)',
      })
    }
  }
  return paths
})
const visible = ref(!document.hidden)
const animate = computed(() => props.options.flow_animation && props.shown && visible.value && !reduced.value && !list.value)
function visibility() { visible.value = !document.hidden }
const { lines: links, place } = useLines(canvas, routes, false)
usePulses(beamCanvas, links, animate, dark, id => !focus.value || focus.value.relatedEdges.has(id))
watch([pin, list], () => {
  leave()
  page.value = 0
  canvas.value?.querySelectorAll('.dash-topo-col-scroll').forEach(el => { el.scrollTop = 0 })
  place()
}, { flush: 'post' })
onMounted(() => {
  window.addEventListener('keydown', escape)
  window.addEventListener('scroll', leave, true)
  document.addEventListener('visibilitychange', visibility)
})
onUnmounted(() => {
  leave()
  document.removeEventListener('visibilitychange', visibility)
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
        <div class="dash-topo-col-scroll">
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
/* 折叠列表与画布使用同一批节点和排序。高度只约束各列，不给整个画布加滚动。 */
.dash-topo-canvas {
  --route-space:clamp(32px,4.2vw,60px);
  --node-padding:10px;
  --node-title:calc(11.5px * var(--ui-scale));
  --node-value:var(--report-label);
  --node-gap:6px;
  width:100%;
  min-block-size:214px;
  display:grid;
  grid-template-columns:minmax(0,.95fr) minmax(0,.98fr) minmax(0,1.18fr);
  align-items:center;
  column-gap:var(--route-space);
}
.dash-topo-canvas, .dash-topo-col, .topo-node { position:relative; }
.dash-topo-canvas, .dash-topo-links, .dash-topo-beams { z-index:1; }
.dash-topo-links, .dash-topo-beams {
  position:absolute;
  inset:0;
  inline-size:100%;
  block-size:100%;
  overflow:hidden;
  pointer-events:none;
}
.dash-topo-col, .dash-topo-col-scroll {
  min-block-size:0;
  display:flex;
  flex-direction:column;
}
.dash-topo-col {
  z-index:2;
  min-width:0;
  gap:0;
  max-block-size:318px;
}
.dash-topo-col-head, .topo-node-ident, .node-values, .selection, .pages {
  display:flex;
  align-items:center;
}
.dash-topo-col-head, .node-values { justify-content:space-between; }
.dash-topo-col-head {
  flex:none;
  font-size:var(--report-caption);
  letter-spacing:.08em;
  font-weight:600;
  opacity:.92;
  text-transform:uppercase;
  padding-inline:3px;
  padding-block-end:6px;
}
.dash-topo-col-head, th, .node-values small, .selection small { color:var(--muted); }
.dash-topo-col-scroll {
  --bleed:8px;
  flex:auto;
  max-height:292px;
  margin-inline:calc(0px - var(--bleed));
  padding:6px var(--bleed);
  gap:6px;
  overflow-y:auto;
  scrollbar-width:thin;
  scrollbar-color:var(--stroke) transparent;
}
.topo-node {
  --color:var(--blue);
  flex:none;
  flex-direction:column;
  gap:3px;
  min-width:0;
  height:auto;
  padding:6px var(--node-padding);
  line-height:1.25;
  border:1px solid var(--border);
  border-radius:10px;
  background:var(--surface);
}
.topo-node:is(:hover,[aria-pressed=true]) {
  background:color-mix(in srgb,var(--color) 8%,var(--surface));
  border-color:var(--color);
}
.topo-node-ident, .node-values { inline-size:100%; gap:var(--node-gap); }
.topo-node-ident { font-size:var(--node-title); }
.topo-node-ident b { min-inline-size:0; }
.node-values { font-size:var(--node-value); }
.node-values small { font-size:var(--report-tiny); }
.topo-mini-bar, .topo-mini-bar i {
  width:100%;
  height:3px;
  border-radius:99px;
  display:block;
}
.topo-mini-bar { background:var(--control); }
.topo-mini-bar i { background:var(--color); transform-origin:left; }
.topo-port {
  pointer-events:none;
  position:absolute;
  width:5.5px;
  height:5.5px;
  border-radius:50%;
  background:var(--color);
  inset-block-start:50%;
  transform:translateY(-50%);
}
.in { inset-inline-start:-3px; }
.out { inset-inline-end:-3px; }
.topo-edge, .topo-node { transition:opacity .18s; }
.topo-edge { fill:none; stroke-opacity:.54; opacity:var(--edge-vis); }
[data-focus=true] .topo-edge:not([data-related=true]) { opacity:calc(.12 * var(--edge-vis)); }
[data-focus=true] .topo-node:not([data-related=true]) { opacity:.24; }
.topo-edge[data-related=true] { stroke-width:2.1px; stroke-opacity:.86; }
.flow-tip { gap:3px; z-index:5; width:220px; overflow-wrap:anywhere; color:var(--text); }

svg:not(.dash-topo-links), .logo { flex:none; inline-size:14px; block-size:14px; }
[data-theme=dark] .logo.zcode { filter:brightness(0) invert(.89); }
.selection, .pages, table { font-size:var(--report-label); }
.selection, .pages { gap:7px; }
.selection { flex-wrap:wrap; margin-block-end:10px; }
.selection button, .details-link { color:var(--link); }
.selection button { height:23px; max-width:62%; background:var(--tint); }
.details-link { height:auto; padding:0; }
.pages { justify-content:end; }
table { border-collapse:collapse; table-layout:fixed; width:100%; }
td, th { overflow-wrap:anywhere; padding:8px 3px; text-align:left; }
td { border-top:1px solid var(--line); }
:is(td,th):last-child { text-align:right; }
@media (max-width:900px) {
  .dash-topo-canvas {
    --route-space:26px;
    --node-padding:6px;
    --node-title:var(--report-caption);
    --node-value:var(--report-caption);
    --node-gap:3px;
  }
  .node-values { flex-wrap:wrap; }
}
</style>
