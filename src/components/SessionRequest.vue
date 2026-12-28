<script setup lang="ts">
import { formatNumber as number, t } from '../i18n'
import { sessionTime as time, type SessionPage } from '../sessions'

defineProps<{ record: SessionPage['records'][number]; index?: number }>()
</script>

<template>
  <section class="request">
    <div class="row">
      <b v-if="index">{{ t('回复') }} #{{ index }}</b>
      <b class="clip">{{ record.model || t('未知') }}</b>
      <span>{{ time(record.at) }}</span>
      <strong>{{ number(record.total) }}</strong>
    </div>
    <div class="meta">
      <span>{{ t('未缓存输入') }} {{ number(record.uncached) }}</span>
      <span>{{ t('读缓存') }} {{ number(record.read) }}</span>
      <span>{{ t('写缓存') }} {{ number(record.write) }}</span>
      <span>{{ t('缓存命中率') }} {{ record.hit_rate == null ? '—' : (record.hit_rate * 100).toFixed(1) + '%' }}</span>
      <span>{{ t('输出') }} {{ number(record.output) }}</span>
      <span>{{ t('其中推理') }} {{ number(record.reasoning) }}</span>
      <span v-if="record.duration">{{ ((1000 * record.output) / record.duration).toFixed(1) }} Token/s</span>
      <span v-if="record.first != null">{{ t('首字延时') }} {{ record.first }} ms</span>
      <span v-if="record.tools.length">{{ record.tools.join(' · ') }}</span>
    </div>
  </section>
</template>

<style scoped>
.request { border-top: 1px solid var(--border); padding-block: 11px; }
.row, .meta { display: flex; align-items: center; gap: 10px; }
.row b { font-weight: 500; }
.row strong { font-size: calc(14px * var(--ui-scale)); margin-left: auto; }
.row span { color: var(--muted); flex: none; }
.meta { margin-top: 4px; font-size: calc(11px * var(--ui-scale)); gap: 3px 14px; flex-wrap: wrap; color: var(--muted); }
</style>
