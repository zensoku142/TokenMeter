<script setup lang="ts">
import { t } from '../i18n'
import { computed, onMounted, ref, watch } from 'vue'
import {
  getCurrentWindow,
  currentMonitor,
  availableMonitors,
  LogicalSize,
  PhysicalSize,
  PhysicalPosition,
} from '@tauri-apps/api/window'
import { listen, emitTo } from '@tauri-apps/api/event'
import { invoke } from '@tauri-apps/api/core'
import {
  active,
  amount,
  choose,
  accounts,
  creditProviders,
  duration,
  icon,
  name,
  notices,
  now,
  refresh,
  railItems,
  reorderEntries,
  applySurface,
  prefs,
  rendered,
  save,
  status,
} from '../state'
import type { Account } from '../types'
import Rings from './Rings.vue'
import { type Edge, type RingTarget, railOutline, railPlacement, railSize } from '../railGeometry'
import { clock, money, quotaPercent, compactQuotas, tone } from '../metrics'

const expanded = ref(false)
const pet = ref(false)
const hiddenByTray = ref(false)
const win = getCurrentWindow()
const liquid = ref<InstanceType<typeof Rings>[]>([])
let lastBallX: number | undefined
const ball = computed(() => prefs.value.floating === 'ball')
const rail = computed(() => prefs.value.floating === 'light_ring')
const items = computed(() => (rail.value ? railItems.value : [active.value]))
const width = computed(() => (rail.value ? prefs.value.ring_width || 58 : prefs.value.size))
const reading = computed(() => status(active.value)?.data)
const quota = computed(() => reading.value?.windows[0])
const subscription = computed(() =>
  ['codex', 'claude', 'cursor', 'antigravity', ...creditProviders].includes(active.value?.provider || ''),
)
const primaryValue = computed(() =>
  subscription.value
    ? amount(reading.value, true, active.value?.provider).replace('—', '--')
    : money(reading.value?.metrics.today_cost, reading.value?.currency),
)
const resetClock = computed(() =>
  quota.value && (quota.value.minutes === 300 || quota.value.title === '5h') && quota.value.reset
    ? clock(quota.value.reset, 'clock', active.value?.provider === 'codex')
    : '',
)
const peak = computed(() => active.value?.provider === 'deepseek' && notices.value.peak)
const edge = ref<Edge>('right')
const scroll = ref<HTMLElement>()
const shape = ref<number[][]>([])
const outline = computed(() => shape.value.map(([x, y]) => x * 100 + '% ' + y * 100 + '%').join(','))
// 细环和悬浮球的宽高差异很大，不能让切换样式覆盖另一种样式的停靠坐标。
const positionKey = computed(() =>
  rail.value ? 'tokenmeter.window.rail' : 'tokenmeter.window.floating',
)
const order = ref<Account>()
let hideTimer: number
let settleTimer: number
let dock: PhysicalPosition | undefined
let origin: number[] | undefined
let drag: { x: number; fromTop: boolean } | undefined
let held: number
let moving = false
let restorePending = false
let applying = false
let pending = false
let lastPosition: { x: number; y: number } | undefined
const hidden = computed(
  () =>
    expanded.value ||
    hiddenByTray.value ||
    prefs.value.floating === 'hidden' ||
    !items.value.length ||
    (pet.value && !prefs.value.pet_show_ball),
)

function settle() {
  clearTimeout(settleTimer)
  settleTimer = window.setTimeout(() => void resize(), 75)
}

