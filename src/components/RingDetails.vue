<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue'
import { ChevronDown, Link, Ticket, TicketCheck } from '@lucide/vue'
import RingRecent from './RingRecent.vue'
import RingIcon from './RingIcon.vue'
import { useAccountSpeed } from '../accountSpeed'
import type { RatePoint } from '../tokenRate'
import { invoke } from '@tauri-apps/api/core'
import { listen, emitTo } from '@tauri-apps/api/event'
import { languageTag, t } from '../i18n'
import { reducedMotion } from '../appearance'
import { edgeFade } from '../railMotion'
import { bubbleOutline, type Bubble, type RingTarget } from '../railGeometry'
import type { Quota } from '../types'
import {
  amount,
  applySurface,
  dark,
  error,
  nativeMaterial,
  providers,
  notices,
  now,
  prefs,
  railItems,
  status,
} from '../state'
import {
  clock,
  compactQuotas,
  currentMetrics,
  money,
  quotaPercent,
  quotaName,
  tone,
  resetCountdown,
  ringLevel,
  ringTint,
  tokens,
} from '../metrics'

const viewport = ref<HTMLElement>()
const card = ref<HTMLElement>()
const body = ref<HTMLElement>()
const bubble = ref<Bubble>()
const outline = computed(() => bubble.value ? bubbleOutline(bubble.value) : [])
const target = ref<RingTarget>()
const pinned = ref(false)
const item = computed(() => railItems.value.find((a) => a.id === target.value?.id))
const rateSink = { onRate: null as ((points: RatePoint[]) => void) | null }
const { lastSpeed, live } = useAccountSpeed(item, rateSink)
const localProvider = computed(() => {
  const a = item.value
  if (a?.revision && ['codex', 'claude'].includes(a.provider) && !prefs.value.disabled_clients?.includes(a.provider))
    return a.provider
})
// 桌面悬停时遮住邮箱用户名，账户设置仍保留完整名称以便区分。
const displayName = computed(() => item.value?.name.replace(/^([^@\s])[^@\s]*@/, '$1***@'))
const snapshot = computed(() => status(item.value))
const data = computed(() => snapshot.value?.data)
const level = computed(() => item.value && prefs.value.ring_auto_fold && prefs.value.ring_fold_quota
  ? ringLevel(item.value.id, data.value) : undefined)
