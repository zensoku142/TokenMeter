<script setup lang="ts">
import { onMounted, onUpdated, ref } from 'vue'
const props=defineProps<{anchor:{x:number;y:number;width?:number;height?:number}}>()
const el=ref<HTMLElement>()
function position(){
  const box=el.value!
  const a=props.anchor
  const {width,height}=box.getBoundingClientRect()
  const top=a.y-height-11
  const clamp=(n:number,limit:number)=>Math.round(Math.max(8,Math.min(n,limit-8)))
  const x=clamp(a.x+((a.width??0)-width)/2,innerWidth-width)
  const y=clamp(top>=8?top:a.y+(a.height??0)+11,innerHeight-height)
  box.style.transform='translate3d('+x+'px,'+y+'px,0)'
}
onMounted(()=>{el.value!.showPopover();position()})
onUpdated(position)
</script>
<template>
  <Teleport to="body">
    <div id="dashTooltip" ref="el" class="dash-tooltip" role="tooltip" popover="manual" data-visible="true">
      <slot />
    </div>
  </Teleport>
</template>
