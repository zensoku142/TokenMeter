<script setup lang="ts">
import { nextTick, onMounted, ref } from 'vue'
import { ArrowDown, ArrowUp, GripVertical } from '@lucide/vue'
import { t } from '../i18n'
import { icon, message, name, providers, railItems, reorderEntries } from '../state'
import { startReorder } from '../reorder'
import type { Account } from '../types'

const dialog = ref<HTMLDialogElement>()
onMounted(() => dialog.value?.showModal())

async function shift(event: Event, item: Account, offset: number) {
  const items = railItems.value
  const target = items[items.indexOf(item) + offset]
  const row = (event.currentTarget as HTMLElement).closest('[data-entry]')
  if (!target || !(await reorderEntries(items, item, target, true))) return
  await nextTick()
  row?.scrollIntoView({ block: 'nearest' })
}
</script>

<template>
  <dialog ref="dialog" :aria-label="t('细环排序')" @pointerdown.stop>
    <div class="between">
      <h1>{{ t('细环排序') }}</h1>
      <button class="action" @click="dialog?.close()">{{ t('完成') }}</button>
    </div>
    <p>{{ t('拖动左侧手柄或点击箭头，仅调整细环顺序。') }}</p>
    <small v-if="message" class="notice" role="status">{{ message }}</small>
    <div class="provider-list">
      <div
        v-for="(a, index) in railItems"
        :key="a.id"
        :data-entry="a.id"
        class="row"
        @keydown.alt.up.prevent="shift($event, a, -1)"
        @keydown.alt.down.prevent="shift($event, a, 1)"
      >
        <span
          class="grip"
          :title="t('排序')"
          @pointerdown.prevent="startReorder($event, a, railItems, false, true)"
        >
          <GripVertical />
        </span>
        <small class="index">{{ index + 1 }}</small>
        <img class="logo" :class="a.provider" :src="icon(a.provider)" alt="" />
        <b class="clip space" :title="name(a)">
          {{ t(providers[a.provider]) }}<small v-if="a.name"> · {{ a.name }}</small>
        </b>
        <button
          class="round"
          :disabled="!index"
          :aria-label="t('上移') + ' ' + name(a)"
          :title="t('上移')"
          @click="shift($event, a, -1)"
        >
          <ArrowUp />
        </button>
        <button
          class="round"
          :disabled="index === railItems.length - 1"
          :aria-label="t('下移') + ' ' + name(a)"
          :title="t('下移')"
          @click="shift($event, a, 1)"
        >
          <ArrowDown />
        </button>
      </div>
      <p v-if="!railItems.length">{{ t('所有账户均已隐藏') }}</p>
    </div>
  </dialog>
</template>

<style scoped>
dialog {
  padding: 16px;
  width: 392px;
  max-width: calc(100% - 28px);
  max-height: calc(100vh - 36px);
  border-radius: 15px;
  color: var(--text);
  background: var(--popup);
  border: 1px solid var(--stroke);
  box-shadow: 0 12px 36px var(--shadow);
}
dialog[open] {
  display: flex;
  flex-direction: column;
  gap: 10px;
}
dialog::backdrop {
  background: #0005;
}
.provider-list {
  overflow: auto;
  user-select: none;
  overscroll-behavior: contain;
  background: var(--card);
  border-radius: 10px;
  padding: 4px;
}
.row {
  height: 48px;
  padding-right: 6px;
  border-radius: 7px;
  gap: 6px;
  font-size: 13px;
}
.row:hover,
.row:focus-within {
  background: var(--control);
}
.grip {
  display: grid;
  place-items: center;
  width: 32px;
  height: 100%;
  cursor: grab;
  touch-action: none;
  color: var(--muted);
}
.grip svg,
.logo {
  width: 19px;
  height: 19px;
}
.index {
  min-width: 16px;
  text-align: center;
  font-variant-numeric: tabular-nums;
}
</style>
