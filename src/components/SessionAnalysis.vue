<script setup lang="ts">
import { computed, onMounted, ref, shallowRef, watch } from 'vue'
import { invoke } from '@tauri-apps/api/core'
import { X, ChevronLeft, ChevronRight, ArrowDownWideNarrow } from '@lucide/vue'
import { formatNumber as number, t, languageTag } from '../i18n'
import { icon, local } from '../state'
import SessionRequest from './SessionRequest.vue'
import SessionList from './SessionList.vue'
import type { UsageRelation } from '../types'
import { sessionTime as time, type SessionPage, type SessionSelection } from '../sessions'

const props = defineProps<{
  selection: SessionSelection
  relations: UsageRelation[]
  range: { start: string; end: string }
  date: string
  lastScan: number
  snapshotId?: number
}>()
const emit = defineEmits<{ close: [] }>()
const dialog = ref<HTMLDialogElement>()
const scroll = ref<HTMLElement>()
const current = shallowRef<SessionSelection | undefined>(props.selection.session_key ? props.selection : undefined)
const fromList = !props.selection.session_key
const page = ref(0)
const grouped = ref(false)
const byTokens = ref(true)
const expanded = ref<number>()
const turnPage = ref(0)
const loading = ref(false)
const data = shallowRef<SessionPage>()
const context = computed(() => data.value?.context)
const failed = ref(false)
const retry = ref(0)
const pages = computed(() => Math.ceil((grouped.value ? data.value?.exchange_count ?? 0 : data.value?.available.calls ?? 0) / 50))
const entries = computed(() => grouped.value ? data.value?.exchanges : data.value?.records)
const largest = computed(() => data.value?.exchanges.reduce((n, ex) => Math.max(n, ex.total), 1) ?? 1)
function expand(id?: number) {
  expanded.value = id === expanded.value ? undefined : id
  turnPage.value = 0
}
function back() {
  if (!fromList || !current.value) return dialog.value?.close()
  current.value = undefined
  data.value = undefined
  grouped.value = false
  page.value = 0
  expand()
}
watch([page, grouped, byTokens], () => {
  expand()
  if (scroll.value) scroll.value.scrollTop = 0
})
watch([grouped, byTokens], () => { page.value = 0 })
const breakdown = computed(() => {
  if (!data.value) return []
  const { breakdown: b, totals } = data.value
  return [
    [t('未缓存输入'), number(b.uncached)], [t('读缓存'), number(b.read)], [t('写缓存'), number(b.write)],
    [t('输出'), number(totals.output)], [t('其中推理'), number(b.reasoning)],
    [t('缓存命中率'), b.hit_rate == null ? '—' : (100 * b.hit_rate).toFixed(1) + '%'],
  ]
})
onMounted(() => dialog.value?.showModal())
watch([current, page, grouped, byTokens, expanded, turnPage, () => props.snapshotId ?? props.lastScan, () => props.range, retry], async (_, __, onCleanup) => {
  if (!current.value) return
  let active = true
  onCleanup(() => { active = false })
  failed.value = false
  loading.value = true
  const { provider, session_key, project_key, model } = current.value
  try {
    const result = await invoke<SessionPage>('dashboard_session', {
      lastScan: props.lastScan, snapshotId: props.snapshotId,
      filter: { ...props.range, provider, session_key, project_key, model, record_page: page.value },
      groups: grouped.value ? { by_tokens: byTokens.value, expanded: expanded.value, turn_page: turnPage.value } : null,
    })
    if (!active) return
    data.value = result
    if (page.value >= pages.value && page.value) page.value = 0
  } catch {
    if (active) {
      data.value = undefined
      failed.value = true
    }
  } finally {
    if (active) loading.value = false
  }
}, { immediate: true })
</script>

