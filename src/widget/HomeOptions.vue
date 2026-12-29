<script setup lang="ts">
import { computed, nextTick, ref } from 'vue'
import { t } from '../i18n'
import { CURRENCY_RATES } from '../presentation/amounts'
import { hiddenQuotaKeys, quotaItemKey } from './display'
import { monthModes, showDetailHint, tabNames } from './home'
import { homeLabel } from './labels'
import { useSettings } from './preferences'
import { displayNames } from './providerNames'

const { options, tabs, label, patch, input, limits, period, selectPeriod } = useSettings()
const word = (key: Parameters<typeof homeLabel>[1]) => homeLabel(options.value!.locale,key)
const periodLabel = (key:string) => key==='year' ? 'periodRange.year' : word(key as Parameters<typeof word>[0])
function hideHint(event: Event) {
  (event.currentTarget as HTMLElement).querySelector<HTMLElement>('.limit-detail-tooltip')?.hidePopover()
}
const ordering = ref(false)
const sequence = computed(() => Array.from(new Set([
  ...String(options.value!.homeLimitProviderOrder || '').split(','), ...options.value!.nativeLimitProviders,
])).filter(id => options.value!.nativeLimitProviders.includes(id)))
const hidden = computed(() => new Set((options.value?.hiddenHomeLimitProviders || '').split(',').filter(Boolean)))
const keys = ['today','yesterday','week','last7','month','last30','allTime','year']
const active = computed(() => tabs.value.map(item => item.key))
const inactive = computed(() => keys.filter(k => !active.value.includes(k)))
const currency = computed(() => options.value!.currency)
const manualRate = computed(() => (options.value?.currencyRates as Record<string,number>)?.[currency.value])
const manual = computed(() => Number(manualRate.value) > 0)
const displayedRate = computed(() => manual.value ? Number(manualRate.value!.toFixed(2)) : '')
const display = computed(() => options.value?.homeLimitDisplayMode || 'default')
const itemVisibility = computed(() => {
  const records = new Map<string,Map<string,{label:string;checked:boolean}>>()
  for (const a of limits.value) {
    const id = a.provider
    const excluded = hiddenQuotaKeys(options.value?.limitProviderHiddenItems,id)
    const rows = records.get(id) ?? new Map()
    for (const entry of a.windows) {
      if (!entry.kind || !entry.label) continue
      const kind = String(entry.kind)
      const name = String(entry.label)
      if (kind !== 'balance' && !['session','weekly','daily','billing'].includes(kind)) continue
      const key = quotaItemKey(id,{ kind,label:name,metric:entry.metric })
      const text = id === 'antigravity' ? name.replace(/ (Weekly|5-hour)$/,' · $1')
        : id === 'deepseek' && key === 'credits' ? 'Balance' : name
      rows.set(key,{ label:text, checked:!excluded.has(key) })
    }
    if (rows.size) records.set(id,rows)
  }
  return records
})

