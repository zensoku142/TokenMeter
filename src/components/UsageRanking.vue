<script setup lang="ts">
import { computed } from 'vue'
import { Box, Folder, MessagesSquare } from '@lucide/vue'
import { formatNumber, t } from '../i18n'
import { local, icon } from '../state'
import { quotaPercent, tokens } from '../metrics'
import type { Totals, UsageRelation } from '../types'
import { canInspect, type SessionSelection } from '../sessions'

type Groups = Record<string, Totals>
const props = defineProps<{
  title: string
  total: number
  tools?: Groups
  models?: Groups
  projects?: Groups
  sessions?: Record<string, Groups>
  relations: UsageRelation[]
}>()
const secondary = defineModel<boolean>({ required: true })
const emit = defineEmits<{ inspect: [value: SessionSelection] }>()
const tabs = computed(() => props.tools ? ['AI 工具', '模型'] : ['项目', '会话'])
const rows = computed(() => {
  type Rank = { name: string; provider?: string; value: number; id: string; link?: SessionSelection }
  const results: (Rank & { share: number })[] = []
  function add(row: Rank) {
    // 当前选区总量含未归属用量，不能用可见行的合计作分母。
    if (row.value > 0) results.push({ ...row, share: props.total > 0 ? row.value / props.total : 0 })
  }
  if (secondary.value && props.sessions) {
    for (const [provider, groups] of Object.entries(props.sessions)) {
      for (const [label, item] of Object.entries(groups)) {
        const target = { provider, session_key: label }
        add({ id: provider + ':' + label, name: label.slice(0, 12) || t('未知'), provider,
          value: item.total, link: canInspect(target) ? target : undefined })
      }
    }
  } else {
    const map = secondary.value ? props.models : props.tools ?? props.projects
    // 工具排行不依赖会话。其余页签只为能打开的项目或模型建立索引。
    const projects = props.projects && new Map<string, string>()
    const models = secondary.value && new Set<string>()
    if (projects || models) {
      for (const r of props.relations) {
        if (!canInspect(r)) continue
        projects?.set(r.project, r.project_key)
        if (models) for (const name of Object.keys(r.models ?? {})) models.add(name)
      }
    }
    for (const [label, item] of Object.entries(map ?? {})) {
      const provider = props.tools && !secondary.value ? label : undefined
      const link = models && label && models.has(label) ? { model: label }
        : projects?.get(label) ? { project_key: projects.get(label) } : undefined
      add({ id: label, name: (provider && local[provider]) || label || t('未知'), provider, value: item.total, link })
    }
  }
  return results.sort((left, right) => right.value - left.value || left.name.localeCompare(right.name))
})
</script>

<template>
  <section class="surface ranking">
    <div class="between">
      <h2>{{ title }}</h2>
      <div class="periods" role="group" :aria-label="title">
        <button v-for="(label, i) in tabs" :key="label" :aria-pressed="secondary === !!i"
          @click="secondary = !!i">{{ t(label) }}</button>
      </div>
    </div>
    <ol :key="String(secondary)">
      <li v-for="r in rows" :key="r.id" :title="r.name + ' · ' + formatNumber(r.value) + ' Token'">
        <img v-if="r.provider" :src="icon(r.provider)" :class="['logo', r.provider]" alt="" />
        <Box v-else-if="tools" />
        <MessagesSquare v-else-if="secondary" />
        <Folder v-else />
        <button v-if="r.link" class="details-link" @click="emit('inspect', r.link)"><span class="clip">{{ r.name }}</span></button>
        <span v-else class="clip">{{ r.name }}</span>
        <b>{{ r.value < 10000 ? formatNumber(r.value) : tokens(r.value) }}</b>
        <span class="track"><i :style="{ width: r.share * 100 + '%' }" /></span>
        <small>{{ quotaPercent(r.share * 100) }}</small>
      </li>
    </ol>
  </section>
</template>

<style scoped>
.ranking {
  display: flex;
  flex-direction: column;
  gap: 8px;
  min-height: 246px;
}
.between { flex-wrap: wrap; }
h2 { font-size: calc(13px * var(--ui-scale)); font-weight: 600; }
.ranking .periods button { height: 22px; padding: 0 8px; }
.details-link { color: var(--link); justify-content: start; height: auto; padding: 0; }
ol {
  overflow-y: auto;
  max-height: max(202px, 100vh - 400px);
  padding: 0;
  margin: 0;
}
li {
  display: grid;
  grid-template-columns: 18px minmax(0,1fr) auto;
  gap: 4px 8px;
  align-items: center;
  padding: 10px 0;
}
li + li { border-top: 1px solid var(--line); }
li svg, .logo { width: 15px; height: 15px; }
[data-theme='dark'] .logo.zcode { filter: brightness(0) invert(.89); }
li svg, small { color: var(--muted); }
li b, small { text-align: right; }
small { font-size: calc(10.5px * var(--ui-scale)); }
.track, .track i { display: block; height: 4px; border-radius: 3px; }
.track { background: var(--control); grid-column: 2; }
.track i { background: var(--blue); }
</style>
