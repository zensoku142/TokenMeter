<script setup lang="ts">
import { computed } from 'vue'
import { Clock3 } from '@lucide/vue'
import { t, languageTag } from '../i18n'
import { error, icon, now, providers } from '../state'
import { clock, money, quotaName, quotaPercent, tone } from '../metrics'
import type { DashboardOptions, DashboardState } from '../types'

const props = defineProps<{ state?: DashboardState; failed: boolean; options: DashboardOptions }>()
const visible = computed(() => props.state?.accounts.filter(a => !props.options.hidden_cards.includes(a.key)) ?? [])
const cards = computed(() => visible.value.map(account => {
  const { provider, loading, data, alias } = account
  const issue = account.error || data?.warning
  const expired = data && (!data.at || now.value >= (data.at + 2 * account.interval) * 1000)
  const stale = !!issue || !!expired
  const note = issue ? error(issue) : loading ? t('刷新中') : !data ? t('等待同步') : ''
  // Token Monitor homeOverview.js 的剩余比例与耗尽标记，阈值沿用本机账户卡。
  const windows = (data?.windows ?? []).map(q => {
    const percent = Math.max(0, Math.min(100, q.remaining))
    return {
      label: provider === 'antigravity' ? q.title : quotaName(q.title),
      value: quotaPercent(percent),
      percent,
      tone: tone(q, stale, props.state?.threshold),
      expired: !!q.reset && q.reset * 1000 <= now.value,
      reset: q.reset ? clock(q.reset) : '',
    }
  })
  const metrics = data?.metrics ?? {}
  const credits = data?.currency === 'credits' ? data.balance : metrics.Credits
  const balances: [string, string][] = []
  if (credits != null) balances.push([t('剩余积分'), credits.toLocaleString(languageTag.value)])
  if (data?.balance != null && data.currency !== 'credits')
    balances.push([t('账户余额'), money(data.balance, data.currency)])
  if (data?.unlimited) balances.push([t('订阅额度'), t('不限量')])
  if (provider === 'antigravity' && !windows.length && !balances.length) {
    for (const [label, value] of Object.entries(metrics))
      balances.push([label, value.toLocaleString(languageTag.value)])
  }
  return { key: account.key, provider, alias, stale, note, windows, balances, plan: data?.plan, at: data?.at }
}))
</script>

<template>
  <aside class="surface limits" :aria-label="t('当前额度')">
    <div class="between limits-head">
      <h2>{{ t('当前额度') }}</h2>
      <small>{{ t('不随统计范围变化') }}</small>
    </div>
    <div v-if="failed || !cards.length" class="empty-limits">
      {{ t(failed ? '额度读取失败' : state ? '暂无可见账户' : '等待同步') }}
    </div>
    <div v-else class="accounts">
      <article v-for="card in cards" :key="card.key" :data-provider="card.provider">
        <div class="identity row">
          <img :class="['logo', card.provider]" :src="icon(card.provider)" alt="" />
          <strong class="clip">{{ providers[card.provider] || card.provider }} {{ card.alias }}</strong>
          <small v-if="card.plan" class="clip plan">{{ card.plan }}</small>
          <small v-if="card.stale && card.at" class="stale">{{ t('缓存数据') }}</small>
        </div>
        <div v-if="card.note" class="note">{{ card.note }}</div>
        <div v-for="(q, j) in card.windows" :key="j" class="quota"
          :class="options.highlight_low || q.tone === 'stale' ? q.tone : 'normal'">
          <div class="quota-label">
            <span>{{ q.label }}</span>
            <small v-if="q.reset">{{ q.reset }} {{ t(q.expired ? '已过期' : '重置') }}</small>
          </div>
          <div class="meter"><i :style="{ width: q.expired ? '0' : q.percent + '%' }" /></div>
          <b>{{ q.expired ? '—' : q.value }}</b>
        </div>
        <div v-for="[name, value] in card.balances" :key="name" class="between balance">
          <span>{{ name }}</span><b>{{ value }}</b>
        </div>
        <small v-if="!card.note && !card.windows.length && !card.balances.length">{{ t('暂无额度数据') }}</small>
        <small v-if="card.at" class="stamp"><Clock3 />{{ t('更新于') }} {{ clock(card.at) }}</small>
      </article>
    </div>
  </aside>
</template>

<style scoped>
.limits {
  min-height: 192px;
  display: flex;
  flex-direction: column;
}
.limits-head { flex-wrap: wrap; padding-bottom: 10px; }
h2 { font-size: calc(13px * var(--ui-scale)); font-weight: 600; }
small, .note, .empty-limits { color: var(--muted); font-size: calc(11px * var(--ui-scale)); }
.empty-limits { text-align: center; padding-block: 40px; }
.accounts {
  max-height: max(175px, 100vh - 146px - var(--velocity-space, 0px));
  overflow-y: auto;
  scrollbar-width: none;
  padding-right: 2px;
}
article { display: grid; gap: 7px; padding: 11px 0; }
article + article { border-top: 1px solid var(--line); }
.identity { gap: 7px; }
.logo { width: 16px; height: 16px; flex-shrink: 0; }
.identity strong { font-size: calc(13px * var(--ui-scale)); }
.plan { max-width: 42%; padding: 1px 6px; border-radius: 5px; background: var(--control); }
.identity .stale { margin-left: auto; white-space: nowrap; }
.quota {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  align-items: center;
  gap: 4px 10px;
  --fill: var(--brand, var(--blue));
}
.quota-label { display: flex; gap: 2px 10px; flex-wrap: wrap; grid-column: 1 / -1; align-items: baseline; }
.quota-label span, .balance span { overflow-wrap: anywhere; }
.quota-label small { margin-left: auto; }
article[data-provider='codex'] { --brand: #4ba5b1; }
article[data-provider='claude'] { --brand: #dc845e; }
article[data-provider='cursor'] { --brand: #9487da; }
.quota.low { --fill: var(--warn); }
.quota.empty-quota { --fill: var(--red); }
.quota.stale { --fill: var(--muted); }
.quota:not(.normal) b { color: var(--fill); }
.quota b { min-width: 43px; text-align: right; font-size: calc(11px * var(--ui-scale)); }
.meter, .meter i { height: 5px; border-radius: 4px; }
.meter { background: var(--track); }
.meter i { display: block; background: var(--fill); }
.balance b { font-size: calc(15px * var(--ui-scale)); }
.stamp { display: flex; align-items: center; gap: 5px; font-size: calc(10.5px * var(--ui-scale)); }
.stamp svg { width: 11px; height: 11px; }
@media (max-width: 660px) {
  .accounts { max-height: none; }
}
</style>
