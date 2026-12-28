<script lang="ts">
// 与主面板和仪表盘保持同一加载顺序，平台标签依赖 clientCatalog。
import '../../third_party/token-monitor/src/shared/clientCatalog.js'
import '../../third_party/token-monitor/src/shared/vendorPresentation.js'

declare global {
  interface Window {
    TokenMonitorVendorPresentation: { vendorColors(): Record<string, string> }
  }
}
const vendorColors = window.TokenMonitorVendorPresentation.vendorColors()
</script>

<script setup lang="ts">
import { accent, dark, prefs } from '../state'
import { reducedMotion } from '../appearance'
import type { Quota } from '../types'
import { computed, ref, onUnmounted, watch } from 'vue'
import { tone, compactQuotas, ringTint } from '../metrics'
const props = defineProps<{
  windows: Quota[]
  kind: 'rail' | 'ball'
  accountId?: string
  provider?: string
  awake?: boolean
  api?: boolean
  stale?: boolean
}>()
const pair = computed(() => compactQuotas(props.windows))

const radius = computed(() => (pair.value.length === 2 ? 49 : 54))
const remaining = computed(() => pair.value[0]?.remaining ?? 0)
const level = computed(() => 60 + radius.value * (1 - remaining.value / 50))
const front = ref('')
const back = ref('')
let frame = 0,
  last = 0,
  phase = 0,
  tilt = 0,
  velocity = 0
function nudge(dx: number) {
  velocity = Math.max(-5, Math.min(5, velocity - dx * 0.08))
}
defineExpose({ nudge })
// 两层水面反向流动，拖动带来的倾斜逐步回弹。文字的水下遮罩复用前景路径，避免水线错位。
function wave(offset: number, amplitude: number) {
  const y = (x: number) =>
    (level.value + (tilt * (x - 60)) / 60 + amplitude * Math.sin(offset + x * 0.055)).toFixed(2)
  let path = 'M0 ' + y(0)
  for (let x = 4; x <= 120; x += 4) path += ' L' + x + ' ' + y(x)
  return path + ' V120 H0 Z'
}
function animate(time: number) {
  if (time - last >= 32 || !last) {
    phase += Math.min(64, time - last) * 0.0021
    last = time
    velocity = (velocity - tilt * 0.105) * 0.87
    tilt = Math.max(-10, Math.min(10, tilt + velocity))
    const amplitude = Math.min(4.3, remaining.value * 0.39, (100 - remaining.value) * 0.39)
    front.value = wave(phase, amplitude)
    back.value = wave(1.4 - phase * 0.74, -amplitude * 0.8)
  }
  frame = requestAnimationFrame(animate)
}
watch(
  [() => props.awake, () => props.kind, level, reducedMotion],
  () => {
    cancelAnimationFrame(frame)
    last = 0
    if (props.kind !== 'ball' || props.awake === false) return
    if (!reducedMotion.value && remaining.value > 0 && remaining.value < 100) animate(performance.now())
    else {
      tilt = velocity = 0
      front.value = back.value = wave(0, 0)
    }
  },
  { immediate: true },
)
onUnmounted(() => cancelAnimationFrame(frame))
const baseInk = computed(() => {
  if (props.kind === 'ball') return 'var(--accent)'
  if (prefs.value.ring_follow_theme === false) return prefs.value.ring_color
  // 黑白预设沿用 Edge Dock 的平台色，用户指定的主题色和账户色仍优先。
  const neutral = dark.value ? '#ecebe8' : '#1f1e1c'
  if (prefs.value.sync_accent === false && accent.value?.toLowerCase() === neutral && props.provider) {
    const color = vendorColors[props.provider]
    if (color && color !== '#000000') return color
  }
  return 'var(--accent)'
})
const ink = (q: Quota) =>
  ({
    stale: 'var(--muted)',
    low: 'var(--warn)',
    'empty-quota': 'var(--red)',
    normal: ringTint(props.accountId, q) || baseInk.value,
  })[tone(q, props.stale)]
