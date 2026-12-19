<script lang="ts">
import { computed, ref } from 'vue'
import type { Account } from '../types'

type Receipt =
  | { state: 'claimed'; credits: number | null }
  | { state: 'already' | 'unavailable' }
  | { state: 'failed'; code: string }
// 切换平台时面板会重建，保留正在进行的操作和本次运行期间的回执。
const results = ref(new Map<string, Receipt & { revision: string; period: number }>())
const pending = ref('')
</script>

<script setup lang="ts">
import { invoke } from '@tauri-apps/api/core'
import { Check, Gift, LoaderCircle } from '@lucide/vue'
import { t } from '../i18n'
import { amount, creditProviders, error, icon, now, providers, shortcuts, status } from '../state'

const connected = computed(() =>
  shortcuts.value.filter((a) => a.revision && creditProviders.includes(a.provider)),
)
// 中国版签到按北京时间换日，Qoder 的每日权益在 10 点换期。
function period(a: Account, time: number) {
  return Math.floor((time + (a.provider === 'qoder' ? -2 : 8) * 3600000) / 86400000)
}
function receipt(a: Account) {
  const r = results.value.get(a.id)
  return r?.revision === a.revision && r.period === period(a, now.value) ? r : undefined
}
function done(a: Account) {
  const state = receipt(a)?.state
  return state === 'claimed' || state === 'already'
}
const errors: Record<string, string> = {
  DEVICE_CLAIMED: '此设备今日已领，当前账户未到账',
  TRAE_DEVICE_REQUIRED: '请先在本机登录 TRAE CN 客户端',
  CHECKIN_UNCONFIRMED: '领取结果待确认，请刷新余额',
  CHECKIN_BUSY: '签到中…',
  RATE_LIMITED: '请求频繁，请稍后再试',
  API_ERROR: '平台未批准领取，请在客户端查看',
}
function description(a: Account) {
  const r = receipt(a)
  if (pending.value === a.revision) return t('签到中…')
  if (r?.state === 'failed') return errors[r.code] ? t(errors[r.code]) : error(r.code)
  if (r?.state === 'unavailable') return t('暂无可领积分')
  if (r?.state === 'already') return t('本期已领取')
  if (r?.state === 'claimed')
    return r.credits != null ? '+' + r.credits.toLocaleString() + t(' 积分') : t('领取成功')
  const code = status(a)?.error
  return code ? error(code) : ''
}
async function checkin(targets: Account[]) {
  if (pending.value) return
  try {
    for (const a of targets) {
      // 批量签到期间可能隐藏、删除或重新授权，只处理点击时选中的同一版账户。
      if (done(a) || !connected.value.some((b) => b.id === a.id && b.revision === a.revision)) continue
      pending.value = a.revision
      const args = { id: a.id, revision: a.revision }
      const cycle = period(a, Date.now())
      const result = await invoke<Receipt>('daily_checkin', args).catch(
        (e): Receipt => ({ state: 'failed', code: String(e) }),
      )
      results.value.set(a.id, { ...result, revision: a.revision, period: cycle })
    }
  } finally {
    pending.value = ''
  }
}
</script>
<template>
  <section class="card checkins">
    <div class="between">
      <h3 class="row"><Gift class="accent" />{{ t('每日签到') }}</h3>
      <button
        v-if="connected.length > 1"
        class="primary"
        :disabled="!!pending || connected.every(done)"
        @click="checkin(connected)"
      >
        {{ t('全部签到') }}
      </button>
    </div>
    <div v-for="a in connected" :key="a.revision" class="row checkin" :data-id="a.id">
      <img class="logo" :class="a.provider" :src="icon(a.provider)" alt="" />
      <div class="info">
        <strong class="clip" :title="a.name">
          {{ providers[a.provider] }}{{ a.name ? ' · ' + a.name : '' }}
        </strong>
        <div class="result" role="status">
          <span v-if="!status(a)?.error">{{ amount(status(a)?.data) }}</span>
          <span :class="{ success: done(a), failed: receipt(a)?.state === 'failed' }">{{
            description(a)
          }}</span>
        </div>
      </div>
      <span v-if="done(a)" class="row success"><Check />{{ t('已签到') }}</span>
      <button
        v-else
        class="action"
        :aria-label="t('签到') + ' · ' + (a.name || providers[a.provider])"
        :disabled="!!pending"
        @click="checkin([a])"
      >
        <LoaderCircle v-if="pending === a.revision" class="spin" />{{ t('签到') }}
      </button>
    </div>
  </section>
</template>
<style scoped>
.checkins {
  padding: 11px 14px 4px;
}
.checkins > .between {
  padding-bottom: 8px;
}
.checkin {
  border-top: 1px solid var(--line);
  gap: 10px;
  padding: 9px 0;
}
.checkin .logo {
  width: 24px;
  height: 24px;
}
.info {
  flex: 1;
  min-width: 0;
  display: grid;
  gap: 3px;
}
.result {
  display: flex;
  gap: 2px 10px;
  flex-wrap: wrap;
}
.result > :empty {
  display: none;
}
.success {
  color: var(--green);
  gap: 4px;
}
.failed {
  color: var(--warn);
}
.checkins button {
  height: 28px;
  min-width: 74px;
}
</style>
