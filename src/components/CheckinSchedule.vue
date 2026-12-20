<script setup lang="ts">
import { computed, ref } from 'vue'
import { ChevronDown, Clock3 } from '@lucide/vue'
import { t, weekday } from '../i18n'
import { prefs, save } from '../state'

const props = defineProps<{ compact?: boolean }>()
const expanded = ref(!props.compact)
const week = [0, 1, 2, 3, 4, 5, 6]
const days = computed(() => prefs.value.checkin_weekdays ?? week)
const daily = computed(() => days.value.length === 7)
const time = computed(() => prefs.value.checkin_time || '10:05')
const repeat = computed(() => (daily.value ? t('每天') : days.value.map(weekday).join(' / ')))

function toggleDay(day: number) {
  // 从“每天”点选具体星期即进入自定义模式，至少保留一天。
  const chosen = daily.value ? [] : days.value
  const next = week.filter((d) => (d === day ? !chosen.includes(d) : chosen.includes(d)))
  if (next.length) void save({ checkin_weekdays: next })
}
async function setTime(event: Event) {
  const input = event.target as HTMLInputElement
  if (!input.value || !(await save({ checkin_time: input.value }))) input.value = time.value
}
async function toggle(event: Event) {
  const input = event.target as HTMLInputElement
  if (!(await save({ auto_checkin: input.checked }))) input.checked = !!prefs.value.auto_checkin
}
</script>

<template>
  <section class="checkin-schedule" :class="{ compact }">
    <div class="between">
      <h3 class="row"><Clock3 class="accent" />{{ t('自动签到') }}</h3>
      <button
        v-if="compact"
        class="link push"
        :aria-expanded="expanded"
        :title="t('签到时间') + ' · ' + t('北京时间')"
        @click="expanded = !expanded"
      >
        <span class="clip">{{ repeat }}</span>{{ time }}
        <ChevronDown :class="{ up: expanded }" />
      </button>
      <input
        type="checkbox"
        role="switch"
        class="switch"
        :aria-label="t('自动签到')"
        :checked="prefs.auto_checkin"
        @change="toggle"
      />
    </div>
    <div v-if="expanded" class="options">
      <label class="between">
        {{ t('签到时间') }} · {{ t('北京时间') }}
        <input type="time" required :aria-label="t('签到时间')" :value="time" @change="setTime" />
      </label>
      <div class="segments">
        <button
          :class="{ selected: daily }"
          :aria-pressed="daily"
          @click="save({ checkin_weekdays: week })"
        >
          {{ t('每天') }}
        </button>
        <button
          v-for="day in week"
          :key="day"
          :class="{ selected: !daily && days.includes(day) }"
          :aria-pressed="!daily && days.includes(day)"
          @click="toggleDay(day)"
        >
          {{ weekday(day) }}
        </button>
      </div>
      <small>{{ t('仅为已显示的积分账户签到。错过时间后，当天启动或唤醒应用会补签。') }}</small>
      <small v-if="time < '10:00'">{{ t('Qoder CN 将在北京时间 10:00 开放后签到。') }}</small>
    </div>
  </section>
</template>

<style scoped>
.compact {
  display: contents;
}
.compact > .between {
  grid-area: 1 / 2;
  margin-left: 14px;
  padding-left: 14px;
  border-left: 1px solid var(--stroke);
}
.options {
  display: grid;
  grid-column: 1 / -1;
  gap: 9px;
}
.checkin-schedule h3 {
  flex-shrink: 0;
}
.link {
  min-width: 0;
}
.up {
  transform: rotate(180deg);
}
.segments {
  height: 30px;
}
.segments button {
  flex: 1;
  padding-inline: 3px;
}
.segments button:first-child {
  flex: 1.5;
}
.segments .selected {
  color: var(--link);
  font-weight: 600;
}
</style>
