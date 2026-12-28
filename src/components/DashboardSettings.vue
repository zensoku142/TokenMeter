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

// Token Monitor v0.111.0 dashboard.js 中的周期切换规则，保留最后一个入口。
function togglePeriod(key: DashboardPeriod) {
  // 同一帧连续操作时 props 尚未重新渲染，在队列中按顺序计算每次修改。
  emit('change', current => {
    const selected = new Set(current.periods)
    if (selected.has(key) && selected.size === 1) return {}
    if (selected.has(key)) selected.delete(key)
    else selected.add(key)
    return { periods: dashboardChoices.filter(p => selected.has(p)) }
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
/* 移植 Token Monitor v0.111.0 dashboard.css 与 styles.css。MIT 见 third_party/token-monitor。 */
.dash-settings-trigger {
  anchor-name: --dashboard-settings;
  width: 28px;
  height: 28px;
  padding: 0;
  color: var(--text);
  background: var(--control);
}
svg { width: 14px; height: 14px; }
.dash-settings {
  position: fixed;
  inset: 48px 12px auto auto;
  top: max(8px, calc(anchor(--dashboard-settings bottom, 40px) + 8px));
  right: max(8px, anchor(--dashboard-settings right, 12px));
  margin: 0;
  width: min(320px, calc(100vw - 16px));
  max-height: calc(100vh - 60px);
  overflow: auto;
  padding: 14px;
  color: var(--text);
  background: color-mix(in srgb, var(--popup) 88%, transparent);
  backdrop-filter: blur(18px);
  border: 1px solid var(--stroke);
  border-radius: 8px;
  box-shadow: 0 12px 32px var(--shadow), 0 3px 8px #0001;
  font-size: calc(11px * var(--ui-scale));
  line-height: 1.5;
}
.dash-settings:is(:popover-open, .\:popover-open) { display: grid; gap: 10px; }
.dash-settings h2 { font-size: calc(14px * var(--ui-scale)); margin: 0; }
.reset { width: 24px; height: 24px; padding: 0; color: var(--muted); }
.dash-settings-group + .dash-settings-group {
  margin-top: 10px;
  padding-top: 10px;
  border-top: 1px solid var(--line);
}
h3 { color: var(--muted); font-size: calc(10px * var(--ui-scale)); letter-spacing: .12em; margin: 0; font-weight: 500; }
label, summary {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  min-height: 32px;
  padding-block: 5px;
}
label + label, details, details + label { border-top: 1px solid var(--line); }
summary { cursor: pointer; list-style: none; }
summary::-webkit-details-marker { display: none; }
summary svg { color: var(--muted); }
details[open] svg { transform: rotate(90deg); }
details label { margin-left: 8px; }
small { font-size: calc(10.5px * var(--ui-scale)); color: var(--muted); }
input.switch { width: 34px; height: 20px; margin: 0; }
.switch::before { width: 14px; height: 14px; background: var(--muted); }
.switch:checked { background: var(--text); border-color: var(--text); }
.switch:checked::before { transform: translateX(14px); background: var(--bg); }
select {
  max-width: 65%;
  height: 29px;
  padding-inline: 6px;
  background: var(--control);
  border: 1px solid var(--line);
  border-radius: 7px;
  cursor: pointer;
}
option { background: var(--popup); }
.period-tab-list {
  display: flex;
  flex-wrap: wrap;
  gap: 3px;
  width: fit-content;
  max-width: 100%;
  padding: 3px;
  border: 1px solid var(--line);
  border-radius: 10px;
}
.period-tab-chip {
  min-width: 30px;
  height: 24px;
  padding-inline: 5px;
  border: 1px solid var(--line);
  border-radius: 999px;
  background: var(--control);
  font-size: calc(10px * var(--ui-scale));
}
.period-tab-chip[aria-pressed="false"] { color: var(--muted); background: transparent; }
.period-tab-chip[aria-pressed="true"] { background: var(--selection); border-color: var(--stroke); }
.period-tab-chip:disabled { cursor: default; opacity: .85; }
.open-settings { color: var(--muted); height: 26px; }
[role='alert'] { color: var(--red); margin: 0; }
.save-error { position: fixed; top: 50px; right: 20px; background: var(--popup); padding: 8px; z-index: 2; }
</style>