<template>
  <dialog ref="dialog" :aria-label="t(current ? '会话详情' : '会话分析')" @close="emit('close')" @cancel.prevent="back">
    <header>
      <button v-if="current" class="back" @click="back"><ChevronLeft />{{ t('返回') }}</button>
      <img v-if="current?.provider" :class="['logo', current.provider]" :src="icon(current.provider)" alt="" />
      <h2>{{ t(current ? '会话详情' : '会话分析') }}</h2>
      <span v-if="current" class="clip">{{ local[current.provider || ''] }} · {{ current.session_key?.slice(0, 12) }}</span>
      <button class="close" :aria-label="t('关闭')" @click="dialog?.close()"><X /></button>
    </header>
    <SessionList v-if="fromList" v-show="!current" :selection="selection" :relations="relations" :date="date" @open="current = $event" />
    <main v-if="current" ref="scroll" :aria-busy="loading">
      <div class="caption">{{ date }} <span v-if="current.project"> · {{ current.project }}</span>
        <span v-if="current.model"> · {{ current.model }}</span>
      </div>
      <div v-if="failed" role="alert">{{ t('请在仪表盘刷新本机记录') }} <button @click="retry++">{{ t('重试') }}</button></div>
      <div v-else-if="!data" role="status">{{ t('正在读取本机用量…') }}</div>
      <template v-else>
        <div class="headline">
          <div class="amount"><strong>{{ number(data.totals.total) }}</strong> Token</div>
          <div v-if="current.provider === 'codex'" class="context">
            {{ t('上下文占用') }}
            <template v-if="context">
              <b>{{ number(context.used) }}</b> / {{ number(context.limit) }}
              <b v-if="context.limit">{{ (100 * context.used / context.limit).toFixed(1) }}%</b>
              <small>{{ t('范围内最后记录') }} · {{ new Date(context.at).toLocaleString(languageTag, { hour12: false }) }}</small>
            </template>
            <template v-else>—</template>
          </div>
        </div>
        <div class="breakdown">
          <div v-for="[label, value] in breakdown" :key="label">{{ label }}<strong>{{ value }}</strong></div>
        </div>
        <small class="note">{{ t('推理已含在输出中，命中率按有效输入加权。— 表示未知。') }}</small>
        <p class="notice" v-if="data.partial" role="status">
          {{ t('可查明细和汇总覆盖不同') }} ·
          <template v-if="data.available.calls">
            {{ t('可查记录') }} {{ number(data.available.calls) }} / {{ number(data.totals.calls) }} · {{ number(data.available.total) }} Token
            <span v-if="data.first_day"> · {{ data.first_day }}<template v-if="data.last_day !== data.first_day"> – {{ data.last_day }}</template></span>
          </template>
          <template v-else>{{ t('仅有会话汇总') }}</template>
        </p>
        <div class="tools" v-if="data.available.calls">
          <div class="periods">
            <button :aria-pressed="!grouped" @click="grouped = false">{{ t('请求记录') }} · {{ number(data.available.calls) }}</button>
            <button :aria-pressed="grouped" @click="grouped = true">{{ t('按提问归组') }}</button>
          </div>
          <button v-if="grouped" class="order" @click="byTokens = !byTokens">
            <ArrowDownWideNarrow />{{ t(byTokens ? '消耗最多' : '最近时间') }}
          </button>
        </div>
        <template v-if="grouped">
          <article v-for="ex in data.exchanges" :key="ex.id" class="exchange">
            <button class="question" :aria-expanded="expanded === ex.id" @click="expand(ex.id)">
              <ChevronRight />
              <span class="row"><b>{{ ex.prompt ? t('提问') + ' #' + ex.prompt : t('未归组请求') }}</b>
                <span>{{ time(ex.at) }}</span><strong>{{ number(ex.total) }}</strong></span>
              <span class="meta">{{ ex.calls }} {{ t('次请求') }} <span>{{ ex.tools.join(' · ') }}</span></span>
              <i class="track"><i :style="{ width: ex.total / largest * 100 + '%' }" /></i>
            </button>
            <div v-if="expanded === ex.id && !loading" class="replies">
              <SessionRequest v-for="(r, i) in data.records" :key="i" :record="r" :index="turnPage * 50 + i + 1" />
              <div v-if="ex.calls > 50" class="paging">
                <button :disabled="!turnPage" :aria-label="t('上一页')" @click="turnPage--"><ChevronLeft /></button>
                {{ turnPage + 1 }} / {{ Math.ceil(ex.calls / 50) }}
                <button :disabled="(turnPage + 1) * 50 >= ex.calls" :aria-label="t('下一页')" @click="turnPage++"><ChevronRight /></button>
              </div>
            </div>
          </article>
        </template>
        <template v-else-if="!loading">
          <SessionRequest v-for="(r, i) in data.records" :key="i" :record="r" />
        </template>
      </template>
    </main>
    <footer v-if="data && pages > 1">
      <span>{{ t('本页') }} {{ number(entries?.reduce((n, r) => n + r.total, 0) ?? 0) }} Token</span>
      <button :aria-label="t('上一页')" :disabled="!page" @click="page--"><ChevronLeft /></button>
      {{ page + 1 }} / {{ pages }}
      <button :aria-label="t('下一页')" :disabled="page + 1 >= pages" @click="page++"><ChevronRight /></button>
    </footer>
  </dialog>
