<script setup lang="ts">
import { computed, nextTick, onMounted, ref, shallowRef, watch, watchEffect } from 'vue'
import { getCurrentWindow, currentMonitor, PhysicalSize, PhysicalPosition } from '@tauri-apps/api/window'
import codexMark from '../assets/providers/codex.svg'
import { invoke } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'
import {
  Check,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Ellipsis,
  LayoutGrid,
  ListChecks,
  Pin,
  Plus,
  RotateCw,
  Settings as Gear,
} from '@lucide/vue'
import { t } from './i18n'
import { startPanelDrag, startReorder } from './reorder'
import {
  accounts,
  active,
  applySurface,
  choose,
  current,
  error,
  icon,
  message,
  notify,
  now,
  reorderEntries,
  page,
  prefs,
  providers,
  refresh,
  rendered,
  save,
  shortcuts,
  shortName,
  tasksAvailable,
} from './state'
import type { Account, Task } from './types'
import { activeSessions, monitoredCount } from './taskDisplay'
import TaskSessions from './components/TaskSessions.vue'
import { checkUpdates, update as release } from './updates'
import Connections from './components/Connections.vue'
import Settings from './components/Settings.vue'
import RingOrder from './components/RingOrder.vue'
import TaskMonitor from './components/TaskMonitor.vue'
import UsageOverview from './components/UsageOverview.vue'
import Analytics from './components/Analytics.vue'
import Billing from './components/Billing.vue'

const win = getCurrentWindow()
const picker = ref<InstanceType<typeof Connections>>()
const orderingRings = ref<'rail' | 'settings'>()
const billing = ref<InstanceType<typeof Billing>>()
const taskMonitor = ref<InstanceType<typeof TaskMonitor>>()
const summary = ref<InstanceType<typeof UsageOverview>>()
const live = computed(() => page.value === 'sessions')
const watching = computed(() => tasksAvailable && monitoredCount(prefs.value.task_monitor) > 0)
const snapshot = shallowRef<Task[]>([])
const taskError = ref('')
const expanded = ref<string>()
const rows = computed(() => activeSessions(snapshot.value))
const pending = computed(() => rows.value.filter((row) => row.state === 'approval').length)
const sessionOrigin = ref('overview')
async function readSessions() {
  const before = snapshot.value
  try {
    const result = await invoke<Task[]>('task_snapshot')
    // 拉取时收到的新快照优先，关闭监控后也不能回填上次的列表。
    if (before === snapshot.value && watching.value) {
      snapshot.value = result
      taskError.value = ''
    }
  } catch (e) {
    if (before === snapshot.value) taskError.value = String(e)
  }
}
const pages: Record<string, string> = {
  settings: '设置',
  appearance: '外观',
  connections: '账户连接',
  multi: '多账户',
  desktop: '悬浮与桌宠',
  system: '系统与数据',
  collection: '采集与提醒',
  tasks: '任务监控',
}
const views: Record<string, string> = { overview: '平台详情', analytics: '本机统计' }
if (tasksAvailable) views.tasks = '任务监控'
const inSettings = computed(() => !!pages[page.value])
const analytics = computed(() => page.value === 'analytics')
const billingHeight = ref(612)
const board = ref<HTMLElement>()
const boardHeight = ref(577)
const panelHeight = computed(() => {
  if (page.value === 'summary' || live.value) return boardHeight.value
  return page.value === 'overview' && active.value && !disconnected.value ? billingHeight.value : 577
})
// 总览和任务随内容调整高度。单个平台仍使用原账单页自己的测量结果。
watch(
  board,
  (section, _, cleanup) => {
    if (!section) return
    const observer = new ResizeObserver(() => {
      const main = section.parentElement
      if (main && section === board.value)
        boardHeight.value = Math.max(252, section.offsetHeight + innerHeight - main.clientHeight)
    })
    observer.observe(section)
    cleanup(() => observer.disconnect())
  },
  { flush: 'post' },
)
function fitBilling(content: number) {
  const main = document.querySelector('main')
  // 标题、底栏与间距取实际占用高度，工作区不够时仍可滚动浏览。
  if (main && content > 0) billingHeight.value = content + innerHeight - main.clientHeight
}
let sizing = 0
async function fitPanel() {
  const run = ++sizing
  const monitor = await currentMonitor()
  if (!monitor || run !== sizing) return
  const [size, pos] = await Promise.all([win.outerSize(), win.outerPosition()])
  if (run !== sizing) return
  const { position: p, size: area } = monitor.workArea
  const height = Math.min(Math.round(panelHeight.value * monitor.scaleFactor), area.height)
  // 切换年度与分时只改变内容所需的高度，靠近任务栏时向上让位，尺寸变化后重建玻璃轮廓。
  if (height !== size.height) {
    await win.setSize(new PhysicalSize(size.width, height))
    const y = Math.max(p.y, Math.min(pos.y, p.y + area.height - height))
    if (y !== pos.y) await win.setPosition(new PhysicalPosition(pos.x, y))
    await applySurface()
  }
}
const data = computed(() => current.value?.data)
const selected = computed(() => active.value?.provider || 'deepseek')
const allHidden = computed(() => !active.value && accounts.value.length > 0)
const disconnected = computed(
  () =>
    !active.value ||
    (!data.value && ['NOT_CONFIGURED', 'AUTH_EXPIRED'].includes(current.value?.error || '')),
)
const collectionBusy = ref(false)
const menu = ref(false)
const strip = ref<HTMLElement>()
const left = ref(false),
  right = ref(false)