async function resize() {
  pending = true
  if (applying) return
  applying = true
  try {
    // WebView 尺寸、平台列表与显隐事件可以交错到达，串行应用并在结束前再读最新状态。
    while (pending) {
      pending = false
      if (hidden.value) {
        await win.hide()
        continue
      }
      // 切换样式可能发生在设置页打开时，等重新显示后再按新样式恢复位置。
      if (restorePending) {
        restorePending = false
        await restore()
      }
      if (rail.value && (await invoke<boolean>('window_dragging'))) {
        settle()
        continue
      }
      const screen = await currentMonitor()
      if (rail.value && screen) {
        const [pos, box] = await Promise.all([win.outerPosition(), win.outerSize()])
        const target = railPlacement(
          screen.workArea,
          screen.scaleFactor,
          pos,
          box.width,
          width.value,
          items.value.length,
          drag,
        )
        drag = undefined
        edge.value = target.edge
        shape.value = railOutline(
          target.width / screen.scaleFactor,
          target.height / screen.scaleFactor,
          target.edge,
        )
        if (box.width !== target.width || box.height !== target.height)
          await win.setSize(new PhysicalSize(target.width, target.height))
        lastPosition = target
        if (pos.x !== target.x || pos.y !== target.y)
          await win.setPosition(new PhysicalPosition(target.x, target.y))
        localStorage.setItem(positionKey.value, JSON.stringify([target.x, target.y]))
      } else {
        const size = rail.value
          ? railSize(width.value, items.value.length, edge.value)
          : { width: width.value, height: width.value }
        shape.value = rail.value ? railOutline(size.width, size.height, edge.value) : []
        await win.setSize(new LogicalSize(size.width, size.height))
      }
      if (hidden.value || pending) continue
      await applySurface(shape.value)
      if (!hidden.value && !pending && !(await win.isVisible())) await win.show()
    }
  } finally {
    applying = false
  }
}
async function restore() {
  drag = undefined
  let saved: number[] = []
  try {
    const raw = JSON.parse(
      localStorage.getItem(positionKey.value) ||
        localStorage.getItem('tokenmeter.window.floating') ||
        '[]',
    )
    if (Array.isArray(raw) && raw.length === 2 && raw.every(Number.isFinite)) saved = raw
  } catch {
    // 屏幕坐标损坏时使用初始位置，不能阻止悬浮窗显示。
  }
  const screens = await availableMonitors()
  const target = screens.find(
    ({ workArea: { position: p, size: s } }) =>
      saved[0] >= p.x && saved[0] < p.x + s.width && saved[1] >= p.y && saved[1] < p.y + s.height,
  )
  const monitor = target || (await currentMonitor()) || screens[0]
  if (!monitor) return
  const { position, size: area } = monitor.workArea
  const w = width.value * monitor.scaleFactor
  const h = rail.value
    ? railSize(width.value, items.value.length, 'right').height * monitor.scaleFactor
    : w
  const defaultY = rail.value
    ? Math.max(32 * monitor.scaleFactor, (area.height - h) / 2)
    : (area.height - h) * 0.35
  const [x, y] = target
    ? saved
    : [position.x + area.width - w - (rail.value ? 0 : 36), position.y + defaultY]
  const left = Math.max(position.x, Math.min(x, position.x + area.width - w))
  // 细环在 resize 中按最终方向限位，长列表不能先按竖排高度挤到顶边。
  const top = rail.value ? y : Math.max(position.y, Math.min(y, position.y + area.height - h))
  await win.setPosition(new PhysicalPosition(Math.round(left), Math.round(top)))
}
function ringState(a: Account) {
  const s = status(a)
  if (s?.error || s?.data?.warning || !s?.data?.at || s.loading) return 'stale'
  const primary = s.data.windows[0]
  return primary ? tone(primary) : 'normal'
}
const measure = document.createElement('canvas').getContext('2d')!
const ringText = computed(() => {
  const entries: Record<string, { text: string; size: string }> = {}
  if (!rail.value) return entries
  const available = width.value - (width.value < 58 ? 8 : 14)
  for (const a of railItems.value) {
    const data = status(a)?.data
    const pct = data?.windows[0]?.remaining
    const text =
      pct != null
        ? quotaPercent(pct)
        : amount(data, false, a.provider)
            .replace('—', '--')
            .replace(/ 积分$/, '')
    const shorter =
      pct == null
        ? amount(data, true, a.provider).replace('—', '--')
        : pct > 0 && pct < 1
          ? '<1%'
          : pct > 99 && pct < 100
            ? '>99%'
            : Math.round(pct) + '%'
    // 先缩小字号再压缩数字，避免窄栏把百分号或金额小数截掉。
    let fitted = false
    for (const label of [text, shorter]) {
      for (let font = 14; font >= (width.value < 58 ? 10 : 12); font--) {
        measure.font = '600 ' + font + 'px "Segoe UI"'
        if (measure.measureText(label).width <= available) {
          entries[a.id] = { text: label, size: font + 'px' }
          fitted = true
          break
        }
      }
      if (fitted) break
    }
    if (!fitted) entries[a.id] = { text: shorter, size: '10px' }
  }
  return entries
})
function hint(a?: Account) {
  if (!a) return 'TokenMeter'
  const info = status(a)?.data
  return [
    name(a),
    ...(a.provider === 'deepseek' && notices.value.peak != null
      ? [t(notices.value.peak ? '高峰时段' : '空闲时段')]
      : []),
    ...(info?.windows || []).map(
      (w) =>
        t(w.title) +
        ' · ' +
        Math.round(w.remaining) +
        '%' +
        (w.reset ? ' · ' + duration(w.reset - now.value / 1000) : ''),
    ),
  ].join('\n')
}
let previewTimer = 0
let preparing = false
let ready = false
let target: RingTarget | undefined
function dismiss(immediate = true) {
  clearTimeout(previewTimer)
  target = undefined
  if (ready) void emitTo('ring-details', 'ring-target', immediate ? null : { id: '', top: 0 })
}
function hover(event: PointerEvent, a?: Account) {
  if (!a || !rail.value || origin || order.value || event.buttons || hidden.value) return
  clearTimeout(previewTimer)
  const rect = (event.currentTarget as HTMLElement).getBoundingClientRect()
  target = {
    id: a.id,
    top: rect.top,
    centerX: edge.value === 'top' ? rect.left + rect.width / 2 : undefined,
  }
  previewTimer = window.setTimeout(async () => {
    if (!target || hidden.value) return
    if (ready) await emitTo('ring-details', 'ring-target', target)
    else if (!preparing) {
      preparing = true
      try {
        await invoke('prepare_details')
      } catch {
        preparing = false
      }
    }
  }, 0)
}
function contextMenu() {
  dismiss()
  void invoke('compact_menu', { rail: rail.value })
}
function enter() {
  window.clearTimeout(hideTimer)
  if (dock) {
    void win.setPosition(dock)
    dock = undefined
  }
}
function leave() {
  if (rail.value) dismiss(false)
  // 细环只吸附，不跟随悬浮球的移出隐藏设置。
  if (rail.value || !prefs.value.edge_hide) return
  hideTimer = window.setTimeout(async () => {
    if (rail.value || hidden.value || !prefs.value.edge_hide || moving || order.value || dock) return
    const screen = await currentMonitor()
    if (!screen) return
    const pos = await win.outerPosition()
    const box = await win.outerSize()
    const { position: p, size: s } = screen.workArea
    const x =
      pos.x <= p.x + 10
        ? p.x - box.width + 5
        : pos.x + box.width >= p.x + s.width - 10
          ? p.x + s.width - 5
          : pos.x
    if (x !== pos.x && !rail.value && !hidden.value) {
      // 仅隐藏横向大部分窗口，留出可悬停的窄边；还原坐标独立于持久化位置。
      dock = pos
      await win.setPosition(new PhysicalPosition(x, pos.y))
    }
  }, 850)
}
function cancel() {
  clearTimeout(held)
  order.value = undefined
  origin = undefined
}
function down(e: PointerEvent, a?: Account) {
  dismiss()
  origin = [e.screenX, e.screenY]
  if (rail.value && a)
    held = window.setTimeout(() => {
      order.value = a
    }, 480)
}
async function move(e: PointerEvent) {
  if (
    !origin ||
    order.value ||
    !(e.buttons & 1) ||
    Math.hypot(e.screenX - origin[0], e.screenY - origin[1]) < 4
  )
    return
  clearTimeout(held)
  origin = undefined
  if (rail.value) drag = { x: e.clientX, fromTop: edge.value === 'top' }
  moving = true
  try {
    await win.startDragging()
  } finally {
    moving = false
    if (rail.value) settle()
  }
}
async function up(a?: Account) {
  clearTimeout(held)
  const pressed = origin
  origin = undefined
  if (order.value && a) {
    await reorderEntries(railItems.value, order.value, a, true)
    order.value = undefined
  } else if (pressed) {
    if (rail.value && a?.profile) {
      await invoke('show_panel', { page: 'profile:' + a.id })
      return
    }
    // 已连接的余额环只跳转到可见的 Codex 主账户，不能借它打开用户已隐藏的平台。
    if (rail.value && a?.provider === 'openai' && a.revision) {
      a = accounts.value.find((item) => item.provider === 'codex' && !item.profile && item.pinned)
      if (!a) return
    }
    if (a?.revision && a.id !== active.value?.id) await choose(a)
    await invoke('show_panel', { page: a && !a.revision ? 'connect:' + a.provider : 'overview' })
  }
}
let wheelDelta = 0
function wheel(e: WheelEvent) {
  const sign = e.deltaY < 0 ? 1 : -1
  if (ball.value) save({ size: Math.min(124, Math.max(72, width.value + sign * 4)) })
  if (rail.value && edge.value === 'top' && !e.ctrlKey && e.deltaY && scroll.value) {
    e.preventDefault()
    scroll.value.scrollLeft += e.deltaMode === 0 ? e.deltaY : e.deltaY * 16
  }
  if (rail.value && e.ctrlKey) {
    e.preventDefault()
    // WebView 的高精度滚轮一次刻度会分为多个事件，累计到完整刻度才改变宽度。
    if (order.value) return
    wheelDelta -= e.deltaMode === 0 ? e.deltaY / 100 : e.deltaY / 3
    const steps = Math.trunc(wheelDelta)
    if (!steps) return
    wheelDelta -= steps
    save({ ring_width: Math.min(120, Math.max(40, width.value + steps * 2)) })
  }
}
onMounted(async () => {
  if (await rendered('.float')) return
  await listen('ring-ready', () => {
    ready = true
    if (target && !hidden.value) void emitTo('ring-details', 'ring-target', target)
  })
  watch([hidden, rail], () => dismiss())
  await listen<boolean>('panel-visibility', (e) => {
    expanded.value = e.payload
    if (expanded.value) {
      hiddenByTray.value = false
      clearTimeout(hideTimer)
    }
  })
  expanded.value = await invoke<boolean>('panel_visible')
  await listen('refresh-float', () => {
    if (rail.value)
      railItems.value.forEach((a) => {
        if (a.revision) void refresh(a.id)
      })
    else void refresh()
  })
  await listen('toggle_float', () => {
    if (expanded.value) {
      void invoke('show_panel')
      return
    }
    if (
      prefs.value.floating === 'hidden' ||
      !items.value.length ||
      (pet.value && !prefs.value.pet_show_ball)
    ) {
      hiddenByTray.value = false
      void invoke('show_panel', { page: !items.value.length ? 'overview' : 'settings' })
      return
    }
    if (dock) {
      enter()
      return
    }
    hiddenByTray.value = !hiddenByTray.value
  })
  await listen<boolean>('pet_active', (e) => {
    pet.value = e.payload
  })
  pet.value = (await invoke<{ active: boolean }>('pet_state')).active
  await restore()
  await win.onMoved(({ payload: p }) => {
    if (dock || expanded.value) return
    if (ball.value) {
      if (lastBallX != null) liquid.value[0]?.nudge(p.x - lastBallX)
      lastBallX = p.x
    }
    if (rail.value) {
      // 不为程序自己发出的定位消息再触发一次吸附。
      if (p.x === lastPosition?.x && p.y === lastPosition?.y) return
      lastPosition = undefined
      settle()
    } else localStorage.setItem(positionKey.value, JSON.stringify([p.x, p.y]))
  })
  await win.onScaleChanged(settle)
  watch(rail, () => {
    restorePending = true
  })
  watch(
    [
      width,
      () => items.value.length,
      hidden,
      () => prefs.value.floating,
      () => prefs.value.glass,
      () => prefs.value.edge_hide,
    ],
    () => {
      enter()
      void resize()
    },
    { flush: 'post' },
  )
  await resize()
})
</script>
<template>
  <div
    class="float"
    :class="{ ball, rail, peak, [edge]: rail }"
    :style="rail ? { clipPath: 'polygon(' + outline + ')', '--ring-width': width + 'px' } : undefined"
    @pointerdown.left.self="down($event)"
    @pointerup.left.self="cancel"
    @wheel="wheel"
    @pointerenter="enter"
    @pointerleave="leave"
    @pointermove="move"
    @pointercancel="cancel"
    @contextmenu.prevent="contextMenu"
  >
    <svg v-if="rail" class="rail-rim" viewBox="0 0 1 1" preserveAspectRatio="none" aria-hidden="true">
      <polygon
        :points="shape.join(' ')"
        fill="none"
        stroke="var(--panel-edge)"
        vector-effect="non-scaling-stroke"
      />
    </svg>
    <div
      class="float-scroll"
      ref="scroll"
      @pointerdown.left.self="down($event)"
      @pointerup.left.self="cancel"
    >
      <div class="float-items" @pointerdown.left.self="down($event)" @pointerup.left.self="cancel">
        <button
          v-for="a in items"
          :key="a?.id || 'empty'"
          :title="rail ? undefined : hint(a)"
          :aria-label="hint(a)"
          @pointerenter="hover($event, a)"
          :class="[{ moving: order && order.id === a?.id }, rail && a ? ringState(a) : '']"
          @pointerdown.left="down($event, a)"
          @pointerup.left="up(a)"
        >
          <template v-if="rail && a">
            <div class="emblem">
              <Rings
                kind="rail"
                :windows="status(a)?.data?.windows || []"
                :stale="!!status(a)?.error || !!status(a)?.data?.warning || !!status(a)?.loading"
                :api="a.provider === 'openai'"
              />
              <img
                class="logo"
                :class="a.provider"
                :src="icon(a.provider)"
                alt=""
                :style="{
                  width: compactQuotas(status(a)?.data?.windows || []).length > 1 ? '43.2%' : '50%',
                }"
              />
              <span v-if="a.provider === 'openai'">API</span>
            </div>
            <b :style="{ fontSize: ringText[a.id].size }">{{ ringText[a.id].text }}</b>
          </template>
          <Rings
            v-else-if="subscription"
            ref="liquid"
            kind="ball"
            :awake="!hidden"
            :windows="reading?.windows || []"
            :stale="!!status(a)?.error"
          >
            <text
              x="60"
              :y="resetClock ? 65 : 72"
              :font-size="primaryValue.length <= 3 ? 33 : primaryValue.length === 4 ? 29 : 22"
              >{{ primaryValue }}</text
            >
            <text v-if="resetClock" x="60" y="86" font-size="13">{{ resetClock }}</text>
          </Rings>
          <svg v-else class="money-ball" viewBox="0 0 120 120" text-anchor="middle">
            <defs>
              <linearGradient id="shimmer" x2="0" y2="1">
                <stop stop-color="var(--accent)" stop-opacity=".17" />
                <stop offset="1" stop-color="var(--accent)" stop-opacity="0" />
              </linearGradient>
            </defs>
            <circle
              cx="60"
              cy="60"
              r="55.5"
              fill="var(--rail)"
              stroke="var(--accent)"
              stroke-width="2"
            />
            <ellipse cx="60" cy="37" rx="44" ry="25" fill="url(#shimmer)">
              <animate
                v-if="!hidden"
                attributeName="opacity"
                values=".45;1;.45"
                dur="4s"
                repeatCount="indefinite"
              />
            </ellipse>
            <text x="60" y="31" font-size="12">{{ t('今日使用') }}</text>
            <text x="60" y="53" font-weight="bold" :font-size="primaryValue.length > 8 ? 16 : 21">
              {{ primaryValue }}
            </text>
            <path d="M30 64H90" stroke="var(--stroke)" />
            <text x="60" y="77" font-size="11">{{ t('余额') }}</text>
            <text x="60" y="95" fill="var(--link)" font-size="15" font-weight="bold">
              {{ amount(reading).replace('—', '--') }}
            </text>
          </svg>
        </button>
      </div>
    </div>
  </div>
