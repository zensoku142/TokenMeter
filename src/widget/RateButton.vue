<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { formatCompactTokens } from '../presentation/amounts'
import { liveTokenRateChart, type LiveRate } from '../tokenRate'
import { homeLabel } from './labels'

const props = defineProps<{
  reading: LiveRate
  locale: string
  units: string
  mode: 'burn' | 'speed'
  reduced: boolean
  visible: boolean
}>()
const emit = defineEmits<{ toggle: [] }>()
const label = (key: Parameters<typeof homeLabel>[1]) => homeLabel(props.locale, key)
const trigger = ref<HTMLButtonElement>()
const card = ref<HTMLDivElement>()
const body = ref<HTMLDivElement>()
const sample = computed(() => props.reading.sample)
const live = computed(() => sample.value && !sample.value.idle)
const burning = computed(() => props.mode === 'burn')
const unit = computed(() => label(props.mode))

function text(n?: number) {
  if (n == null) return '—'
  if (n > 0 && n < .1) return '<0.1'
  if (n > 0 && n < 1) return n.toLocaleString(props.locale, { maximumFractionDigits: 1 })
  return formatCompactTokens(n, props.units, props.locale, { style: 'tray' })
}
const primary = computed(() => text(sample.value?.[props.mode]))
const secondary = computed(() => {
  const other = burning.value ? 'speed' : 'burn'
  return sample.value ? '≈ ' + text(sample.value[other]) + ' ' + label(other) : ''
})
const entries = computed(() => {
  const rows = sample.value?.devices.flatMap(d => d.models) ?? []
  return rows.sort((a,b) => b[props.mode] - a[props.mode] || a.model.localeCompare(b.model))
    .map(v => ({ model: v.model, value: text(v[props.mode]) + ' ' + unit.value }))
})
const description = computed(() => {
  const key = sample.value?.idle ? (burning.value ? 'idleBurn' : 'idleSpeed') : (burning.value ? 'rateBurn' : 'rateSpeed')
  const heading = label(key).replace('{scope}', label('device')).replace('{value}', primary.value + ' ' + unit.value)
  return [heading, secondary.value, ...entries.value.map(m => m.model + ': ' + m.value)].filter(Boolean).join(', ')
})
const chart = computed(() => {
  const data = props.reading.history.map(p => ({ at: p.at, speed: p[props.mode] }))
  return liveTokenRateChart(data, Date.now())
})
const last = computed(() => chart.value.at(-1))
function brand(model: string) {
  if (/claude|sonnet|opus|haiku/i.test(model)) return 'claude'
  if (/gpt|codex|openai|^o[134]/i.test(model)) return 'codex'
  if (/gemini|gemma|google/i.test(model)) return 'antigravity'
  if (/deepseek/i.test(model)) return 'deepseek'
  return 'token-monitor'
}
function open() {
  if (!props.visible || !trigger.value || !card.value || card.value.matches(':popover-open')) return
  const box = trigger.value.getBoundingClientRect()
  card.value.style.bottom = innerHeight - box.top + 5 + 'px'
  card.value.style.maxHeight = box.top - 13 + 'px'
  card.value.showPopover()
  if (body.value) body.value.scrollTop = 0
}
function close() {
  if (!card.value?.matches(':popover-open')) return
  if (card.value.contains(document.activeElement)) trigger.value?.focus({preventScroll:true})
  card.value.hidePopover()
}
function leave(event: MouseEvent | FocusEvent) {
  const other = event.relatedTarget as Node | null
  if (trigger.value?.contains(other) || card.value?.contains(other)) return
  const keep = event.type === 'focusout' ? ':hover' : ':focus-visible'
  if (trigger.value?.matches(keep) || card.value?.matches(keep) || card.value?.querySelector(keep)) return
  close()
}
function keydown(event: KeyboardEvent) {
  if (event.isComposing || !card.value?.matches(':popover-open')) return
  if (event.key === 'Escape') {
    event.preventDefault()
    close()
    return
  }
  if (!body.value || body.value.clientHeight >= body.value.scrollHeight) return
  const offset: Record<string,number> = { ArrowDown: 24, ArrowUp: -24, PageDown: body.value.clientHeight, PageUp: -body.value.clientHeight }
  if (!offset[event.key]) return
  event.preventDefault()
  body.value.scrollTop += offset[event.key]
}
watch(() => props.visible, v => { if (!v) close() })
onMounted(() => document.addEventListener('keydown', keydown, true))
onBeforeUnmount(() => document.removeEventListener('keydown', keydown, true))
</script>

