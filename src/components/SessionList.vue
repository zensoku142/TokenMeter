<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import { ArrowDownWideNarrow, ChevronLeft, ChevronRight, Search } from '@lucide/vue'
import { icon, local } from '../state'
import { formatNumber as number, languageTag, t } from '../i18n'
import type { UsageRelation } from '../types'
import { canInspect, type SessionSelection } from '../sessions'
import { sourceColors } from '../overview'

const props = defineProps<{ selection: SessionSelection; relations: UsageRelation[]; date: string }>()
const emit = defineEmits<{ open: [selection: SessionSelection] }>()
const project = ref(props.selection.project_key || '')
const model = ref(props.selection.model || '')
const search = ref('')
const recent = ref(false)
const page = ref(0)
const list = ref<HTMLElement>()
const time = computed(() => new Intl.DateTimeFormat(languageTag.value, {
  hour: '2-digit', minute: '2-digit', hour12: false,
}).format)
const known = computed(() => props.relations.filter(canInspect))
const projects = computed(() => new Map(known.value.filter(r => r.project_key && r.project).map(r => [r.project_key, r.project])))
const models = computed(() => [...new Set(known.value.flatMap(r => Object.keys(r.models ?? {})))].filter(Boolean).sort())
const filtered = computed(() => !!(model.value || project.value || search.value.trim()))
let position = { page: 0, top: 0 }
watch([model, project, search, recent], async (_, previous) => {
  if (!previous[0] && !previous[1] && !previous[2].trim()) {
    position = { page: page.value, top: list.value?.scrollTop ?? 0 }
  }
  const restore = !filtered.value && recent.value === previous[3]
  page.value = restore ? position.page : 0
  await nextTick()
  if (list.value) list.value.scrollTop = restore ? position.top : 0
})
function clear() {
  search.value = project.value = model.value = ''
}

interface Item {
  provider: string
  key: string
  projects: Set<string>
  models: Set<string>
  total: number
  calls: number
  day: string
  at: number
}

// 移植 dashboardModel.js 的 attributedTokens。对相同会话合并命中的项目和模型，保留完整脱敏键。
const sessions = computed(() => {
  const map = new Map<string, Item>()
  for (const r of known.value) {
    if (project.value && r.project_key !== project.value) continue
    const id = r.provider + ':' + r.session_key
    const row: Item = map.get(id) ?? {
      provider: r.provider, key: r.session_key, projects: new Set(), models: new Set(),
      day: '', at: 0, calls: 0, total: 0,
    }
    for (const [name, part] of Object.entries(r.models ?? {})) {
      if (model.value && name !== model.value) continue
      row.models.add(name || t('未知'))
      row.total += part.total
      row.calls += part.calls
      if (part.day > row.day) {
        row.day = part.day
        row.at = 0
      }
      // 定制版只提供会话最后活动时间。筛选到具体模型后只显示可证实的日期。
      if (part.day === row.day && !model.value) row.at = Math.max(row.at, part.at ?? 0)
    }
    if (!model.value || Object.hasOwn(r.models ?? {}, model.value)) {
      row.projects.add(r.project_key && r.project || t('未知项目'))
      if (row.total) map.set(id, row)
    }
  }
  return [...map.values()]
})
// 搜索不改变相对顺序。只在排序规则或会话集合变化时重排，第一次搜索再准备可见字段。
const ordered = computed(() => {
  const byTime = recent.value
  return [...sessions.value].sort((a, b) => (byTime ? b.day.localeCompare(a.day) || b.at - a.at : b.total - a.total)
    || a.key.localeCompare(b.key))
})
const searchText = computed(() => ordered.value.map(r =>
  [local[r.provider], r.key.slice(0, 12), ...r.projects, ...r.models].join('\n').toLocaleLowerCase(),
))
const rows = computed(() => {
  const terms = search.value.toLocaleLowerCase().split(/\s+/).filter(Boolean)
  if (!terms.length) return ordered.value
  const text = searchText.value
  return ordered.value.filter((_, i) => terms.every(term => text[i].includes(term)))
})
const total = computed(() => rows.value.reduce((sum, row) => sum + row.total, 0))
const largest = computed(() => rows.value.reduce((max, r) => Math.max(max, r.total), 1))
const pages = computed(() => Math.ceil(rows.value.length / 50))
watch(pages, n => { if (page.value >= n) page.value = 0 })
function move(n: number) {
  page.value += n
  if (list.value) list.value.scrollTop = 0
}
function open(row: Item) {
  emit('open', {
    provider: row.provider, session_key: row.key, model: model.value,
    project_key: project.value, project: projects.value.get(project.value) || [...row.projects].join(' · '),
  })
}
</script>

