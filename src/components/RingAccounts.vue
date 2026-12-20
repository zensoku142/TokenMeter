<script setup lang="ts">
import { computed } from 'vue'
import { ListOrdered, RefreshCw } from '@lucide/vue'
import { t } from '../i18n'
import { accounts, amount, icon, name, option, prefs, providers, refresh, save, status } from '../state'
import { clock, quotaPercent, tone } from '../metrics'
import type { Account } from '../types'
import Rings from './Rings.vue'

const emit = defineEmits<{ orderRings: [] }>()
const palette = ['#4095FF', '#AE80FF', '#FC72AE', '#FF9135', '#22C6C9']
const visible = computed(() => accounts.value.filter((a) => a.pinned))
const refreshing = computed(() => visible.value.some((a) => status(a)?.loading))
const rows = computed(() =>
  accounts.value.map((account) => {
    const reading = status(account)
    const data = reading?.data
    const quota = data?.windows[0]
    let state = '已连接'
    if (!account.pinned) state = '已隐藏'
    else if (reading?.loading) state = '刷新中'
    else if (reading?.error || data?.warning) state = data?.at ? '缓存数据' : '未更新'
    else if (!data?.at) state = '等待首次更新'
    else if (quota && tone(quota) === 'stale') state = '未更新'
    return {
      account,
      data,
      quota,
      state,
      stale: state !== '已连接',
      value: quota ? quotaPercent(quota.remaining) : amount(data, false, account.provider),
      color: prefs.value.ring_colors?.[account.id],
    }
  }),
)
function setColor(id: string, value?: string) {
  const ring_colors = { ...prefs.value.ring_colors }
  if (value) ring_colors[id] = value
  else delete ring_colors[id]
  void save({ ring_colors })
}
async function toggle(account: Account, event: Event) {
  const input = event.target as HTMLInputElement
  if (!(await option(account, { pinned: input.checked }))) input.checked = account.pinned
}
</script>

<template>
  <div class="between summary">
    <div>
      <h2>{{ t('共 {count} 个账户').replace('{count}', String(accounts.length)) }}</h2>
      <small>{{ t('已显示 {count} 个').replace('{count}', String(visible.length)) }}</small>
    </div>
    <button class="outline push" @click="emit('orderRings')">
      <ListOrdered />{{ t('细环排序') }}
    </button>
    <button
      class="outline"
      :disabled="!visible.length || refreshing"
      @click="visible.forEach((a) => refresh(a.id))"
    >
      <RefreshCw :class="{ spin: refreshing }" />{{ t('刷新') }}
    </button>
  </div>
  <p class="hint">{{ t('仅自动采集已连接且开启“显示”的账户。') }}</p>
  <section v-for="{ account: a, data, quota, value, state, stale, color } in rows" :key="a.id" class="card">
    <div class="row header">
      <div class="emblem">
        <Rings kind="rail" :windows="data?.windows || []" :account-id="a.id" :stale="stale" />
        <img class="logo" :class="a.provider" :src="icon(a.provider)" alt="" />
      </div>
      <div class="space clip">
        <div class="row">
          <h2 class="clip" :title="name(a)">{{ t(providers[a.provider]) }}</h2>
          <span v-if="data?.plan" class="plan clip" :title="data.plan">{{ data.plan }}</span>
        </div>
        <div class="row meta">
          <span :class="{ online: state === '已连接' }">{{ t(state) }}</span>
          <span class="clip" :title="a.name">{{ a.name || (data?.at ? clock(data.at) : '') }}</span>
        </div>
      </div>
      <div class="reading" :class="quota && tone(quota, stale)">
        <b class="clip" :title="value">{{ value }}</b>
        <small v-if="data?.at">{{ t(quota ? '剩余额度' : data.currency === 'credits' ? '剩余积分' : '余额') }}</small>
      </div>
    </div>
    <div class="between controls">
      <div class="row colors" role="group" :aria-label="name(a) + ' ' + t('圆环颜色')">
        <button :aria-pressed="!color" @click="setColor(a.id)">{{ t('默认') }}</button>
        <button
          v-if="quota || color === 'auto'"
          :aria-pressed="color === 'auto'"
          @click="setColor(a.id, 'auto')"
        >
          {{ t('按额度') }}
        </button>
        <button
          v-for="hex in palette"
          :key="hex"
          class="swatch"
          :style="{ '--swatch': hex }"
          :aria-pressed="color === hex"
          :aria-label="hex"
          @click="setColor(a.id, hex)"
        ></button>
      </div>
      <label>
        {{ t('显示') }}
        <input
          type="checkbox"
          class="switch"
          :aria-label="name(a) + ' ' + t('显示')"
          :checked="a.pinned"
          @change="toggle(a, $event)"
        />
      </label>
    </div>
  </section>
</template>

<style scoped>
.summary {
  margin: 4px 6px 0;
  gap: 6px;
  flex-wrap: wrap;
}
.summary h2 {
  font-size: 15px;
}
.hint {
  margin: -4px 6px 0;
}
.header {
  gap: 12px;
}
.emblem {
  display: grid;
  width: 40px;
  flex-shrink: 0;
  place-items: center;
}
.emblem > * {
  grid-area: 1 / 1;
}
.rings {
  width: 40px;
  height: 40px;
}
.header h2 {
  font-size: 14px;
}
.plan {
  padding: 1px 6px;
  max-width: 46%;
  background: var(--control);
  color: var(--sub);
  border-radius: 6px;
  font-size: 11px;
}
.meta {
  margin-top: 3px;
  color: var(--muted);
}
.online {
  color: var(--green);
}
.reading {
  max-width: 34%;
  text-align: right;
}
.reading b {
  display: block;
  font: 700 18px/22px 'Segoe UI', sans-serif;
}
.reading.low {
  color: var(--warn);
}
.reading.empty-quota {
  color: var(--red);
}
.reading.stale {
  color: var(--muted);
}
.controls {
  flex-wrap: wrap;
  gap: 6px;
  padding-top: 8px;
  border-top: 1px solid var(--line);
}
.controls label {
  font-size: 12px;
  color: var(--sub);
}
.colors {
  gap: 3px;
}
.colors button {
  height: 26px;
  padding: 0 7px;
  border-radius: 7px;
  color: var(--muted);
}
.colors button:not(.swatch)[aria-pressed='true'] {
  color: var(--value);
  background: var(--selected);
  box-shadow: inset 0 0 0 1px var(--stroke);
}
.colors .swatch {
  width: 25px;
  padding: 0;
}
.swatch::before {
  content: '';
  width: 17px;
  height: 17px;
  background: var(--swatch);
  border-radius: 50%;
}
.swatch[aria-pressed='true']::before {
  outline: 1.5px solid var(--value);
  outline-offset: 2px;
}
</style>