<template>
  <button id="liveTokenRate" ref="trigger" v-show="visible" class="live-token-rate" :class="{'is-idle':!live}"
    type="button" :aria-label="description" :data-mode="mode" @pointerenter="open" @focusin="open"
    @pointerleave="leave" @focusout="leave" @click="emit('toggle')">
    <span class="live-token-rate-icon"></span>
    <span id="liveTokenRateValue" class="live-token-rate-value">{{ primary }} {{ unit }}</span>
  </button>
  <div id="liveTokenRateCard" ref="card" class="limit-detail-tooltip live-token-rate-card" popover="manual" role="dialog"
    aria-labelledby="liveTokenRateCardTitle" @pointerleave="leave" @focusout="leave">
    <div id="liveTokenRateCardBody" ref="body" class="live-rate-card live-token-rate-card-body">
      <header class="live-rate-card-header">
        <span id="liveTokenRateCardTitle" class="live-rate-card-title">{{ label('rateTitle') }}</span>
        <span class="live-rate-card-status" :class="{'is-live':live}"><i class="live-rate-card-dot"></i>
          <span>{{ label(!sample ? 'rateNone' : live ? 'rateLive' : 'rateIdle') }}</span>
        </span>
      </header>
      <div class="live-rate-overview" :class="{ 'is-burn': burning, 'is-idle': !live }">
        <div class="live-rate-headline">
          <button type="button" class="live-rate-figure" :data-rate-mode="mode" :aria-description="label('rateSwitch')" @click="emit('toggle')">
            <strong>{{ primary }}</strong><span class="live-rate-unit">{{ unit }}</span><span aria-hidden="true" class="live-rate-swap">⇄</span>
          </button>
          <span v-if="secondary" class="live-rate-secondary">{{ secondary }}</span>
        </div>
        <div class="live-rate-chart">
          <svg viewBox="-3 0 150 64" role="img" :aria-label="label('rateHistory').replace('{unit}',unit)">
            <path d="M0 59H144" class="live-rate-chart-baseline" />
            <path v-if="chart.length > 1" :d="chart.map((v,i)=>(i?'L':'M') + v.x + ',' + v.y).join(' ')" />
            <circle v-if="last" :cx="last.x" :cy="last.y" r="2.3" :data-rate-motion="reduced ? 'off' : live ? 'live' : 'idle'" />
          </svg>
        </div>
      </div>
      <div v-if="entries.length" class="live-rate-models">
        <div v-for="entry in entries" :key="entry.model" :data-key="entry.model" class="live-rate-model">
          <span aria-hidden="true" class="row-icon model-icon" :class="'row-icon-'+brand(entry.model)"></span>
          <span class="live-rate-model-name">{{ entry.model }}</span><span class="live-rate-model-value">{{ entry.value }}</span>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.live-token-rate { anchor-name: --rate-button; }
