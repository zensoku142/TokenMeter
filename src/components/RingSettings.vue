<script setup lang="ts">
import { onUnmounted, ref } from 'vue'
import { emitTo } from '@tauri-apps/api/event'
import { Move, PanelBottom, PanelLeft, PanelRight, PanelTop } from '@lucide/vue'
import { t } from '../i18n'
import type { Edge } from '../railGeometry'
import { notify, prefs, save } from '../state'

const docks = [
  ['right', '右侧', PanelRight],
  ['left', '左侧', PanelLeft],
  ['top', '顶部', PanelTop],
  ['bottom', '底部', PanelBottom],
  ['', '自由悬浮', Move],
] as const
const sizes = [
  [44, '紧凑'],
  [58, '标准'],
  [72, '宽松'],
] as const
const bars = [
  [false, '连续'],
  [true, '分段刻度'],
] as const
const edgeKey = 'tokenmeter.window.rail.edge'
const edge = ref(localStorage.getItem(edgeKey) ?? 'right')
// 主面板收起后设置页可能仍然挂载，拖动细环时同步更新选中项。
function syncEdge(event: StorageEvent) {
  if (event.key === edgeKey) edge.value = event.newValue ?? 'right'
}
window.addEventListener('storage', syncEdge)
onUnmounted(() => window.removeEventListener('storage', syncEdge))
async function dock(target: Edge) {
  try {
    await emitTo('floating', 'rail-dock', target)
    edge.value = target
  } catch (e) {
    notify(e)
  }
}
function changeRingColor(event: Event) {
  const field = event.target as HTMLInputElement
  if (/^#[0-9a-f]{6}$/i.test(field.value)) void save({ ring_color: field.value.toUpperCase() })
  else field.value = prefs.value.ring_color
}
</script>

<template>
  <section class="card">
    <h2>{{ t('停靠位置') }}</h2>
    <div
      class="segments positions"
      role="group"
      :aria-label="t('停靠位置')"
      :style="{ '--index': Math.max(0, docks.findIndex(([value]) => value === edge)), '--count': docks.length }"
    >
      <button
        v-for="[value, label, symbol] in docks"
        :key="value"
        :class="{ selected: edge === value }"
        :aria-pressed="edge === value"
        @click="dock(value)"
      >
        <component :is="symbol" />{{ t(label) }}
      </button>
    </div>
    <div class="setting">
      <h2>{{ t('细环宽度') }} <small>{{ prefs.ring_width }} px</small></h2>
      <div class="segments" role="group" :aria-label="t('细环宽度')">
        <button
          v-for="[value, label] in sizes"
          :key="value"
          :class="{ selected: prefs.ring_width === value }"
          :aria-pressed="prefs.ring_width === value"
          @click="save({ ring_width: value })"
        >
          {{ t(label) }}
        </button>
      </div>
    </div>
    <div class="setting">
      <h2>{{ t('详情进度条') }}</h2>
      <div class="segments" role="group" :aria-label="t('详情进度条')">
        <button
          v-for="[segmented, label] in bars"
          :key="label"
          :class="{ selected: (prefs.ring_segmented !== false) === segmented }"
          :aria-pressed="(prefs.ring_segmented !== false) === segmented"
          @click="save({ ring_segmented: segmented })"
        >
          <i :class="{ ticks: segmented }"></i>{{ t(label) }}
        </button>
      </div>
    </div>
    <label class="setting">
      <h2>{{ t('圆环颜色跟随主题') }}</h2>
      <input
        class="switch"
        type="checkbox"
        :checked="prefs.ring_follow_theme !== false"
        @change="save({ ring_follow_theme: prefs.ring_follow_theme === false })"
      />
    </label>
    <div v-if="prefs.ring_follow_theme === false" class="row">
      <label class="space">
        {{ t('圆环自定义颜色') }}
        <input type="text" maxlength="7" :value="prefs.ring_color" @change="changeRingColor" />
      </label>
      <input type="color" :aria-label="t('选择颜色')" :value="prefs.ring_color" @change="changeRingColor" />
    </div>
    <p>{{ t('外环和数字显示主额度剩余量，内环显示同组周额度。') }}</p>
  </section>
</template>

<style scoped>
.setting {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  justify-content: space-between;
  gap: 6px;
  padding-top: 10px;
  border-top: 1px solid var(--line);
}
h2 small {
  margin-left: 4px;
  font-weight: 400;
}
.segments {
  height: 32px;
  padding: 3px;
  border-radius: 9px;
}
.segments button {
  font-size: 12px;
  border-radius: 6px;
  color: var(--muted);
  padding: 0 9px;
}
.segments button.selected {
  font-weight: 600;
  color: var(--value);
}
.positions {
  height: 56px;
  position: relative;
}
.positions::before {
  content: '';
  position: absolute;
  inset: 3px auto 3px 3px;
  width: calc((100% - 6px) / var(--count));
  border-radius: 6px;
  background: var(--selected);
  box-shadow: inset 0 0 0 1px var(--line), 0 1px 3px #0001;
  transform: translateX(calc(var(--index) * 100%));
  transition: transform 280ms cubic-bezier(.37, 0, .22, 1);
}
.positions button {
  position: relative;
  flex: 1;
  flex-direction: column;
  padding: 0;
  gap: 4px;
  transition: color 180ms;
}
.positions button.selected {
  background: transparent;
  box-shadow: none;
}
.positions .selected svg {
  color: var(--link);
}
.segments i {
  width: 22px;
  height: 5px;
  border-radius: 4px;
  background: currentColor;
}
.segments i.ticks {
  border-radius: 1px;
  background: repeating-linear-gradient(to right, currentColor 0 4px, transparent 4px 6px);
}
input[type='text'] {
  width: 104px;
}
input[type='color'] {
  width: 34px;
  padding: 2px;
  cursor: pointer;
}
</style>
