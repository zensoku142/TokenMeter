<script setup lang="ts">
import { brandMark } from '../presentation/marks'
import { computed, defineAsyncComponent, nextTick, onBeforeUnmount, onBeforeUpdate, onUpdated, ref, watch } from 'vue'
import { now } from '../state'
import { displayNames as names } from './providerNames'
import { t } from '../i18n'
import { providerColors } from '../metrics'
import { quotaRows } from '../presentation/quotas'
import { createHomeLimitMotion } from '../presentation/meters'
import { homeLabel } from './labels'
import { management } from './management'
import { quotaPanel, type createWidgetBridge } from './bridge'
import type { Limit, Options } from './home'

const QuotaPanel = defineAsyncComponent(() => import('./QuotaPanel.vue'))
const props = defineProps<{
  options: Options
  limit: number
  rows: Limit[]
  api: ReturnType<typeof createWidgetBridge>
  reduced: boolean
  hidden: boolean
}>()
const selected = defineModel<string>('selected', { required: true })
const all = defineModel<boolean>('all', { required: true })
const list = ref<HTMLElement>()
const word = (key: Parameters<typeof homeLabel>[1]) => homeLabel(props.options.locale, key)
const modes = computed(() => props.options.homeLimitDisplayMode)
const classic = computed(() => modes.value === 'text' || modes.value === 'bars')
const used = computed(() => !!props.options.showLimitUsed)

function metrics(account: Limit) {
  const o = props.options
  const rows = quotaRows(account, o.locale, o.limitProviderHiddenItems, used.value, now.value)
  return (classic.value ? rows.slice(0, 2) : rows).map(item => {
    const warning = o.showHomeLimitBars && item.remaining != null && item.remaining < 20
    return { ...item, opacity: item.kind === 'session' || item.kind === 'daily' ? .95 : .68,
      warn: warning && item.remaining !== 0, empty: warning && item.remaining === 0 }
  })
}

const sorted = computed(() => {
  const o = props.options
  const order = String(o.homeLimitProviderOrder || o.limitProviderOrder || '').split(',')
  const enabled = new Set(o.limitProviders.split(','))
  const hidden = new Set((o.hiddenHomeLimitProviders || '').split(','))
  const visible = props.rows.filter(a => enabled.has(a.provider) && !hidden.has(a.provider))
  const rank = (id: string) => order.includes(id) ? order.indexOf(id) : order.length
  return visible.sort((a,b) => rank(a.provider) - rank(b.provider)).flatMap(a => {
    const id = a.provider
    const windows = metrics(a)
    if (!windows.length) return []
    const same = visible.filter(x => x.provider === id)
    const label = names[id] || id
    const alias = a.accountName || 'Account ' + (same.indexOf(a) + 1)
    const show = o.showHomeLimitProviderNames || !o.showToolIcons
    const name = same.length < 2 ? label : show ? label + ' · ' + alias : alias
    const color = o.vendorColors?.[id] || providerColors[id] || 'rgba(var(--overlay-rgb),.55)'
    return [{ id, key: id + ':' + a.accountKey, name, plan: a.planLabel, color, windows }]
  })
})
const displayed = computed(() => all.value ? sorted.value : sorted.value.slice(0, props.limit))
const caption = computed(() => !sorted.value.length ? word('none') : word(used.value ? 'used' : 'remaining'))
const canExpand = computed(() => sorted.value.length > props.limit)
function toggle(key: string) {
  selected.value = selected.value === key ? '' : key
}
function expandList() {
  all.value = !all.value
  if (!displayed.value.some(row => row.key === selected.value)) selected.value = ''
}

const motion = createHomeLimitMotion({
  formatPercent: value => Math.round(value) + '%',
  numberMode: () => props.options.tokenNumberAnimation,
  prefersReducedMotion: () => props.reduced || props.hidden,
})
let previous: ReturnType<typeof motion.capture> | undefined
onBeforeUpdate(() => { if (list.value && !props.reduced) previous = motion.capture(list.value) })
onUpdated(() => {
  if (list.value && previous) motion.animate(list.value, previous)
  previous = undefined
})

// 详情由同一份账户 ID 与原生匿名键绑定。切换时先换目标再挂载，不让上次的账单闪回。
watch([selected, () => props.hidden, () => props.options.limitProviderHiddenItems, displayed], async () => {
  const key = selected.value
  if (props.hidden || !displayed.value.some(row => row.key === key)) {
    props.api.setQuotaTarget(null)
    return
  }
  await nextTick()
  if (key !== selected.value || props.hidden) return
  const content = list.value?.querySelector<HTMLElement>('#quotaContent')
  props.api.setQuotaTarget(content ?? null, props.options.limitProviderHiddenItems)
}, { immediate: true, flush: 'post' })
onBeforeUnmount(() => {
  motion.settle()
  props.api.setQuotaTarget(null)
})
</script>