const overflow = ref(false)
const origin = ref('overview')
const settingsReturn = ref('settings')
const tasksReturn = ref('settings')
const saved = ref(false)
let saveTimer: number

function checkEdges() {
  const bar = strip.value
  if (!bar) return
  const width = bar.parentElement?.clientWidth || 0
  const total = Array.from(bar.children).reduce((sum, el) => sum + el.getBoundingClientRect().width, 0)
  const gaps = Math.max(0, bar.childElementCount - 1)
  const space = Math.floor((width - total) / Math.max(1, gaps))
  const gap = space >= 2 && space < 6 ? space : 6
  bar.style.gap = gap + 'px'
  overflow.value = total + gap * gaps > width + 1
  left.value = bar.scrollLeft > 1
  right.value = bar.scrollWidth - bar.clientWidth - bar.scrollLeft > 1
  bar.classList.toggle('fade-left', left.value)
  bar.classList.toggle('fade-right', right.value)
}
async function reveal(previous?: DOMRect) {
  await nextTick()
  checkEdges()
  await nextTick()
  const selected = strip.value?.querySelector<HTMLElement>('.selected')
  selected?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  checkEdges()
  if (previous && selected && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
    const rect = selected.getBoundingClientRect()
    if (rect.width)
      selected.animate(
        [
          {
            transform:
              'translateX(' + (previous.x - rect.x) + 'px) scaleX(' + previous.width / rect.width + ')',
          },
          { transform: 'none' },
        ],
        { pseudoElement: '::before', duration: 160, easing: 'ease-out' },
      )
  }
}
function activate(a: Account) {
  if (!a.revision) {
    edit(undefined, a.provider)
    return
  }
  if (a.id === active.value?.id) page.value = 'overview'
  else void choose(a)
}
function scrollChip(direction: number) {
  const bar = strip.value
  if (!bar || !direction) return
  const bounds = bar.getBoundingClientRect()
  const children = Array.from(bar.children) as HTMLElement[]
  const target = (direction > 0 ? children : children.reverse()).find((child) => {
    const r = child.getBoundingClientRect()
    return direction > 0 ? r.right > bounds.right + 1 : r.left < bounds.left - 1
  })
  target?.scrollIntoView({ block: 'nearest', inline: direction > 0 ? 'end' : 'start' })
  checkEdges()
}
function shift(a: Account, offset: number) {
  const target = shortcuts.value[shortcuts.value.indexOf(a) + offset]
  if (target) void reorderEntries(shortcuts.value, a, target)
}
function edit(a?: Account, provider = selected.value, add = false) {
  if (!inSettings.value) origin.value = page.value
  settingsReturn.value = page.value === 'multi' ? 'multi' : 'settings'
  picker.value?.edit(a, provider, add)
}
function settings() {
  if (!inSettings.value) origin.value = page.value
  menu.value = false
  page.value = 'settings'
}
function back() {
  if (picker.value?.visible) {
    picker.value.close()
    return
  }
  if (menu.value) {
    menu.value = false
    return
  }
  if (page.value === 'connections') {
    picker.value?.cancel()
    page.value = settingsReturn.value
    return
  }
  if (page.value === 'multi') {
    edit(active.value)
    settingsReturn.value = 'settings'
    return
  }
  if (page.value === 'tasks') page.value = tasksReturn.value
  else if (page.value === 'settings') page.value = origin.value
  else if (inSettings.value) page.value = 'settings'
  else if (live.value) page.value = sessionOrigin.value
  else if (analytics.value || page.value === 'summary') page.value = 'overview'
  else collapse()
}
function collapse() {
  menu.value = false
  picker.value?.close()
  void invoke('collapse_panel')
}
function closeRingOrder() {
  if (orderingRings.value === 'rail') collapse()
  orderingRings.value = undefined
}
function update() {
  if (live.value) void readSessions()
  else if (page.value === 'tasks') void taskMonitor.value?.reload()
  else if (page.value === 'summary') void summary.value?.reload()
  else if (analytics.value) window.dispatchEvent(new Event('scan'))
  else if (active.value) {
    void refresh()
    billing.value?.reload(true)
  }
}
function handleKey(e: KeyboardEvent) {
  if (orderingRings.value) return
  if (e.key === 'Escape') {
    if (!picker.value?.visible && !document.querySelector('dialog[open]')) back()
  } else if (e.key === 'F5') {
    e.preventDefault()
    update()
  } else if (e.ctrlKey && e.key.toLowerCase() === 'k' && !inSettings.value) {
    e.preventDefault()
    if (picker.value?.visible) picker.value.close()
    else picker.value?.open()
  } else if (e.ctrlKey && e.key === ',') {
    e.preventDefault()
    picker.value?.close()
    settings()
  }
}
const statusLine = computed(() => {
  if (allHidden.value) return t('已停止采集')
  if (!active.value || disconnected.value) return t('尚未配置凭据，请前往设置')
  if (current.value?.error) return (data.value ? t('离线缓存') + ' · ' : '') + error(current.value.error)
  if (data.value?.warning) return error(data.value.warning)
  if (!data.value) return t('正在同步')
  if (selected.value === 'antigravity' && data.value.quota_source?.startsWith('Antigravity '))
    return data.value.quota_source + ' · ' + t('连接正常')
  if (['codex', 'claude', 'cursor'].includes(selected.value)) return t('接口数据')
  return t('连接正常')
})
const stamp = computed(() => {
  if (!data.value?.at) return t('等待首次更新')
  const time = new Date(data.value.at * 1000)
  return (
    '· ' +
    t('更新于') +
    ' ' +
    time.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false })
  )
})
watch(page, (target, from) => {
  if (target === 'sessions') {
    if (from !== 'tasks') sessionOrigin.value = from === 'summary' ? 'summary' : 'overview'
    picker.value?.close()
    menu.value = false
    expanded.value = rows.value[0]?.id
    if (watching.value) void readSessions()
  }
  if (target === 'summary' || target === 'sessions' || from === 'summary' || from === 'sessions')
    document.querySelector('main')?.scrollTo(0, 0)
  // 任务监控既可以从设置进入，也可以从视图菜单直接打开。
  if (target === 'tasks') {
    // 系统通知也能直达此页，关闭可能仍在前台的选择弹窗。
    picker.value?.close()
    menu.value = false
    tasksReturn.value = from
    if (!pages[from]) origin.value = from
  }
})
watch([page, () => active.value?.id], () => {
  const old = strip.value?.querySelector<HTMLElement>('.selected')
  void reveal(old?.style.opacity === '1' ? old.getBoundingClientRect() : undefined)
})
// 只在切换平台时定位，刷新、排序与设置保存不能打断手动滚动。
watch(shortcuts, async () => {
  await nextTick()
  checkEdges()
  await nextTick()
  checkEdges()
})
watch(prefs, () => {
  if (!inSettings.value) return
  saved.value = true
  clearTimeout(saveTimer)
  saveTimer = window.setTimeout(() => {
    saved.value = false
  }, 1500)
})
onMounted(async () => {
  window.addEventListener('keydown', handleKey)
  window.addEventListener('resize', checkEdges)
  await reveal()
  if (tasksAvailable) {
    await listen<Task[]>('task_snapshot', ({ payload }) => {
      if (!watching.value) return
      snapshot.value = payload
      taskError.value = ''
    })
  }
  watch(
    watching,
    (on) => {
      snapshot.value = []
      taskError.value = ''
      if (on) void readSessions()
    },
    { immediate: true },
  )
  await listen<string>('navigate', (e) => {
    if (!tasksAvailable && (e.payload === 'tasks' || e.payload === 'sessions')) return
    if (e.payload === 'ring-order') {
      picker.value?.close()
      orderingRings.value = 'rail'
      return
    }
    orderingRings.value = undefined
    if (e.payload === 'settings') settings()
    else if (e.payload.startsWith('connect:')) edit(undefined, e.payload.slice(8))
    else if (e.payload.startsWith('profile:')) {
      const account = accounts.value.find((a) => a.profile && a.id === e.payload.slice(8))
      if (account) edit(account)
    } else page.value = e.payload
  })
  await listen<[string, string, boolean]>('notice-account', ({ payload: [id, revision, editing] }) => {
    const target = accounts.value.find((a) => a.pinned && a.id === id && a.revision === revision)
    if (!target) return
    picker.value?.close()
    if (editing) edit(target)
    else void choose(target)
  })
  await listen('refresh', update)
  await win.onFocusChanged(({ payload: focus }) => {
    if (
      !focus &&
      prefs.value.auto_collapse &&
      (page.value === 'overview' || page.value === 'summary' || live.value) &&
      !picker.value?.visible &&
      !document.querySelector('dialog[open]')
    )
      collapse()
  })
  if (await rendered('.frame .titlebar')) return
  watch(panelHeight, fitPanel, { immediate: true, flush: 'post' })
  // 系统会在重新显示窗口、切换缩放比例时重建合成表面。
  const refreshSurface = () => {
    void fitPanel()
    void applySurface()
  }
  await listen('panel-shown', refreshSurface)
  await win.onScaleChanged(refreshSurface)
  watch(() => prefs.value.glass, refreshSurface, { immediate: true })
  await listen<string>('pet_error', (e) => notify(e.payload))
  watchEffect(() => {
    const titles = ['打开 TokenMeter', '显示/隐藏', '刷新', '设置', '退出', '细环排序'].map(t)
    void invoke('localize_tray', { titles }).catch(notify)
  })
  if (prefs.value.updates) void checkUpdates(true)
  if (!accounts.value.length || prefs.value.floating === 'hidden') await invoke('show_panel')
})
</script>
<template>
  <div
    class="frame"
    @pointerdown="
      (event) => {
        menu = false
        startPanelDrag(event)
      }
    "
  >
    <header class="titlebar row">
      <template v-if="live">
        <button class="back dock-overview" @click="back">
          <ChevronLeft />{{ t(sessionOrigin === 'summary' ? '总览' : '返回') }}
        </button>
        <h1>{{ t('当前任务') }}</h1>
        <div class="space"></div>
        <small v-if="pending" class="notice">{{ pending }} {{ t('已请求审批') }}</small>
        <button v-if="watching && !taskError" class="link" @click="page = 'tasks'">
          {{ t('任务监控') }}
        </button>
      </template>
      <template v-else-if="page === 'overview' || page === 'summary'">
        <div class="platform-tabs row">
          <button
            class="chip summary-tab"
            :class="{ selected: page === 'summary' }"
            :aria-pressed="page === 'summary'"
            @click="page = 'summary'"
          >
            <LayoutGrid />{{ t('总览') }}
          </button>
          <div class="chip-row row">
            <button
              v-show="overflow"
              class="arrow"
              :disabled="!left"
              :title="t('向左滚动')"
              @click="scrollChip(-1)"
            >
              <ChevronLeft />
            </button>
            <div
              class="chip-scroll"
              ref="strip"
              @scroll="checkEdges"
              @wheel.prevent="scrollChip($event.deltaY || $event.deltaX)"
            >
              <button
                v-for="a in shortcuts"
                :key="a.id"
                class="chip"
                :class="{
                  selected:
                    page === 'overview' && (active?.id === a.id || (!active && a.provider === selected)),
                }"
                :title="a.name || providers[a.provider]"
                :data-entry="a.id"
                @pointerdown="startReorder($event, a, shortcuts, true)"
                @keydown.alt.left.prevent="shift(a, -1)"
                @keydown.alt.right.prevent="shift(a, 1)"
                @focus="checkEdges"
                @click="activate(a)"
              >
                <img
                  :src="a.provider === 'codex' ? codexMark : icon(a.provider)"
                  class="logo"
                  :class="a.provider"
                  alt=""
                />{{ a.profile ? shortName(a) : a.provider === 'mimo' ? 'MiMo' : providers[a.provider] }}
              </button>
            </div>
            <button
              v-show="overflow"
              class="arrow"
              :disabled="!right"
              :title="t('向右滚动')"
              @click="scrollChip(1)"
            >
              <ChevronRight />
            </button>
          </div>
          <button
            class="round plus"
            :title="t('管理平台') + '  Ctrl+K'"
            :aria-label="t('管理平台')"
            @click="picker?.open()"
          >
            <Plus />
          </button>
        </div>
      </template>
      <template v-else>
        <button class="back" @click="back">
          <ChevronLeft />{{ t(analytics ? '返回面板' : '返回') }}
        </button>
        <h1 v-if="inSettings">{{ t(pages[page]!) }}</h1>
        <div class="space" style="align-self: stretch"></div>
        <small v-if="inSettings" class="clip">{{ t(saved ? '已自动保存' : '自动保存') }}</small>
      </template>
      <button
        class="round"
        :class="{ checked: !prefs.auto_collapse }"
        :title="t(prefs.auto_collapse ? '固定面板' : '取消固定')"
        :aria-pressed="!prefs.auto_collapse"
        @click="save({ auto_collapse: !prefs.auto_collapse })"
      >
        <Pin :style="{ transform: prefs.auto_collapse ? 'rotate(45deg)' : 'none' }" />
      </button>
      <button class="round" :title="t('收起')" @click="collapse"><ChevronUp /></button>
    </header>
    <main>
      <template v-if="page === 'overview'">
        <section v-if="allHidden" class="card empty">
          <h1>{{ t('所有账户均已隐藏') }}</h1>
          <p>{{ t('仅自动采集已连接且开启“显示”的账户。') }}</p>
          <button class="primary" @click="picker?.open()">{{ t('管理平台') }}</button>
        </section>
        <section v-else-if="disconnected" class="card empty">
          <img :src="icon(selected)" :class="selected" alt="" class="logo" />
          <h1>{{ t('连接') }} {{ providers[selected] }}</h1>
          <p>{{ t('在账户连接中完成配置并测试连接，即可查看用量。') }}</p>
          <button class="primary" @click="edit(active)">{{ t('连接账户') }}</button>
          <button class="link" @click="picker?.open()">{{ t('切换 AI 平台') }}</button>
        </section>
        <Billing
          v-else-if="active"
          ref="billing"
          @height="fitBilling"
          :key="active.revision"
          @edit="edit(active)"
          @api="
            edit(
              accounts.find((a) => a.provider === 'openai' && !a.profile),
              'openai',
            )
          "
        />
      </template>
      <Analytics v-else-if="analytics" @busy="collectionBusy = $event" />
      <section v-else-if="live || page === 'summary'" ref="board" class="board-content">
        <UsageOverview v-if="page === 'summary'" ref="summary" @open="activate" />
        <div v-else-if="!watching || taskError || !rows.length" class="idle-tasks">
          <ListChecks />
          <span>{{ t(!watching ? '监控已关' : taskError || '暂无进行中的任务') }}</span>
          <button v-if="!watching || taskError" class="link" @click="page = 'tasks'">
            {{ t('任务监控') }}
          </button>
        </div>
        <TaskSessions
          v-else
          :rows="rows"
          :selected="expanded"
          :stamp="now"
          @toggle="expanded = expanded === $event.id ? undefined : $event.id"
        />
      </section>
      <TaskMonitor v-else-if="page === 'tasks'" ref="taskMonitor" />
      <Settings
        v-else-if="page !== 'connections'"
        :key="page"
        @edit="edit"
        @order-rings="orderingRings = 'settings'"
      />
      <Connections ref="picker" @edit="edit" />
      <RingOrder v-if="orderingRings" @close="closeRingOrder" />
    </main>
    <footer class="statusbar row" v-if="!inSettings">
      <div v-if="page === 'overview'" class="row" :title="statusLine + ' · ' + stamp">
        <i
          class="dot"
          :class="{
            warn: disconnected || current?.loading || data?.warning,
            failed: current?.error && !disconnected,
          }"
        ></i>
        <span class="clip">{{ statusLine }}</span
        ><span class="stamp">{{ stamp }}</span>
      </div>
      <small v-else-if="live && rows.length > pending" class="clip"
        >{{ rows.length - pending }} {{ t('运行中') }}</small
      >
      <div
        v-else-if="page === 'summary' && summary?.updated"
        class="row summary-status"
        :title="summary.note"
      >
        <i class="dot" :class="{ warn: summary.issues }"></i>
        <span class="clip">{{ t('更新于') }} {{ summary.updated }}</span>
        <span v-if="summary.issues" class="notice clip">{{ summary.issues }} {{ t('项读取异常') }}</span>
      </div>
      <div class="space"></div>
      <button
        v-if="tasksAvailable && (page === 'overview' || page === 'summary')"
        class="chip session-link"
        :class="{ attention: pending }"
        @click="page = 'sessions'"
      >
        <ListChecks />{{ t('任务') }}<b v-if="rows.length">{{ rows.length }}</b>
      </button>
      <button
        class="round"
        :title="t('切换视图')"
        :aria-expanded="menu"
        @pointerdown.stop
        @click="menu = !menu"
      >
        <Ellipsis />
      </button>
      <button
        class="round"
        :title="t('刷新')"
        :disabled="
          analytics
            ? collectionBusy
            : page === 'summary'
              ? summary?.loading
              : live
                ? !watching
                : !active || current?.loading
        "
        @click="update"
      >
        <RotateCw :class="{ spin: analytics ? collectionBusy : current?.loading }" />
      </button>
      <button class="round" :class="{ accent: release?.newer }" :title="t('设置')" @click="settings">
        <Gear />
      </button>
    </footer>
    <div class="menu" role="menu" v-if="menu" @pointerdown.stop>
      <button
        v-for="(label, k) in views"
        :key="k"
        role="menuitem"
        :class="{ active: page === k }"
        @click="
          () => {
            page = k
            menu = false
          }
        "
      >
        <Check v-if="page === k" /><i class="placeholder" v-else />{{ t(label) }}
      </button>
    </div>
    <div class="toast" v-if="message && !picker?.visible" role="status">{{ message }}</div>
  </div>
</template>
<style scoped>
.platform-tabs {
  flex: 1;
  gap: 6px;
}
.summary-tab {
  position: relative;
}
.summary-status {
  white-space: nowrap;
}
.idle-tasks {
  display: grid;
  gap: 8px;
  color: var(--muted);
  justify-items: center;
  align-content: center;
  min-height: 144px;
}
.idle-tasks svg {
  width: 24px;
  height: 24px;
}
.board-content {
  flex: none;
  display: grid;
  gap: 8px;
  grid-template-columns: minmax(0, 1fr);
  container-type: inline-size;
}
.session-link {
  height: 27px;
  gap: 4px;
  font-size: 12px;
}
.session-link b {
  color: var(--link);
}
.session-link.attention,
.session-link.attention b {
  color: var(--warn);
}
</style>
