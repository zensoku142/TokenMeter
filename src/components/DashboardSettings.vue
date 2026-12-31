<script setup lang="ts">
import { ref } from 'vue'
import { invoke } from '@tauri-apps/api/core'
import { ChevronRight, RotateCcw, Settings } from '@lucide/vue'
import { t } from '../i18n'
import { providers } from '../state'
import { dashboardChoices, dashboardPeriods, type DashboardPeriod } from '../overview'
import type { DashboardOptions, DashboardState } from '../types'

defineProps<{
  options: DashboardOptions
  periods: DashboardPeriod[]
  accounts: DashboardState['accounts']
  failed: boolean
}>()
type Patch = Partial<DashboardOptions>
const emit = defineEmits<{ change: [patch: Patch | ((current: DashboardOptions) => Patch)]; reset: [] }>()
const popover = ref<HTMLElement>()
const open = ref(false)
const appError = ref(false)

async function openAppSettings() {
  appError.value = false
  try {
    await invoke('dashboard_open_settings')
    popover.value?.hidePopover()
  } catch {
    appError.value = true
  }
}

function togglePeriod(key: DashboardPeriod) {
  // 每次根据当前的预览重算，快速点击也不能移除最后一个可见时段。
  emit('change', ({ periods }) => {
    const next = dashboardChoices.filter(id => periods.includes(id) !== (key === id))
    return next.length ? { periods: next } : {}
  })
}
function toggleCard(key: string) {
  emit('change', current => {
    const hidden = new Set(current.hidden_cards)
    if (hidden.has(key)) hidden.delete(key)
    else hidden.add(key)
    return { hidden_cards: [...hidden] }
  })
}

function select(field: 'ribbon' | 'window' | 'backdrop' | 'flow_mode', event: Event) {
  emit('change', { [field]: (event.target as HTMLSelectElement).value })
}
</script>

<template>
  <button class="dash-settings-trigger" popovertarget="dashSettings" :aria-label="t('仪表盘设置')"
    :title="t('仪表盘设置')" :aria-expanded="open"><Settings /></button>
  <section id="dashSettings" ref="popover" class="dash-settings" popover="auto" role="dialog"
    aria-labelledby="dashSettingsTitle" @toggle="open = popover?.matches(':popover-open') ?? false">
    <div class="between">
      <h2 id="dashSettingsTitle">{{ t('仪表盘设置') }}</h2>
      <button class="reset" :aria-label="t('重置仪表盘设置')" :title="t('重置仪表盘设置')" @click="emit('reset')">
        <RotateCcw />
      </button>
    </div>
    <p v-if="failed || appError" role="alert">{{ t(appError ? '无法打开应用设置' : '保存失败，已恢复上次设置') }}</p>
    <div>
      <section class="dash-settings-group">
        <h3 id="dashPeriodChoicesLabel">{{ t('统计范围按钮') }}</h3>
        <label>{{ t('跟随主应用') }}
          <input type="checkbox" class="switch" autofocus :checked="options.follow_periods"
            @change="emit('change', { follow_periods: !options.follow_periods })" />
        </label>
        <div class="period-tab-list" role="group" aria-labelledby="dashPeriodChoicesLabel">
          <button v-for="key in options.follow_periods ? periods : dashboardChoices" :key="key"
            class="period-tab-chip" :value="key" :aria-pressed="periods.includes(key)"
            :disabled="options.follow_periods || (periods.length === 1 && periods.includes(key))"
            @click="togglePeriod(key)">{{ t(dashboardPeriods[key]) }}</button>
        </div>
      </section>
      <section class="dash-settings-group">
        <h3>{{ t('总览') }}</h3>
        <label>{{ t('实时速率') }}
          <input type="checkbox" class="switch" :checked="options.show_velocity"
            @change="emit('change', { show_velocity: !options.show_velocity })" />
        </label>
        <label>{{ t('额度') }}
          <input type="checkbox" class="switch" :checked="options.show_quotas"
            @change="emit('change', { show_quotas: !options.show_quotas })" />
        </label>
        <label>{{ t('显示低额度提示') }}
          <input type="checkbox" class="switch" :checked="options.highlight_low" :disabled="!options.show_quotas"
            @change="emit('change', { highlight_low: !options.highlight_low })" />
        </label>
        <details v-if="accounts.length && options.show_quotas">
          <summary>{{ t('额度卡片') }}<ChevronRight /></summary>
          <small>{{ t('仅更改仪表盘显示，不影响采集、签到或提醒。') }}</small>
          <label v-for="account in accounts" :key="account.key">
            {{ providers[account.provider] || account.provider }} {{ account.alias }}
            <input type="checkbox" class="switch" :checked="!options.hidden_cards.includes(account.key)"
              @change="toggleCard(account.key)" />
          </label>
        </details>
        <label>{{ t('用量条分段') }}
          <select :value="options.ribbon" @change="select('ribbon', $event)">
            <option value="tools">{{ t('AI 工具') }}</option>
            <option value="tokens">{{ t('Token 类型') }}</option>
          </select>
        </label>
        <label>{{ t('流向动画') }}
          <input type="checkbox" class="switch" :checked="options.flow_animation"
            @change="emit('change', { flow_animation: !options.flow_animation })" />
        </label>
        <label>{{ t('动画模式') }}
          <select :disabled="!options.flow_animation" :value="options.flow_mode" @change="select('flow_mode', $event)">
            <option value="sync">{{ t('同步') }}</option>
            <option value="stagger">{{ t('交错') }}</option>
          </select>
        </label>
        <label>{{ t('流向悬停详情') }}
          <input type="checkbox" class="switch" :checked="options.flow_tooltips"
            @change="emit('change', { flow_tooltips: !options.flow_tooltips })" />
        </label>
      </section>
      <section class="dash-settings-group">
        <h3>{{ t('外观') }}</h3>
        <label>{{ t('显示方式') }}
          <select :value="options.window" @change="select('window', $event)">
            <option value="floating">{{ t('始终置顶') }}</option>
            <option value="normal">{{ t('普通窗口') }}</option>
            <option value="desktop">{{ t('固定在桌面') }}</option>
          </select>
        </label>
        <label>{{ t('背景') }}
          <select :value="options.backdrop" @change="select('backdrop', $event)">
            <option value="inherit">{{ t('跟随主窗口') }}</option>
            <option value="solid">{{ t('纯色') }}</option>
            <option value="acrylic">{{ t('Acrylic（亚克力）') }}</option>
            <option value="frosted">{{ t('磨砂玻璃') }}</option>
            <option value="mica">{{ t('Mica（云母）') }}</option>
            <option value="mica-alt">{{ t('Mica Alt（云母变体）') }}</option>
            <option value="accent">{{ t('Accent Blur（实验性）') }}</option>
          </select>
        </label>
      </section>
    </div>
    <button class="open-settings" @click="openAppSettings">{{ t('打开应用设置') }}</button>
  </section>
  <p v-if="failed && !open" class="save-error" role="alert">{{ t('保存失败，已恢复上次设置') }}</p>
