<script setup lang="ts">
import { computed, nextTick, onMounted, ref, watch } from 'vue'
import { ChevronDown, Link, Ticket, TicketCheck } from '@lucide/vue'
import { invoke } from '@tauri-apps/api/core'
import { listen, emitTo } from '@tauri-apps/api/event'
import { getCurrentWindow } from '@tauri-apps/api/window'
import { languageTag, t } from '../i18n'
import type { RingTarget } from '../railGeometry'
import type { Quota } from '../types'
import {
  amount,
  applySurface,
  error,
  icon,
  providers,
  notices,
  now,
  prefs,
  railItems,
  status,
} from '../state'
import {
  clock,
  money,
  quotaPercent,
  quotaName,
  tone,
  resetCountdown,
  ringTint,
  tokens,
} from '../metrics'

const win = getCurrentWindow()
const viewport = ref<HTMLElement>()
const card = ref<HTMLElement>()
const target = ref<RingTarget>()
const item = computed(() => railItems.value.find((a) => a.id === target.value?.id))
// 桌面悬停时遮住邮箱用户名，账户设置仍保留完整名称以便区分。
const displayName = computed(() => item.value?.name.replace(/^([^@\s])[^@\s]*@/, '$1***@'))
const snapshot = computed(() => status(item.value))
const data = computed(() => snapshot.value?.data)
const news = ref(false)
const postError = ref(false)
const showNews = computed(() => item.value?.provider === 'codex' && prefs.value.reset_news)
const validNews = computed(() => notices.value.expires && notices.value.expires * 1000 > now.value)
const preview = computed(() => {
  const { reference, estimate } = notices.value
  if (reference) {
    // 社区给的是参考截止时间，不能按个人额度的重置时刻倒计时。
    const minutes = Math.ceil((reference * 1000 - now.value) / 60000)
    if (minutes <= 0) return null
    const countdown =
      minutes >= 60
        ? t('预计 {hours} 小时内').replace('{hours}', String(Math.ceil(minutes / 60)))
        : t('预计 {minutes} 分钟内').replace('{minutes}', String(minutes))
    return { countdown, time: t('{time} 前').replace('{time}', clock(reference)) }
  }
  if (validNews.value && estimate && estimate[1] * 1000 > now.value)
    return { countdown: '', time: clock(estimate[0]) + ' – ' + clock(estimate[1]) }
  return null
})
const excerpt = computed(() => {
  const post = notices.value.post
  return languageTag.value.startsWith('zh') && post?.translation ? post.translation : post?.text
})
async function openPost() {
  postError.value = false
  try {
    await invoke('reset_post')
  } catch {
    postError.value = true
  }
}
watch(
  () => notices.value.post?.id,
  () => (postError.value = false),
)
const source = computed(() => {
  if (snapshot.value?.error || (snapshot.value?.loading && data.value)) return t('缓存数据')
  const origin = data.value?.quota_source
  if (origin === 'local_snapshot') return t('本机快照')
  return origin || t('接口数据')
})
const issue = computed(() => snapshot.value?.error || data.value?.warning)
function pace(q: Quota) {
  // 额度条表示剩余量，刻度同样从左侧量取剩余时间。未知周期或跨周期缓存不能推算进度。
  if (!q.minutes || !q.reset || !data.value?.at || issue.value || snapshot.value?.loading) return
  const period = q.minutes * 60
  const left = q.reset - now.value / 1000
  if (left <= 0 || left > period || data.value.at < q.reset - period) return
  const time = (left * 100) / period
  const delta = Number((q.remaining - time).toFixed(1))
  return {
    time,
    delta,
    label: t(delta < 0 ? '消耗偏快' : delta > 0 ? '消耗偏慢' : '消耗均衡'),
    remaining: t('剩余时间 {remaining}%').replace('{remaining}', quotaPercent(time).slice(0, -1)),
    difference: t('相差 {points} 个百分点').replace('{points}', String(Math.abs(delta))),
  }
}
// 圆环只配对同组的短周期和周额度，详情里保留其他模型的独立额度。
const windows = computed(() =>
  (data.value?.windows || []).map((q) => {
    const group = q.title.match(/^(Gemini|Claude\/GPT) · (5h|7d)$/)
    const count =
      prefs.value.ring_segmented === false
        ? 1
        : q.minutes === 300 || /\b5h$/.test(q.title)
          ? 5
          : q.minutes === 10080 || /\b7d$/.test(q.title)
            ? 7
            : 10
    return {
      ...q,
      name: group ? group[1] + ' · ' + quotaName(group[2]) : quotaName(q.title),
      tone: tone(q, !!issue.value || !!snapshot.value?.loading),
      tint: ringTint(item.value?.id, q) || 'var(--green)',
      pace: pace(q),
      // 每一格独立计算填充率，分隔缝不会吞掉小数部分。
      fill: Array.from({ length: count }, (_, i) =>
        Math.min(100, Math.max(0, q.remaining * count - i * 100)),
      ),
      label: t('剩余 {remaining}%').replace('{remaining}', quotaPercent(q.remaining).slice(0, -1)),
    }
  }),
)
const usage = computed(() => {
  const reading = data.value
  if (!reading?.at || reading.windows.length || !reading.metrics) return []
  const at = new Date(reading.at * 1000)
  const today = new Date(now.value)
  // 跨日、跨月的缓存不能当作新周期的用量。
  if (at.getFullYear() !== today.getFullYear() || at.getMonth() !== today.getMonth()) return []
  const rows = [
    { label: t('今日'), cost: reading.metrics.today_cost, tokens: reading.metrics.today_tokens },
    { label: t('本月'), cost: reading.metrics.month_cost, tokens: reading.metrics.month_tokens },
  ]
  if (at.getDate() !== today.getDate()) rows.shift()
  return rows.filter((r) => r.cost != null || r.tokens != null)
})
const points = computed(() => {
  // 旧版只绘制当前主额度窗口自带的历史，本机定时采样只用于预测。
  const samples = windows.value[0]?.remaining_history
  if (!samples || samples.length < 2) return ''
  return samples
    .map((pct, i) => 7 + (i * 306) / (samples.length - 1) + ',' + (6 + (100 - pct) * 0.32))
    .join(' ')
})
function resetText(reset?: number) {
  if (!reset) return t('平台未提供重置时间')
  const seconds = reset - now.value / 1000
  return clock(reset) + '  ·  ' + resetCountdown(seconds)
}
let timer = 0
let inside = false
let revision = 0
function hide() {
  revision++
  clearTimeout(timer)
  target.value = undefined
  news.value = false
  postError.value = false
  inside = false
  void win.hide()
}
function leave() {
  clearTimeout(timer)
  timer = window.setTimeout(() => {
    if (!inside) hide()
  }, 600)
}
async function place() {
  const current = ++revision
  await nextTick()
  if (!target.value || !card.value || !item.value) return
  const ok = await invoke<boolean>('place_details', {
    top: target.value.top,
    centerX: target.value.centerX,
    height: card.value.scrollHeight,
  })
  if (current !== revision || !ok) return
  await applySurface()
  if (current === revision) await win.show()
}
onMounted(async () => {
  // 首次创建和快速划过多个图标时，只显示最后仍指向的那一项。
  await listen<RingTarget | null>('ring-target', ({ payload }) => {
    if (!payload) return hide()
    if (!payload.id) return leave()
    clearTimeout(timer)
    if (target.value?.id !== payload.id) {
      news.value = false
      if (viewport.value) viewport.value.scrollTop = 0
    }
    target.value = payload
    void place()
  })
  const observer = new ResizeObserver(() => {
    if (target.value) void place()
  })
  if (card.value) observer.observe(card.value)
  watch(item, (a) => {
    if (!a) hide()
  })
  watch(
    () => prefs.value.glass,
    () => {
      if (target.value) void place()
    },
  )
  await emitTo('floating', 'ring-ready')
})
</script>
<template>
  <div
    ref="viewport"
    class="details-scroll"
    @pointerenter="inside = true"
    @pointerleave="
      () => {
        inside = false
        leave()
      }
    "
  >
    <section class="frame hover-card" ref="card">
      <template v-if="item">
        <div class="row heading">
          <img :src="icon(item.provider)" alt="" class="logo" :class="item.provider" />
          <strong class="clip" :title="t(providers[item.provider])">
            {{ t(providers[item.provider]) }}
          </strong>
          <span v-if="data?.plan" class="plan clip" :title="data.plan">{{ data.plan }}</span>
          <button v-if="showNews" class="link" :aria-expanded="news" @click="news = !news">
            {{ t('公告') }}<ChevronDown aria-hidden="true" />
          </button>
        </div>
        <div v-if="item.name || data?.at" class="row stamp">
          <span v-if="displayName" class="clip" :title="displayName">{{ displayName }}</span>
          <span v-if="data?.at && (!displayName || source !== t('接口数据'))" class="clip source">
            {{ source }}
          </span>
          <time v-if="data?.at" :title="source + ' · ' + new Date(data.at * 1000).toLocaleString()">
            {{ t('更新于') }} {{ clock(data.at) }}
          </time>
        </div>
        <span v-if="issue || !data?.at" class="warning">{{
          issue ? error(issue) : t('等待首次更新')
        }}</span>
        <div v-if="windows.length" class="periods">
          <div
            v-for="(q, i) in windows"
            :key="i"
            class="cycle"
            :class="q.tone"
            :style="{ '--tint-bar': q.tint }"
          >
            <strong>{{ q.name }}</strong>
            <div
              class="gauge"
              role="meter"
              :aria-label="q.name"
              :aria-valuenow="q.remaining"
              :aria-valuetext="q.label"
              :title="q.pace?.remaining"
            >
              <span v-for="(fill, i) in q.fill" :key="i" class="segment">
                <i :style="{ width: fill + '%' }" />
              </span>
              <span v-if="q.pace" class="marker" :style="{ left: q.pace.time + '%' }" />
            </div>
            <div class="between metric">
              <b>{{ q.label }}</b>
              <small>{{ resetText(q.reset) }}</small>
            </div>
            <small
              v-if="q.pace"
              class="pace"
              :class="{ fast: q.pace.delta < 0, slow: q.pace.delta > 0 }"
              :title="q.pace.difference"
            >
              {{ q.pace.label }} · {{ q.pace.remaining }}
            </small>
          </div>
        </div>
        <div v-else-if="data?.at" class="periods balance">
          <div class="between metric">
            <span>{{
              t(
                item.provider === 'openai'
                  ? '可用余额'
                  : data.currency === 'credits'
                    ? '剩余积分'
                    : ['codex', 'claude', 'cursor', 'antigravity'].includes(item.provider)
                      ? '订阅额度'
                      : '账户余额',
              )
            }}</span>
            <b>{{ amount(data, false, item.provider).replace('—', '--') }}</b>
          </div>
          <div v-if="usage.length" class="usage">
            <div v-for="row in usage" :key="row.label">
              <small>{{ row.label }}</small>
              <b v-if="row.tokens != null">{{ tokens(row.tokens) }} Token</b>
              <span v-if="row.cost != null">{{ money(row.cost, data.currency) }}</span>
            </div>
          </div>
        </div>
        <div
          v-if="points"
          class="trend"
          :class="windows[0].tone"
          :style="{ '--tint-bar': windows[0].tint }"
        >
          <div class="between">
            <small>{{ windows[0].name }} · {{ t('剩余额度历史') }}</small>
            <small>{{ windows[0].label }}</small>
          </div>
          <svg
            class="history"
            viewBox="0 0 320 44"
            preserveAspectRatio="none"
            :aria-label="t('剩余额度历史')"
          >
            <polyline
              :points="points"
              stroke="var(--bar-color)"
              stroke-width="2"
              stroke-linejoin="round"
              stroke-linecap="round"
              fill="none"
            />
          </svg>
        </div>
        <div v-if="showNews && (preview || news)" class="reset-news">
          <template v-if="preview">
            <div class="between news-heading">
              <strong class="row"><Ticket aria-hidden="true" />{{ t('重置动态') }}</strong>
              <span>{{ t(preview.countdown ? '已预告' : '社区预测') }}</span>
            </div>
            <div class="forecast">
              <b v-if="preview.countdown">Tibo {{ t('公开重置预告') }}</b>
              <div class="between deadline">
                <strong v-if="preview.countdown">{{ preview.countdown }}</strong>
                <span>{{ preview.time }}</span>
              </div>
            </div>
            <p v-if="excerpt" class="excerpt" :title="excerpt">{{ excerpt }}</p>
            <button v-if="notices.post?.id" class="post-link" @click="openPost">
              <Link aria-hidden="true" />X · {{ t('查看原帖') }}
            </button>
            <span v-if="postError" role="status" class="warning">{{ t('无法打开原帖') }}</span>
          </template>
          <template v-if="news">
            <div v-if="validNews && notices.announced" class="between previous">
              <span class="row"><TicketCheck aria-hidden="true" />{{ t('上次公开重置') }}</span>
              <span>{{ clock(notices.announced) }}</span>
            </div>
            <span v-else-if="!preview">{{ t('公开重置动态暂不可用') }}</span>
            <small>{{ t('社区动态，不代表个人额度到账') }}</small>
          </template>
        </div>
      </template>
    </section>
  </div>