<template>
  <section class="sessions">
    <div class="filters">
      <label>
        <Search />
        <input type="search" v-model="search" :aria-label="t('检索会话')" :placeholder="t('搜索编号、项目、模型')" />
      </label>
      <select v-model="project" :aria-label="t('筛选项目')">
        <option value="">{{ t('全部项目') }}</option>
        <option v-for="[key, name] in projects" :key="key" :value="key">{{ name }}</option>
      </select>
      <select v-model="model" :aria-label="t('模型')">
        <option value="">{{ t('全部模型') }}</option>
        <option v-for="name in models" :key="name">{{ name }}</option>
      </select>
      <button :disabled="!filtered" @click="clear">{{ t('清除筛选') }}</button>
    </div>
    <div class="summary">
      <div>{{ date }} · {{ rows.length }} {{ t('会话') }}
        <strong>{{ number(total) }} Token</strong>
      </div>
      <button @click="recent = !recent"><ArrowDownWideNarrow />{{ t(recent ? '最近时间' : '消耗最多') }}</button>
    </div>
    <div ref="list" class="list">
      <button v-for="row in rows.slice(page * 50, (page + 1) * 50)" :key="row.provider + row.key" class="session" @click="open(row)">
        <img :class="['logo', row.provider]" :src="icon(row.provider)" alt="" />
        <span class="clip name" :title="[...row.projects].join(' · ')">{{ [...row.projects].join(' · ') }}</span>
        <b>{{ number(row.total) }}</b>
        <span class="info clip" :title="[...row.models].join(' · ')">{{ local[row.provider] }} · {{ row.key.slice(0, 12) }} · {{ [...row.models].join(' · ') }}</span>
        <span class="date">{{ row.day }} {{ row.at ? time(row.at) : '' }} · {{ row.calls }} {{ t('次请求') }}</span>
        <i class="track"><i :style="{ width: row.total / largest * 100 + '%', background: sourceColors[row.provider === 'codex' ? 0 : 1] }" /></i>
      </button>
      <p role="status" v-if="!rows.length">{{ t('暂无匹配会话') }}</p>
    </div>
    <footer>
      <span>{{ t('仅列出有明确会话归属的 Codex 和 Claude Code 用量。') }}</span>
      <template v-if="pages > 1">
        <button :disabled="!page" :aria-label="t('上一页')" @click="move(-1)"><ChevronLeft /></button>
        {{ page + 1 }} / {{ pages }}
        <button :disabled="page + 1 >= pages" :aria-label="t('下一页')" @click="move(1)"><ChevronRight /></button>
      </template>
    </footer>
  </section>
</template>

<style scoped>
.sessions { display: flex; flex-direction: column; min-height: 0; flex: 1; }
.filters { display: grid; gap: 8px; grid-template-columns: 1.4fr 1fr 1fr auto; padding: 16px 20px 0; }
label { position: relative; min-width: 0; }
label input[type=search] { padding-left: 32px; width: 100%; }
label svg { position: absolute; left: 10px; top: 10px; width: 15px; height: 15px; color: var(--muted); }
.filters button:enabled { color: var(--link); }
.summary, footer { display: flex; gap: 6px; align-items: center; justify-content: space-between; color: var(--muted); padding: 10px 20px; }
.summary strong { margin-left: 10px; color: var(--text); }
.summary button { color: var(--text); }
.summary svg { width: 15px; }
.list { flex: 1; overflow: auto; padding: 0 14px; overscroll-behavior: contain; }
.session {
  width: 100%;
  display: grid;
  grid-template-columns: 18px minmax(0, 1fr) auto;
  gap: 3px 9px;
  text-align: left;
  height: auto;
  padding: 12px 9px;
  color: var(--muted);
  border-top: 1px solid var(--border);
}
.logo { width: 17px; height: 17px; }
.name, .session b { font-size: calc(14px * var(--ui-scale)); font-weight: 600; color: var(--value); }
.session b, .date { text-align: right; }
.info { grid-column: 2; }
.track, .track i { height: 4px; border-radius: 4px; display: block; }
.track { background: var(--control); grid-column: 2 / -1; margin-top: 4px; }
footer { border-top: 1px solid var(--border); }
footer span { margin-right: auto; }
footer button { width: 24px; padding: 0; }
@media (max-width: 680px) {
  .filters { grid-template-columns: 1fr 1fr; }
  .info, .date { grid-column: 2 / -1; text-align: left; }
  .summary strong { display: block; margin: 0; }
}
</style>