</template>

<style scoped>
dialog {
  color: var(--text);
  background: var(--bg);
  width: min(760px, 94vw);
  height: min(810px, 91vh);
  margin: auto;
  padding: 0;
  border: 1px solid var(--border);
  border-radius: 18px;
  box-shadow: 0 18px 60px #0003;
}
dialog[open] { display: flex; flex-direction: column; }
dialog::backdrop { background: #11182755; }
header, footer, .row, .tools, .meta { display: flex; align-items: center; gap: 10px; }
header, footer { padding: 10px 20px; border-bottom: 1px solid var(--border); }
h2, h3 { font-size: calc(14px * var(--ui-scale)); font-weight: 600; white-space: nowrap; }
.logo { width: 19px; height: 19px; }
.close, .row strong { margin-left: auto; }
.back { color: var(--link); padding: 0 6px; }
.back svg { width: 16px; }
.close, footer button { padding: 0; width: 30px; flex: none; }
main { padding: 15px 24px; overflow: auto; flex: 1; overscroll-behavior: contain; }
.caption, .meta, .row span, header span { color: var(--muted); }
.headline { display: flex; justify-content: space-between; gap: 8px; align-items: center; flex-wrap: wrap; margin: 6px 0 14px; }
.context, .amount { color: var(--muted); }
.context b { margin-left: 5px; color: var(--text); }
.context small { display: block; font-size: calc(11px * var(--ui-scale)); }
.amount strong { font-size: calc(34px * var(--ui-scale)); color: var(--value); line-height: 1.2; letter-spacing: -.035em; }
.notice { padding: 10px 12px; border-radius: 10px; background: var(--control); }
.breakdown {
  display: grid;
  grid-template-columns: repeat(6, minmax(0, 1fr));
  gap: 12px;
  border-block: 1px solid var(--border);
  padding-block: 11px;
  color: var(--muted);
}
.breakdown strong { display: block; color: var(--value); font-size: calc(14px * var(--ui-scale)); overflow-wrap: anywhere; }
.note { display: block; margin-top: 6px; color: var(--muted); font-size: calc(11px * var(--ui-scale)); }
@media (max-width: 745px) { .breakdown { grid-template-columns: repeat(3, minmax(0, 1fr)); } }
.tools { justify-content: space-between; margin: 14px 0 6px; }
.exchange { border-top: 1px solid var(--border); }
.question { display: grid; grid-template-columns: 18px minmax(0, 1fr); gap: 3px 5px; width: 100%; height: auto; padding: 12px 6px; }
.question svg { width: 15px; color: var(--muted); }
.question[aria-expanded='true'] svg { transform: rotate(90deg); }
.question .row b { color: var(--link); }
.question .meta, .track { grid-column: 2; }
.track, .track i { height: 5px; background: var(--control); border-radius: 5px; }
.track i { background: var(--blue); display: block; }
.replies { margin: 0 6px 14px 28px; padding-left: 14px; border-left: 2px solid var(--selection); }
.order svg { width: 15px; }
.paging { display: flex; align-items: center; justify-content: center; }
.row b { font-weight: 500; }
.row strong { font-size: calc(14px * var(--ui-scale)); }
.row span { flex: none; }
.meta { margin-top: 4px; font-size: calc(11px * var(--ui-scale)); gap: 3px 14px; flex-wrap: wrap; }
footer { border-bottom: 0; border-top: 1px solid var(--border); }
footer span { margin-right: auto; }
</style>
