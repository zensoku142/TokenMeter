<script setup lang="ts">
import { t, weekday } from '../i18n'
import Extensions from './Extensions.vue'
import RingAccounts from './RingAccounts.vue'
import iconsLicense from '../../assets/providers/LICENSE.lobe-icons?raw'
import iconsNotes from '../../assets/providers/README.md?raw'
import petNotes from '../../pet_host/THIRD_PARTY_NOTICES.md?raw'
import appLicense from '../../LICENSE?raw'
import themeLicense from '../../third_party/token-monitor/LICENSE?raw'
import popoverLicense from '../../node_modules/@oddbird/popover-polyfill/LICENSE?raw'
import { onMounted, ref, computed } from 'vue'
import { invoke } from '@tauri-apps/api/core'
import { open } from '@tauri-apps/plugin-dialog'
import { nativeDialog } from '../widget/management'
import { useAccountVisibility } from '../widget/bridge'
import { Plus, Trash2 } from '@lucide/vue'
import { accounts, config, dayKey, error, icon, name, notify, prefs, providers, save } from '../state'
import type { Preferences, Account } from '../types'

const props = defineProps<{ page: string; updates?: boolean }>()
const emit = defineEmits<{
  edit: [account?: Account, provider?: string]
  add: []
  orderRings: []
}>()
type Flag = { [K in keyof Preferences]-?: Preferences[K] extends boolean ? K : never }[keyof Preferences]
const alerts: [Flag, string, string][] = [
  ['alerts', '低额度提醒', '仅在成功刷新后提醒，同一低额度状态不会重复打扰。'],
  ['reset_news', 'Codex 公开重置提醒', '显示 TIBO 社区重置动态并提醒新消息，不代表个人额度到账。'],
  [
    'forecast',
    '显示额度消耗预测',
    'Codex 按近 1 小时本机用量估算剩余 Token，需至少 10 分钟连续样本，额度下降至少 2 个百分点。',
  ],
]
type Location = { current: string; pending?: string; error: string }
const location = ref<Location>()
onMounted(async () => {
  if (props.page === 'system') location.value = await invoke<Location>('data_location')
})
function chooseDirectory() {
  return nativeDialog(() => open({ directory: true, multiple: false }))
}
async function migrate(cancel: boolean, restoreDefault = false) {
  const target = cancel || restoreDefault ? null : await chooseDirectory()
  if (!target && !cancel && !restoreDefault) return
  try {
    location.value = await invoke<Location>('move_data', { target, restoreDefault })
  } catch (e) {
    notify(e)
  }
}
const connecting = ref(false)
async function connectCC() {
  connecting.value = true
  try {
    await invoke('connect_cc')
    notify(t('已连接') + ' · CC Switch')
  } catch (e) {
    notify(error(String(e)))
  } finally {
    connecting.value = false
  }
}
const clearStart = ref('')
const clearEnd = ref('')
const clearValid = computed(
  () => clearStart.value && clearEnd.value && clearStart.value <= clearEnd.value && clearEnd.value <= dayKey(),
)
const confirming = ref(false)
const clearing = ref(false)
async function clearHistory() {
  if (!confirming.value || !clearValid.value || clearing.value) return
  clearing.value = true
  try {
    await invoke('clear_history', { start: clearStart.value, end: clearEnd.value })
    clearStart.value = clearEnd.value = ''
    notify(t('已清除所选日期的用量记录'))
  } catch {
    notify(t('清除失败，请重试'))
  } finally {
    clearing.value = confirming.value = false
  }
}
const fromDate = ref(dayKey())
const toDate = ref(dayKey())
async function addDates(preset = false) {
  if (!preset && (!fromDate.value || !toDate.value || fromDate.value > toDate.value)) {
    notify('开始日期不能晚于结束日期。')
    return
  }
  try {
    const holidays = await invoke<string>('merge_holidays', {
      current: prefs.value.pricing.holidays,
      addition: preset ? null : fromDate.value + '..' + toDate.value,
    })
    pricing({ holidays })
  } catch (e) {
    notify(e)
  }
}
function pricing(change: Partial<Preferences['pricing']>) {
  save({ pricing: { ...prefs.value.pricing, ...change } })
}
function editPeriod(row: number, col: number, event: Event) {
  const periods = prefs.value.pricing.periods.map((pair) => pair.slice())
  periods[row][col] = (event.target as HTMLInputElement).value
  pricing({ periods })
}
function documentLanguage() {
  return document.documentElement.lang.toLowerCase()
}
function toggleDay(index: number) {
  const list = prefs.value.pricing.weekdays
  pricing({ weekdays: list.includes(index) ? list.filter((v) => v !== index) : [...list, index] })
}
function update(key: keyof Preferences, event: Event) {
  const input = event.target as HTMLInputElement
  save({ [key]: input.type === 'time' ? input.value : input.valueAsNumber })
}
const tab = ref(props.updates ? 1 : 0)
const systemTabs = ['数据存储', '更新与关于']
const connectedProviders = computed(() => [...new Set(accounts.value.map(a => a.provider))])
// 停用的账户仍可编辑，只有启用中的账户能切换显示和刷新。
const profiles = computed(() => config.value?.accounts.filter(a => a.profile) ?? [])
const { shown, setPinned } = useAccountVisibility()
</script>
<template>
  <div class="settings-page">
    <Extensions v-if="page === 'pets'" pets />
    <RingAccounts v-else-if="page === 'rings'" @order-rings="emit('orderRings')" />
    <template v-else-if="page === 'multi'">
      <section class="settings-page-card">
        <label class="tm-ui-row settings-item">
          <span class="settings-item-text">
            <span class="settings-item-title">{{ t('启用多账户') }}</span>
            <small class="settings-item-desc">{{ t('同时查看同一平台上个人和工作账户的额度，不会切换命令行登录。') }}</small>
          </span>
          <input class="tm-ui-checkbox settings-switch" type="checkbox" :checked="prefs.multi" @change="save({ multi: !prefs.multi })" />
        </label>
        <small v-if="prefs.multi && profiles.length">{{ t('关闭后，其他账户会隐藏并暂停刷新，默认账户不受影响。') }}</small>
      </section>
      <section v-if="prefs.multi" class="settings-page-card">
        <button v-if="!connectedProviders.length" class="main-view-link" @click="emit('add')">
          <Plus aria-hidden="true" /><span class="main-view-link-title">{{ t('添加第一个账户') }}</span>
          <span class="main-view-link-meta">{{ t('选择平台') }}</span>
        </button>
        <template v-else>
          <h2>{{ t('添加另一个账户') }}</h2>
          <p>{{ t('选择平台，填写另一个账户的登录信息。原账户会保留。') }}</p>
          <div class="row">
            <button v-for="id in connectedProviders" :key="id" class="tm-ui-button"
              :aria-label="t('添加另一个账户') + ' · ' + providers[id]" @click="emit('edit', undefined, id)">
              <img class="logo" :class="id" :src="icon(id)" alt="" />{{ providers[id] }}<Plus aria-hidden="true" />
            </button>
          </div>
        </template>
      </section>
      <section v-if="profiles.length" class="settings-page-card">
        <div class="between">
          <h2>{{ t('其他账户') }} · {{ profiles.length }}</h2>
          <small v-if="prefs.multi">{{ t('显示并自动刷新') }}</small>
        </div>
        <p v-if="!prefs.multi">{{ t('多账户已关闭，已有配置已保留。') }}</p>
        <div v-for="a in profiles" :key="a.id" class="row">
          <img class="logo" :class="a.provider" :src="icon(a.provider)" alt="" />
          <div class="settings-item-text">
            <span class="clip" :title="name(a)">{{ name(a) }}</span>
            <small v-if="a.fields.CC_SWITCH_ACCOUNT_ID">CC Switch</small>
          </div>
          <button class="link" @click="emit('edit', a)">{{ t('编辑') }}</button>
          <input v-if="accounts.includes(a)" class="tm-ui-checkbox settings-switch" type="checkbox"
            :aria-label="name(a) + ' ' + t('显示')" :title="t('显示并自动刷新')" :checked="shown(a)" @change="setPinned(a, $event)" />
          <small v-else>{{ t('已暂停') }}</small>
        </div>
      </section>
      <section v-if="prefs.multi" class="settings-page-card">
        <label class="tm-ui-row settings-item">
          <span class="settings-item-text">
            <span class="settings-item-title">{{ t('自动导入 CC Switch 账户（可选）') }}</span>
            <small class="settings-item-desc">{{ t('启动时导入托管的 Codex 账户，新账户默认隐藏。') }}</small>
          </span>
          <input class="tm-ui-checkbox settings-switch" type="checkbox" :checked="prefs.cc_switch"
            @change="save({ cc_switch: !prefs.cc_switch })" />
        </label>
        <template v-if="prefs.cc_switch">
          <small>{{ t('连接会开启仅限本机访问的调试端口。要查询额度，请打开对应账户的“显示并自动刷新”。') }}</small>
          <button class="tm-ui-button push" :disabled="connecting" @click="connectCC">
            {{ t(connecting ? '正在连接…' : '连接 CC Switch') }}
          </button>
        </template>
      </section>
    </template>
    <template v-else>
      <div v-if="page === 'system'" class="tabs section-tabs" :style="{ '--period-index': tab, '--period-count': systemTabs.length }">
        <span class="tab-indicator" aria-hidden="true"></span>
        <button
          v-for="(text, i) in systemTabs"
          :key="text"
          class="tab"
          :class="{ selected: i === tab, active: i === tab }"
          :aria-pressed="i === tab"
          @click="tab = i"
        >
          {{ t(text) }}
        </button>
      </div>
      <!-- 让内容在独立视口里滚动，玻璃标签栏下不会再透出上一行文字。 -->
      <div class="settings-content" :key="page + tab">
        <template v-if="page === 'collection'">
          <section class="settings-page-card">
            <label class="tm-ui-row settings-item">
              <span class="settings-item-text">
                <span class="settings-item-title">{{ t('刷新间隔') }}</span>
                <small class="settings-item-desc">{{ t('只刷新已开启“显示”的额度账户。') }}</small>
              </span>
              <span class="with-unit">
                <input class="tm-ui-input" type="number" min="5" max="86400" :value="prefs.interval" @change="update('interval', $event)" />
                <small>{{ t('秒') }}</small>
              </span>
            </label>
          </section>
          <section v-for="[key, title, help] in alerts" :key="key" class="settings-page-card">
            <label class="tm-ui-row settings-item">
              <span class="settings-item-text">
                <span class="settings-item-title">{{ t(title) }}</span>
                <small class="settings-item-desc">{{ t(help) }}</small>
              </span>
              <input class="tm-ui-checkbox settings-switch" type="checkbox" :checked="prefs[key]" @change="save({ [key]: !prefs[key] })" />
            </label>
            <template v-if="key === 'alerts' && prefs.alerts">
              <label class="tm-ui-row settings-item"
                >{{ t('剩余额度阈值（%）')
                }}<input class="tm-ui-input"
                  type="number"
                  min="1"
                  max="50"
                  :value="prefs.threshold"
                  @change="update('threshold', $event)"
              /></label>
              <label class="tm-ui-row settings-item"
                >{{
                  t('剩余超过 {threshold}% 时提醒恢复').replace(
                    '{threshold}',
                    String(prefs.threshold + 5),
                  )
                }}<input
                  class="tm-ui-checkbox settings-switch"
                  type="checkbox"
                  :checked="prefs.recovery"
                  @change="save({ recovery: !prefs.recovery })"
              /></label>
              <label class="tm-ui-row settings-item"
                >{{ t('静默时段')
                }}<input
                  class="tm-ui-checkbox settings-switch"
                  type="checkbox"
                  :checked="prefs.quiet"
                  @change="save({ quiet: !prefs.quiet })"
              /></label>
              <div class="row end" v-if="prefs.quiet">
                <input class="tm-ui-input"
                  type="time"
                  :value="prefs.quiet_start"
                  @change="update('quiet_start', $event)"
                />{{ t('至')
                }}<input class="tm-ui-input" type="time" :value="prefs.quiet_end" @change="update('quiet_end', $event)" />
              </div>
            </template>
          </section>
          <section v-if="accounts.some((a) => a.provider === 'deepseek')" class="settings-page-card">
            <label class="tm-ui-row settings-item"
              >{{ t('DeepSeek 峰谷提示') }}
              <input
                type="checkbox"
                class="tm-ui-checkbox settings-switch"
                :checked="prefs.pricing.enabled"
                @change="pricing({ enabled: !prefs.pricing.enabled })"
              />
            </label>
            <template v-if="prefs.pricing.enabled">
              <div class="tm-ui-row settings-item" v-for="(times, i) in prefs.pricing.periods" :key="i">
                {{ t('高峰时段') }} {{ i + 1 }} · {{ t('北京时间') }}
                <div class="row">
                  <input class="tm-ui-input"
                    v-for="(v, j) in times"
                    :key="j"
                    type="time"
                    :value="v"
                    @change="editPeriod(i, j, $event)"
                  />
                </div>
              </div>
              <div class="segments weekdays">
                <button
                  v-for="n in 7"
                  :key="n"
                  :class="{ selected: prefs.pricing.weekdays.includes(n - 1) }"
                  :aria-pressed="prefs.pricing.weekdays.includes(n - 1)"
                  @click="toggleDay(n - 1)"
                >
                  {{ weekday(n - 1) }}
                </button>
              </div>
              <div class="row date-range">
                <input class="tm-ui-input" type="date" :aria-label="t('开始日期')" v-model="fromDate" />{{ t('至') }}
                <input class="tm-ui-input" type="date" :aria-label="t('结束日期')" v-model="toDate" />
                <button class="tm-ui-button" @click="addDates()">{{ t('添加范围') }}</button>
              </div>
              <label class="tm-ui-row settings-item holidays"
                >{{ t('空闲日期')
                }}<input class="tm-ui-input"
                  type="text"
                  :value="prefs.pricing.holidays"
                  placeholder="YYYY-MM-DD..YYYY-MM-DD"
                  @change="pricing({ holidays: ($event.target as HTMLInputElement).value })"
              /></label>
              <div class="row">
                <button class="tm-ui-button" @click="addDates(true)">{{ t('载入 2026 官方节假日') }}</button>
                <button
                  class="link"
                  @click="invoke('holiday_notice', { language: documentLanguage() }).catch(notify)"
                >
                  {{ t('查看国务院通知') }}
                </button>
              </div>
            </template>
          </section>
        </template>
        <template v-if="page === 'system' && tab === 0">
          <section class="settings-page-card">
            <h2 class="settings-group-header">{{ t('用量历史') }}</h2>
            <label class="tm-ui-row settings-item">{{ t('保留 Codex 本机日摘要') }}
              <input type="checkbox" class="tm-ui-checkbox settings-switch" :checked="prefs.codex_archive !== false"
                @change="save({ codex_archive: ($event.target as HTMLInputElement).checked })" />
            </label>
            <small>{{ t('关闭后暂停更新，保留已保存的摘要。仅保留可识别的会话用量，不含原文。') }}</small>
            <small>{{ t('开启时，仪表盘还会在本机缓存一份按工具和日期汇总的用量与费用，加快重启后的首次显示。不含工作区和会话名称。') }}</small>
            <small>{{ t('额度实测保留近 14 天。清除包含账户面板记录、Codex 额度实测和所有目录的日摘要，不影响平台账单、预估或原始日志。') }}</small>
            <label class="tm-ui-row settings-item">{{ t('开始日期') }}
              <input class="tm-ui-input" type="date" v-model="clearStart" :max="dayKey()" :disabled="confirming" />
            </label>
            <label class="tm-ui-row settings-item">{{ t('结束日期') }}
              <input class="tm-ui-input" type="date" v-model="clearEnd" :min="clearStart" :max="dayKey()" :disabled="confirming" />
            </label>
            <small v-if="clearEnd && clearStart > clearEnd">{{ t('开始日期不能晚于结束日期。') }}</small>
            <template v-if="confirming">
              <small>{{ t('将永久清除以上记录（含首尾两天），这些日期不会重新写入历史。') }}</small>
              <small>{{ t('下次同步时，Hub 也将移除这些日期的本机统计。') }}</small>
              <div class="row end">
                <button class="tm-ui-button" :disabled="clearing" @click="confirming = false">{{ t('取消') }}</button>
                <button class="primary danger" :disabled="clearing" @click="clearHistory">{{ t('确认清除') }}</button>
              </div>
            </template>
            <div v-else class="row end">
              <button class="tm-ui-button" :disabled="!clearValid" @click="confirming = true">
                <Trash2 />{{ t('清除数据') }}
              </button>
            </div>
          </section>
          <section class="settings-page-card" v-if="location">
            <h2 class="settings-group-header">{{ t('应用数据目录') }}</h2>
            <input class="tm-ui-input" type="text" :aria-label="t('应用数据目录')" :value="location.pending || location.current" readonly />
            <small>{{ location.error || t('更改后需重启，迁移完成前不会删除原目录。') }}</small>
            <div class="row end">
              <button class="tm-ui-button" @click="migrate(false, true)">{{ t('恢复默认目录') }}</button>
              <button class="tm-ui-button" @click="migrate(false)">{{ t('选择…') }}</button>
              <button v-if="location.pending" class="tm-ui-button" @click="migrate(true)">
                {{ t('取消迁移') }}
              </button>
            </div>
          </section>
        </template>
        <template v-if="page === 'system' && tab === 1">
          <Extensions :pets="false" />
          <details class="settings-page-card">
            <summary class="main-view-link">{{ t('来源与许可') }}</summary>
            <pre>{{ [appLicense, 'Token Monitor v0.111.0', themeLicense, '@oddbird/popover-polyfill', popoverLicense, iconsNotes, iconsLicense, petNotes].join('\n') }}</pre>
          </details>
        </template>
      </div>
    </template>
  </div>
</template>
<style scoped>
.weekdays { height: auto; }
.weekdays button { flex: 1; padding: 4px 1px; font-size: .625rem; }
.holidays input { flex: 1; min-width: 110px; }
.date-range input { flex: 1 1 110px; }
.date-range button { margin-left: auto; }
.logo { width: 16px; height: 16px; }
.with-unit {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 6px;
}
.with-unit input { width: 72px; text-align: right; }
summary {
  cursor: pointer;
}
pre {
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  user-select: text;
}
</style>
