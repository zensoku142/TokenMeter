<script setup lang="ts">
import { computed, onUnmounted, shallowRef, watch } from 'vue'
import { Activity } from '@lucide/vue'
import { t, languageTag } from '../i18n'
import { local } from '../state'
import { liveTokenRateChart, rateSample, type RatePoint } from '../tokenRate'

const props = defineProps<{ batch: RatePoint[]; visible: boolean }>()
const sample = shallowRef<ReturnType<typeof rateSample>>(null)
const history = shallowRef<{ at: number; speed: number }[]>([])
let expiry: number

// 按样本时间唤醒，不按帧刷新。旧计时、重复通知和历史筛选均不延长有效期。
function update(points: RatePoint[]) {
  clearTimeout(expiry)
  const now = Date.now()
  const reading = rateSample(points, now)
  sample.value = reading
  if (!reading) {
    history.value = []
    return
  }
  if (!reading.idle && reading.sampledAt > (history.value.at(-1)?.at ?? -Infinity)) {
    history.value = [...history.value.slice(-59), { at: reading.sampledAt, speed: reading.speed }]
  }
  expiry = window.setTimeout(() => update(reading.parts), reading.expiresAt - now)
}
watch([() => props.batch, () => props.visible], ([batch, visible]) => {
  const previous = sample.value?.parts ?? []
  update(!visible || !batch.length ? [] : batch.some(p => p.recent) ? [...previous, ...batch] : batch)
}, { immediate: true })
onUnmounted(() => clearTimeout(expiry))

const chart = computed(() => liveTokenRateChart(history.value, Date.now()))
const models = computed(() => sample.value?.parts.map(p =>
  [local[p.provider] || p.provider, p.model].filter(Boolean).join(' · ')).join(' / '))
const stamp = computed(() => sample.value && new Date(sample.value.sampledAt).toLocaleTimeString(
  languageTag.value, { hour12: false, hour: '2-digit', minute: '2-digit', second: '2-digit' },
))
function format(value?: number) {
  if (value == null || !Number.isFinite(value)) return '—'
  if (value > 0 && value < 0.1) return '<0.1'
  return value.toLocaleString(languageTag.value, { maximumFractionDigits: 1 })
}
</script>

<template>
  <section class="surface velocity" :aria-label="t('实时速率')" :class="{ idle: sample?.idle }">
    <div class="velocity-head">
      <h2><Activity />{{ t('实时速率') }}</h2>
      <span class="velocity-status" :class="{ live: sample && !sample.idle }">
        <i />{{ t(!sample ? '等待有效计时' : sample.idle ? '上次读数' : '近期输出') }}
        <time v-if="stamp">{{ stamp }}</time>
      </span>
    </div>
    <div class="velocity-metrics">
      <div><span>{{ t('生成速率') }} · tok/s</span><strong>{{ format(sample?.speed) }}</strong></div>
      <div><span>{{ t('总消耗速率') }} · tok/min</span><strong>{{ format(sample?.burn) }}</strong></div>
    </div>
    <div class="velocity-meta">
      <span class="clip" :title="models">{{ models || t('仅统计已计时的本机输出') }}</span>
      <svg v-if="sample && chart.length > 1" viewBox="-3 0 150 64" :aria-label="t('近期生成速率')">
        <polyline :points="chart.map(p => p.x + ',' + p.y).join(' ')" />
      </svg>
    </div>
    <small>{{ t('按请求耗时估算，含推理，非纯解码速度') }}</small>
  </section>
</template>

<style scoped>
.velocity {
  display:flex;
  flex-flow:column;
  justify-content:space-between;
  gap:8px;
  --split-padding:12px;
}
.velocity :is(h2,.velocity-status,.velocity-head,.velocity-meta) { align-items:center; }
.velocity-head, .velocity-meta {
  display:flex;
  justify-content:space-between;
  gap:inherit;
}
.velocity-head { flex-wrap:wrap; }
h2, .velocity-status { display:inline-flex; gap:5px; }
h2 { margin:0; font-size:var(--report-title); font-weight:600; }
h2 svg { inline-size:15px; block-size:15px; }
.velocity-status, .velocity-meta, .velocity-metrics span, small { color:var(--muted); font-size:var(--report-caption); }
.velocity-status i {
  width:6px;
  height:6px;
  border-radius:50%;
  opacity:.5;
  background:currentColor;
}
.velocity-status.live { color:var(--text); }
.live i {
  background:var(--green);
  box-shadow:0 0 8px color-mix(in srgb,var(--green) 65%,transparent);
  opacity:1;
}
.velocity-metrics {
  display:grid;
  gap:10px;
  grid-template-columns:minmax(0,1fr) minmax(0,1.2fr);
}
.velocity-metrics > :last-child {
  padding-inline-start:var(--split-padding);
  border-inline-start:1px solid var(--border);
}
.velocity-metrics strong {
  display:block;
  overflow-wrap:anywhere;
  font-size:clamp(19px,2vw,28px);
  font-weight:600;
  line-height:1.2;
  letter-spacing:-.025em;
}
.idle :is(svg,.velocity-metrics) { opacity:.68; }
.velocity-meta svg { flex:none; width:56px; height:22px; }
polyline { fill:none; stroke-width:3px; stroke:var(--chart-color,var(--accent)); }
@media (max-width:960px) {
  .velocity { --split-padding:7px; }
}
</style>
