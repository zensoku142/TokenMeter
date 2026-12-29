<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from 'vue'
import { t } from '../i18n'
import { showNote } from './bridge'
import { useSettings } from './preferences'
import UpdateNotes from './UpdateNotes.vue'

const props = defineProps<{ version: string }>()
const { label, api, options } = useSettings()
const button = ref<HTMLButtonElement>()
const card = ref<HTMLElement>()
const skip = ref<HTMLButtonElement>()
const visible = ref(false)
let timer: number | undefined
let returning = false
function hold() { clearTimeout(timer) }

function layout() {
  const el = card.value
  const target = button.value
  if (!el || !target || !visible.value) return
  const b = target.getBoundingClientRect()
  el.style.maxHeight = Math.max(0, Math.min(440, b.top - 20)) + 'px'
  el.style.bottom = innerHeight - b.top + 8 + 'px'
  el.style.left = Math.max(12, b.right - el.offsetWidth) + 'px'
}
function open() {
  clearTimeout(timer)
  if (returning || !card.value || visible.value) return
  card.value.showPopover()
  visible.value = true
  layout()
}
function close() {
  clearTimeout(timer)
  card.value?.hidePopover()
  visible.value = false
}
function delay(event: PointerEvent, entering = false) {
  if (event.pointerType === 'touch') return
  clearTimeout(timer)
  if (entering) timer = window.setTimeout(open,250)
  else timer = window.setTimeout(() => {
    if (!card.value?.contains(document.activeElement)) close()
  },150)
}
function outside(event: Event) {
  if (!card.value?.contains(event.target as Node) && event.target !== button.value) close()
}
function escape(event: KeyboardEvent) {
  if (event.key !== 'Escape' || !visible.value) return
  // 悬停提示不是模态框，Esc 仍交给当前页处理返回。
  const restore = card.value?.contains(document.activeElement)
  close()
  if (restore) {
    returning = true
    button.value?.focus({preventScroll:true})
    returning = false
  }
}
async function dismiss() {
  try { await api.value!.dismissAppUpdate(props.version) }
  catch { showNote(t('保存失败，请重试')) }
}
const events = new AbortController()
onMounted(() => {
  const { signal } = events
  document.addEventListener('pointerdown', outside, { signal })
  document.addEventListener('focusin', outside, { signal })
  document.addEventListener('keydown', escape, { signal })
  window.addEventListener('resize', layout, { signal })
})
onBeforeUnmount(() => { events.abort(); close() })
</script>

<template>
  <div id="appUpdatePill" class="app-update-pill">
    <button ref="button" id="appUpdatePillAction" class="icon-button" :aria-expanded="visible" aria-haspopup="dialog"
      :aria-label="label('appUpdate.availableShort',{version})" aria-controls="appUpdatePopover"
      @pointerenter="delay($event,true)" @pointerleave="delay($event)"
      @focus="button?.matches(':focus-visible') && open()" @click="close(); api?.downloadAppUpdate()"
      @keydown.tab.exact="visible && ($event.preventDefault(),skip?.focus())">
      <span class="update-pill-icon"></span><span class="update-pill-badge"></span>
    </button>
  </div>
  <Teleport to=".shell">
    <div id="appUpdatePopover" ref="card" popover="manual" class="app-update-popover" role="dialog"
      aria-labelledby="appUpdatePopoverTitle" @pointerenter="hold" @pointerleave="delay($event)">
      <div class="app-update-popover-header">
        <strong id="appUpdatePopoverTitle">{{ label('appUpdate.availableTitle',{version}) }}</strong>
        <span id="appUpdatePopoverSubtitle">{{ label('appUpdate.currentVersion',{version:options!.version}) }}</span>
        <button id="appUpdatePopoverDismiss" ref="skip" @click="dismiss">{{ label('appUpdate.dismiss') }}</button>
      </div>
      <div id="appUpdatePopoverBody" tabindex="0" class="app-update-popover-body"><UpdateNotes /></div>
    </div>
  </Teleport>
</template>
