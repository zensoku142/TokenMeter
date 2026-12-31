<script setup lang="ts">
import { computed, ref, shallowRef, watch, watchEffect } from 'vue'
import { BotMotion } from '../../third_party/agent-hud/bots/bot-motion'
import { botState } from '../../third_party/agent-hud/bots/bot-state'
import { makeForm, type BotForm } from '../../third_party/agent-hud/bots/bot-form'
import { botRenderLook, renderBot } from '../../third_party/agent-hud/bots/bot-renderer'
import { reducedMotion } from '../appearance'
import { dark, icon } from '../state'
import type { RailActivity } from '../railGeometry'

const props = defineProps<{ provider: string; state: RailActivity; awake: boolean; picture?: string; color?: boolean }>()
defineEmits<{ invalid: [] }>()
const canvas = ref<HTMLCanvasElement>()
const form = shallowRef<BotForm>()
const key = computed(() => props.provider === 'codex' ? 'openai' : props.provider)

// Agent HUD 从 256px 的透明图形提取轮廓和颜色。复用本地品牌资源，启动时无需下载。
watch([key, dark, () => props.picture], async ([name, night, picture], _, cleanup) => {
  form.value = undefined
  if (picture) return
  let cancelled = false
  cleanup(() => { cancelled = true })
  const image = new Image()
  image.src = icon(props.provider)
  try {
    await image.decode()
    if (cancelled) return
    const source = document.createElement('canvas')
    source.width = source.height = 256
    const ctx = source.getContext('2d')!
    ctx.drawImage(image, 0, 0, 256, 256)
    if (name === 'openai' || name === 'cursor') {
      ctx.globalCompositeOperation = 'source-in'
      ctx.fillStyle = name === 'openai' ? '#10a37f' : night ? '#ffffff' : '#1d1d1f'
      ctx.fillRect(0, 0, 256, 256)
    }
    form.value = makeForm(name, source, !night) ?? undefined
  } catch {
    // 图形解码或 Canvas 不可用时保留原细环图标。
  }
}, { immediate: true })

const looks = { running: 'thinking', waiting: 'question', idle: 'asleep', unknown: 'no-news' } as const
watchEffect(cleanup => {
  const el = canvas.value
  const model = form.value
  if (!el || !model || !props.awake) return
  const motion = new BotMotion()
  motion.staysBot = true
  motion.morph = 1
  motion.fit(model.spec)
  motion.set(botState({ look: looks[props.state] }), performance.now() / 1000)
  const animate = !reducedMotion.value && (props.state === 'running' || props.state === 'waiting')
  if (props.state === 'idle') motion.face.open = 0
  let painted = ''
  let timer = 0
  // 上游留出 1.6 倍画布容纳跳动，姿态相对角色本身而非整张画布。
  const side = Math.max(60, Math.ceil(34 * window.devicePixelRatio))
  const draw = () => {
    motion.step(performance.now() / 1000)
    // 标记固定在环的右上角，避免身体跳动时遮挡弧线。
    motion.sign = null
    const frame = botRenderLook(motion)
    if (frame !== painted) {
      renderBot(model, motion, side, 0, el)
      painted = frame
    }
    const p = motion.pose
    el.style.transform = animate
      ? `translate(${p.x * 62.5}%,${(p.y + p.footing) * 62.5}%) rotate(${p.rotation}deg) scale(${p.scaleX},${p.scaleY}) translateY(${-p.footing * 62.5}%)`
      : 'none'
    if (animate && motion.wait != null) timer = window.setTimeout(draw, Math.max(16, motion.wait * 1000))
  }
  draw()
  cleanup(() => clearTimeout(timer))
})
</script>
<template>
  <div class="rail-bot" :data-state="state" :class="{ sleeping: !awake }" aria-hidden="true">
    <canvas v-if="form" ref="canvas" />
    <img v-else :src="picture || icon(provider)" :class="{ uploaded: color }" alt="" @error="$emit('invalid')" />
    <i v-if="state === 'running'" class="typing"><b/><b/><b/></i>
    <i v-else-if="state === 'waiting'" class="waiting">!</i>
    <i v-else-if="state === 'idle'" class="idle">z</i>
  </div>
</template>
<style scoped>
.rail-bot { position:relative; --bot-size:100%; }
canvas, img, i { position:absolute; }
canvas, img { left:50%; top:50%; translate:-50% -50%; width:var(--bot-size); height:var(--bot-size); }
img { filter:brightness(0) invert(var(--rail-ink,12%)); }
img.uploaded { filter:none; object-fit:contain; border-radius:22%; }
canvas { width:calc(1.6 * var(--bot-size)); height:calc(1.6 * var(--bot-size)); }
/* 窄栏里只眨眼和转头不明显。单独动画 translate，保留 Canvas 自己的姿态变换。 */
.rail-bot[data-state="running"]:not(.sleeping) :is(canvas, img) {
  animation:working 1.45s ease-in-out infinite;
}
@keyframes working {
  0%,100% { translate:-50% calc(-50% + 1px); }
  50% { translate:-50% calc(-50% - 2px); }
}
i {
  top:0; right:0; display:flex; align-items:center; justify-content:center;
  height:11px; min-width:11px; font:800 10px/1 'Segoe UI',sans-serif;
  background:var(--bg); border-radius:8px; color:var(--text);
}
.typing { padding:0 2px; gap:1px; }
.typing b { width:2.5px; height:2.5px; border-radius:50%; background:var(--green); animation:dot 1s infinite; }
.typing b:nth-child(2) { animation-delay:.12s; }
.typing b:nth-child(3) { animation-delay:.24s; }
.sleeping b { animation:none; }
.waiting { background:#ffb84c; color:#392302; }
.idle { color:var(--muted); transform:rotate(10deg); }
@keyframes dot { 0%,60%,100% { transform:translateY(0) } 30% { transform:translateY(-2px) } }
</style>
