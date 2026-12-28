<script setup lang="ts">
import { computed, ref, shallowRef, watch } from 'vue'
import { invoke } from '@tauri-apps/api/core'
import { History } from '@lucide/vue'
import { languageTag, t } from '../i18n'
import { clock, money, tokens } from '../metrics'
import { dayKey, prefs } from '../state'

interface Recent { session_key: string; total: number; day: string; at: number | null }
interface Charge { priced_usd: number; unpriced_tokens: number }
interface Summary {
  sessions: Recent[]
  usage: { today: number; month: number; today_cost: Charge; month_cost: Charge } | null
}
const props = defineProps<{ provider?: string; speed?: { speed: number; at: number }; live: boolean }>()
const emit = defineEmits<{ opened: [] }>()
const summary = shallowRef<Summary>()
const opening = ref(false)
const unavailable = ref(false)
const loading = ref(true)
const periods = computed(() => props.speed ? ['today'] as const : ['today', 'month'] as const)
const dollars = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' })
// 对齐 Edge Dock 的 usageCostNode。只知道部分价格时标记小计并提示未计价的数量。
function estimate({ priced_usd: value, unpriced_tokens: missing }: Charge) {
  if (missing && !value) return '—'
  const amount = value > 0 && value < .01 ? money(value, 'USD') : dollars.format(value)
  return missing ? amount + ' *' : amount
}
function costHint(charge: Charge) {
  if (charge.unpriced_tokens) return t('有 {n} Token 缺少单价，未计入费用')
    .replace('{n}', charge.unpriced_tokens.toLocaleString(languageTag.value))
  return t('按本机日志和 API 单价估算，未计订阅、折扣或加速服务，不代表实际扣费。')
}
function tokenCount(value: number) {
  return value < 10000 ? value.toLocaleString(languageTag.value) : tokens(value)
}

// 近期活动按工具统计。只查询现有报表，切换账户、日期或目录后不能回填旧的会话。
watch([() => props.provider, () => props.provider && prefs.value.roots[props.provider], () => dayKey(),
  () => prefs.value.ring_recent], async ([provider], _, cleanup) => {
  let active = true
  cleanup(() => { active = false })
  summary.value = undefined
  unavailable.value = false
  loading.value = !!provider
  if (!provider) return
  try {
    const result = await invoke<Summary>('ring_recent_sessions', { provider })
    if (active) summary.value = result
  } catch {
    if (active) unavailable.value = true
  } finally {
    if (active) loading.value = false
  }
}, { immediate: true })

async function open(row: Recent) {
  if (opening.value) return
  opening.value = true
  try {
    await invoke('open_ring_session', { provider: props.provider, sessionKey: row.session_key })
    emit('opened')
  } catch {
    unavailable.value = true
  } finally {
    opening.value = false
  }
}
</script>

<template>
  <section v-if="provider && prefs.ring_recent" class="recent">
    <header class="between">
      <strong>{{ t('近期会话') }}</strong>
      <small>{{ t('近 7 天本机历史 · 不区分账户') }}</small>
    </header>
    <small v-if="unavailable">{{ t('用量数据已过期，请刷新') }}</small>
    <small v-else-if="!loading && !summary?.sessions.length">{{ t('暂无近期会话，可在仪表盘刷新本机记录。') }}</small>
    <button v-for="row in summary?.sessions" :key="row.session_key" :disabled="opening" @click="open(row)">
      <History aria-hidden="true" />
      <span class="clip">{{ t('会话') }} · {{ row.session_key.slice(0, 12) }}</span>
      <b :title="row.total.toLocaleString(languageTag) + ' Token'">{{ tokenCount(row.total) }}</b>
      <small>{{ row.at ? clock(row.at / 1000) : row.day }}</small>
      <small>Token</small>
    </button>
  </section>
  <!-- 先给两栏留位，快照返回后只更新数字，换账户的位移动画不会被重复定位打断。 -->
  <div class="usage" :aria-busy="loading">
    <slot>
      <div v-for="period in periods" :key="period"
        :title="t(loading ? '正在读取本机用量…' : summary?.usage ? '本机用量 · 按工具汇总，不区分账户' : '所选范围没有本机用量记录')">
        <small>{{ t(period === 'today' ? '今日' : '本月') }}</small>
        <template v-if="summary?.usage">
          <b :title="summary.usage[period].toLocaleString(languageTag) + ' Token'">
            {{ tokenCount(summary.usage[period]) }}
          </b>
          <span :title="costHint(summary.usage[`${period}_cost`])">{{ estimate(summary.usage[`${period}_cost`]) }}</span>
        </template>
        <template v-else><b>—</b><span>—</span></template>
      </div>
    </slot>
    <div v-if="speed" :title="new Date(speed.at).toLocaleString(languageTag)">
      <small>{{ t('速度') }}</small>
      <b>{{ speed.speed.toFixed(1) }} tok/s</b>
      <span>{{ t(live ? '当前速度' : '上次速度') }}</span>
    </div>
  </div>
</template>

<style scoped>
.recent { display: grid; gap: 4px; }
header { margin-bottom: 1px; flex-wrap: wrap; }
header strong { color: var(--muted); font-size: 10px; }
small { color: var(--muted); font-size: 10px; font-weight: 400; line-height: 12px; }
button {
  display: grid;
  grid-template-columns: 10px minmax(0, 1fr) auto;
  gap: 2px 6px;
  height: auto;
  margin: 0 -5px;
  padding: 2px 5px;
  text-align: left;
  font-size: 11px;
  font-variant-numeric: tabular-nums;
  line-height: 14px;
}
button svg { width: 10px; height: 10px; color: var(--muted); }
button small:first-of-type { grid-column: 2; }
button b, button small:last-child { text-align: right; }
</style>
