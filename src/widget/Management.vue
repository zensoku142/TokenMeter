<script setup lang="ts">
import { computed, defineAsyncComponent, nextTick, onBeforeUnmount, ref, watch } from 'vue'
import { invoke } from '@tauri-apps/api/core'
import { RefreshCw } from '@lucide/vue'
import { t } from '../i18n'
import { dark, now } from '../state'
import type { Account } from '../types'
import { monitoring, quotaPanel, readSessions, selectAccount, sessions } from './bridge'
import { management, pageTitles, type ManagementPage } from './management'
import Connections from '../components/Connections.vue'
import RingOrder from '../components/RingOrder.vue'
import TaskSessions from '../components/TaskSessions.vue'
import './management.css'

const Settings = defineAsyncComponent(() => import('../components/Settings.vue'))
const DeviceSync = defineAsyncComponent(() => import('../components/DeviceSync.vue'))
const TaskMonitor = defineAsyncComponent(() => import('../components/TaskMonitor.vue'))
const props = defineProps<{ target: ManagementPage }>()
const page = computed(() => props.target.page)
const backButton = ref<HTMLButtonElement>()
// 必须在隐藏菜单前记录焦点。首次异步加载时若父级提早隐藏菜单，浏览器会把焦点交给 body。
const origin = document.activeElement
const tasks = ref<InstanceType<typeof TaskMonitor>>()
const expanded = ref<string>()
const ordering = ref(false)
let orderTrigger: Element | null
const connections = ref<InstanceType<typeof Connections>>()
const title = computed(() => {
  if (ordering.value) return pageTitles['ring-order']
  return page.value === 'connections' && !props.target.id ? '添加账户' : pageTitles[page.value]
})

function open(next: ManagementPage) {
  management.value = { ...next, previous: props.target }
}
function edit(a?: Account, provider?: string) {
  open({ page: 'connections', id: a?.id, provider })
}
function saved() {
  // 添加完成后直接返回账户列表，取消编辑则仍可回到选择平台。
  const prev = props.target.previous
  management.value = prev?.page === 'add' ? prev.previous : prev
}
function orderRings() {
  orderTrigger = document.activeElement
  ordering.value = true
}
function back() {
  if (connections.value?.cancelRemoval()) return
  if (ordering.value) {
    ordering.value = false
    const trigger = orderTrigger
    if (trigger instanceof HTMLElement) void nextTick(() => trigger.focus({ preventScroll: true }))
    return
  }
  management.value = props.target.previous
  // 从托盘直接打开排序时，完成后仍收起主窗。
  if (page.value === 'ring-order') void invoke('collapse_panel')
}
function update() {
  if (page.value === 'sessions') void readSessions()
  else if (page.value === 'tasks') void tasks.value?.reload()
}
function onKey(event: KeyboardEvent) {
  if (event.defaultPrevented || event.isComposing || event.key !== 'Escape') return
  // 下拉选单先消费 Esc，避免同时退出当前表单。
  if (document.querySelector('dialog[open], :popover-open')) return
  event.preventDefault()
  back()
}
watch(() => quotaPanel.refresh, update)
watch(page, async target => {
  ordering.value = false
  if (target === 'sessions') {
    expanded.value = sessions.rows[0]?.id
    void readSessions()
  }
  await nextTick()
  if (target !== 'platforms' && target !== 'add') backButton.value?.focus({ preventScroll: true })
}, { immediate: true })
const shell = document.querySelector('.shell')!
shell.classList.add('meter-open')
window.addEventListener('keydown', onKey)
onBeforeUnmount(() => {
  shell.classList.remove('meter-open')
  window.removeEventListener('keydown', onKey)
  if (origin instanceof HTMLElement) void nextTick(() => origin.focus({ preventScroll: true }))
})
</script>

<template>
  <Teleport to=".shell .titlebar">
    <div class="meter-heading">
      <button ref="backButton" type="button" class="main-view-back" :aria-label="t('返回')" :title="t('返回')" @click="back" />
      <h1 id="meter-title" class="main-view-subpage-title">{{ t(title) }}</h1>
      <button v-if="page === 'sessions'" type="button" class="icon-button" :disabled="!monitoring"
        :aria-label="t('刷新')" :title="t('刷新')" @click="update">
        <RefreshCw />
      </button>
    </div>
  </Teleport>
  <Teleport to=".shell">
    <section class="meter-page display-settings-page" :data-page="ordering ? 'ring-order' : page"
      :data-theme="dark ? 'dark' : 'light'" aria-labelledby="meter-title">
      <RingOrder v-if="page === 'ring-order'" @close="back" />
      <DeviceSync v-else-if="page === 'sync'" />
      <Connections v-else-if="page === 'connections' || page === 'platforms' || page === 'add'" ref="connections"
        :choosing="page === 'add'"
        :key="[page, target.id, target.provider].join(':')" :editor="page === 'connections' ? target : undefined"
        @edit="edit" @select="selectAccount" @multi="open({ page: 'multi' })" @done="saved"
        @add="open({ page: 'add' })" @alerts="open({ page: 'collection' })" />
      <div v-else-if="page === 'sessions'" class="settings-page">
        <button class="tm-ui-button" @click="open({ page: 'tasks' })">{{ t('任务监控') }}</button>
        <div v-if="!monitoring || sessions.error || !sessions.rows.length" class="meter-empty">
          {{ t(!monitoring ? '监控已关' : sessions.error ? '刷新失败，请重试' : '暂无进行中的任务') }}
        </div>
        <TaskSessions v-else :rows="sessions.rows" :selected="expanded" :stamp="now"
          @toggle="expanded = expanded === $event.id ? undefined : $event.id" />
      </div>
      <TaskMonitor v-else-if="page === 'tasks'" ref="tasks" />
      <Settings v-else v-show="!ordering" :key="page + !!target.updates" :page="page" :updates="target.updates"
        @edit="edit" @add="target.previous?.page === 'add' ? back() : open({ page: 'add' })" @order-rings="orderRings" />
      <RingOrder v-if="ordering" @close="back" />
    </section>
  </Teleport>
</template>
