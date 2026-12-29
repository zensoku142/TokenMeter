<script setup lang="ts">
import { computed } from 'vue'
import { useView } from './view'
import Segment from './Segment.vue'
import Topology from './Topology.vue'
import Heatmap from './Heatmap.vue'
import Skyline from './Skyline.vue'
import { calendar } from './calendar'
import { overviewDay } from '../overview'

const {feedback,prefs,word,save,clock,records,lang,compact}=useView()
const activeView=computed(()=>prefs.value?.dashboardStageView||'flow')
const metric=computed(()=>prefs.value?.dashboardHeatmapMetric==='tokens'?'tokens':'cost')
const grid=computed(()=>calendar(records.value?.daily||[],overviewDay(new Date(clock.value)),metric.value,lang.value,
  prefs.value?.vendorColors as Record<string,string>|undefined))
const peak=computed(()=>records.value?.summary.peakDayTokens)
const modes={flow:'flow','3d':'activity3d','2d':'activity2d'}
</script>

<template>
  <section id="dashActivityCol" class="dash-glass-card dash-activity-col" :data-stage="activeView">
    <div class="dash-section-head">
      <div class="dash-heatmap-title-group">
        <h2 id="dashStageTitle" class="dash-section-title">{{ word(activeView==='flow'?'topology.title':'heatmap.title') }}</h2>
        <span id="dashHeatmapMeta" class="dash-surface-sub">{{ activeView!=='flow'&&peak?word('trends.peakDay')+': '+compact(peak):'' }}</span>
      </div>
      <div class="dash-activity-controls">
        <Segment id="dashHeatmapMetricControl" v-if="activeView!=='flow'" class="seg seg--sm" data-control="heatmapMetric">
          <button v-for="key of ['tokens','cost']" :key="key" type="button" :data-val="key" class="seg-btn" :class="{active:metric===key}"
            :aria-pressed="metric===key" @click="metric!==key&&save({dashboardHeatmapMetric:key},true)">{{ word('heatmap.'+key) }}</button>
        </Segment>
        <Segment class="seg seg--sm">
          <button v-for="(label,key) in modes" :key="key" class="seg-btn" :class="{active:activeView===key}"
            :aria-pressed="activeView===key" :data-view="key" @click="activeView!==key&&save({dashboardStageView:key},true)">{{ word('stage.'+label) }}</button>
        </Segment>
      </div>
    </div>
    <div id="meterFlowPending" class="dash-empty" :hidden="!feedback.pending">{{ feedback.pending }}</div>
    <KeepAlive>
      <Topology v-if="activeView==='flow'"/>
    </KeepAlive>
    <Heatmap v-if="activeView==='2d'" :data="grid" :metric="metric"/>
    <KeepAlive>
      <Skyline v-if="activeView==='3d'" :data="grid" :metric="metric"/>
    </KeepAlive>
  </section>
</template>
