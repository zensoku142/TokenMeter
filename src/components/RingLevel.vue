<script setup lang="ts">
import { computed, ref } from 'vue'
import { t } from '../i18n'
import { money, ringLevel } from '../metrics'
import { name, prefs, save } from '../state'
import type { Account, Reading } from '../types'

const props = defineProps<{ account: Account; data: Reading }>()
const saved = computed(() => prefs.value.ring_levels?.[props.account.id])
const level = computed(() => ringLevel(props.account.id, props.data))
const editing = ref(false)
const draft = ref('')
const saving = ref(false)
const custom = computed(() => editing.value || level.value?.custom)
const mode = computed(() => custom.value ? 'custom' : String(saved.value?.hour ?? 8))
const valid = computed(() => Number.isFinite(Number(draft.value)) && Number(draft.value) > 0)

async function setLimit(hour: number, maximum?: number) {
  const id = props.account.id
  saving.value = true
  const ok = await save({ ring_levels: {
    ...prefs.value.ring_levels,
    [id]: { hour, maximum, currency: props.data.currency },
  } })
  saving.value = false
  if (ok) editing.value = false
  return ok
}

async function choose(event: Event) {
  const select = event.target as HTMLSelectElement
  if (select.value === 'custom') {
    draft.value = String(level.value?.full || props.data.balance || '')
    editing.value = true
  } else if (!await setLimit(Number(select.value))) select.value = mode.value
}
</script>

<template>
  <div class="ring-level">
    <div class="row">
      <span>{{ t('水位上限') }}</span>
      <select :value="mode" :aria-label="name(account) + ' ' + t('水位上限')" :disabled="saving" @change="choose">
        <option v-if="data.balance_level?.official" :value="String(saved?.hour ?? 8)">{{ t(account.provider === 'workbuddy' ? '套餐基础积分总量' : '平台总量') }}</option>
        <template v-else>
          <option value="8">{{ t('自动 · 每日 08:00') }}</option>
          <option value="7">{{ t('自动 · 每日 07:00') }}</option>
          <option value="0">{{ t('自动 · 每天首次读取') }}</option>
        </template>
        <option value="custom">{{ t('自定义上限') }}</option>
      </select>
    </div>
    <form v-if="custom" class="row" @submit.prevent="valid && setLimit(saved?.hour ?? 8, Number(draft))">
      <span>{{ data.currency === 'credits' ? t('积分') : data.currency }}</span>
      <input type="number" class="tm-ui-input" :aria-label="name(account) + ' ' + t('自定义上限')"
        :value="editing ? draft : level?.full" step="any" min="0" required :disabled="saving"
        @input="draft = ($event.target as HTMLInputElement).value; editing = true" />
      <button type="submit" class="tm-ui-button" :disabled="saving || !editing || !valid">{{ t('保存上限') }}</button>
    </form>
    <small v-else-if="level?.full">{{ t('满水位参考') }} {{ money(level.full, data.currency) }}</small>
    <small v-if="!custom && level?.official && account.provider === 'workbuddy'">{{ t('签到奖励计入余额，不增加套餐上限。') }}</small>
    <small v-if="!custom && !data.balance_level?.official">{{ t('按本机时间取首次有效读数，余额增加时同步更新。') }}</small>
  </div>
</template>

<style scoped>
.ring-level { display:grid; gap:5px; padding-top:7px; border-top:1px solid var(--line); }
.ring-level .row { gap:8px; align-items:center; }
.ring-level input { min-width:0; flex:1; }
</style>
