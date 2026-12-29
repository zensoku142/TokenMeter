<script setup lang="ts">
import { nextTick, onBeforeUnmount, onMounted, onUpdated, ref } from 'vue'

const root=ref<HTMLElement>()
const marker=ref<HTMLElement>()
function measure() {
  const active=root.value?.querySelector<HTMLElement>('button.active')
  const el=marker.value
  if (!el || !active || !active.offsetWidth) return
  el.style.width=active.offsetWidth+'px'
  el.style.transform='translateX('+active.offsetLeft+'px)'
  el.classList.add('is-ready')
}
const resize=new ResizeObserver(measure)
onMounted(()=>{
  resize.observe(root.value!)
  void document.fonts.ready.then(measure)
  void nextTick(measure)
})
onUpdated(measure)
onBeforeUnmount(()=>resize.disconnect())
</script>
<template>
  <div ref="root" class="has-indicator" role="group">
    <span class="seg-indicator" ref="marker" aria-hidden="true" />
    <slot />
  </div>
</template>