<template>
  <div id="homeLimits" ref="list">
    <div v-if="!options.limitsEnabled" class="home-empty">
      <div class="home-empty-title">{{ word('none') }}</div>
      <button class="home-empty-action" data-manage="connections" @click="api.openAccounts()">{{ t('额度账户') }}</button>
    </div>
    <section v-else class="home-module home-module-limits"
      :class="{ 'home-module-limits-classic': classic, 'vendor-colors': options.homeVendorColors }" :aria-label="word('limits') + ': ' + caption">
      <div class="home-module-head">
        <div class="home-module-title-wrap"><span class="home-module-label">{{ word('limits') }}</span></div>
        <div class="home-module-head-end">
          <span class="home-module-meta">{{ caption }}</span>
          <button v-if="canExpand" class="home-limit-more" :aria-expanded="all" @click="expandList">
            {{ all ? word('collapse') : word('show') + ' (' + sorted.length + ')' }}
          </button>
        </div>
      </div>
      <div class="home-module-body">
        <div v-if="!displayed.length" class="ghost-list home-ghost-list home-ghost-list--limits" aria-hidden="true">
          <div v-for="i in 2" :key="i" class="home-limit-account is-ghost">
            <div class="home-limit-account-head">
              <span class="home-list-mark"></span><span class="home-list-name"><i class="ghost-bar is-name"></i></span>
            </div>
            <div class="home-limit-window">
              <span class="home-limit-window-label"><i class="ghost-bar is-label"></i></span>
              <span class="home-limit-track"></span>
              <span class="home-list-value"><i class="ghost-bar is-num"></i></span>
            </div>
          </div>
        </div>
        <div v-for="row in displayed" :key="row.key" class="home-limit-account" :data-provider="row.id" :data-key="row.key"
          :style="{ '--provider': row.color }">
          <button class="home-limit-toggle" type="button" :aria-expanded="row.key === selected" @click="toggle(row.key)">
            <div class="home-limit-account-head">
              <span class="home-list-mark" v-bind="options.showToolIcons ? brandMark(row.id, 'limit') : undefined" :class="{'row-icon limit-icon':options.showToolIcons}"></span>
              <span class="home-list-name">{{ row.name }}</span>
              <span v-if="row.plan" class="home-limit-plan" :aria-label="row.plan">{{ row.plan }}</span>
            </div>
            <div v-if="row.key !== selected && classic" class="home-limit-windows" :class="{ 'home-limit-windows-bars': modes === 'bars' }">
              <div v-for="item in row.windows" :key="item.key" class="home-limit-window" :data-key="item.key">
                <div class="home-limit-window-line">
                  <span class="home-limit-window-label">{{ item.title }}</span>
                  <span class="home-list-value" :class="{ 'home-limit-value-low': item.warn, 'home-limit-value-critical': item.empty }">{{ item.value }}</span>
                </div>
                <div v-if="modes === 'bars' && item.percent != null" class="limit-meter">
                  <div class="limit-meter-fill" :style="{ transform: 'scaleX(' + item.percent / 100 + ')', opacity: item.opacity }"></div>
                </div>
                <span v-if="item.countdown" class="home-limit-reset">Reset {{ item.countdown }}</span>
              </div>
            </div>
            <div v-else-if="row.key !== selected" class="home-limit-windows">
              <div v-for="item in row.windows" :key="item.key" class="home-limit-window" :data-key="item.key"
                :class="{ 'is-low': item.warn, 'is-exhausted': item.empty, 'is-untouched': item.remaining === 100 }"
                :data-limit-motion-key="[row.key,row.name,item.title].join('\0')"
                :data-limit-reset-at="item.reset" :data-limit-remaining-percent="item.remaining">
                <span class="home-limit-window-label">{{ item.title }}</span>
                <span v-if="item.countdown" class="home-limit-reset" role="img" :aria-label="'Reset ' + item.countdown">{{ item.countdown }}</span>
                <div v-if="item.percent != null && modes !== 'text'" class="home-limit-track" :class="{ 'has-pace': item.pace != null }"
                  :data-limit-fill="item.percent" :aria-description="item.pace == null ? undefined : word(used ? 'paceUsed' : 'pace')"
                  :style="{ '--home-limit-fill': item.percent + '%', '--home-limit-pace': item.pace == null ? undefined : item.pace + '%' }">
                  <div class="home-limit-meter"><span class="home-limit-ghost"></span><span class="home-limit-fill"></span></div>
                  <span class="home-limit-tip" aria-hidden="true"></span>
                  <span v-if="item.pace != null" class="home-limit-pace"></span>
                </div>
                <span class="home-list-value" :data-limit-motion-value="item.percent"
                  :data-limit-motion-text="item.percent == null ? undefined : item.value"
                  :class="{ 'home-limit-reading-wide': item.percent == null, 'home-limit-value-low': item.warn, 'home-limit-value-critical': item.empty }">{{ item.value }}</span>
              </div>
            </div>
          </button>
          <div v-if="row.key === selected" id="quotaContent" :data-key="row.key">
            <QuotaPanel v-if="quotaPanel.visible && !management && !hidden && quotaPanel.target?.dataset.key === row.key" :key="row.key" />
          </div>
        </div>
      </div>
    </section>
  </div>
</template>