function changeItems(id: string, key?: string) {
  const next = { ...options.value?.limitProviderHiddenItems as Record<string, string[]> }
  const exclude = key ? hiddenQuotaKeys(next,id) : new Set<string>()
  if (key) {
    if (exclude.has(key)) exclude.delete(key)
    else exclude.add(key)
  }
  if (exclude.size) next[id] = [...exclude]
  else delete next[id]
  void patch({ limitProviderHiddenItems:next })
}
function visibility(id: string) {
  const next = new Set(hidden.value)
  if (next.has(id)) next.delete(id)
  else next.add(id)
  void patch({ hiddenHomeLimitProviders: [...next].join(',') })
}
function count(e: Event) {
  const field = e.target as HTMLInputElement
  const value = Math.min(12,Math.max(1,Math.round(field.valueAsNumber || 3)))
  field.value = String(value)
  void patch({ homeLimitAccountCount:value })
}
async function changeDefault(selected: string) {
  const follow = monthModes.some(key => key === period.value)
  if (await patch({ periodMonthMode: selected }) && follow) selectPeriod(selected)
}
async function saveRate(value: number, focus = false) {
  const rates = { ...options.value!.currencyRates as Record<string,number> }
  // 原配置用当前币种是否存在覆盖值区分自动和手动，显示精度不能截断保存值。
  if (Number.isFinite(value) && value > 0) rates[currency.value] = value
  else delete rates[currency.value]
  if (await patch({ currencyRates:rates }) && focus) {
    await nextTick()
    document.getElementById('currencyRateOverrideInput')?.focus({preventScroll:true})
  }
}
async function changeOrder(order: string[]) {
  if (order.length && (order.length < 3 || order.length > 6)) return
  if (await patch({periodTabOrder:order})) {
    await nextTick()
    if (!tabs.value.some(tab => tab.key === period.value)) selectPeriod(tabs.value[0].key)
    if (!order.length) document.querySelector<HTMLElement>('#shownPeriodTabs button')?.focus({preventScroll:true})
  }
}
function placePeriod(id: string, target?: string) {
  const next = active.value.filter(v => v !== id)
  if (target === id) return
  if (target || !active.value.includes(id)) {
    const pos = target ? active.value.indexOf(target) : -1
    next.splice(pos < 0 ? next.length : pos, 0, id)
  }
  void changeOrder(next)
}
function movePeriod(id: string, event: KeyboardEvent) {
  if (!event.altKey || !active.value.includes(id)) return
  const target = active.value[active.value.indexOf(id) + (event.key === 'ArrowLeft' ? -1 : 1)]
  if (target) { event.preventDefault(); placePeriod(id, target) }
}
async function move(id: string, target: string) {
  if (!target || target === id) return
  const next = sequence.value.filter(k => k !== id)
  next.splice(sequence.value.indexOf(target),0,id)
  await patch({homeLimitProviderOrder:next.join(',')})
}
let dragged = ''
function dropPeriod(to: string | undefined) {
  if (!dragged || !keys.includes(dragged)) return
  placePeriod(dragged, to)
  dragged = ''
}
async function inspect(value: boolean) {
  ordering.value = value
  await nextTick()
  document.querySelector<HTMLElement>(value ? '#mainViewInspector .main-view-back' : '.home-limit-providers-link')?.focus({preventScroll:true})
}
</script>