.live-token-rate:hover { background-color: rgba(var(--overlay-rgb), .055); }
.live-token-rate:focus-visible { outline: 2px solid rgba(var(--accent-rgb), .32); }
#liveTokenRateCard {
  width: min(282px,100vw - 24px); left: max(12px,50% - 141px); color: var(--muted);
  padding: 0; overflow: visible; grid-template-columns: minmax(0,1fr); grid-template-rows: minmax(0,1fr);
  transform: translateY(2px);
  opacity: 0;
  transition: transform .12s ease, opacity .12s ease, display .12s allow-discrete, overlay .12s allow-discrete;
}
#liveTokenRateCard:is(:popover-open, .\:popover-open) { display: grid; transform: translateY(0); opacity: 1; }
@supports (position-area: top center) {
  #liveTokenRateCard {
    position-anchor: --rate-button;
    position-area: top center;
    inset: auto !important;
    margin-bottom: 5px;
    align-self: end;
  }
}
#liveTokenRateCard::before { content:''; position: absolute; left: 0; right: 0; bottom: -6px; height: 6px; }
#liveTokenRateCard::after {
  content:''; position:absolute; left:calc(50% - 4px); bottom:-4px; width:7px; height:7px; box-sizing:content-box;
  border: solid rgba(var(--line-rgb),.22); border-width: 0 1px 1px 0;
  background:rgba(var(--glass-rgb),.76); transform: rotate(45deg);
}
.live-rate-card {
  color: var(--text);
  display: grid; grid-template-columns: minmax(0,1fr); grid-auto-rows: max-content;
  padding: 12px 14px 10px; font: 11px/1.4 var(--ui-font);
  font-variant-numeric: tabular-nums; align-content: start; gap: 10px; border-radius: inherit;
  overflow-y: auto; overscroll-behavior: contain;
}
.live-rate-card-header, .live-rate-card-status, .live-rate-headline, .live-rate-figure, .live-rate-models { display: flex; }
.live-rate-card-header { justify-content: space-between; align-items: center; color: var(--muted); }
.live-rate-card-title { letter-spacing: .02em; }
.live-rate-card-status { font-size: 10px; gap: 5px; align-items: center; }
.live-rate-card-dot { width: 5px; height: 5px; background: currentColor; border-radius: 50%; opacity: .5; }
.is-live .live-rate-card-dot { background: var(--success); opacity: 1; }
.live-rate-overview { display: grid; align-items: center; grid-template-columns: minmax(0,1fr) 42%; gap: 12px; margin: 2px 0; }
.live-rate-headline { flex-direction: column; gap: 6px; margin: -2px 0 2px; }
.live-rate-figure { position: relative; width: fit-content; align-items: baseline; margin: -2px -6px; padding: 2px 6px; gap: 6px; border-radius: 8px; }
.live-rate-figure:hover { background-color: rgba(var(--overlay-rgb),.07); }
.live-rate-figure strong { font: 500 30px/1.05 var(--display-font); font-variant-numeric: tabular-nums; letter-spacing: -.02em; }
.live-rate-swap { position: absolute; right: -12px; top: 0; opacity: 0; color: var(--muted); font-size: 12px; }
.live-rate-figure:is(:hover,:focus-visible) .live-rate-swap { opacity: 1; }
.live-rate-unit { color: var(--muted); font-size: 13px; line-height: 1.2; font-weight: 600; }
.live-rate-secondary { color: var(--muted); line-height: 1.2; }
.is-burn strong { font-size: 24px; }
.is-burn .live-rate-unit { font-size: 11px; }
.is-idle .live-rate-headline { color: var(--muted); }
.is-idle .live-rate-chart { opacity: .7; }
.live-rate-chart { min-width: 0; color: color-mix(in srgb,var(--text) 65%,var(--accent)); }
svg { display: block; width: 100%; height: 52px; }
path { fill: none; stroke: currentColor; stroke-width: 1.5; stroke-linejoin: round; }
.live-rate-chart-baseline { stroke: var(--line); stroke-width: 1; }
circle { fill: currentColor; }
circle[data-rate-motion=idle] { opacity:.55; }
.live-rate-models { flex-direction: column; gap: 8px; }
.live-rate-model { display: grid; grid-template-columns: 12px minmax(0,1fr) max-content; align-items: center; gap: 7px; }
.row-icon { width: 12px; height: 12px; }
.live-rate-model-name { overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
.live-rate-model-value { color: var(--muted); white-space: nowrap; }
</style>
