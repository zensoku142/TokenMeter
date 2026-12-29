<script setup lang="ts">
import { computed, defineAsyncComponent, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { ListChecks, Pin } from '@lucide/vue'
import { mount as mountSelects } from '../presentation/selects'
import { t } from '../i18n'
import { prefs, save, tasksAvailable } from '../state'
import { wallpaper } from '../background'
import { update } from '../updates'
import { manage, management } from './management'
import { quotaPanel, sessions } from './bridge'
import { homeLabel } from './labels'
import { monthModes as modes, showDetailHint, useHome } from './home'
import { compactTokenUnitThreshold, formatCompactTokens, formatCurrencyFromUsd } from '../presentation/amounts'
import { beginCount, beginRoll, capture, currentCountValue, duration } from '../presentation/numbers'
import HomeLimits from './HomeLimits.vue'
import RateButton from './RateButton.vue'
import { provideSettings } from './preferences'
import ColorPicker from './ColorPicker.vue'
import SettingsPanel from './SettingsPanel.vue'
import UpdateNotice from './UpdateNotice.vue'

const Management = defineAsyncComponent(() => import('./Management.vue'))
const Checkins = defineAsyncComponent(() => import('../components/Checkins.vue'))
const home = useHome()
const { api, options, current, limits, tabs, period, selected, all, settings, noMotion, rate, section } = home
const { label } = provideSettings(home)
const picker = ref<InstanceType<typeof ColorPicker>>()
const release = computed(() => update.value?.newer && update.value.hash !== prefs.value.skipped ? update.value.version : '')
const checkins = ref<InstanceType<typeof Checkins>>()
let menus: ReturnType<typeof mountSelects> | undefined
const number = ref<HTMLElement>()
const menu = ref<HTMLElement>()
const language = computed(() => options.value?.locale || 'zh-CN')
const word = (key: Parameters<typeof homeLabel>[1]) => homeLabel(language.value, key)
const pinned = computed(() => prefs.value.widget_window === 'floating')
const keep = computed(() => pinned.value || !prefs.value.auto_collapse)
const pinTitle = computed(() => pinned.value ? t('取消置顶后可调整') : keep.value ? t('恢复自动收起') : t('保持打开'))
const format = (n: number) => Math.round(n).toLocaleString('en-US')
const hint = computed(() => word('unpriced').replace('{tokens}', format(current.value?.unpricedTokens || 0)))
const costInfo = ref<HTMLElement>()
const money = computed(() => {
  const row = current.value
  if (!row) return ''
  return row.unpricedTokens && !row.costUsd ? '—' : formatCurrencyFromUsd(row.costUsd, options.value?.currency)
})
const compact = computed(() => {
  const units = options.value?.compactTokenUnits || 'localized'
  const n = current.value?.totalTokens ?? 0
  if (!options.value?.showCompactTotalTokens || n < compactTokenUnitThreshold(units, language.value)) return ''
  return '≈ ' + formatCompactTokens(n, units, language.value)
})
const limit = computed(() => Number(options.value?.homeLimitAccountCount || 3))
const refreshState = ref<'refresh' | 'refreshing' | 'refreshed' | 'failed'>('refresh')
let feedback: number | undefined
const menuOpen = ref(false)
const cursor = ref(0)
function focusMode(index: number) {
  cursor.value = (index + modes.length) % modes.length
  menu.value?.querySelectorAll('button')[cursor.value]?.focus({ preventScroll: true })
}
function showModes(index: number) {
  const trigger = document.getElementById('monthPeriodTab')
  if (!trigger || !menu.value) return
  const bounds = trigger.getBoundingClientRect()
  menu.value.style.top = bounds.bottom + 6 + 'px'
  menu.value.style.right = innerWidth - bounds.right + 'px'
  menu.value.showPopover()
  menuOpen.value = true
  focusMode(index)
}
function hideModes(restore = false) {
  if (!menuOpen.value) return
  menu.value?.hidePopover()
  menuOpen.value = false
  if (restore) document.getElementById('monthPeriodTab')?.focus()
}
function outside(event: MouseEvent) {
  if (!(event.target as Element).closest('#monthPeriodTab, #monthPeriodMenu')) hideModes()
}
function selectTab(key: string, middle: boolean) {
  if (middle && period.value === key) {
    if (menuOpen.value) hideModes()
    else showModes(modes.findIndex(k => k === key))
  } else {
    hideModes()
    home.selectPeriod(key)
    // 减少动态效果时，同一次点击内就要读到目标值，避免辅助工具读到上一时段。
    if (noMotion.value && number.value && current.value) number.value.textContent = format(current.value.totalTokens)
  }
}
function tabKey(event: KeyboardEvent, middle: boolean) {
  if (!middle || !['ArrowDown','ArrowUp'].includes(event.key)) return
  event.preventDefault()
  showModes(event.key === 'ArrowDown' ? 0 : -1)
}
function menuKey(event: KeyboardEvent) {
  if (event.key === 'Tab') return hideModes()
  const next: Record<string, number> = { ArrowDown: cursor.value + 1, ArrowUp: cursor.value - 1, Home: 0, End: -1 }
  if (!Object.hasOwn(next, event.key)) return
  event.preventDefault()
  focusMode(next[event.key])
}
async function changeMonth(key: string) {
  hideModes(true)
  home.selectPeriod(key)
  const updated = await api.value?.updateSettings({ periodMonthMode: key })
  if (updated) options.value = updated
}
function sizeNumber() {
  const el = number.value
  if (!el?.isConnected || !el.clientWidth) return
  el.style.removeProperty('font-size')
  const available = el.clientWidth
  if (el.scrollWidth > available) {
    const max = parseFloat(getComputedStyle(el).fontSize)
    el.style.fontSize = Math.floor(max * Math.max(.5, available / el.scrollWidth)) + 'px'
  }
}
let finish: (() => void) | undefined
let timeout: number | undefined
function stop() {
  clearTimeout(timeout)
  finish?.()
  finish = undefined
}
watch([() => current.value?.totalTokens, period, noMotion, settings], ([n, key, skip, editing], [prior, before]) => {
  const el = number.value
  if (!el || n == null) return
  const start = currentCountValue(el) ?? prior
  const snapshot = capture(el)
  stop()
  el.textContent = format(n)
  sizeNumber()
  if (skip || editing || start == null || start === n) return
  finish = options.value?.tokenNumberAnimation === 'count' ? beginCount(el, start, n, format, { milliseconds: 1000 })
    : beginRoll(el, format(start), format(n), n > start, sizeNumber, snapshot, {period: key !== before})
  timeout = window.setTimeout(stop, options.value?.tokenNumberAnimation === 'count' ? 1000 : duration)
}, { flush: 'post' })
watch(compact, () => nextTick(sizeNumber))
watch(() => quotaPanel.refresh, () => void checkins.value?.sync())
const rateMode = computed(() => options.value?.tokenRateMode === 'speed' ? 'speed' : 'burn')
async function toggleRate() {
  const next = await api.value?.updateSettings({ tokenRateMode: rateMode.value === 'speed' ? 'burn' : 'speed' })
  if (next) options.value = next
}
async function refresh() {
  if (!api.value || refreshState.value === 'refreshing') return
  clearTimeout(feedback)
  refreshState.value = 'refreshing'
  refreshState.value = await home.read(true) ? 'refreshed' : 'failed'
  feedback = window.setTimeout(() => { refreshState.value = 'refresh' }, 700)
}
function keyboard(event: KeyboardEvent) {
  if (event.key !== 'Escape' || event.defaultPrevented || management.value) return
  if (menuOpen.value) { event.preventDefault(); return hideModes(true) }
  if (costInfo.value?.matches(':popover-open')) return costInfo.value.hidePopover()
  if (section.value) section.value = undefined
  else if (settings.value) settings.value = false
}
onMounted(() => {
  api.value!.setColorPicker(picker.value!)
  menus = mountSelects({ t: key => word(key === 'trayComposer.search' ? 'search' : 'noMatches') })
  window.addEventListener('keydown', keyboard)
  document.addEventListener('click', outside)
  window.addEventListener('resize', sizeNumber)
})
onBeforeUnmount(() => {
  menus?.destroy()
  clearTimeout(feedback)
  stop()
  window.removeEventListener('keydown', keyboard)
  document.removeEventListener('click', outside)
  window.removeEventListener('resize', sizeNumber)
})
</script>

<template>
  <main class="shell title-icon-only home-mode" tabindex="-1"
    :class="{ 'settings-open':settings, 'settings-subpage':!!section, 'has-custom-background':!!wallpaper }"
    :style="{ '--custom-background-image':wallpaper ? 'url(&quot;'+wallpaper+'&quot;)' : undefined }">
    <header class="titlebar">
      <div class="app-title"><span v-if="settings" class="meter-settings-title">{{ t('设置') }}</span></div>
      <button v-if="tasksAvailable && !management" type="button" class="meter-tasks"
        :class="{ attention:sessions.rows.some(row => row.state === 'approval') }"
        :title="t('当前任务')" :aria-label="t('任务')" @click="manage('sessions')">
        <ListChecks />{{ t('任务') }}<b v-if="sessions.rows.length">{{ sessions.rows.length }}</b>
      </button>
      <div class="title-controls" :style="{ '--tabs': tabs.length }">
        <nav id="periodTabs" class="tabs" :class="{ 'custom-period-tabs': tabs[0]?.custom }" :aria-label="word('tabs')">
          <span class="tab-indicator" aria-hidden="true" :style="{ '--current': Math.max(0, tabs.findIndex(a => a.key === period)) }"></span>
          <button v-for="tab in tabs" :key="tab.slot" :id="tab.middle ? 'monthPeriodTab' : undefined"
            class="tab" :class="{ active: period === tab.key }" :data-period="tab.key" :data-period-slot="tab.custom ? undefined : tab.slot"
            :aria-pressed="period === tab.key" :aria-label="tab.key === 'year' ? 'periodRange.year' : word(tab.key as Parameters<typeof word>[0])"
            :aria-haspopup="tab.middle ? 'menu' : undefined" :aria-expanded="tab.middle ? menuOpen : undefined"
            @keydown="tabKey($event, tab.middle)" @click="selectTab(tab.key, tab.middle)">{{ tab.title }}</button>
        </nav>
        <div ref="menu" id="monthPeriodMenu" class="view-switcher-menu period-menu" role="menu" popover="manual"
          aria-labelledby="monthPeriodTab" @keydown="menuKey">
          <button v-for="(item, i) in modes" :key="item" class="view-switcher-menu-item" role="menuitemradio"
            :aria-checked="tabs[1]?.key === item" :class="{ 'is-current': tabs[1]?.key === item }"
            :data-fixed-period="item" :tabindex="menuOpen && i === cursor ? 0 : -1" @click="changeMonth(item)">
            <span class="view-switcher-menu-label">{{ word(item) }}</span>
          </button>
        </div>
      </div>
      <div class="window-actions">
        <button id="pinButton" type="button" class="icon-button" :title="pinTitle" :aria-label="pinTitle"
          :disabled="pinned" :class="{ active: keep }" :aria-pressed="keep" @click="save({ auto_collapse: !prefs.auto_collapse })">
          <Pin :size="15" :fill="keep ? 'currentColor' : 'none'" aria-hidden="true" />
        </button>
        <button id="minButton" class="icon-button" aria-label="Minimize" @click="api?.minimize()">−</button>
        <button id="closeButton" class="icon-button" aria-label="Close" @click="api?.close()">×</button>
      </div>
    </header>
    <SettingsPanel v-if="options && api" v-model="section" />
    <section id="totalPanel" class="total-panel">
      <div class="label-row"><span>TOTAL TOKENS</span>
        <span v-if="quotaPanel.usageStatus" id="meterUsageStatus" role="status">{{ t(quotaPanel.usageStatus) }}</span>
      </div>
      <div class="total-number-row">
        <div id="totalTokens" ref="number" class="total-number">—</div>
        <span id="totalTokensCompact" v-show="compact" class="total-compact">{{ compact }}</span>
      </div>
      <div class="total-cost-row">
        <div id="cost" class="cost" :class="{ 'has-unpriced': current?.unpricedTokens }">
          <span class="usage-cost-value">{{ money }}</span>
          <span v-if="current?.unpricedTokens" class="usage-cost-info limit-detail-tooltip-wrap" tabindex="0" :aria-label="hint"
            @pointerenter="showDetailHint" @focus="showDetailHint" @pointerleave="costInfo?.hidePopover()" @blur="costInfo?.hidePopover()">
            <span ref="costInfo" class="limit-detail-tooltip is-centered" popover="manual" role="tooltip">
              <span class="limit-detail-tooltip-full">{{ hint }}</span>
            </span>
          </span>
        </div>
      </div>
    </section>
    <section id="homePanel" class="home-panel">
      <HomeLimits v-if="options && api" v-model:selected="selected" v-model:all="all" :options="options"
        :limit="limit" :rows="limits" :api="api" :reduced="noMotion || settings" :hidden="!!management"/>
      <Checkins v-if="options && quotaPanel.visible && !management" ref="checkins" />
    </section>
    <footer class="footer">
      <div id="viewSwitcher" class="view-switcher">
        <button id="dashboardButton" type="button" class="tm-ui-button" data-action="open-dashboard" @click="api?.openDashboard()">
          <span class="view-switcher-icon view-switcher-menu-ext"></span><span class="view-switcher-label">{{ t('仪表盘') }}</span>
        </button>
      </div>
      <RateButton :reading="rate" :locale="language" :units="options?.compactTokenUnits || 'localized'"
        :mode="rateMode" :reduced="noMotion" :visible="!!options?.showLiveTokenRate && !settings && !release" @toggle="toggleRate" />
      <div class="footer-update-actions">
        <UpdateNotice v-if="release && options && !section && !management" :version="release" />
        <div id="utilityActions" class="utility-actions" :class="{ 'is-swapped': options?.settingsInTitlebar }">
          <button id="refreshButton" class="refresh-button" :aria-label="word(refreshState)"
            :aria-busy="refreshState === 'refresh' ? undefined : refreshState === 'refreshing'"
            :class="{ 'is-refreshing': refreshState === 'refreshing', 'is-refreshed': refreshState === 'refreshed', 'is-refresh-error': refreshState === 'failed' }"
            :disabled="refreshState === 'refreshing'" @click="refresh">
            <span :class="refreshState === 'refreshing' ? 'refresh-button-spinner' : 'refresh-button-icon'"></span>
          </button>
          <button id="settingsButton" class="icon-button settings-icon-button" aria-label="Settings" @click="home.toggleSettings"></button>
        </div>
      </div>
    </footer>
    <Management v-if="management" :target="management" />
  </main>
  <ColorPicker ref="picker" :translate="key=>label(key.replace(/^settings\./,''))" />
  <div id="widgetNotice" role="status" hidden></div>
</template>
