<script setup lang="ts">
import { computed, nextTick, onMounted, ref, watch } from 'vue'
import { ChevronDown, Link, Ticket, TicketCheck } from '@lucide/vue'
import { invoke } from '@tauri-apps/api/core'
import { listen, emitTo } from '@tauri-apps/api/event'
import { getCurrentWindow } from '@tauri-apps/api/window'
import { languageTag, t } from '../i18n'
import type { RingTarget } from '../railGeometry'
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
import { clock, money, quotaPercent, quotaName, tone, compactQuotas, resetCountdown } from '../metrics'

const win = getCurrentWindow()
const card = ref<HTMLElement>()
const target = ref<RingTarget>()
const item = computed(() => railItems.value.find((a) => a.id === target.value?.id))
const snapshot = computed(() => status(item.value))
const data = computed(() => snapshot.value?.data)
const windows = computed(() => compactQuotas(data.value?.windows || []))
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
const title = computed(() =>
  item.value ? providers[item.value.provider] + (item.value.name ? ' · ' + item.value.name : '') : '',
)
const points = computed(() => {
  // 旧版只绘制当前主额度窗口自带的历史，本机定时采样只用于预测。
  const samples = windows.value[0]?.remaining_history
  if (!samples || samples.length < 2) return ''
  return samples
    .map((pct, i) => 6 + (i * 316) / (samples.length - 1) + ',' + (4 + (100 - pct) * 0.3))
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
    if (target.value?.id !== payload.id) news.value = false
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
  <section
    class="frame hover-card"
    :class="{ 'with-news': showNews && preview }"
    ref="card"
    @pointerenter="inside = true"
    @pointerleave="
      () => {
        inside = false
        leave()
      }
    "
  >
    <template v-if="item">
      <div class="row heading">
        <img :src="icon(item.provider)" alt="" class="logo" :class="item.provider" />
        <strong
          class="clip"
          :title="data?.at ? new Date(data.at * 1000).toLocaleString() + ' · ' + source : title"
          >{{ title }}</strong
        >
        <span v-if="data?.plan" class="plan clip" :title="data.plan">{{ data.plan }}</span>
        <button v-if="showNews" class="link" :aria-expanded="news" @click="news = !news">
          {{ t('公告') }}<ChevronDown aria-hidden="true" />
        </button>
      </div>
      <span v-if="!data?.at">--</span>
      <span v-if="issue || !data?.at" class="warning">{{
        issue ? error(issue) : t('等待首次更新')
      }}</span>
      <div v-if="data?.at" class="stamp">{{ source }} · {{ clock(data.at) }}</div>
      <div v-if="windows.length" class="periods" :class="{ single: windows.length === 1 && !points }">
        <div v-for="q in windows" :key="q.title" class="cycle" :class="tone(q, !!issue)">
          <div class="between metric">
            <span>{{ quotaName(q.title) }}</span>
            <b>{{
              t('剩余 {remaining}%').replace('{remaining}', quotaPercent(q.remaining).slice(0, -1))
            }}</b>
          </div>
          <div class="gauge"><i :style="{ width: q.remaining + '%' }" /></div>
          <small>{{ resetText(q.reset) }}</small>
        </div>
      </div>
      <div v-else-if="data?.at" class="periods">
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
        <div v-if="['mimo', 'deepseek', 'nayuto'].includes(item.provider)" class="between metric">
          <span>{{ t('今日使用金额') }}</span
          ><b>{{ money(data.metrics.today_cost, data.currency) }}</b>
        </div>
      </div>
      <template v-if="points">
        <small>{{ quotaName(windows[0].title) }} · {{ t('剩余额度历史') }}</small>
        <svg
          class="history"
          viewBox="0 0 328 38"
          preserveAspectRatio="none"
          :aria-label="t('剩余额度历史')"
        >
          <polyline :points="points" stroke="var(--accent)" stroke-width="2" fill="none" />
        </svg>
      </template>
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
</template>
<style scoped>
.hover-card {
  height: auto;
  min-height: 1px;
  padding: 14px 16px;
  gap: 9px;
  --divider: #6a6a6a52;
  --secondary: #b4b4ba;
  --chip: #ffffff14;
  --history: #20304a;
  line-height: 16px;
}
[data-theme='light'] .hover-card {
  --divider: #90949b52;
  --secondary: #535a66;
  --chip: #ffffff73;
  --history: #e9f1ff;
  --green: #087a4a;
}
.heading {
  height: 24px;
  gap: 9px;
}
.heading strong {
  font-size: 16px;
  line-height: 24px;
  flex: 1;
  color: inherit;
}
.logo {
  width: 24px;
  height: 24px;
}
.plan {
  background: var(--chip);
  border-radius: 9px;
  padding: 3px 10px;
  line-height: 18px;
  font-weight: 600;
  max-width: 146px;
  min-width: 65px;
  text-align: center;
}
.link {
  height: 23px;
  gap: 3px;
  padding: 0 4px;
  min-width: 41px;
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
  color: var(--secondary);
  font-size: 12px;
  white-space: pre-wrap;
}
.stamp {
  border-bottom: 1px solid var(--divider);
  padding: 0 2px 8px;
}
.periods,
.cycle {
  display: grid;
  gap: 14px;
  min-width: 0;
  grid-template-columns: minmax(0, 1fr);
}
.cycle {
  gap: 4px;
}
.metric {
  font-size: 13px;
  font-weight: 600;
  line-height: 18px;
  min-height: 24px;
}
.metric span {
  overflow-wrap: anywhere;
}
.metric b {
  font-size: 18px;
  line-height: 23px;
  white-space: nowrap;
  color: inherit;
}
.cycle .metric {
  min-height: 23px;
}
.single .metric,
.single .metric b {
  min-height: 20px;
  line-height: 20px;
}
.gauge {
  height: 6px;
  background: var(--divider);
  border-radius: 3px;
  overflow: hidden;
}
.gauge i {
  display: block;
  background: var(--green);
  height: 100%;
  border-radius: inherit;
}
.low .gauge i {
  background: var(--warn);
}
.stale .gauge i {
  background: var(--muted);
}
.warning,
.low .metric b {
  color: var(--warn);
}
.empty-quota .metric b {
  color: var(--red);
}
.stale .metric b {
  color: var(--muted);
}
.history {
  width: 100%;
  height: 38px;
  border-radius: 6px;
  background: var(--history);
  display: block;
}
.with-news {
  padding: 18px 22px;
}
[data-theme='dark'] .with-news {
  --divider: #ffffff38;
  --secondary: #b5b6bc;
  --warn: #ffb45d;
  --green: #65e8ae;
  background: rgb(9 10 12 / calc(0.7 + 0.3 * var(--surface-alpha)));
}
.with-news .heading strong {
  font-size: 19px;
}
.with-news .stamp {
  margin: -5px 0 5px;
  padding: 0;
  border: 0;
}
.with-news .link {
  color: var(--sub);
}
.with-news .cycle {
  grid-template-columns: auto minmax(0, 1fr);
  align-items: center;
  gap: 7px 10px;
}
.with-news .cycle .metric {
  display: contents;
  font-size: 15px;
}
.with-news .cycle .metric span,
.with-news .gauge {
  grid-column: 1 / -1;
}
.with-news .gauge {
  grid-row: 2;
  height: 8px;
  border-radius: 4px;
}
.with-news .cycle .metric b {
  grid-row: 3;
  font-size: 15px;
  line-height: 20px;
}
.with-news .cycle small {
  text-align: right;
}
.reset-news {
  display: grid;
  gap: 12px;
  margin-top: 6px;
  padding-top: 16px;
  border-top: 1px solid var(--divider);
  font-variant-numeric: tabular-nums;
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
  color: var(--secondary);
  font-size: 13px;
  line-height: 19px;
}
.post-link {
  justify-self: start;
  padding: 0;
  height: 20px;
  gap: 8px;
  color: var(--secondary);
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
