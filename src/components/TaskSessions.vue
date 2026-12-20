<script setup lang="ts">
import { invoke } from '@tauri-apps/api/core'
import { ArrowUpRight, ChevronDown, Terminal } from '@lucide/vue'
import { languageTag, t } from '../i18n'
import { clock, taskDuration, tokens } from '../metrics'
import { icon, notify } from '../state'
import { recentTool, states, taskPlatform, taskTitle } from '../taskDisplay'
import type { Task } from '../types'
import TaskDecision from './TaskDecision.vue'
import codex from '../../assets/providers/codex.svg'

const props = defineProps<{
  rows: Task[]
  selected?: string
  stamp: number
  interactive?: boolean
}>()
defineEmits<{ toggle: [row: Task] }>()
const isCodex = (row: Task) => !row.provider || row.provider === 'codex'

function duration(row: Task) {
  return row.started
    ? taskDuration(Math.max(props.stamp / 1000, row.updated) - row.started)
    : clock(row.updated, 'clock')
}
</script>
<template>
  <article v-for="row in rows" :key="row.id" :class="['card', 'session', row.state]">
    <button
      class="session-row"
      :aria-expanded="selected === row.id"
      :title="taskTitle(row)"
      @click="$emit('toggle', row)"
    >
      <span class="agent">
        <img
          :src="isCodex(row) ? codex : icon(row.provider!)"
          class="logo"
          :class="row.provider || 'codex'"
          :alt="taskPlatform(row)"
        />
      </span>
      <span class="content">
        <span class="between">
          <strong class="clip">{{ taskTitle(row) }}</strong>
          <small class="clip model">{{
            [row.model || taskPlatform(row), row.effort].filter(Boolean).join(' · ')
          }}</small>
          <small>{{ duration(row) }}</small>
        </span>
        <span class="between">
          <b>{{ t(states[row.state][0]) }}</b>
          <small class="clip space">{{
            [
              !isCodex(row) && row.model ? taskPlatform(row) : '',
              row.title ? row.project : '',
              recentTool(row),
            ]
              .filter(Boolean)
              .join(' · ')
          }}</small>
          <small v-if="row.speed != null" class="speed">{{ Math.round(row.speed) }} tok/s</small>
          <small v-if="row.total != null" :title="t('会话累计')"
            >{{
              row.total < 10000 ? row.total.toLocaleString(languageTag) : tokens(row.total, 1)
            }}
            tok</small
          >
          <ChevronDown :class="{ flipped: selected === row.id }" />
        </span>
      </span>
    </button>
    <div v-if="selected === row.id" class="session-detail">
      <div class="between">
        <h2>{{ t('任务进展') }}</h2>
        <button
          v-if="isCodex(row) && row.can_open && (!interactive || !row.request)"
          class="link"
          @click="invoke('open_task_thread', { id: row.id }).catch(notify)"
        >
          {{ t('前往对话') }}<ArrowUpRight />
        </button>
        <button
          v-else-if="row.provider === 'dsh'"
          class="link"
          @click="invoke('open_dsh').catch(notify)"
        >
          {{ t('打开 DeepSeek Harness') }}<ArrowUpRight />
        </button>
      </div>
      <TaskDecision
        v-if="interactive && isCodex(row) && row.state === 'approval' && row.request"
        :key="row.request"
        :request="row.request"
        :task="row.id"
        :now="stamp"
      />
      <p v-else-if="row.state === 'approval'" class="notice">
        {{ t(isCodex(row) ? '请回到 Codex 查看并处理审批请求。' : '请在原客户端查看并处理审批请求。') }}
      </p>
      <div class="progress-info">
        <span v-if="row.plan">{{ t('计划进度') }} · {{ row.plan[0] }} / {{ row.plan[1] }}</span>
        <span v-if="row.project" class="clip">{{ row.project }}</span>
        <span v-if="recentTool(row)"><Terminal />{{ t('最近操作') }} · {{ recentTool(row) }}</span>
        <span v-if="row.speed != null">{{ t('最近输出') }} · {{ row.speed.toFixed(1) }} tok/s</span>
        <span v-if="row.turn_total != null"
          >{{ t('本轮消耗') }} · {{ row.turn_total.toLocaleString() }} Token</span
        >
        <span v-if="row.total != null"
          >{{ t('会话累计') }} · {{ row.total.toLocaleString() }} Token</span
        >
        <span>{{ t('更新于') }} {{ clock(row.updated) }}</span>
      </div>
    </div>
  </article>
</template>
<style scoped>
.session {
  --tone: var(--link);
}
.approval {
  --tone: var(--warn);
  box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--warn) 55%, var(--line));
}
.session-row {
  height: auto;
  width: 100%;
  text-align: left;
  gap: 10px;
  border-radius: inherit;
  padding: 11px 13px;
}
.agent {
  position: relative;
  display: grid;
  place-items: center;
  width: 30px;
  height: 30px;
  border-radius: 50%;
  background: var(--control);
  flex: none;
}
.agent .logo {
  width: 18px;
  height: 18px;
}
.agent::after {
  content: '';
  position: absolute;
  bottom: 0;
  right: 0;
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: var(--tone);
  box-shadow: 0 0 0 2px var(--bg);
}
.content {
  display: grid;
  min-width: 0;
  flex: 1;
  gap: 6px;
}
.content .between {
  gap: 7px;
  font-size: 12px;
  color: var(--muted);
}
.content strong {
  flex: 1;
  font-size: 13px;
  color: var(--value);
}
.content b {
  color: var(--tone);
  font-weight: 600;
}
.model {
  max-width: 34%;
}
.content svg,
.progress-info svg {
  width: 14px;
  height: 14px;
}
.flipped {
  transform: rotate(180deg);
}
.session-detail {
  border-top: 1px solid var(--line);
  margin: 0 12px;
  padding: 5px 0 12px;
}
.progress-info {
  display: flex;
  flex-wrap: wrap;
  gap: 5px 16px;
  font-size: 12px;
  padding: 10px;
  margin-top: 4px;
  background: var(--control);
  border-radius: 10px;
}
.progress-info span {
  display: inline-flex;
  align-items: center;
  gap: 5px;
}
@container (max-width:370px) {
  .model,
  .speed {
    display: none;
  }
}
</style>