const resetting = ref(false)
const resetMessage = ref('')
watch([item, () => data.value?.at], () => { resetMessage.value = '' })
async function resetLevel() {
  const account = item.value
  const at = data.value?.at
  if (!account || !at || resetting.value) return
  resetting.value = true
  try {
    await invoke('reset_ring_balance', { id: account.id, revision: account.revision, at })
    if (item.value === account && data.value?.at === at) resetMessage.value = '已重置'
  } catch {
    if (item.value === account && data.value?.at === at) resetMessage.value = '保存失败，请重试'
  } finally {
    resetting.value = false
  }
}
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
    return { reference, countdown, time: t('{time} 前').replace('{time}', clock(reference)) }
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
  const current = now.value / 1000
  const start = q.reset - q.minutes * 60
  if (current < start || current >= q.reset || data.value.at < start) return
  // 公开预告只缩短周额度的预估周期，起点和个人重置时间仍以平台数据为准。
  const reference = q.minutes === 10080 && showNews.value ? preview.value?.reference : undefined
  const end = reference && reference < q.reset ? reference : q.reset
  const time = ((end - current) * 100) / (end - start)
  const delta = Number((q.remaining - time).toFixed(1))
  const note = end < q.reset ? t('（按预告）') : ''
  return {
    time,
    delta,
    note,
    label: t(delta < 0 ? '消耗偏快' : delta > 0 ? '消耗偏慢' : '消耗均衡'),
    expected: t('匀速使用应剩 {remaining}').replace('{remaining}', quotaPercent(time)) + note,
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
      tint: ringTint(item.value?.id, q) ||
        (prefs.value.ring_follow_theme === false
          ? prefs.value.ring_color
          : item.value?.provider === 'codex' ? 'var(--codex-meter)' : 'var(--accent)'),
      pace: pace(q),
      // 每一格独立计算填充率，分隔缝不会吞掉小数部分。
      fill: Array.from({ length: count }, (_, i) =>
        Math.min(100, Math.max(0, q.remaining * count - i * 100)),
      ),
      label: t('剩余 {remaining}%').replace('{remaining}', quotaPercent(q.remaining).slice(0, -1)),
    }
  }),
)
// 对齐 Edge Dock 的双周期行，单周期和多模型的长名称仍占满整行。
const paired = computed(() =>
  windows.value.length === 2 && windows.value[0].title === '5h' && compactQuotas(windows.value).length === 2,
)
const usage = computed(() => {
  const metrics = currentMetrics(data.value)
  return [
    { label: t('今日'), cost: metrics.today_cost, tokens: metrics.today_tokens },
    { label: t('本月'), cost: metrics.month_cost, tokens: metrics.month_tokens },
  ].filter((r, i) => (i === 0 || !lastSpeed.value) && (r.cost != null || r.tokens != null))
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
  return resetCountdown(seconds)
}
let timer = 0
let inside = false
let revision = 0
let leaveTicket = 0
let shownId: string | undefined
let measuredHeight = 0
let motion: Animation | undefined
let exiting = false
// Win10 或远程桌面回退到基础背景时，直接显示正文，避免隐藏窗口的淡入停在透明首帧。
const animateCard = computed(() => nativeMaterial.value !== 'basic' && !reducedMotion.value)
function stopMotion() {
  if (motion) {
    motion.onfinish = null
    motion.cancel()
  }
  motion = undefined
  exiting = false
}
watch(reducedMotion, (reduce) => {
  if (!reduce) return
  if (exiting) hide(true)
  else {
    stopMotion()
    if (target.value && !pinned.value) void place()
  }
})
function keep() {
  leaveTicket++
  clearTimeout(timer)
}
async function pin(value: boolean) {
  keep()
  stopMotion()
  pinned.value = value
  try {
    await invoke('set_ring_details', { mode: value ? 'pinned' : 'preview', velocity: !!rateSink.onRate })
  } catch {
    if (value && pinned.value) hide()
  }
  if (!value && !inside && target.value) leave()
}
function hide(immediate = false) {
  if (exiting && !immediate) return
  const ticket = ++revision
  keep()
  pinned.value = false
  inside = false
  const finish = () => {
    // 新账户或重新进入卡片时撤销旧退场，不能让迟到的回调隐藏新内容。
    if (ticket !== revision) return
    stopMotion()
    shownId = undefined
    target.value = undefined
    news.value = false
    postError.value = false
    void invoke('set_ring_details', { mode: 'hidden' })
  }
  if (immediate || !shownId || !animateCard.value || !card.value?.animate) return finish()
  stopMotion()
  try {
    motion = edgeFade(card.value, false)
    exiting = true
    motion.onfinish = finish
  } catch {
    finish()
  }
}
function enter() {
  if (exiting) {
    revision++
    stopMotion()
  }
  inside = true
  keep()
}
function leave() {
  if (pinned.value || inside || !target.value) return
  keep()
  const ticket = leaveTicket
  // 只在离开后检查两窗之间的空隙，旧的检查不能收起刚切换的账户。
  timer = window.setTimeout(async () => {
    const crossing = await invoke<boolean>('ring_corridor').catch(() => false)
    if (ticket !== leaveTicket || inside || pinned.value) return
    if (crossing) leave()
    else hide()
  }, 400)
}
function escape(e: KeyboardEvent) {
  if (e.key === 'Escape' && target.value) hide()
}
function cardClick(e: MouseEvent) {
  if (!(e.target as HTMLElement).closest('button, a, input, select')) void pin(!pinned.value)
}
async function place() {
  if (exiting) return
  const current = ++revision
  await nextTick()
  if (current !== revision || !target.value || !card.value || !body.value || !item.value) return
  measuredHeight = body.value.scrollHeight
  const placement = await invoke<Bubble | false>('place_details', {
    top: target.value.top,
    centerX: target.value.centerX,
    height: measuredHeight,
    animate: !!shownId && shownId !== target.value.id && !pinned.value && animateCard.value,
  }).catch(() => undefined)
  if (current !== revision) return
  if (!placement) return hide(true)
  bubble.value = placement
  await applySurface(outline.value)
  if (current !== revision || pinned.value) return
  const id = target.value.id
  // 原版 edge-dock-card-in 只在换账户时播放，刷新额度和重复定位不重播。
  let incoming: Animation | undefined
  if (shownId !== id && animateCard.value && card.value.animate) {
    stopMotion()
    try {
      incoming = shownId
        ? card.value.animate([{ opacity: 0, transform: 'translateY(3px)' }, { opacity: 1, transform: 'none' }],
          { id: 'edge-card-switch', duration: 160, easing: 'ease-out', fill: 'backwards' })
        : edgeFade(card.value, true)
      motion = incoming
      incoming.pause()
    } catch {
      // 动效异常不能阻断后面的原生显窗命令。
      stopMotion()
    }
  }
  try {
    await invoke('set_ring_details', { mode: 'preview', velocity: !!rateSink.onRate })
  } catch {
    if (current === revision) hide(true)
    return
  }
  if (current !== revision) {
    // 旧预览的响应可能晚于强制收起，只有当前没有新目标时才补发隐藏。
    if (!target.value) void invoke('set_ring_details', { mode: 'hidden' })
    return
  }
  shownId = id
  void emitTo('floating', 'ring-shown', id)
  if (incoming && motion === incoming) {
    incoming.onfinish = () => {
      if (motion === incoming) motion = undefined
    }
    try { incoming.play() } catch { stopMotion() }
  }
}
onMounted(async () => {
  window.addEventListener('keydown', escape)
  await listen<RatePoint[]>('dashboard-rate', ({ payload }) => rateSink.onRate?.(payload))
  // 首次创建和快速划过多个图标时，只显示最后仍指向的那一项。
  await listen<RingTarget | null>('ring-target', ({ payload }) => {
    if (!payload) return hide(true)
    if (pinned.value) {
      // 固定时保留原卡，不让细环误认为预览丢失而再次唤醒。
      if (payload.id) void emitTo('floating', 'ring-shown', payload.id)
      return
    }
    if (!payload.id) return leave()
    keep()
    if (exiting || target.value?.id !== payload.id) stopMotion()
    if (target.value?.id !== payload.id) {
      news.value = false
      if (viewport.value) viewport.value.scrollTop = 0
    }
    target.value = payload
    void place()
  })
  watch(item, (a) => {
    if (!a && target.value) hide(true)
  })
  watch(
    [() => prefs.value.glass, () => prefs.value.windows_backdrop, () => prefs.value.transparent, dark],
    () => {
      if (target.value) void place()
    },
  )
  await emitTo('floating', 'ring-ready')
})
watch(body, (node, _, cleanup) => {
  if (!node) return
  const observer = new ResizeObserver(() => {
    // 换账户时已测量过相同高度，重复定位会在第一帧把原生弹簧直接推到终点。
    if (target.value && node.scrollHeight !== measuredHeight) void place()
  })
  observer.observe(node, { box: 'border-box' })
  cleanup(() => observer.disconnect())
})
onUnmounted(() => {
  revision++
  stopMotion()
  keep()
  window.removeEventListener('keydown', escape)
})
</script>
<template>
  <div
    ref="card"
    class="hover-card"
    :class="[bubble?.side ?? 'right', { pinned }]"
    @click="cardClick"
    @pointerenter="enter"
    @pointerleave="
      () => {
        inside = false
        leave()
      }
    "
  >
    <svg class="bubble-rim" viewBox="0 0 1 1" preserveAspectRatio="none" aria-hidden="true">
      <polygon :points="outline.join(' ')" vector-effect="non-scaling-stroke" />
    </svg>
    <div ref="viewport" class="details-scroll">
      <section v-if="item" class="details-body" ref="body">
        <div class="row heading">
          <RingIcon :account="item" />
          <strong class="clip" :title="t(providers[item.provider])">
            {{ t(providers[item.provider]) }}
          </strong>
          <span v-if="!displayName && data?.plan" class="plan clip" :title="data.plan">{{ data.plan }}</span>
          <div class="row actions">
            <button v-if="showNews" class="link" :aria-expanded="news" @click="news = !news">
              {{ t('公告') }}<ChevronDown aria-hidden="true" />
            </button>
            <button class="fix" :aria-pressed="pinned" :title="pinned ? t('按 Esc 收起') : t('点击卡片固定')"
              @click="pin(!pinned)">{{ t(pinned ? '取消固定' : '固定') }}</button>
            <button class="dismiss" :aria-label="t('收起详情')" @click="hide()">×</button>
          </div>
        </div>
        <div v-if="displayName" class="between identity">
          <span class="clip" :title="displayName">{{ displayName }}</span>
          <span v-if="data?.plan" class="plan clip" :title="data.plan">{{ data.plan }}</span>
        </div>
        <div v-if="data?.at" class="row stamp">
          <span class="clip source">{{ source }}</span>
          <time :title="source + ' · ' + new Date(data.at * 1000).toLocaleString()">
            {{ t('更新于') }} {{ clock(data.at) }}
          </time>
        </div>
        <span v-if="issue || !data?.at" class="warning">{{
          issue ? error(issue) : t('等待首次更新')
        }}</span>
        <div v-if="windows.length" class="periods" :class="{ paired }">
          <div
            v-for="(q, i) in windows"
            :key="i"
            class="cycle"
            :class="q.tone"
            :style="{ '--tint-bar': q.tint }"
          >
            <div class="between metric">
              <strong :title="q.name">{{ q.name }}</strong>
              <b>{{ q.label }}</b>
            </div>
            <div
              class="gauge"
              role="meter"
              :aria-label="q.name"
              :aria-valuenow="q.remaining"
              :aria-valuetext="q.label"
              :title="q.pace?.expected"
            >
              <span v-for="(fill, i) in q.fill" :key="i" class="segment">
                <i :style="{ width: fill + '%' }" />
              </span>
              <span v-if="q.pace" class="marker" :style="{ left: q.pace.time + '%' }" />
            </div>
            <small class="reset" :title="q.reset ? clock(q.reset) : undefined">
              {{ resetText(q.reset) }}
              <time v-if="q.reset && !paired">{{ clock(q.reset) }}</time>
            </small>
            <small
              v-if="q.pace"
              class="pace"
              :class="{ fast: q.pace.delta < 0, slow: q.pace.delta > 0 }"
              :title="q.pace.expected + ' · ' + q.pace.difference"
            >
              {{ q.pace.label }}{{ paired ? q.pace.note : ' · ' + q.pace.expected }}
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
          <div v-if="level" class="between water-reference">
            <small>{{ t(level.custom ? '自定义上限' : !level.official ? '满水位参考'
              : item.provider === 'workbuddy' ? '套餐基础积分总量' : '积分总量') }}
              {{ level.full > 0 ? money(level.full, data.currency) : '—' }}
            </small>
            <button v-if="!level.official && !level.custom" class="link" :title="t('将当前余额设为满水位')"
              :disabled="resetting || !!issue || snapshot?.loading || !(data.balance && data.balance > 0)"
              @click.stop="resetLevel">{{ t('重置水位') }}</button>
          </div>
          <small v-if="level && resetMessage" role="status">{{ t(resetMessage) }}</small>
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
        <RingRecent v-if="localProvider || usage.length || lastSpeed" :key="item.id" :provider="localProvider"
          :speed="lastSpeed" :live="live" @opened="hide(true)">
          <template v-if="usage.length && data" #default>
            <div v-for="row in usage" :key="row.label">
              <small>{{ row.label }}</small>
              <template v-if="row.tokens != null">
                <b :title="row.tokens.toLocaleString(languageTag) + ' Token'">{{ tokens(row.tokens) }}</b>
                <span v-if="row.cost != null">{{ money(row.cost, data.currency) }}</span>
              </template>
              <b v-else>{{ money(row.cost, data.currency) }}</b>
            </div>
          </template>
        </RingRecent>
      </section>
    </div>
  </div>
</template>
<style scoped>
/* 尖角不参与正文测量，长内容在轮廓内滚动。 */
.hover-card {
  position: relative;
  display: flex;
  flex-direction: column;
  max-height: 100%;
  font-family: var(--ui-font, Consolas, 'Microsoft YaHei UI', monospace);
  font-variant-numeric: tabular-nums;
  font-size: 11px;
  line-height: 15px;
  overflow-wrap: anywhere;
  --codex-meter: #429aa4;
  --divider: linear-gradient(to right, transparent, var(--line) 22% 78%, transparent);
}
.hover-card.right { padding-right: 12px; }
.hover-card.left { padding-left: 12px; }
.hover-card.top { padding-top: 12px; }
.hover-card.bottom { padding-bottom: 12px; }
.bubble-rim {
  position: absolute;
  inset: .5px;
  width: calc(100% - 1px);
  height: calc(100% - 1px);
  pointer-events: none;
  fill: var(--rail);
  stroke: var(--line);
  stroke-linejoin: round;
}
:root[data-material='glass'] .bubble-rim {
  fill: rgb(var(--surface-tint) / calc(1 - (1 - var(--surface-alpha)) * (1 - var(--strength))));
}
.pinned .bubble-rim { stroke: var(--link); }
.details-scroll {
  position: relative;
  overflow-y: auto;
  scrollbar-width: none;
  overscroll-behavior: contain;
  border-radius: 18px;
}
.details-body {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 12px 14px 10px;
}
:root[data-theme='light'] .hover-card { --codex-meter: #78bdc6; }
:root[data-theme='dark']:not([data-palette], [data-preset='classic']) .hover-card {
  --track: #ffffff16;
  --line: #ffffff20;
  --muted: #aeb6c1;
}
.heading { gap: 6px; height: 16px; }
.actions { gap: 3px; flex: none; }
/* 指针离开时只留套餐，操作项在移入、键盘聚焦或固定后出现，不改变窗口高度。 */
.hover-card:not(:hover, :focus-within, .pinned) .actions {
  position: absolute;
  right: 14px;
  opacity: 0;
}
.heading button { flex: none; height: 21px; }
.heading strong {
  flex: 1;
  font-size: 12px;
  font-weight: 500;
}
.logo { width: 13px; height: 13px; }
.fix, .dismiss {
  color: var(--muted);
  padding: 0 5px;
  font-size: 11px;
  border-radius: 6px;
}
.fix { background: var(--control); }
.fix[aria-pressed='true'] { color: var(--link); background: var(--tint); }
.dismiss { padding: 0; width: 19px; font-size: 18px; }
.plan {
  color: var(--muted);
  font-size: 10.5px;
  max-width: 38%;
}
.heading .plan { flex: 0 1 auto; }
.identity .plan { flex-shrink: 0; }
.link {
  gap: 2px;
  padding: 0 3px;
  color: var(--muted);
  font-size: 11px;
}
.link svg { width: 13px; height: 13px; }
.link[aria-expanded='true'] svg { transform: rotate(180deg); }
.identity { margin-top: -6px; font-weight: 500; }
.stamp, small {
  color: var(--muted);
  font-size: 10px;
  line-height: 13px;
}
.stamp { gap: 0; margin-top: -8px; }
.stamp time { white-space: nowrap; }
.stamp time::before { content: '·'; margin: 0 5px; }
.periods, .cycle {
  display: grid;
  gap: 10px;
  grid-template-columns: minmax(0, 1fr);
}
.paired { grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 9px 12px; }
.cycle { gap: 4px; align-content: start; }
/* 外语或较大百分比换行时，两边进度条和重置提示仍在同一水平线上。 */
.paired .cycle { grid-row: span 3; grid-template-rows: subgrid; }
.paired:has(.pace) .cycle { grid-row: span 4; }
.metric { gap: 4px; flex-wrap: wrap; }
.cycle strong { color: var(--sub); font-weight: 400; }
.metric b { font-weight: 500; white-space: nowrap; margin-left: auto; }
.paired .metric { font-size: 10px; }
.reset { display: flex; justify-content: space-between; gap: 4px; flex-wrap: wrap; }
.reset time { white-space: nowrap; }
.gauge { position: relative; display: flex; gap: 2px; height: 6px; }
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
  border-radius: inherit;
}
.marker {
  position: absolute;
  width: 2px;
  inset-block: -2px;
  transform: translateX(-50%);
  border-radius: 1px;
  background: var(--value);
  box-shadow: 0 0 0 1px #0002;
}
.normal { --bar-color: var(--tint-bar); }
.normal .segment { background: color-mix(in srgb, var(--bar-color) 20%, transparent); }
.paired .normal:last-child .segment i { opacity: .72; }
.low { --bar-color: var(--warn); }
.empty-quota { --bar-color: var(--red); }
.stale { --bar-color: var(--muted); }
.cycle:not(.normal) .metric b { color: var(--bar-color); }
.pace { margin-top: -2px; }
.fast, .warning { color: var(--warn); }
.slow { color: var(--green); }
.balance .metric b {
  font-size: 15px;
  line-height: 20px;
  white-space: normal;
  text-align: right;
}
.water-reference { flex-wrap: wrap; gap: 4px; }
.water-reference button { padding: 0; height: 22px; font-size: 11px; }
.trend, .reset-news, .hover-card :deep(.recent) {
  padding-top: 9px;
  background: var(--divider) no-repeat top / 100% 1px;
}
.hover-card :deep(.usage) {
  display: grid;
  grid-auto-flow: column;
  grid-auto-columns: minmax(0, 1fr);
  gap: 8px;
}
.hover-card :deep(.usage > div) {
  min-width: 0;
  display: grid;
  align-content: start;
  padding: 7px 9px;
  border-radius: 9px;
  gap: 2px;
  color: var(--muted);
  font-size: 10px;
  line-height: 12px;
  background: color-mix(in srgb, var(--value) 5%, transparent);
}
.hover-card :deep(.usage b) {
  font: 650 12px/16px var(--display-font, 'Segoe UI', 'Microsoft YaHei UI', sans-serif);
  letter-spacing: -.01em;
}
.hover-card :deep(.usage span) { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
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
  gap: 5px;
}
.news-heading,
.deadline strong {
  color: var(--warn);
  font-weight: 600;
  font-size: 11px;
}
.news-heading strong {
  font-size: 12px;
  line-height: 16px;
  gap: 4px;
}
.news-heading svg {
  width: 15px;
  height: 15px;
  color: var(--warn);
}
.forecast {
  display: grid;
  gap: 2px;
}
.deadline {
  flex-wrap: wrap;
  color: var(--sub);
  font-size: 10px;
}
.excerpt {
  display: -webkit-box;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 2;
  overflow: hidden;
  overflow-wrap: anywhere;
  text-wrap: balance;
  color: var(--muted);
  font-size: 11px;
  line-height: 16px;
}
.post-link {
  justify-self: start;
  padding: 0;
  height: 20px;
  gap: 5px;
  color: var(--muted);
  font-size: 11px;
  font-weight: 500;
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
