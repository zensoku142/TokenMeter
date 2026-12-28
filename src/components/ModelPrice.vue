<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { invoke } from '@tauri-apps/api/core'
import { X } from '@lucide/vue'
import { t } from '../i18n'
import type { ModelRate } from '../trends'

const props = defineProps<{ models: string[]; selected: string; prices: Record<string, ModelRate> }>()
const emit = defineEmits<{ saved: [] }>()
const dialog = ref<HTMLDialogElement>()
const model = ref('')
const alias = ref('')
const fields = { input: '未缓存输入', read: '读缓存', write: '写缓存', output: '输出' }
const draft = ref({ input: '', read: '', write: '', output: '' })
const loading = ref(false)
const error = ref('')
const ids = computed(() => [...new Set([...props.models, ...Object.keys(props.prices)])].sort())
function restore() {
  const saved = props.prices[model.value]
  alias.value = saved?.alias ?? ''
  for (const key of Object.keys(fields) as (keyof typeof fields)[]) {
    draft.value[key] = saved?.[key]?.toString() ?? ''
  }
  error.value = ''
}
watch(model, restore)
function open() {
  model.value = props.selected || ids.value[0]
  restore()
  dialog.value?.showModal()
}
async function save(remove = false) {
  if (loading.value) return
  const rate: ModelRate = { input: null, output: null, read: null, write: null, alias: alias.value.trim() }
  if (!remove) {
    for (const key of Object.keys(fields) as (keyof typeof fields)[]) {
      const raw = draft.value[key].trim()
      if (!raw) continue
      if (!/^(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/.test(raw) || !Number.isFinite(Number(raw) * 2 ** 64) || (!Number(raw) && /[1-9]/.test(raw.split(/[eE]/)[0]))) {
        error.value = '请输入有效的非负单价'
        return
      }
      rate[key] = Number(raw)
    }
    if (rate.input == null && rate.output == null && (!rate.alias || rate.read != null || rate.write != null)) {
      error.value = '请填写输入或输出单价，也可以仅设置别名'
      return
    }
  }
  loading.value = true
  try {
    await invoke('save_model_price', { model: model.value, rate: remove ? null : rate })
    dialog.value?.close()
    emit('saved')
  } catch {
    error.value = '保存失败，请重试'
  } finally {
    loading.value = false
  }
}
</script>

<template>
  <button class="edit-price" :disabled="!ids.length" @click="open">{{ t('模型定价') }}</button>
  <dialog ref="dialog" :aria-label="t('模型定价')" @cancel="loading && $event.preventDefault()">
    <header class="between">
      <h2>{{ t('模型定价') }}</h2>
      <button :aria-label="t('关闭')" :disabled="loading" @click="dialog?.close()"><X /></button>
    </header>
    <form @submit.prevent="save()">
      <label>{{ t('原模型') }}
        <select v-model="model" :disabled="loading">
          <option v-for="id in ids" :key="id" :value="id">{{ id }}</option>
        </select>
      </label>
      <label>{{ t('显示别名') }}<input v-model="alias" maxlength="160" :disabled="loading" /></label>
      <b>{{ t('美元 / 百万 Token') }}</b>
      <div class="rates">
        <label v-for="(label, key) in fields" :key="key">{{ t(label) }}
          <input v-model="draft[key]" inputmode="decimal" :disabled="loading" :placeholder="t('未设置')" />
        </label>
      </div>
      <p>{{ t('单价覆盖该模型所有日期的本机估价。未填分量为缺价，0 表示免费。别名只改变显示。') }}</p>
      <p v-if="error" role="alert">{{ t(error) }}</p>
      <footer>
        <button v-if="Object.hasOwn(prices, model)" type="button" :disabled="loading" @click="save(true)">{{ t('移除覆盖') }}</button>
        <button type="button" class="push" :disabled="loading" @click="dialog?.close()">{{ t('取消') }}</button>
        <button class="primary" type="submit" :disabled="loading">{{ t('保存并重算') }}</button>
      </footer>
    </form>
  </dialog>
</template>

<style scoped>
.edit-price { color: var(--link); }
dialog {
  width: min(410px, 93vw);
  padding: 16px 20px 20px;
  margin: auto;
  border: 1px solid var(--stroke);
  background: var(--bg);
  color: var(--text);
  border-radius: 16px;
  box-shadow: 0 16px 60px #0003;
}
dialog::backdrop { background: #11182755; }
h2 { font-size: calc(15px * var(--ui-scale)); }
header button { width: 28px; padding: 0; }
svg { width: 16px; }
form, label { display: grid; gap: 12px; }
form { margin-top: 12px; }
label { color: var(--muted); gap: 5px; min-width: 0; }
input, select { width: 100%; color: var(--text); }
.rates { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; }
p { margin: 0; color: var(--muted); }
p[role=alert] { color: var(--red); }
footer { display: flex; gap: 6px; }
</style>