</script>
<template>
  <svg v-if="kind === 'ball'" class="water" viewBox="0 0 120 120" aria-hidden="true">
    <defs>
      <clipPath id="cavity"><circle cx="60" cy="60" :r="radius" /></clipPath>
      <linearGradient
        id="water"
        gradientUnits="userSpaceOnUse"
        x1="0"
        :y1="level"
        x2="0"
        :y2="60 + radius"
      >
        <stop stop-color="var(--accent-light)" />
        <stop offset=".52" stop-color="var(--accent)" />
        <stop offset="1" stop-color="var(--deep)" />
      </linearGradient>
      <clipPath id="wet"><path :d="front" /></clipPath>
    </defs>
    <circle cx="60" cy="60" r="55.5" class="shell" :class="{ paired: pair.length > 1 }" />
    <g v-if="pair[1]" class="secondary-ring" :style="{ color: ink(pair[1]) }">
      <circle cx="60" cy="60" r="52" opacity=".25" />
      <circle
        cx="60"
        cy="60"
        r="52"
        :transform="
          prefs.counterclockwise ? 'translate(120 0) scale(-1 1) rotate(-90 60 60)' : 'rotate(-90 60 60)'
        "
        stroke-linecap="round"
        pathLength="100"
        :stroke-dasharray="pair[1].remaining + ' 100'"
        :opacity="pair[1].remaining ? 1 : 0"
      />
    </g>
    <g clip-path="url(#cavity)">
      <circle cx="60" cy="60" r="54" class="void" />
      <template v-if="pair[0]?.remaining">
        <path :d="back" fill="var(--accent-light)" opacity=".55" />
        <path class="liquid" :d="front" fill="url(#water)" stroke="#ffffff80" stroke-width="1.1" />
      </template>
      <g class="labels"><slot /></g>
      <g v-if="pair[0]?.remaining" clip-path="url(#wet)" class="labels submerged"><slot /></g>
      <path d="M18 27 Q57 1 101 28 Q68 19 34 39Z" fill="#fff" opacity=".075" />
    </g>
    <circle cx="60" cy="60" :r="radius - 0.7" fill="none" stroke="#ffffff38" />
  </svg>
  <!-- Edge Dock 的 42px 外环。双周期保留独立内环，API 下方仍为标识留缺口。 -->
  <svg v-else viewBox="0 0 42 42" class="rings" aria-hidden="true">
    <circle
      v-if="!pair.length"
      cx="21"
      cy="21"
      r="18.5"
      class="track"
      :style="{ stroke: stale ? undefined : ringTint(accountId) }"
      :stroke-width="api ? 1.6 : 4"
      :stroke-dasharray="api ? '98 18' : undefined"
      transform="rotate(119 21 21)"
    />
    <g v-for="(w, i) in pair" :key="i" fill="none" :stroke-width="i ? 2.6 : 4" :style="{ color: ink(w) }">
      <circle
        cx="21"
        cy="21"
        :r="i ? 13.5 : 18.5"
        class="track"
        :class="{ empty: kind === 'rail' && tone(w, stale) === 'empty-quota' }"
      />
      <circle
        cx="21"
        cy="21"
        :r="i ? 13.5 : 18.5"
        class="ring-progress"
        pathLength="100"
        stroke-linecap="round"
        :stroke="ink(w)"
        :stroke-dasharray="w.remaining + ' 100'"
        :opacity="w.remaining ? 1 : 0"
        :transform="
          i && prefs.counterclockwise
            ? 'translate(42 0) scale(-1 1) rotate(-90 21 21)'
            : 'rotate(-90 21 21)'
        "
      />
    </g>
  </svg>
</template>
<style scoped>
.track {
  stroke: var(--track);
  fill: none;
}
g > .track {
  stroke: color-mix(in srgb, currentColor 20%, transparent);
}
.track.empty {
  stroke: var(--red);
  stroke-opacity: 0.59;
}
.ring-progress {
  transition: stroke-dasharray 420ms cubic-bezier(.2, .8, .2, 1), filter 180ms ease;
}
.water {
  display: block;
  shape-rendering: geometricPrecision;
  width: 100%;
  height: 100%;
  --deep: color-mix(in srgb, var(--accent) 67%, #051738);
  --accent-light: color-mix(in srgb, var(--accent) 78%, white);
}
.shell {
  fill: var(--rail);
  stroke: var(--accent);
  stroke-width: 1.8;
}
.shell.paired {
  stroke-opacity: 0.36;
  stroke-width: 1;
}
.void {
  fill: color-mix(in srgb, var(--accent) 32%, #253043);
}
[data-theme='light'] .void {
  fill: #fff;
}
.secondary-ring {
  fill: none;
  stroke: currentColor;
  stroke-width: 2.4;
}
.labels {
  text-anchor: middle;
  fill: var(--value);
  font-weight: 700;
  filter: drop-shadow(0 1px 0.6px #0005);
}
.submerged {
  fill: white;
}
</style>
