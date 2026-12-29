<script setup lang="ts">
import { t } from '../i18n'
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue'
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
  applySurface,
  nativeMaterial,
  prefs,
  rendered,
  save,
  status,
  tasksAvailable,
} from '../state'
import type { Account } from '../types'
import antigravityMark from '../../third_party/token-monitor/assets/icons/antigravity.svg'
import workbuddyMark from '../../third_party/token-monitor/assets/icons/workbuddy.svg'
import Rings from './Rings.vue'
import { reducedMotion } from '../appearance'
import TaskTrigger from './TaskTrigger.vue'
import { edgeFade, prepareRailReveal, railMotion, type Bounds } from '../railMotion'
import {
  type Edge,
  type RingTarget,
  horizontalRail,
  railDock,
  railLayout,
  railOutline,
  railPlacement,
  railSize,
  railWidth,
} from '../railGeometry'
import { clock, currentMetrics, money, quotaPercent, tone } from '../metrics'
import { desktopReading, readingOptions } from '../desktopReading'

// 细环按透明轮廓单色着色，WorkBuddy 的彩色圆底会遮住内部图案。
const railMarks: Record<string, string> = { antigravity: antigravityMark, workbuddy: workbuddyMark }
const expanded = ref(false)
const pet = ref(false)
const hiddenByTray = ref(false)
const win = getCurrentWindow()
const liquid = ref<InstanceType<typeof Rings>[]>([])
let lastBallX: number | undefined
const ball = computed(() => prefs.value.floating === 'ball')
const rail = computed(() => prefs.value.floating === 'light_ring')
const items = computed(() => (rail.value ? railItems.value : [active.value]))
const width = computed(() => (rail.value ? prefs.value.ring_width || railWidth : prefs.value.size))
const reading = computed(() => status(active.value)?.data)
const preset = computed(() => prefs.value.ball_reading ?? 'primary')
const headline = computed(() => desktopReading(preset.value, active.value?.provider || '', reading.value, now.value))
const quota = computed(() => headline.value.windows[0])
const subscription = computed(() =>
  ['codex', 'claude', 'cursor', 'antigravity', ...creditProviders].includes(active.value?.provider || ''),
)
const primaryValue = computed(() => headline.value.value)
const resetClock = computed(() =>
  quota.value && (quota.value.minutes === 300 || quota.value.title === '5h') && quota.value.reset
    ? clock(quota.value.reset, 'clock', active.value?.provider === 'codex')
    : preset.value === 'primary' ? '' : t(readingOptions[preset.value]),
)
const peak = computed(() => active.value?.provider === 'deepseek' && notices.value.peak)
const edge = ref<Edge>('right')
const tasks = ref<InstanceType<typeof TaskTrigger>>()
const topRail = computed(() => tasksAvailable && rail.value && edge.value === 'top')
const surface = ref<HTMLElement>()
const changing = ref(false)
const scroll = ref<HTMLElement>()
const shape = ref<number[][]>([])
const railStyle = computed(() => {
  const { padding, cell, gap } = railLayout(width.value, edge.value)
  const outline = shape.value.map(([x, y]) => x * 100 + '% ' + y * 100 + '%').join(',')
  return {
    clipPath: 'polygon(' + outline + ')',
    '--ring-width': width.value + 'px',
    '--rail-padding': padding + 'px',
    '--rail-cell': cell + 'px',
    '--rail-gap': gap + 'px',
  }
})
// 细环和悬浮球的宽高差异很大，不能让切换样式覆盖另一种样式的停靠坐标。
const railKey = 'tokenmeter.window.rail'
const positionKey = computed(() => (rail.value ? railKey : 'tokenmeter.window.floating'))
let hideTimer: number
let settleTimer: number
let dock: PhysicalPosition | undefined
let origin: PointerEvent | undefined
let drag: { x: number; y: number; fromHorizontal: boolean } | undefined
let dragStart: Promise<PhysicalPosition> | undefined
let lastMove: Promise<void> | undefined
let restorePending = false
let applying = false
let pending = false
type Rail = ReturnType<typeof railDock>
let lastPosition: Rail | undefined
let requestedEdge: Edge | undefined
let stage: Bounds | undefined
let motion: Animation | undefined
let revealRuns: Animation[] = []
let railShown = false
let redirected: PhysicalPosition | undefined
const hidden = computed(
  () =>
    expanded.value ||
    hiddenByTray.value ||
    prefs.value.floating === 'hidden' ||
    (!items.value.length && !topRail.value) ||
    (pet.value && !prefs.value.pet_show_ball),
)

