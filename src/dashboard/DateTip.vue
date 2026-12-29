<script setup lang="ts">
import { useView } from './view'
import { shortDate,type Square } from './calendar'
import ChartTip from './ChartTip.vue'

defineProps<{square:Square;anchor:{x:number;y:number;width?:number;height?:number}}>()
const {word,compact,money,lang}=useView()
</script>
<template>
  <ChartTip :anchor="anchor">
    <div class="tt-head">{{ shortDate(square.date,lang) }}</div>
    <template v-if="square.data">
      <div class="tt-row"><span class="tt-name">{{ word('heatmap.tokens') }}</span><span class="tt-val">{{ compact(square.data.tokens) }}</span></div>
      <div class="tt-row" v-if="square.data.cost||square.data.unpricedTokens">
        <span class="tt-name">{{ word('heatmap.cost') }}</span><span class="tt-val">{{ square.data.cost?money(square.data.cost):'—' }}</span>
      </div>
      <div class="tt-row" v-if="square.tool">
        <i class="tt-dot" :style="{background:square.tool.color}"></i>
        <span class="tt-name">{{ word('ledger.topTool') }}</span><span class="tt-val">{{ square.tool.label }}</span>
      </div>
      <div class="tt-sub" v-if="square.data.unpricedTokens">
        {{ word('usage.excludedFromCost',{tokens:square.data.unpricedTokens.toLocaleString('en-US')}) }}
      </div>
    </template>
    <div class="tt-sub" v-else>{{ word('noRecord') }}</div>
  </ChartTip>
</template>
