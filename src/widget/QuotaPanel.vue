<script setup lang="ts">
import { computed, nextTick, onMounted, ref, watch } from 'vue'
import { Activity } from '@lucide/vue'
import { languageTag, t } from '../i18n'
import { accounts, prefs, status } from '../state'
import Billing from '../components/Billing.vue'
import { manage } from './management'
import { quotaPanel } from './bridge'
import { widgetKey } from './display'
import { limitWindow } from '../dashboard/model'
import { rates } from '../tokenRate'

declare global {
  interface Window {
    TokenMonitorLimitUsageItems: {
      isLimitWindowHidden: (hidden: unknown, provider: string, item: ReturnType<typeof limitWindow>) => boolean
    }
  }
}

const billing = ref<InstanceType<typeof Billing>>()
const account = computed(() => accounts.value.find(a => a.pinned && a.id === quotaPanel.accountId))
const reading = computed(() => status(account.value))
const windows = computed(() => {
  const provider = account.value?.provider
  if (!provider) return []
  return (reading.value?.data?.windows ?? []).filter(item =>
    !(provider === 'codex' && item.title.toLowerCase().includes('codex-spark')) &&
    !window.TokenMonitorLimitUsageItems.isLimitWindowHidden(quotaPanel.hiddenItems, provider, limitWindow(provider, item)),
  )
})
const disconnected = computed(() => !reading.value?.data &&
  ['NOT_CONFIGURED', 'AUTH_EXPIRED'].includes(reading.value?.error ?? ''))

type Speed = { revision: string; at: number; speed: number }
const lastSpeed = ref<Speed>()
const live = ref(false)
function readSpeed(key: string, revision: string) {
  try {
    const saved: Speed | null = JSON.parse(localStorage.getItem(key) || 'null')
    if (saved?.revision === revision && Number.isFinite(saved.speed) && saved.speed > 0 &&
      Number.isFinite(saved.at) && saved.at > 0 && saved.at <= Date.now()) return saved
  } catch { /* 缓存不可用时仍可实时测速。 */ }
}
const speedProvider = computed(() => {
  const id = account.value?.provider
  // 只接收原生端有输出计时的本机日志来源。
  return id && ['codex', 'claude', 'antigravity'].includes(id) ? id : undefined
})
const speedSource = computed(() => {
  const id = speedProvider.value
  if (!id || disconnected.value || !prefs.value.roots[id] || prefs.value.disabled_clients?.includes(id)) return
  return id
})
watch([speedSource, () => account.value?.id, () => account.value?.revision], ([source, id, revision], _, cleanup) => {
  lastSpeed.value = undefined
  live.value = false
  if (!id || !revision || !account.value) return
  const key = widgetKey + '.speed.' + id
  if (!source) {
    if (prefs.value.disabled_clients?.includes(account.value.provider)) {
      try { localStorage.removeItem(key) } catch { /* 缓存不可用 */ }
    }
    return
  }
  // 只缓存这个账户连接的最后一次测量，重新打开时不把缓存当成实时样本。
  lastSpeed.value = readSpeed(key, revision)
  const current = rates()
  current.subscribe(({ sample }) => {
    live.value = !!sample && !sample.idle
    // 空闲时采样器会从多模型汇总退回单一模型，不能覆盖刚刚显示的实时速度。
    if (!sample || (sample.idle && lastSpeed.value && sample.at <= lastSpeed.value.at)) return
    lastSpeed.value = { revision, at: sample.at, speed: sample.speed }
    try { localStorage.setItem(key, JSON.stringify(lastSpeed.value)) } catch { /* 保留本次读数 */ }
  })
  quotaPanel.onRate = points => {
    const batch = points.filter(p => p.provider === source)
    // 其它平台更新不能清空当前读数，原生空批次才代表基线重置。
    if (!points.length || batch.length) current.update(batch)
  }
  cleanup(() => {
    quotaPanel.onRate = null
    current.clear()
  })
}, { immediate: true })

watch(() => quotaPanel.refresh, () => void billing.value?.reload(true))
onMounted(async () => {
  // 等账单组件渲染加载占位后再定位，避免慢请求返回时把速度行挤出视口。
  const row = quotaPanel.target?.closest('.home-limit-account')
  await nextTick()
  if (row?.isConnected) row.scrollIntoView({ block: row.clientHeight > (row.closest('.home-panel')?.clientHeight ?? 0) ? 'start' : 'nearest' })
})
</script>

<template>
  <div v-if="account && disconnected" class="home-empty">
    <div class="home-empty-title">{{ t('尚未配置凭据，请前往设置') }}</div>
    <button class="home-empty-action" @click="manage('edit:' + account.id)">{{ t('账户连接') }}</button>
  </div>
  <template v-else-if="account">
    <Billing ref="billing" :account="account" :windows="windows" :key="account.revision" />
    <div v-if="speedProvider" id="quotaSpeed" class="quota-speed" :class="{ live }"
      :title="lastSpeed && !live ? new Date(lastSpeed.at).toLocaleString(languageTag) : undefined">
      <span><Activity :size="13" aria-hidden="true" />{{ t(lastSpeed && !live ? '上次速度' : '当前速度') }}</span>
      <span id="quotaSpeedValue"><strong>{{ lastSpeed ? lastSpeed.speed.toFixed(1) : '—' }}</strong> tok/s</span>
    </div>
  </template>
</template>
