<script setup lang="ts">
import { computed } from 'vue'
import { useView, type Session } from './view'
import { contextValue } from './sessions'
const props=defineProps<{row:Session;detail?:boolean}>()
const {prefs,word,clock}=useView()
const left=computed(()=>contextValue(props.row,'remaining',clock.value))
const percent=computed(()=>left.value==null?null:prefs.value?.sessionContextMetric==='remaining'?left.value:100-left.value)
</script>
<template>
  <span class="home-session-context" v-if="percent!=null&&left!=null" :class="{'is-low':left<=10,'is-caution':left>10&&left<=30}"
    :aria-label="word('session.contextUsed',{percent:100-left})">
    <span v-if="detail">{{ word('sessions.context') }}</span>
    <span class="home-session-context-meter"><i :style="{transform:'scaleX('+percent/100+')'}"></i></span>
    <span class="home-session-context-value">{{ percent }}%</span>
  </span>
</template>
