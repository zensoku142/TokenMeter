<script setup lang="ts">
import { computed, nextTick, onMounted, ref, watch } from 'vue'
import { Activity } from '@lucide/vue'
import { languageTag, t } from '../i18n'
import { accounts, status } from '../state'
import Billing from '../components/Billing.vue'
import { manage } from './management'
import { quotaPanel } from './bridge'
import { limitWindow } from '../dashboard/model'
import { useAccountSpeed } from '../accountSpeed'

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
const { speedProvider, lastSpeed, live, disconnected } = useAccountSpeed(account, quotaPanel)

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
