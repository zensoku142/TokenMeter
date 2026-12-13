<script setup lang="ts">
import { t } from '../i18n'
import { computed, onMounted, ref, watch } from 'vue'
import {
  getCurrentWindow,
  currentMonitor,
  availableMonitors,
  LogicalSize,
  PhysicalPosition,
} from '@tauri-apps/api/window'
import { listen } from '@tauri-apps/api/event'
import { invoke } from '@tauri-apps/api/core'
import {
  active,
  amount,
  choose,
  config,
  duration,
  icon,
  name,
  notices,
  now,
  option,
  pinned,
  prefs,
  rendered,
  save,
  status,
} from '../state'
import type { Account } from '../types'
import Rings from './Rings.vue'

const pet = ref(false)
const hiddenByTray = ref(false)
const win = getCurrentWindow()
const ball = computed(() => prefs.value.floating === 'ball')
const horizontal = computed(() => prefs.value.floating === 'pill')
const items = computed(() => (ball.value ? [active.value] : pinned.value))
const size = computed(() => (ball.value ? prefs.value.size : Math.round(prefs.value.size * 0.56)))
const length = computed(() => (size.value + 6) * items.value.length + 6)
const positionKey = 'tokenmeter.window.floating'
const order = ref<Account>()
let hideTimer: number
let dock: PhysicalPosition | undefined
let origin: number[] | undefined
let held: number
let moving = false

async function resize() {
  if (
    hiddenByTray.value ||
    prefs.value.floating === 'hidden' ||
    !items.value.length ||
    (pet.value && !prefs.value.pet_show_ball)
  )
    return win.hide()
  const side = size.value + 12
  await win.setSize(
    new LogicalSize(
      ball.value ? size.value : horizontal.value ? length.value : side,
      ball.value ? size.value : horizontal.value ? side : length.value,
    ),
  )
  await win.show()
}
async function restore() {
  let saved: number[] = []
  try {
    const raw = JSON.parse(localStorage.getItem(positionKey) || '[]')
    if (Array.isArray(raw) && raw.length === 2 && raw.every(Number.isFinite)) saved = raw
  } catch {
    // 屏幕坐标损坏时回到默认位置，不能让整个悬浮窗初始化失败。
  }
  const screens = await availableMonitors()
  const target = screens.find(
    ({ workArea: { position: p, size: s } }) =>
      saved[0] >= p.x && saved[0] < p.x + s.width && saved[1] >= p.y && saved[1] < p.y + s.height,
  )
  const monitor = target || (await currentMonitor()) || screens[0]
  if (!monitor) return
  const { position, size: area } = monitor.workArea
  const width =
    (ball.value ? size.value : horizontal.value ? length.value : size.value + 12) * monitor.scaleFactor
  const height =
    (ball.value ? size.value : horizontal.value ? size.value + 12 : length.value) * monitor.scaleFactor
  // 保存物理坐标，按目标屏幕 DPI 约束逻辑尺寸。断开副屏后要恢复到可见工作区。
  const [x, y] = target ? saved : [position.x + area.width - width - 36, position.y + area.height * 0.35]
  const left = Math.max(position.x, Math.min(x, position.x + area.width - width))
  const top = Math.max(position.y, Math.min(y, position.y + area.height - height))
  await win.setPosition(new PhysicalPosition(Math.round(left), Math.round(top)))
}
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
function enter() {
  window.clearTimeout(hideTimer)
  if (dock) {
    void win.setPosition(dock)
    dock = undefined
  }
}
function leave() {
  hideTimer = window.setTimeout(async () => {
    if (!prefs.value.edge_hide || moving || order.value || dock) return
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
    if (x !== pos.x) {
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
  origin = [e.screenX, e.screenY]
  if (!ball.value && a)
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
  moving = true
  try {
    await win.startDragging()
  } finally {
    moving = false
  }
}
async function up(a?: Account) {
  clearTimeout(held)
  if (order.value && a) {
    await option(order.value, { position: configIndex(a) })
    order.value = undefined
  } else if (origin) {
    if (a) await choose(a)
    await invoke('show_panel', { page: 'overview' })
  }
  origin = undefined
}
function configIndex(a: Account) {
  return config.value!.accounts.findIndex((item) => item.id === a.id)
}
function wheel(e: WheelEvent) {
  if (e.ctrlKey) save({ size: Math.min(124, Math.max(72, prefs.value.size + (e.deltaY < 0 ? 4 : -4))) })
}
onMounted(async () => {
  if (await rendered('.float svg')) return
  await listen('toggle_float', () => {
    if (
      prefs.value.floating === 'hidden' ||
      !items.value.length ||
      (pet.value && !prefs.value.pet_show_ball)
    ) {
      void invoke('show_panel', { page: 'settings' })
      return
    }
    hiddenByTray.value = !hiddenByTray.value
  })
  await listen<boolean>('pet_active', (e) => {
    pet.value = e.payload
  })
  pet.value = (await invoke<{ active: boolean }>('pet_state')).active
  await restore()
  await resize()
  await win.onMoved(({ payload: p }) => {
    if (!dock) localStorage.setItem(positionKey, JSON.stringify([p.x, p.y]))
  })
  watch(
    [size, length, pet, hiddenByTray, () => prefs.value.pet_show_ball, () => prefs.value.floating],
    () => {
      enter()
      void resize()
    },
  )
})
</script>
<template>
  <div
    class="float"
    :class="{ ball, horizontal }"
    @wheel.prevent="wheel"
    @pointerenter="enter"
    @pointerleave="leave"
    @pointermove="move"
    @contextmenu.prevent="invoke('show_panel', { page: 'settings' })"
    @pointercancel="cancel"
  >
    <button
      v-for="a in items"
      :key="a?.id || 'empty'"
      :title="hint(a)"
      :class="{ moving: order && order.id === a?.id }"
      :style="{ width: size + 'px', height: size + 'px', fontSize: size + 'px' }"
      @pointerdown.left="down($event, a)"
      @pointerup.left="up(a)"
    >
      <Rings :windows="status(a)?.data?.windows || []" />
      <img v-if="a" class="logo" :class="a.provider" :src="icon(a.provider)" alt="" />
      <b>{{ a ? amount(status(a)?.data, true) : '+' }}</b>
    </button>
  </div>
</template>
<style scoped>
.float {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 6px;
  padding: 6px;
  background: var(--surface);
  border-radius: 99px;
  box-shadow: inset 0 0 0 1px var(--line);
  height: 100%;
}
.float.ball {
  padding: 0;
}
.horizontal {
  flex-direction: row;
}
.float button {
  padding: 0;
  flex-shrink: 0;
  flex-direction: column;
  gap: 0.035em;
  border-radius: 50%;
  position: relative;
}
.float button > * {
  pointer-events: none;
}
.float img {
  height: 0.23em;
  width: 0.23em;
}
.float b {
  font-size: 0.18em;
  letter-spacing: -0.045em;
  max-width: 73%;
  overflow: hidden;
}
.float .rings {
  width: 95%;
  height: 95%;
  position: absolute;
  inset: 2.5%;
}
.moving {
  opacity: 0.45;
}
</style>