</template>
<style scoped>
.float {
  width: 100%;
  height: 100%;
  color: var(--value);
}
.float button {
  padding: 0;
  position: relative;
  width: 100%;
  height: 100%;
  border-radius: 50%;
  background: transparent;
}
.float button > * {
  pointer-events: none;
}
.float.ball button {
  background: transparent;
  transition: transform 0.14s;
}
.float.ball button:hover:not(:disabled) {
  background: transparent;
}
.ball button:hover {
  filter: brightness(1.08);
}
.ball button:active {
  transform: scale(0.955);
}
.money-ball {
  display: block;
  shape-rendering: geometricPrecision;
  width: 100%;
  height: 100%;
  fill: var(--text);
}
.float.peak .money-ball circle {
  stroke: var(--warn);
}
.float-scroll,
.float-items {
  height: 100%;
}
.rail {
  position: relative;
  background: var(--glass);
  padding: 8px 2px;
}
/* 圆弧没有原生磨砂，整条只叠一层 25% 的主题色，保留玻璃高光和用户设置的透明度变化。 */
:root[data-material='glass'] .rail {
  --rail-base: #24252b40;
  background: linear-gradient(var(--rail-base), var(--rail-base)), var(--glass);
}
:root[data-material='glass'][data-theme='light'] .rail {
  --rail-base: #ebeef240;
  --panel-edge: #1b233329;
}
:root[data-material='glass'] .rail-rim {
  /* 裁剪会去掉描边的外半侧，保留内侧 1px 让同色背景上也能看清轮廓。 */
  stroke-width: 2;
}
.rail-rim {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  pointer-events: none;
}
.rail.left,
.rail.right {
  padding-block: 22px;
}
.rail.left {
  padding-inline: 1px 3px;
}
.rail.right {
  padding-inline: 3px 1px;
}
.rail.top {
  padding: 6px 22px 10px;
}
.rail .float-scroll {
  overflow: auto;
  scrollbar-width: none;
}
.rail .float-items {
  display: flex;
  flex-direction: column;
  gap: 8px;
  height: max-content;
  align-items: center;
}
.rail.top .float-items {
  flex-direction: row;
  width: max-content;
}
.rail.top button {
  width: calc(var(--ring-width) - 4px);
}
.rail button {
  /* 与原版单行高度一致，避免 SVG 的行内基线给每个平台额外撑出空隙。 */
  height: 62px;
  flex-shrink: 0;
  flex-direction: column;
  gap: 1px;
}
.rail .emblem {
  width: min(44px, 100%);
  aspect-ratio: 1;
  position: absolute;
  top: 2px;
  transition: transform 130ms ease-in-out;
}
.rail .rings {
  display: block;
  width: 100%;
  height: 100%;
}
.rail .logo {
  position: absolute;
  top: 50%;
  left: 50%;
  transform: translate(-50%, -50%);
  height: auto;
}
.rail button:hover:not(:disabled) {
  background: transparent;
}
.rail button:hover .emblem {
  transform: translateY(-1.5px);
}
.rail .emblem::before {
  content: '';
  position: absolute;
  inset: 4.55%;
  border-radius: 50%;
  background: var(--accent);
  opacity: 0;
  transition: opacity 130ms ease-in-out;
}
.rail button:hover .emblem::before {
  opacity: 0.165;
}
.rail .rings {
  position: relative;
}
.rail .stale .emblem::after {
  content: '';
  position: absolute;
  top: 1px;
  right: 0;
  width: 5px;
  height: 5px;
  border-radius: 50%;
  background: var(--warn);
}
.rail .stale b {
  color: var(--muted);
}
.rail .low b {
  color: var(--warn);
}
.rail .empty-quota b {
  color: var(--red);
}
.rail button:focus-visible {
  outline: 1px dotted var(--accent);
  outline-offset: -1px;
  border-radius: 10px;
}
.rail b {
  position: absolute;
  top: 46px;
  font:
    600 14px/17px 'Segoe UI',
    sans-serif;
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
}
.rail .emblem span {
  position: absolute;
  bottom: -2px;
  left: 0;
  right: 0;
  font-size: 8px;
  font-weight: 600;
}
.moving {
  opacity: 0.5;
}
</style>