function setFloatingVisible(visible: boolean) {
  return invoke<void>('set_floating_visible', { visible })
}

function settle() {
  clearTimeout(settleTimer)
  settleTimer = window.setTimeout(() => void resize(), 32)
}

function saveRail({ x, y, edge }: Rail) {
  localStorage.setItem(railKey, JSON.stringify([x, y]))
  localStorage.setItem(railKey + '.edge', edge)
}

function finishMotion() {
  motion?.finish()
  for (const run of revealRuns) run.cancel()
  revealRuns = []
}

async function transition(from: Rail, to: Rail, scale: number, reveal: boolean) {
  const root = surface.value
  const list = scroll.value
  if (!root || !list) return
  const offset = horizontalRail(from.edge) ? list.scrollLeft : list.scrollTop
  const { frames, duration, bounds } = railMotion(from, to, scale, width.value, tasksAvailable, offset)
  const options: KeyframeAnimationOptions = {
    duration,
    easing: 'cubic-bezier(.37, 0, .26, 1)',
    fill: 'both',
  }
  const animations: Animation[] = []
  stage = bounds
  changing.value = true
  dismiss()
  tasks.value?.dismiss(true)
  // 顶部任务入口在转向期间也要参与排布，离开顶部时等动画结束再卸载。
  if (to.edge === 'top') edge.value = 'top'
  try {
    await nextTick()
    motion = root.animate(frames.map(({ clipPath }) => ({ clipPath })), {
      ...options,
      id: 'rail-dock',
    })
    animations.push(motion)
    const slots = root.querySelectorAll<HTMLElement>('.float-items > button')
    slots.forEach((el, i) => animations.push(el.animate(frames.map((f) => f.slot(i)), options)))
    const task = root.querySelector<HTMLElement>('.task-slot')
    if (task) animations.push(task.animate(frames.map((f) => f.slot(-1)), options))
    // 等原生窗口就位后再同步播放，避免一次慢 IPC 跳过起始帧。
    for (const animation of animations) animation.pause()
    await invoke('apply_surface', { glass: prefs.value.glass, bounds, outline: [] })
    if (reveal && !pending && !hidden.value) await setFloatingVisible(true)
    if (!pending && !hidden.value && !reducedMotion.value && motion.playState !== 'finished') {
      for (const animation of animations) animation.play()
      await motion.finished
    }
  } catch {
    // 动画或临时窗口不可用时仍按最终轮廓吸附。
  } finally {
    for (const animation of animations) animation.cancel()
    motion = undefined
    stage = undefined
    changing.value = false
    if (offset && horizontalRail(from.edge) === horizontalRail(to.edge)) {
      // display: contents 会移除滚动容器，恢复同方向长列表的阅读位置。
      void nextTick(() => {
        if (horizontalRail(to.edge)) list.scrollLeft = offset
        else list.scrollTop = offset
      })
    }
  }
}