</template>

<style scoped>
.dash-settings-trigger {
  anchor-name:--dashboard-settings;
  inline-size:28px;
  block-size:28px;
  padding:0;
  color:var(--text);
  background:var(--control);
}
svg { inline-size:14px; block-size:14px; }
.dash-settings {
  --space:10px;
  --rule:1px solid var(--line);
  position:fixed;
  /* 不支持锚点定位的 WebView 沿用标题栏下方的固定边距。 */
  inset:48px 12px auto auto;
  top:max(8px,calc(anchor(--dashboard-settings bottom,40px) + 8px));
  right:max(8px,anchor(--dashboard-settings right,12px));
  margin:0;
  padding:14px;
  width:320px;
  max-width:calc(100vw - 16px);
  max-height:calc(100vh - 60px);
  overflow:auto;
  border:1px solid var(--stroke);
  border-radius:8px;
  box-shadow:0 12px 32px var(--shadow),0 3px 8px #0001;
  backdrop-filter:blur(18px);
  background:color-mix(in srgb,var(--popup) 88%,transparent);
  color:var(--text);
  line-height:1.5;
  font-size:var(--report-label);
}
.dash-settings:is(:popover-open,.\:popover-open) { display:grid; gap:var(--space); }
.dash-settings :is(h2,h3,[role=alert]) { margin:0; }
.dash-settings h2 { font-size:calc(14px * var(--ui-scale)); }
.reset { width:24px; height:24px; padding:0; }
.reset, .open-settings, h3, small, summary svg { color:var(--muted); }
h3, .period-tab-chip { font-size:var(--report-tiny); }
h3 { font-weight:500; letter-spacing:.12em; }
small { font-size:var(--report-caption); }
.dash-settings-group:not(:first-child) {
  padding-block-start:var(--space);
  margin-block-start:var(--space);
}
.dash-settings-group + section, :is(label,details) + :is(label,details) {
  border-block-start:var(--rule);
}
label, summary {
  display:flex;
  align-items:center;
  gap:8px;
  justify-content:space-between;
  padding-block:5px;
  min-height:32px;
}
summary { list-style:none; cursor:pointer; }
summary::-webkit-details-marker { display:none; }
details[open] svg { transform:rotate(90deg); }
details label { margin-inline-start:8px; }
input.switch { margin:0; block-size:20px; inline-size:34px; }
.switch::before {
  inline-size:14px;
  block-size:14px;
  background:var(--muted);
}
.switch:checked { border-color:var(--text); background:var(--text); }
.switch:checked::before { background:var(--bg); transform:translateX(14px); }
select, .period-tab-list, .period-tab-chip { border:var(--rule); }
select {
  max-inline-size:65%;
  padding-inline:6px;
  height:29px;
  cursor:pointer;
  background:var(--control);
  border-radius:7px;
}
option, .save-error { background:var(--popup); }
.period-tab-list {
  width:fit-content;
  max-inline-size:100%;
  display:flex;
  flex-flow:row wrap;
  padding:3px;
  gap:3px;
  border-radius:10px;
}
.period-tab-chip {
  height:24px;
  min-inline-size:30px;
  padding-inline:5px;
  border-radius:999px;
}
.period-tab-chip[aria-pressed=false] { background:transparent; color:var(--muted); }
.period-tab-chip[aria-pressed=true] { border-color:var(--stroke); background:var(--selection); }
.period-tab-chip:disabled { opacity:.85; cursor:default; }
.open-settings { block-size:26px; }
[role=alert] { color:var(--red); margin:0; }
.save-error { position:fixed; inset:50px 20px auto auto; z-index:2; padding:8px; }
</style>