</template>
<style scoped>
/* 原生窗口按工作区限高，内部卡片始终保留完整高度供定位和内容变化测量。 */
.details-scroll {
  max-height: 100%;
  overflow-y: auto;
  scrollbar-width: none;
  border-radius: 8px;
}
.hover-card {
  height: auto;
  min-height: 1px;
  padding: 18px 20px;
  gap: 14px;
  font-variant-numeric: tabular-nums;
  font-size: 14px;
  line-height: 20px;
  overflow-wrap: anywhere;
  --divider: var(--stroke);
}
[data-theme='dark'] .hover-card {
  --green: #20dfa0;
  --warn: #ffba52;
  --red: #ff6e65;
  background: rgb(31 32 36 / calc(0.7 + 0.3 * var(--surface-alpha)));
}
.heading {
  gap: 10px;
}
.heading strong {
  font-size: 18px;
  line-height: 24px;
  flex: 1;
}
.logo {
  width: 24px;
  height: 24px;
}
.plan {
  background: var(--control);
  border-radius: 12px;
  padding: 2px 10px;
  font-size: 13px;
  line-height: 18px;
  font-weight: 600;
  max-width: 42%;
}
.link {
  height: 23px;
  gap: 3px;
  padding: 0 4px;
  color: var(--sub);
  font-size: 13px;
}
.link svg {
  width: 13px;
  height: 13px;
}
.link[aria-expanded='true'] svg {
  transform: rotate(180deg);
}
.stamp,
small {
  color: var(--muted);
  font-size: 13px;
  line-height: 18px;
}
.stamp {
  gap: 0;
  margin-top: -8px;
  padding-bottom: 12px;
  border-bottom: 1px solid var(--divider);
}
.stamp > * + *::before {
  content: '·';
  margin: 0 6px;
}
.stamp time {
  white-space: nowrap;
}
.stamp .source {
  flex-shrink: 0;
  max-width: 42%;
}
.periods,
.cycle {
  display: grid;
  gap: 14px;
  grid-template-columns: minmax(0, 1fr);
}
.cycle {
  gap: 7px;
}
.cycle strong,
.metric b {
  font-size: 16px;
}
.metric b,
.trend small:last-child {
  flex-shrink: 0;
}
.metric small {
  text-align: right;
}
.gauge {
  position: relative;
  display: flex;
  gap: 3px;
  height: 9px;
}
.segment {
  flex: 1;
  background: var(--track);
  border-radius: 3px;
  overflow: hidden;
}
.segment i {
  display: block;
  height: 100%;
  background: var(--bar-color);
}
.marker {
  position: absolute;
  width: 2px;
  inset-block: -4px;
  transform: translateX(-50%);
  border-radius: 1px;
  background: var(--value);
  box-shadow: 0 0 0 1px #0002;
}
.normal {
  --bar-color: var(--tint-bar);
}
.low {
  --bar-color: var(--warn);
}
.empty-quota {
  --bar-color: var(--red);
}
.stale {
  --bar-color: var(--muted);
}
.cycle:not(.normal) .metric b {
  color: var(--bar-color);
}
.pace {
  margin-top: -4px;
  font-size: 14px;
}
.fast,
.warning {
  color: var(--warn);
}
.slow {
  color: var(--green);
}
.warning {
  line-height: 19px;
  font-size: 13px;
}
.balance .metric b {
  font-size: 20px;
  line-height: 25px;
  flex-shrink: 1;
  text-align: right;
}
.trend,
.usage,
.reset-news {
  padding-top: 12px;
  border-top: 1px solid var(--divider);
}
.usage {
  display: flex;
  gap: 14px;
}
.usage > div {
  flex: 1;
  display: grid;
  align-content: start;
  gap: 3px;
  color: var(--sub);
}
.usage b {
  font-size: 16px;
}
.history {
  display: block;
  margin-top: 6px;
  width: 100%;
  height: 44px;
  border-radius: 9px;
  background: var(--control);
}
.reset-news {
  display: grid;
  gap: 12px;
}
.news-heading,
.deadline strong {
  color: var(--warn);
  font-weight: 600;
  font-size: 14px;
  line-height: 20px;
}
.news-heading strong,
.forecast b {
  font-size: 16px;
  line-height: 22px;
}
.news-heading svg {
  width: 22px;
  height: 22px;
  color: var(--warn);
}
.forecast {
  display: grid;
  gap: 5px;
}
.deadline {
  flex-wrap: wrap;
  color: var(--sub);
}
.excerpt {
  display: -webkit-box;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 2;
  overflow: hidden;
  overflow-wrap: anywhere;
  text-wrap: balance;
  color: var(--muted);
  font-size: 13px;
  line-height: 19px;
}
.post-link {
  justify-self: start;
  padding: 0;
  height: 20px;
  gap: 8px;
  color: var(--muted);
  font-size: 13px;
  font-weight: 600;
}
.post-link:hover:not(:disabled) {
  background: transparent;
  color: var(--value);
  text-decoration: underline;
}
.previous svg {
  color: var(--green);
}
</style>