async function resize() {
  pending = true
  if (applying) {
    finishMotion()
    return
  }
  applying = true
  try {
    // WebView 尺寸、平台列表与显隐事件可以交错到达，串行应用并在结束前再读最新状态。
    while (pending) {
      pending = false
      finishMotion()
      if (hidden.value) {
        // 主面板和桌宠切换必须立即让位。仅托盘主动收起常驻细环时播放退场。
        if (railShown && rail.value && hiddenByTray.value && !expanded.value && nativeMaterial.value !== 'basic' &&
            !reducedMotion.value && surface.value?.animate) {
          motion = edgeFade(surface.value, false)
          await motion.finished.catch(() => {})
        }
        if (hidden.value) await setFloatingVisible(false)
        motion?.cancel()
        motion = undefined
        railShown = false
        continue
      }
      // 切换样式可能发生在设置页打开时，等重新显示后再按新样式恢复位置。
      if (restorePending) {
        restorePending = false
        await restore()
      }
      if (rail.value && lastMove) continue
      if (rail.value && (await invoke<boolean>('window_dragging'))) {
        settle()
        continue
      }
      const screen = await currentMonitor()
      if (rail.value && screen) {
        const [pos, box] = await Promise.all([win.outerPosition(), win.outerSize()])
        const scale = screen.scaleFactor
        const requested = requestedEdge
        requestedEdge = undefined
        const moved = lastPosition && (pos.x !== lastPosition.x || pos.y !== lastPosition.y)
        // 系统移动窗口时不一定经过页面的指针事件，使用原窗口中心作为抓取点。
        const center = (r: Rail) => ({
          x: r.width / (2 * scale),
          y: r.height / (2 * scale),
          fromHorizontal: horizontalRail(r.edge),
        })
        const from = { x: pos.x, y: pos.y, width: box.width, height: box.height, edge: edge.value }
        const grip = drag ?? (moved ? center(from) : undefined)
        const place = (r: Rail, grip: typeof drag) =>
          railPlacement(
            screen.workArea,
            scale,
            grip ? { x: r.x, y: r.y } : lastPosition || pos,
            r.width,
            width.value,
            items.value.length,
            grip && { ...grip, height: r.height },
            tasksAvailable,
          )
        let target =
          requested === undefined
            ? place(from, grip)
            : railDock(
                screen.workArea,
                scale,
                width.value,
                items.value.length + Number(tasksAvailable && requested === 'top'),
                requested,
              )
        drag = undefined
        if (
          (grip || requested !== undefined) &&
          lastPosition &&
          !reducedMotion.value &&
          !pending &&
          (target.edge !== edge.value || target.x !== pos.x || target.y !== pos.y)
        ) {
          const reveal = requested !== undefined && !(await win.isVisible())
          if (reveal) {
            // 设置页收起后从新停靠点附近转入，避免隐藏的旧位置撑出跨屏透明窗口。
            const { position, size } = screen.workArea
            const x = target.x + (target.width - from.width) / 2
            const y = target.y + (target.height - from.height) / 2
            from.x = Math.round(Math.max(position.x, Math.min(x, position.x + size.width - from.width)))
            from.y = Math.round(Math.max(position.y, Math.min(y, position.y + size.height - from.height)))
          }
          await transition(from, target, scale, reveal)
          // 从设置页换边已有独立转向动画，不再重复播放展开。
          railShown = true
          if (redirected) {
            target = place({ ...target, x: redirected.x, y: redirected.y }, center(target))
            redirected = undefined
          }
        }
        edge.value = target.edge
        shape.value = railOutline(target.width / scale, target.height / scale, target.edge)
        lastPosition = target
        try {
          await applySurface(shape.value, [target.x, target.y, target.width, target.height])
        } catch {
          await win.setSize(new PhysicalSize(target.width, target.height))
          await win.setPosition(new PhysicalPosition(target.x, target.y))
          await applySurface(shape.value)
        }
        if (!restorePending && requestedEdge === undefined) saveRail(target)
      } else {
        const size = rail.value
          ? railSize(width.value, items.value.length + Number(topRail.value), edge.value)
          : { width: width.value, height: width.value }
        shape.value = rail.value ? railOutline(size.width, size.height, edge.value) : []
        await win.setSize(new LogicalSize(size.width, size.height))
        if (!hidden.value && !pending) await applySurface(shape.value)
      }
      if (hidden.value || pending) continue
      // 基础背景不依赖遮罩动画，先保证细环能显示并接收悬停。
      if (rail.value && !railShown && nativeMaterial.value !== 'basic' && !reducedMotion.value && surface.value?.animate) {
        await nextTick()
        if (surface.value && rail.value && !hidden.value && !pending && !reducedMotion.value)
          revealRuns = prepareRailReveal(surface.value, edge.value)
      }
      if (!pending && !hidden.value) await setFloatingVisible(true)
      if (!pending && !hidden.value) {
        railShown = rail.value
        if (revealRuns.length) {
          const runs = revealRuns
          for (const run of runs) run.play()
          // 新一轮显隐可能已开始，上一轮完成后只释放自己的动画引用。
          void Promise.allSettled(runs.map(run => run.finished)).then(() => {
            if (runs === revealRuns) revealRuns = []
          })
        }
      }
    }
  } finally {
    applying = false
  }
}
async function restore() {
  drag = undefined
  lastPosition = undefined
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
  const savedEdge = localStorage.getItem(railKey + '.edge')
  if (
    rail.value &&
    savedEdge !== null &&
    ['', 'top', 'bottom', 'left', 'right'].includes(savedEdge)
  ) {
    // 旧的 [x,y] 仍可恢复。额外记住边，避免长列表或缩放变化后把底边当成竖排。
    lastPosition = railDock(
      monitor.workArea,
      monitor.scaleFactor,
      width.value,
      items.value.length + Number(tasksAvailable && savedEdge === 'top'),
      savedEdge as Edge,
      target ? { x: saved[0], y: saved[1] } : undefined,
    )
    edge.value = lastPosition.edge
    await win.setPosition(new PhysicalPosition(lastPosition.x, lastPosition.y))
    return
  }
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
  const available = width.value - 8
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
      for (let font = 12; font >= 10; font--) {
        measure.font = '650 ' + font + 'px "Segoe UI"'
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
let retryTimer = 0
let preparing = false
let ready = false
let target: RingTarget | undefined
function dismiss(immediate = true) {
  clearTimeout(previewTimer)
  clearTimeout(retryTimer)
  target = undefined
  if (ready) void emitTo('ring-details', 'ring-target', immediate ? null : { id: '', top: 0 })
}
function deliverPreview() {
  if (!target || hidden.value) return
  void emitTo('ring-details', 'ring-target', target).catch(() => { ready = false })
}
async function preparePreview() {
  if (preparing || !target || hidden.value) return
  preparing = true
  try {
    await invoke('prepare_details')
  } catch {
    ready = false
  } finally {
    // 窗口创建完成不代表页面已挂载。就绪通知丢失时，下次仍应能重新唤醒。
    preparing = false
  }
}
function hover(event: PointerEvent, a?: Account) {
  // 窗口转向或刚显示时可能错过 pointerenter，下一次移动补上，同一账户不重复发请求。
  if (!rail.value || (event.type === 'pointermove' && target?.id === a?.id)) return
  if (changing.value || tasks.value?.locked) return
  tasks.value?.dismiss()
  if (!a || origin || event.buttons || hidden.value) return
  clearTimeout(previewTimer)
  clearTimeout(retryTimer)
  const rect = (event.currentTarget as HTMLElement).getBoundingClientRect()
  target = {
    id: a.id,
    // 竖排气泡以整行中点为锚，工作区限高时尖角仍指向原来的账户。
    top: rect.top + rect.height / 2,
    centerX: horizontalRail(edge.value) ? rect.left + rect.width / 2 : undefined,
  }
  previewTimer = window.setTimeout(() => {
    if (!target || hidden.value) return
    // 已显示或已离开就取消。冷启动慢、窗口被回收或消息丢失时只补发一次。
    retryTimer = window.setTimeout(preparePreview, 900)
    if (ready) deliverPreview()
    else void preparePreview()
  }, 0)
}
function contextMenu() {
  tasks.value?.dismiss(true)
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
    if (rail.value || hidden.value || !prefs.value.edge_hide || dragStart || dock) return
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
async function cancel(e: PointerEvent) {
  if (origin?.pointerId !== e.pointerId) return
  origin = undefined
  dragStart = undefined
  // 快速松手时读取窗口坐标的 IPC 可能尚未返回，提前吸附会把窗口拉回原位。
  const applied = lastMove
  if (!applied) return
  try {
    await applied
  } finally {
    if (lastMove === applied) {
      lastMove = undefined
      if (rail.value) settle()
    }
  }
}
function down(e: PointerEvent) {
  tasks.value?.dismiss(true)
  dismiss()
  // 窄细环上快速横拖时，第一帧就可能离开窗口。
  const target = e.currentTarget as HTMLElement
  target.setPointerCapture(e.pointerId)
  origin = e
}
function move(e: PointerEvent) {
  if (!origin || origin.pointerId !== e.pointerId || !(e.buttons & 1)) return
  const dx = e.screenX - origin.screenX
  const dy = e.screenY - origin.screenY
  if (!dragStart) {
    if (Math.hypot(dx, dy) < 4) return
    // 系统拖动从收到 IPC 时的鼠标位置起算，短拖可能已经松手。始终从按下位置计算位移。
    dragStart = win.outerPosition()
    if (rail.value) drag = { x: origin.clientX, y: origin.clientY, fromHorizontal: horizontalRail(edge.value) }
  }
  const scale = window.devicePixelRatio
  lastMove = dragStart.then(start =>
    win.setPosition(new PhysicalPosition(start.x + Math.round(dx * scale), start.y + Math.round(dy * scale))),
  )
  return lastMove
}
async function up(a?: Account) {
  if (!origin || dragStart) return
  origin = undefined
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
let wheelDelta = 0
function wheel(e: WheelEvent) {
  const sign = e.deltaY < 0 ? 1 : -1
  if (ball.value) save({ size: Math.min(124, Math.max(72, width.value + sign * 4)) })
  if (rail.value && horizontalRail(edge.value) && !e.ctrlKey && e.deltaY && scroll.value) {
    e.preventDefault()
    scroll.value.scrollLeft += e.deltaMode === 0 ? e.deltaY : e.deltaY * 16
  }
  if (rail.value && e.ctrlKey) {
    e.preventDefault()
    // WebView 的高精度滚轮一次刻度会分为多个事件，累计到完整刻度才改变宽度。
    wheelDelta -= e.deltaMode === 0 ? e.deltaY / 100 : e.deltaY / 3
    const steps = Math.trunc(wheelDelta)
    if (!steps) return
    wheelDelta -= steps
    save({ ring_width: Math.min(120, Math.max(40, width.value + steps * 2)) })
  }
}
watch(reducedMotion, finishMotion)
onMounted(async () => {
  if (await rendered('.float')) return
  await listen('ring-ready', () => {
    ready = true
    deliverPreview()
  })
  await listen<string>('ring-shown', ({ payload }) => {
    if (target?.id === payload) clearTimeout(retryTimer)
  })
  await listen('ring-closed', () => { ready = false })
  watch([hidden, rail, width, edge], () => dismiss())
  await listen<Edge>('rail-dock', async ({ payload }) => {
    // 设置面板打开时悬浮窗处于隐藏状态，先保存停靠点，收起后再应用。
    const screen = await currentMonitor()
    if (!screen) return
    saveRail(
      railDock(
        screen.workArea,
        screen.scaleFactor,
        prefs.value.ring_width || railWidth,
        tasksAvailable && payload === 'top' ? railItems.value.length + 1 : Math.max(1, railItems.value.length),
        payload,
      ),
    )
    if (rail.value) {
      if (lastPosition && !restorePending && items.value.length) requestedEdge = payload
      else {
        edge.value = payload
        restorePending = true
      }
      void resize()
    }
  })
  let visibilityReceived = false
  await listen<boolean>('panel-visibility', (e) => {
    visibilityReceived = true
    expanded.value = e.payload
    if (expanded.value) {
      hiddenByTray.value = false
      clearTimeout(hideTimer)
    }
  })
  // 首次查询尚未返回时，收起或展开事件可能已经携带更新的状态。
  const initialVisibility = await invoke<boolean>('panel_visible')
  if (!visibilityReceived) expanded.value = initialVisibility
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
      (!items.value.length && !topRail.value) ||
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
      if (stage) {
        if (p.x !== stage[0] || p.y !== stage[1]) {
          redirected = p
          finishMotion()
        }
        return
      }
      // 不为程序自己发出的定位消息再触发一次吸附。
      if (lastMove || (p.x === lastPosition?.x && p.y === lastPosition?.y)) return
      settle()
    } else localStorage.setItem(positionKey.value, JSON.stringify([p.x, p.y]))
  })
  await win.onScaleChanged(() => {
    dismiss()
    settle()
  })
  watch(rail, () => {
    requestedEdge = undefined
    if (rail.value && localStorage.getItem(railKey + '.edge') === 'top') edge.value = 'top'
    restorePending = true
  })
  watch(
    [
      width,
      () => items.value.length,
      hidden,
      () => prefs.value.floating,
      () => prefs.value.glass,
      () => prefs.value.transparent,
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
onUnmounted(() => {
  clearTimeout(settleTimer)
  clearTimeout(previewTimer)
  clearTimeout(retryTimer)
  finishMotion()
})
</script>
<template>
  <div
    ref="surface"
    class="float"
    :class="{ ball, rail, peak, changing, [edge]: rail }"
    :style="rail ? railStyle : undefined"
    @pointerdown.capture="finishMotion"
    @pointerdown.left.self="down($event)"
    @pointerup.left="cancel"
    @lostpointercapture="cancel"
    @wheel="wheel"
    @pointerenter="enter"
    @pointerleave="leave"
    @pointermove="move"
    @pointercancel="cancel"
    @contextmenu.prevent="contextMenu"
  >
    <svg v-if="rail" class="rail-rim" viewBox="0 0 1 1" preserveAspectRatio="none" aria-hidden="true">
      <!-- 贴屏一侧不画闭合线，悬浮时才描完整一圈。 -->
      <component
        :is="edge ? 'polyline' : 'polygon'"
        :points="shape.join(' ')"
        fill="none"
        stroke="var(--line)"
        stroke-linejoin="round"
        stroke-linecap="round"
        vector-effect="non-scaling-stroke"
      />
    </svg>
    <TaskTrigger
      v-if="tasksAvailable"
      ref="tasks"
      :visible="topRail && !hidden"
      @opening="dismiss()"
    />
    <div
      class="float-scroll"
      ref="scroll"
      @pointerdown.left.self="down($event)"
    >
      <div class="float-items" @pointerdown.left.self="down($event)">
        <button
          v-for="a in items"
          :key="a?.id || 'empty'"
          :title="rail ? undefined : hint(a)"
          :aria-label="hint(a)"
          @pointerenter="hover($event, a)"
          @pointermove="hover($event, a)"
          :class="rail && a ? ringState(a) : ''"
          @pointerdown.left="down"
          @pointerup.left="up(a)"
        >
          <template v-if="rail && a">
            <div class="emblem">
              <Rings
                kind="rail"
                :account-id="a.id"
                :provider="a.provider"
                :windows="status(a)?.data?.windows || []"
                :stale="!!status(a)?.error || !!status(a)?.data?.warning || !!status(a)?.loading"
                :api="a.provider === 'openai'"
              />
              <img
                class="logo"
                :class="a.provider"
                :src="railMarks[a.provider] || icon(a.provider)"
                alt=""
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
            :windows="headline.windows"
            :stale="!!status(a)?.error"
          >
            <text
              x="60"
              :y="resetClock ? 65 : 72"
              :font-size="primaryValue.length <= 3 ? 33 : primaryValue.length === 4 ? 29 : 22"
              >{{ primaryValue }}</text
            >
            <text v-if="resetClock" x="60" y="86" :font-size="resetClock.length > 10 ? 9 : 13">{{ resetClock }}</text>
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
                v-if="!hidden && !reducedMotion"
                attributeName="opacity"
                values=".45;1;.45"
                dur="4s"
                repeatCount="indefinite"
              />
            </ellipse>
            <text x="60" y="31" font-size="12">{{ headline.label }}</text>
            <text x="60" y="53" font-weight="bold" :font-size="primaryValue.length > 8 ? 16 : 21">
              {{ primaryValue }}
            </text>
            <path d="M30 64H90" stroke="var(--stroke)" />
            <text x="60" y="77" font-size="11">{{ t(preset === 'balance' ? '今日使用' : '余额') }}</text>
            <text x="60" y="95" fill="var(--link)" font-size="15" font-weight="bold">
              {{ preset === 'balance' ? money(currentMetrics(reading).today_cost, reading?.currency) : amount(reading).replace('—', '--') }}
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
  color: var(--text);
  background: var(--rail);
  padding: var(--rail-padding) 2px;
}
/* 和详情气泡一样，让主题底色与原生磨砂沿同一条曲线延伸到屏幕边缘。 */
:root[data-material='glass'] .rail {
  background: var(--window-glass);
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
  padding-inline: 4px;
}
.rail:is(.top, .bottom) {
  padding: 8px var(--rail-padding);
}
.rail.top {
  display: flex;
  gap: var(--rail-gap);
}
.rail .float-scroll {
  overflow: auto;
  scrollbar-width: none;
}
.rail .float-items {
  display: flex;
  flex-direction: column;
  gap: var(--rail-gap);
  height: max-content;
  align-items: center;
}
.rail:is(.top, .bottom) .float-items {
  flex-direction: row;
  width: max-content;
}
.rail:is(.top, .bottom) button {
  width: var(--rail-cell);
  height: 62px;
}
/* Token Monitor v0.111.0 edgeDock/dock.css，窄栏按可用宽度收小图标。 */
.rail button {
  height: var(--rail-cell);
  flex-shrink: 0;
  flex-direction: column;
  gap: 7px;
  border-radius: 12px;
}
.rail .emblem {
  width: min(42px, 100%);
  aspect-ratio: 1;
  position: relative;
  flex: none;
}
.rail .rings {
  display: block;
  width: 100%;
  height: 100%;
  overflow: visible;
}
.rail .logo {
  position: absolute;
  inset: 0;
  margin: auto;
  width: min(17px, 42%);
  height: min(17px, 42%);
  object-fit: contain;
  /* TRAE 常规彩色图标的衬底也会被滤镜染色，细环只保留图案。 */
  background: transparent;
  border-radius: 0;
  padding: 0;
  filter: brightness(0) invert(12%);
}
:root[data-theme='dark'] .rail .logo {
  filter: brightness(0) invert(92%);
}
.rail button:hover:not(:disabled) {
  background: transparent;
}
.rail:not(.changing) button:is(:hover, :focus-visible) :deep(.ring-progress),
.rail:not(.changing) button:is(:hover, :focus-visible) :deep(.rings > .track) {
  filter: drop-shadow(0 0 3px color-mix(in srgb, currentColor 55%, transparent));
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
  font: 650 12px/1 'Segoe UI', sans-serif;
  font-variant-numeric: tabular-nums;
  letter-spacing: -0.01em;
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
  line-height: 1;
}
/* 转向时底板按同一坐标系裁剪，去掉旧滚动容器的横向或纵向裁切。 */
/* 采用应用最终动效偏好，提前准备合成图层，避免第一次转向时才上传图标。 */
:root:not([data-reduced]) .rail { transform: translateZ(0); }
:root:not([data-reduced]) .rail .float-items > button { will-change: transform; }
.rail.changing {
  display: block;
  padding: 0;
}
.changing .float-scroll,
.changing .float-items {
  display: contents;
}
.changing .rail-rim {
  visibility: hidden;
}
.rail.changing .float-items > button,
.rail.changing :deep(.task-slot) {
  position: absolute;
  top: 0;
  left: 0;
  width: calc(var(--ring-width) - 4px);
  height: 62px;
}
.changing :deep(.task-slot) {
  pointer-events: none;
}
</style>
