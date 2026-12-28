<script lang="ts">
import { computed, ref } from 'vue'
import type { Account, CheckinReceipt } from '../types'
// 离开主页时组件会销毁，保留正在进行的操作和本次运行期间的回执。
const results = ref(new Map<string, CheckinReceipt & { revision: string; period: number }>())
const manualPending = ref('')
</script>

<script setup lang="ts">
import { onBeforeUnmount, watch } from 'vue'
import { invoke } from '@tauri-apps/api/core'
import { CircleCheck, Gift, LoaderCircle, RefreshCw } from '@lucide/vue'
import { t } from '../i18n'
import CheckinSchedule from './CheckinSchedule.vue'
import { amount, creditProviders, dark, error, icon, now, providers, shortcuts, status } from '../state'

// 快捷入口可以先固定再连接，只有已配置且开启显示的账户参与签到。
const connected = computed(() =>
  shortcuts.value.filter((a) => a.revision && creditProviders.includes(a.provider)),
)
function label(a: Account) {
  const platform = providers[a.provider]
  // 主页不露出账户名或邮箱，同平台多账户按显示顺序区分。
  const same = connected.value.filter(item => item.provider === a.provider)
  return same.length > 1 ? platform + ' #' + (same.indexOf(a) + 1) : platform
}
// 中国版签到按北京时间换日，Qoder 的每日权益在 10 点换期。
function period(a: Account, time: number) {
  return Math.floor((time + (a.provider === 'qoder' ? -2 : 8) * 3600000) / 86400000)
}
function receipt(a: Account) {
  const cycle = period(a, now.value)
  const saved = a.checkin?.period === cycle ? a.checkin : undefined
  const r = results.value.get(a.id)
  const recent = r?.revision === a.revision && r.period === cycle ? r : undefined
  // 外部客户端领取后，平台的确认可以更新先前的失败状态，但不能覆盖本次领取金额。
  if (saved?.state === 'claimed' || saved?.state === 'pending') return saved
  return recent?.state === 'already' ? recent : saved || recent
}
const pending = computed(
  () => manualPending.value || connected.value.find((a) => receipt(a)?.state === 'pending')?.revision,
)
function done(a: Account) {
  const state = receipt(a)?.state
  return state === 'claimed' || state === 'already'
}
type Query = { period: number; state: 'loading' | 'unavailable' | 'failed'; code?: string }
const queries = ref(new Map<string, Query>())
function query(a: Account) {
  const item = queries.value.get(a.revision)
  return item?.period === period(a, now.value) ? item : undefined
}
const loading = computed(() => connected.value.some((a) => query(a)?.state === 'loading'))
function ready(a: Account) {
  return !done(a) && !query(a)
}
async function syncAccount(a: Account) {
  const { id, revision } = a
  const cycle = period(a, Date.now())
  if (done(a) || pending.value === revision || query(a)?.state === 'loading') return
  queries.value.set(revision, { period: cycle, state: 'loading' })
  try {
    const result = await invoke<CheckinReceipt | null>('checkin_status', { id, revision })
    if (queries.value.get(revision)?.period !== cycle) return
    queries.value.delete(revision)
    const current = connected.value.find((item) => item.id === id && item.revision === revision)
    if (!current || done(current) || period(a, Date.now()) !== cycle) return
    if (result?.state === 'already') {
      results.value.set(id, { ...result, revision, period: cycle })
    } else if (result?.state === 'unavailable') {
      queries.value.set(revision, { period: cycle, state: 'unavailable' })
    }
  } catch (e) {
    if (queries.value.get(revision)?.period === cycle)
      queries.value.set(revision, { period: cycle, state: 'failed', code: String(e) })
  }
}
function sync() {
  for (const a of connected.value) void syncAccount(a)
}
// 只在账户、领取周期或面板可见性变化时同步，不给每次余额轮询追加平台请求。
watch(
  () => connected.value.map((a) => a.revision + '/' + period(a, now.value)).join(','),
  sync,
  { immediate: true },
)
// 主页由小窗在显示时重新挂载，上面的首次同步已覆盖恢复，无需重复订阅窗口事件。
window.addEventListener('focus', sync)
onBeforeUnmount(() => window.removeEventListener('focus', sync))
defineExpose({ sync })
const errors: Record<string, string> = {
  DEVICE_CLAIMED: '此设备今日已领，当前账户未到账',
  TRAE_DEVICE_REQUIRED: '请先在本机登录 TRAE CN 客户端',
  CHECKIN_UNCONFIRMED: '领取结果待确认，请刷新余额',
  CHECKIN_SAVE_FAILED: '无法保存签到记录，本轮未自动签到',
  CHECKIN_BUSY: '签到中…',
  RATE_LIMITED: '请求频繁，请稍后再试',
  API_ERROR: '平台未批准领取，请在客户端查看',
}
function description(a: Account) {
  const r = receipt(a)
  if (pending.value === a.revision) return ''
  const code = query(a)?.code
  if (code && !done(a)) return errors[code] ? t(errors[code]) : error(code)
  if (r?.state === 'failed') return errors[r.code] ? t(errors[r.code]) : error(r.code)
  if (r?.state === 'unavailable') return t('暂无可领积分')
  if (r?.state === 'already') return ''
  if (r?.state === 'claimed')
    return r.credits != null ? '+' + r.credits.toLocaleString() + t(' 积分') : t('领取成功')
  const issue = status(a)?.error
  return issue ? error(issue) : ''
}
async function checkin(targets: Account[]) {
  if (pending.value) return
  try {
    for (const a of targets) {
      // 批量签到期间可能隐藏、删除或重新授权，只处理点击时选中的同一版账户。
      const current = connected.value.find((b) => b.id === a.id && b.revision === a.revision)
      if (!current || !ready(current)) continue
      manualPending.value = a.revision
      const args = { id: a.id, revision: a.revision }
      const cycle = period(a, Date.now())
      const result = await invoke<CheckinReceipt>('daily_checkin', args).catch(
        (e): CheckinReceipt => ({ state: 'failed', code: String(e) }),
      )
      results.value.set(a.id, { ...result, revision: a.revision, period: cycle })
    }
  } finally {
    manualPending.value = ''
  }
}
</script>
<template>
  <section v-if="connected.length" class="card checkins" :class="{ dark }" :aria-label="t('每日签到')">
    <h3 class="home-module-label">{{ t('每日签到') }}</h3>
    <button
      class="primary all"
      :disabled="!!pending || loading || !connected.some(ready)"
      @click="checkin(connected)"
    >
      <Gift />{{ t('一键签到') }}
    </button>
    <CheckinSchedule />
    <div v-for="a in connected" :key="a.revision" class="row checkin" :data-id="a.id">
      <img class="logo" :class="a.provider" :src="icon(a.provider)" alt="" />
      <div class="info">
        <strong class="clip">{{ label(a) }}</strong>
        <div class="result" role="status">
          <span v-if="!status(a)?.error">{{ amount(status(a)?.data) }}</span>
          <span :class="{ success: done(a), failed: receipt(a)?.state === 'failed' }">{{
            description(a)
          }}</span>
        </div>
      </div>
      <span v-if="done(a)" class="row success" role="status">
        <CircleCheck />{{ t('已签到') }}
      </span>
      <span v-else-if="query(a)?.state === 'loading'" class="row muted" role="status">
        <LoaderCircle class="spin" />{{ t('查询中…') }}
      </span>
      <button
        v-else-if="query(a)"
        class="link"
        :class="{ unavailable: query(a)?.state === 'unavailable' }"
        :title="t('重查状态')"
        :disabled="!!pending"
        @click="syncAccount(a)"
      >
        <RefreshCw />{{ t(query(a)?.state === 'unavailable' ? '暂无可领' : '重查状态') }}
      </button>
      <button
        v-else
        class="action"
        :aria-label="t('签到') + ' · ' + label(a)"
        :disabled="!!pending"
        @click="checkin([a])"
      >
        <LoaderCircle v-if="pending === a.revision" class="spin" />
        {{ t(pending === a.revision ? '签到中…' : '签到') }}
      </button>
    </div>
  </section>
</template>
<style scoped>
.checkins {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr);
  align-items: center;
  padding: 10px 14px;
  row-gap: 10px;
}
.checkin {
  grid-column: 1 / -1;
  border-top: 1px solid var(--line);
  gap: 10px;
  padding-top: 9px;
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