<template>
  <div id="mainViewInspector" class="settings-subgroup settings-main-screen-group">
    <div v-if="ordering" class="main-view-subpage" @keydown.esc.prevent="inspect(false)">
      <button class="main-view-back" @click="inspect(false)">{{ t('主页') }}</button>
      <div class="main-view-subpage-title">{{ label('home.limitProviders') }}</div>
      <div id="homeLimitProviderList">
        <div class="settings-note-row home-limit-provider-header">
          <span class="settings-note">{{ label('home.limitProvidersNote') }}</span>
          <button class="tool-header-action" :aria-label="t('恢复默认值')"
            @click="patch({homeLimitProviderOrder:'', hiddenHomeLimitProviders:''})">↺</button>
        </div>
        <div v-for="(id,i) in sequence" :key="id" class="home-limit-provider-row" :data-provider="id"
          @dragover.prevent @drop.prevent="move(dragged, id)">
          <span class="tool-preference-label"><span class="tool-preference-name">{{ displayNames[id] || id }}</span></span>
          <button class="tool-visibility-button" :aria-label="label(hidden.has(id) ? 'home.showProvider':'home.hideProvider',{name:displayNames[id]})"
            :aria-pressed="!hidden.has(id)" @click="visibility(id)" />
          <button class="preference-order-handle" draggable="true" :aria-label="label('home.reorderProvider',{ name:displayNames[id] })"
            @dragstart="dragged=id" @dragend="dragged=''" @keydown.up.prevent="move(id, sequence[i-1])"
            @keydown.down.prevent="move(id, sequence[i+1])"></button>
        </div>
      </div>
    </div>
    <div v-else id="homeSettingsList">
      <div class="settings-item home-limit-display-setting">
        <span class="settings-item-text">{{ label('home.limitDisplayMode') }}</span>
        <select :value="display" :aria-label="label('home.limitDisplayMode')"
          @change="patch({homeLimitDisplayMode:($event.target as HTMLSelectElement).value})">
          <option v-for="id in ['default','text','bars']" :key="id" :value="id">{{ label('home.limitDisplayMode.'+id) }}</option>
        </select>
      </div>
      <label class="checkbox-label home-limit-status-setting">
        <input id="homeLimitBarsInput" class="settings-switch" type="checkbox" :checked="options!.showHomeLimitBars"
          @change="input($event,'showHomeLimitBars')" />
        <span class="settings-item-text">{{ label('home.showLimitBars') }}</span>
      </label>
      <label class="checkbox-label home-limit-status-setting">
        <input id="homeLimitProviderNamesInput" class="settings-switch" type="checkbox"
          :checked="options!.showHomeLimitProviderNames || !options!.showToolIcons" :disabled="!options!.showToolIcons"
          @change="input($event,'showHomeLimitProviderNames')" />
        <span class="home-limit-provider-names-copy">{{ label('home.showLimitProviderNames') }}
          <small v-if="!options!.showToolIcons" class="settings-note">{{ label('home.providerNamesRequiredWithoutIcons') }}</small>
        </span>
      </label>
      <div class="settings-item home-limit-account-count-setting">
        <span class="settings-item-text">{{ label('home.limitAccountCount') }}</span>
        <input type="number" min="1" max="12" step="1" inputmode="numeric" :value="options!.homeLimitAccountCount"
          :aria-label="label('home.limitAccountCount')" @change="count">
      </div>
      <button class="main-view-link home-limit-providers-link" @click="inspect(true)">
        <span class="main-view-link-title">{{ label('home.limitProviders') }}</span>
        <span class="main-view-link-meta">{{ sequence.filter(id => !hidden.has(id)).length }}</span>
      </button>
      <div class="settings-item">
        <span id="showLimitUsedLabel" class="settings-item-text">{{ label('limits.barsShow') }}</span>
        <div role="radiogroup" class="inline-options" aria-labelledby="showLimitUsedLabel">
          <label v-for="used in [false,true]" :key="String(used)" class="inline-option" :class="{ selected: !!options!.showLimitUsed === used }">
            <input :id="used ? 'showLimitUsedUsed':'showLimitUsedRemaining'" type="radio" name="showLimitUsed" :value="used?'used':'remaining'"
              :checked="!!options!.showLimitUsed === used" @change="patch({showLimitUsed:used})">
            <span>{{ word(used?'used':'remaining') }}</span>
          </label>
        </div>
      </div>
      <details class="quota-items" v-if="itemVisibility.size">
        <summary class="main-view-link">{{ label('limits.usageItems') }}</summary>
        <div class="limit-provider-usage-items" v-for="[id,items] in itemVisibility" :key="id">
          <strong class="limit-provider-usage-items-title">{{ displayNames[id] || id }}</strong>
          <button v-if="[...items.values()].some(item => !item.checked)" class="settings-reset-button"
            :aria-label="label('limits.usageItemsRestore')" @click="changeItems(id)" />
          <div class="limit-provider-usage-items-list">
            <label class="client-checkbox" v-for="[key,item] in items" :key="key" :aria-label="item.label">
              <input type="checkbox" :data-item-id="key" :checked="item.checked" @change="changeItems(id,key)" />{{ item.label }}
            </label>
          </div>
        </div>
      </details>
      <label class="checkbox-label settings-item" id="homeSettingsFooter">
        <span class="settings-item-text">{{ label('home.vendorColors') }}</span>
        <input id="homeVendorColorsInput" type="checkbox" class="settings-switch" :checked="options!.homeVendorColors"
          @change="input($event,'homeVendorColors')" />
      </label>
    </div>
  </div>
  <div class="settings-subgroup main-numbers-group">
    <div class="main-numbers-title">{{ label('main.statsCurrency') }}</div>
    <div id="periodTabSettings">
      <div class="edge-dock-composer-heading"><span id="periodTabsLabel">{{ word('tabs') }}</span>
        <button id="resetPeriodTabs" v-if="options!.periodTabOrder.length" @click="changeOrder([])">{{ label('edgeDock.reset') }}</button>
      </div>
      <div v-for="(group,i) in [active, inactive]" :key="i" :id="i?'availablePeriodTabs':'shownPeriodTabs'" class="period-tab-list"
        @dragover.prevent @drop.prevent="dropPeriod(i ? undefined : group.at(-1))">
        <button v-for="key in group" :key="key" type="button" class="tab period-tab-chip" :data-period="key"
          :aria-label="periodLabel(key)" draggable="true"
          @pointerenter="showDetailHint" @pointerleave="hideHint" @focus="showDetailHint" @blur="hideHint"
          :aria-pressed="!i" :aria-disabled="i ? active.length===6 : active.length===3"
          @dragstart="dragged=key" @dragend="dragged=''" @drop.stop.prevent="dropPeriod(i ? undefined : key)"
          @keydown.left="movePeriod(key,$event)" @keydown.right="movePeriod(key,$event)" @click="placePeriod(key)">
          <span>{{ tabNames[key] }}</span>
          <span class="limit-detail-tooltip" role="tooltip" popover="manual"><span class="limit-detail-tooltip-full">{{ periodLabel(key) }}</span></span>
        </button>
      </div>
      <p id="periodTabsHint" class="settings-note">{{ label('periodRange.tabsHint') }}</p>
    </div>
    <div v-if="!options!.periodTabOrder.length" class="settings-item period-default-setting" data-reset-setting="periodMonthMode">
      <span class="settings-item-text">
        <label for="periodMonthModeInput">{{ label('periodRange.settingsTitle') }}</label>
        <button v-if="options!.periodMonthMode!=='month'" class="settings-reset-button" :aria-label="t('恢复默认值')" @click="changeDefault('month')" />
      </span>
      <select id="periodMonthModeInput" :value="options!.periodMonthMode" @change="changeDefault(($event.target as HTMLSelectElement).value)">
        <option v-for="key in monthModes" :key="key" :value="key">{{ word(key) }}</option>
      </select>
      <span id="periodMonthModeNote" class="settings-note settings-item-desc">{{ label('periodRange.settingsNote') }}</span>
    </div>
    <div class="settings-item" data-reset-setting="currency">
      <span class="settings-item-text">
        <label for="currencyInput">{{ label('currency.label') }}</label>
        <button v-if="currency!=='USD'" class="settings-reset-button" :aria-label="t('恢复默认值')" @click="patch({currency:'USD'})" />
      </span>
      <select id="currencyInput" :value="currency" @change="input($event,'currency')">
        <option v-for="code in Object.keys(CURRENCY_RATES)" :key="code" :value="code">{{ label('currency.'+code.toLowerCase()) }}</option>
      </select>
    </div>
    <div v-if="currency !== 'USD'" id="currencyRateRow">
      <div class="settings-item">
        <span id="currencyRateLabel" class="settings-item-text">{{ label('currency.rateMode') }}</span>
        <div class="inline-options" role="radiogroup" aria-labelledby="currencyRateLabel">
          <label v-for="kind in ['Auto','Manual']" :key="kind" class="inline-option" :class="{selected:manual===(kind==='Manual')}">
            <input type="radio" name="currencyRateMode" :id="'currencyRateMode'+kind" :value="kind.toLowerCase()"
              :checked="manual===(kind==='Manual')" @change="saveRate(kind==='Manual'?1:0,kind==='Manual')"/>
            <span>{{ label('currency.mode'+kind) }}</span>
          </label>
        </div>
      </div>
      <label v-show="manual" id="currencyRateManualField">
        <span>1 USD =</span>
        <input id="currencyRateOverrideInput" type="number" min="0" step="0.0001" :value="displayedRate"
          :aria-label="label('currency.rateMode')" @change="saveRate(($event.target as HTMLInputElement).valueAsNumber)" />
      </label>
    </div>
  </div>
</template>
