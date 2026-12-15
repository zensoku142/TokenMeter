<script setup lang="ts">
import { t } from '../i18n'
import Extensions from './Extensions.vue'
import iconsLicense from '../../assets/providers/LICENSE.lobe-icons?raw'
import iconsNotes from '../../assets/providers/README.md?raw'
import petNotes from '../../pet_host/THIRD_PARTY_NOTICES.md?raw'
import appLicense from '../../LICENSE?raw'
import { onMounted, ref, computed } from 'vue'
import { invoke } from '@tauri-apps/api/core'
import { open } from '@tauri-apps/plugin-dialog'
import { ChevronRight, Palette, Monitor, Bell, Folder, FolderOpen, Trash2 } from '@lucide/vue'
import {
  accounts,
  active,
  choose,
  config,
  dark,
  dayKey,
  error,
  icon,
  name,
  notify,
  option,
  page,
  material,
  surfaceLevel,
  prefs,
  save,
  shortName,
} from '../state'
import type { Preferences, Account } from '../types'

const emit = defineEmits<{ edit: [account?: Account, provider?: string, add?: boolean] }>()
type Flag = { [K in keyof Preferences]-?: Preferences[K] extends boolean ? K : never }[keyof Preferences]
const behavior: [Flag, string, string][] = [
  ['edge_hide', '贴边自动隐藏', '靠近屏幕边缘时隐藏悬浮球'],
  ['counterclockwise', '周额度环逆时针', '开启后逆时针显示周额度，关闭时顺时针显示'],
  ['autostart', '开机自动运行', '登录 Windows 后启动 TokenMeter'],
]
const floatingControls = computed(() =>
  prefs.value.floating === 'light_ring' ? behavior.filter(([key]) => key !== 'edge_hide') : behavior,
)
function changeLevel(event: Event) {
  const level = (event.target as HTMLInputElement).valueAsNumber
  if (material.value === 'basic')
    save(dark.value ? { dark_transparency: level } : { light_transparency: level })
  else save(dark.value ? { dark_opacity: level } : { light_opacity: level })
}
const alerts: [Flag, string, string][] = [
  ['alerts', '低额度提醒', '仅在成功刷新后提醒，同一低额度状态不会重复打扰。'],
  ['reset_news', 'Codex 公开重置提醒', '显示 TIBO 社区重置动态并提醒新消息，不代表个人额度到账。'],
  [
    'forecast',
    '显示额度消耗预测',
    'Codex 按近 1 小时本机用量估算剩余 Token，需至少 10 分钟连续样本，额度下降至少 2 个百分点。',
  ],
]
const styles: [Preferences['floating'], string][] = [
  ['ball', '悬浮球'],
  ['light_ring', '细环'],
  ['hidden', '仅托盘'],
]
const themes: [Preferences['theme'], string][] = [
  ['system', '跟随系统'],
  ['light', '浅色'],
  ['dark', '深色'],
]
type Location = { current: string; pending?: string; error: string }
const location = ref<Location>()
onMounted(async () => {
  if (page.value === 'system') location.value = await invoke<Location>('data_location')
})
async function migrate(cancel: boolean, restoreDefault = false) {
  const target = cancel || restoreDefault ? null : await open({ directory: true, multiple: false })
  if (!target && !cancel && !restoreDefault) return
  try {
    location.value = await invoke<Location>('move_data', { target, restoreDefault })
  } catch (e) {
    notify(e)
  }
}
async function selectRoot(key: string) {
  const path = await open({ directory: true, multiple: false })
  if (path) await save({ roots: { ...prefs.value.roots, [key]: path } })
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
function changeRingColor(event: Event) {
  const field = event.target as HTMLInputElement
  if (/^#[0-9a-f]{6}$/i.test(field.value)) void save({ ring_color: field.value.toUpperCase() })
  else field.value = prefs.value.ring_color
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
function weekday(index: number) {
  return new Date(2024, 0, 1 + index).toLocaleDateString(
    prefs.value.language === 'system' ? undefined : prefs.value.language,
    { weekday: 'short' },
  )
}
function toggleDay(index: number) {
  const list = prefs.value.pricing.weekdays
  pricing({ weekdays: list.includes(index) ? list.filter((v) => v !== index) : [...list, index] })
}
function update(key: keyof Preferences, event: Event) {
  const input = event.target as HTMLInputElement
  save({ [key]: input.type === 'time' || input.type === 'color' ? input.value : input.valueAsNumber })
}
const tab = ref(0)
const menu: Record<string, string[]> = {
  desktop: ['悬浮与启动', '桌宠'],
  collection: ['采集与统计', '提醒规则'],
  system: ['数据存储', '更新与关于'],
}
const localeNames: Record<string, string> = {
  'zh-cn': '简体中文',
  'zh-tw': '繁體中文',
  en: 'English',
  ja: '日本語',
  ko: '한국어',
  system: '跟随系统',
}
const routes = computed(() => {
  const p = prefs.value
  return [
    {
      group: '桌面显示',
      items: [
        {
          id: 'appearance',
          label: '外观',
          icon: Palette,
          color: '#bc9bf2',
          summary:
            t(themes.find(([key]) => key === p.theme)?.[1] || '深色') +
            ' · ' +
            t(
              material.value === 'glass'
                ? '磨砂'
                : material.value === 'basic' && surfaceLevel.value
                  ? '微透'
                  : '实色',
            ),
        },
        {
          id: 'desktop',
          label: '悬浮与桌宠',
          icon: Monitor,
          color: '#82c6ff',
          summary:
            t(styles.find(([key]) => key === p.floating)?.[1] || '悬浮球') +
            ' · ' +
            t(p.autostart ? '开机自启' : '开机自启已关') +
            (p.pets.length ? ' · ' + t('桌宠已开') : ''),
        },
      ],
    },
    {
      group: '应用',
      items: [
        {
          id: 'collection',
          label: '采集与提醒',
          icon: Bell,
          color: '#f3b960',
          summary:
            t('每 {seconds} 秒刷新').replace('{seconds}', String(p.interval)) +
            ' · ' +
            t(p.alerts || p.reset_news ? '提醒已开' : '提醒已关'),
        },
        {
          id: 'system',
          label: '系统与数据',
          icon: Folder,
          color: '#62d5c2',
          summary: [
            t(localeNames[p.language] || '跟随系统'),
            t(p.preview ? '体验版' : '正式版'),
            t('本地存储'),
          ].join(' · '),
        },
      ],
    },
  ]
})
const accent = computed(() =>
  prefs.value.sync_accent === false
    ? dark.value
      ? prefs.value.dark_accent
      : prefs.value.light_accent
    : prefs.value.accent,
)
const presets = ['#3478F6', '#8756F1', '#0FB88A', '#FF7518']
function changeAccent(value: string) {
  if (!/^#[0-9a-f]{6}$/i.test(value)) return
  const color = value.toUpperCase()
  if (prefs.value.sync_accent !== false) save({ accent: color, light_accent: color, dark_accent: color })
  else if (dark.value) save({ dark_accent: color })
  else save({ light_accent: color })
}
const missing = ref<Account>()
async function remove(a: Account) {
  if (missing.value?.id !== a.id) {
    missing.value = a
    return
  }
  try {
    await invoke('remove_connection', { id: a.id })
    missing.value = undefined
  } catch (e) {
    notify(e)
  }
}
</script>
<template>
  <div class="settings-page" :class="{ home: page === 'settings' }">
    <template v-if="page === 'settings'">
      <section class="card platform-home">
        <div class="between">
          <div>
            <h2>{{ t('平台与账户') }}</h2>
            <p>
              {{
                t('已配置 {count} 个平台').replace(
                  '{count}',
                  String(new Set(accounts.map((a) => a.provider)).size),
                )
              }}
            </p>
          </div>
          <button class="action" @click="emit('edit', active)">
            {{ t(accounts.length ? '管理连接' : '添加连接') }}
          </button>
        </div>
        <div v-if="accounts.length" class="row chips">
          <button v-for="a in accounts.slice(0, 4)" :key="a.id" class="chip" @click="emit('edit', a)">
            <img class="logo" :class="a.provider" :src="icon(a.provider)" alt="" /><span class="clip">{{
              shortName(a)
            }}</span>
          </button>
          <button v-if="accounts.length > 4" class="chip" @click="emit('edit', active)">
            +{{ accounts.length - 4 }}
          </button>
        </div>
      </section>
      <div v-for="group in routes" :key="group.group" class="section">
        <p>{{ t(group.group) }}</p>
        <section class="card">
          <button v-for="item in group.items" :key="item.id" @click="page = item.id" class="home-link">
            <span class="tile" :style="{ '--tile': item.color }"><component :is="item.icon" /></span>
            <span class="description clip"
              ><b>{{ t(item.label) }}</b
              ><small class="clip">{{ item.summary }}</small></span
            >
            <ChevronRight class="push" />
          </button>
        </section>
      </div>
    </template>
    <template v-else-if="page === 'appearance'">
      <section class="card">
        <h2>{{ t('主题') }}</h2>
        <div class="row themes">
          <button
            v-for="[key, label] in themes"
            :key="key"
            :class="{ selected: prefs.theme === key }"
            @click="save({ theme: key })"
          >
            <span :class="key"><i></i><i></i></span>{{ t(label) }}
          </button>
        </div>
      </section>
      <section class="card">
        <h2>{{ t('窗口材质') }}</h2>
        <p v-if="material === 'basic'">{{ t('系统磨砂不可用，可调节背景透出的程度。') }}</p>
        <label v-else
          >{{ t('使用系统磨砂')
          }}<input
            type="checkbox"
            class="switch"
            :checked="prefs.glass"
            @change="save({ glass: !prefs.glass })"
        /></label>
        <small v-if="material === 'solid'">{{ t('当前使用实色背景。') }}</small>
        <label v-else
          >{{ t(material === 'basic' ? '背景透明度' : '背景不透明度')
          }}<input
            class="push"
            type="range"
            :min="material === 'basic' ? 0 : 70"
            :max="material === 'basic' ? 25 : 100"
            :value="surfaceLevel"
            @input="changeLevel"
          /><small>{{ surfaceLevel }}%</small></label
        >
      </section>
      <section class="card">
        <h2>{{ t('主题色') }}</h2>
        <div class="row palettes">
          <button
            v-for="color in presets"
            :key="color"
            :title="color"
            :class="{ picked: color === accent.toUpperCase() }"
            :style="{ backgroundColor: color }"
            @click="changeAccent(color)"
          ></button>
          <input
            type="text"
            class="push"
            maxlength="7"
            :value="accent"
            :aria-label="t('主题色')"
            @change="changeAccent(($event.target as HTMLInputElement).value)"
          />
          <input
            type="color"
            :value="accent"
            @change="changeAccent(($event.target as HTMLInputElement).value)"
          />
        </div>
        <label
          ><input
            type="checkbox"
            :checked="prefs.sync_accent !== false"
            @change="save({ sync_accent: !prefs.sync_accent, accent })"
          />{{ t('深浅模式使用相同主题色') }}</label
        >
      </section>
      <div class="row end">
        <button
          class="outline"
          @click="
            save({
              ...(dark
                ? { dark_opacity: 70, dark_transparency: 16 }
                : { light_opacity: 70, light_transparency: 12 }),
              glass: true,
              accent: '#3478F6',
              dark_accent: '#3478F6',
              light_accent: '#2F72E8',
              sync_accent: true,
            })
          "
        >
          {{ t('恢复当前主题默认配置') }}
        </button>
      </div>
    </template>
    <template v-else-if="page === 'multi'">
      <p>{{ t('独立管理同一平台的多个连接，不修改默认连接或 CLI 登录。') }}</p>
      <section
        class="card"
        v-for="[key, title, help] in [
          ['multi', '启用多账户', '关闭后停止所有账户档案的采集与展示，保留已有配置。'],
          [
            'cc_switch',
            '连接 CC Switch',
            '自动发现并采集 CC Switch 账号，关闭后停止连接，保留账号配置。',
          ],
        ]"
        :key="key"
      >
        <label class="entry"
          ><span
            ><h2>{{ t(title) }}</h2>
            <small>{{ t(help) }}</small></span
          ><input
            class="switch"
            type="checkbox"
            :checked="!!prefs[key as Flag]"
            :disabled="key === 'cc_switch' && !prefs.multi"
            @change="save({ [key]: !prefs[key as Flag] })"
        /></label>
        <template v-if="key === 'cc_switch' && prefs.multi && prefs.cc_switch">
          <small>{{ t('连接将为 CC Switch 启用仅本机可用的调试端口，查询其托管账户额度。') }}</small>
          <button class="action push" :disabled="connecting" @click="connectCC">
            {{ t('连接 CC Switch') }}
          </button>
        </template>
      </section>
      <section class="card space">
        <div class="between">
          <h2>{{ t('账户档案') }}</h2>
          <button
            class="action"
            :disabled="!prefs.multi"
            @click="emit('edit', undefined, active?.provider || 'codex', true)"
          >
            {{ t('添加账户') }}
          </button>
        </div>
        <p v-if="!prefs.multi">{{ t('多账户已关闭，已有配置已保留。') }}</p>
        <div v-for="a in config?.accounts.filter((a) => a.profile)" :key="a.id" class="row">
          <button :disabled="!prefs.multi" @click="choose(a)">
            <img class="logo" :class="a.provider" :src="icon(a.provider)" alt="" />{{ name(a) }}
          </button>
          <button class="link push" @click="emit('edit', a)">{{ t('编辑') }}</button>
          <button :title="t('删除')" @click="remove(a)">
            <Trash2 />{{ missing?.id === a.id ? t('确认删除') : '' }}
          </button>
        </div>
      </section>
    </template>
    <template v-else>
      <div class="segments section-tabs">
        <button
          v-for="(text, i) in menu[page]"
          :key="text"
          :class="{ selected: i === tab }"
          @click="tab = i"
        >
          {{ t(text) }}
        </button>
      </div>
      <!-- 让内容在独立视口里滚动，玻璃标签栏下不会再透出上一行文字。 -->
      <div class="settings-content" :key="page + tab">
        <template v-if="page === 'desktop' && tab === 0">
          <section class="card">
            <label
              >{{ t('悬浮样式')
              }}<select
                :value="prefs.floating"
                @change="
                  save({
                    floating: ($event.target as HTMLSelectElement).value as Preferences['floating'],
                  })
                "
              >
                <option v-for="[value, text] in styles" :value="value" :key="value">
                  {{ t(text) }}
                </option>
              </select></label
            >
            <p>
              {{
                t(
                  prefs.floating === 'ball'
                    ? '悬停在悬浮球上时，滚动鼠标滚轮即可调整大小。'
                    : prefs.floating === 'light_ring'
                      ? '按住 Ctrl 滚动滚轮调整细环宽度。'
                      : '从系统托盘打开面板。',
                )
              }}
            </p>
          </section>
          <section v-if="prefs.floating === 'light_ring'" class="card">
            <p>{{ t('在平台列表中用开关控制顶部和细环的显示。全部关闭后，可从托盘打开面板。') }}</p>
            <p>{{ t('外环和数字显示主额度剩余量，内环显示同组周额度。') }}</p>
            <label
              >{{ t('圆环颜色跟随主题')
              }}<input
                class="switch"
                type="checkbox"
                :checked="prefs.ring_follow_theme !== false"
                @change="save({ ring_follow_theme: prefs.ring_follow_theme === false })"
            /></label>
            <div v-if="prefs.ring_follow_theme === false" class="row">
              <label
                >{{ t('圆环自定义颜色')
                }}<input
                  type="text"
                  style="width: 110px"
                  maxlength="7"
                  :value="prefs.ring_color"
                  @change="changeRingColor"
              /></label>
              <input
                type="color"
                :aria-label="t('选择颜色')"
                :value="prefs.ring_color"
                @change="changeRingColor"
              />
            </div>
          </section>
          <section v-for="[key, label, help] in floatingControls" :key="key" class="card">
            <label class="entry"
              ><span
                ><h2>{{ t(label) }}</h2>
                <small>{{ t(help) }}</small></span
              ><input
                class="switch"
                type="checkbox"
                :checked="prefs[key]"
                @change="save({ [key]: !prefs[key] })"
            /></label>
          </section>
        </template>
        <template v-if="page === 'collection' && tab === 0">
          <section class="card">
            <label
              >{{ t('刷新间隔')
              }}<span class="with-unit"
                ><input
                  type="number"
                  min="5"
                  max="86400"
                  :value="prefs.interval"
                  @change="update('interval', $event)"
                /><small>{{ t('秒') }}</small></span
              ></label
            >
          </section>
          <section class="card">
            <h2>{{ t('后台采集') }}</h2>
            <p>{{ t('勾选的平台和账户会在后台定时刷新。显示开关不影响后台采集设置。') }}</p>
            <div class="provider-grid">
              <label v-for="a in accounts" :key="a.id"
                ><input
                  type="checkbox"
                  :checked="a.background"
                  @change="option(a, { background: !a.background })"
                /><span class="clip">{{ name(a) }}</span></label
              >
            </div>
          </section>
          <section class="card">
            <label
              >{{ t('分时统计间隔')
              }}<span class="with-unit"
                ><input
                  type="number"
                  min="1"
                  max="60"
                  :value="prefs.minute_interval || 5"
                  @change="update('minute_interval', $event)"
                /><small>{{ t('分钟') }}</small></span
              ></label
            >
            <label
              >{{ t('分时图表样式')
              }}<select
                :value="prefs.minute_chart || 'bar'"
                @change="
                  save({ minute_chart: ($event.target as HTMLSelectElement).value as 'line' | 'bar' })
                "
              >
                <option value="bar">{{ t('柱状图') }}</option>
                <option value="line">{{ t('折线图') }}</option>
              </select></label
            >
          </section>
        </template>
        <template v-if="page === 'collection' && tab === 1">
          <section v-for="[key, title, help] in alerts" :key="key" class="card">
            <label class="entry"
              ><span
                ><h2>{{ t(title) }}</h2>
                <small>{{ t(help) }}</small></span
              ><input
                class="switch"
                type="checkbox"
                :checked="prefs[key]"
                @change="save({ [key]: !prefs[key] })"
            /></label>
            <template v-if="key === 'alerts' && prefs.alerts">
              <label
                >{{ t('剩余额度阈值（%）')
                }}<input
                  type="number"
                  min="1"
                  max="50"
                  :value="prefs.threshold"
                  @change="update('threshold', $event)"
              /></label>
              <label
                >{{
                  t('剩余超过 {threshold}% 时提醒恢复').replace(
                    '{threshold}',
                    String(prefs.threshold + 5),
                  )
                }}<input
                  class="switch"
                  type="checkbox"
                  :checked="prefs.recovery"
                  @change="save({ recovery: !prefs.recovery })"
              /></label>
              <label
                >{{ t('静默时段')
                }}<input
                  class="switch"
                  type="checkbox"
                  :checked="prefs.quiet"
                  @change="save({ quiet: !prefs.quiet })"
              /></label>
              <div class="row end" v-if="prefs.quiet">
                <input
                  type="time"
                  :value="prefs.quiet_start"
                  @change="update('quiet_start', $event)"
                />{{ t('至')
                }}<input type="time" :value="prefs.quiet_end" @change="update('quiet_end', $event)" />
              </div>
            </template>
          </section>
          <section v-if="accounts.some((a) => a.provider === 'deepseek')" class="card">
            <label
              >{{ t('DeepSeek 峰谷提示') }}
              <input
                type="checkbox"
                class="switch"
                :checked="prefs.pricing.enabled"
                @change="pricing({ enabled: !prefs.pricing.enabled })"
              />
            </label>
            <template v-if="prefs.pricing.enabled">
              <div class="entry between" v-for="(times, i) in prefs.pricing.periods" :key="i">
                {{ t('高峰时段') }} {{ i + 1 }} · {{ t('北京时间') }}
                <div class="row">
                  <input
                    v-for="(v, j) in times"
                    :key="j"
                    type="time"
                    :value="v"
                    @change="editPeriod(i, j, $event)"
                  />
                </div>
              </div>
              <div class="segments">
                <button
                  v-for="n in 7"
                  :key="n"
                  :class="{ selected: prefs.pricing.weekdays.includes(n - 1) }"
                  @click="toggleDay(n - 1)"
                >
                  {{ weekday(n - 1) }}
                </button>
              </div>
              <div class="row">
                <input type="date" :aria-label="t('开始日期')" v-model="fromDate" />{{ t('至') }}
                <input type="date" :aria-label="t('结束日期')" v-model="toDate" />
                <button class="action" @click="addDates()">{{ t('添加范围') }}</button>
              </div>
              <label
                >{{ t('空闲日期')
                }}<input
                  type="text"
                  :value="prefs.pricing.holidays"
                  placeholder="YYYY-MM-DD..YYYY-MM-DD"
                  @change="pricing({ holidays: ($event.target as HTMLInputElement).value })"
              /></label>
              <div class="row">
                <button class="action" @click="addDates(true)">{{ t('载入 2026 官方节假日') }}</button>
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
          <section class="card">
            <label
              >Language / {{ t('语言')
              }}<select
                aria-label="Language"
                :value="prefs.language"
                @change="save({ language: ($event.target as HTMLSelectElement).value })"
              >
                <option value="system">{{ t('跟随系统') }}</option>
                <option value="zh-cn">简体中文</option>
                <option value="zh-tw">繁體中文</option>
                <option value="en">English</option>
                <option value="ja">日本語</option>
                <option value="ko">한국어</option>
              </select></label
            >
          </section>
          <section class="card">
            <h2>{{ t('用量历史') }}</h2>
            <small>{{ t('各平台用量长期保存在本机。清除不影响登录、平台账单、旧版历史和原始日志。') }}</small>
            <label>{{ t('开始日期') }}
              <input type="date" v-model="clearStart" :max="dayKey()" :disabled="confirming" />
            </label>
            <label>{{ t('结束日期') }}
              <input type="date" v-model="clearEnd" :min="clearStart" :max="dayKey()" :disabled="confirming" />
            </label>
            <small v-if="clearEnd && clearStart > clearEnd">{{ t('开始日期不能晚于结束日期。') }}</small>
            <template v-if="confirming">
              <small>{{ t('将永久清除所有已缓存账户在所选日期内的记录（含首尾两天），这些日期不再采集。') }}</small>
              <div class="row end">
                <button class="outline" :disabled="clearing" @click="confirming = false">{{ t('取消') }}</button>
                <button class="primary danger" :disabled="clearing" @click="clearHistory">{{ t('确认清除') }}</button>
              </div>
            </template>
            <div v-else class="row end">
              <button class="outline" :disabled="!clearValid" @click="confirming = true">
                <Trash2 />{{ t('清除数据') }}
              </button>
            </div>
          </section>
          <section class="card" v-if="location">
            <h2>{{ t('应用数据目录') }}</h2>
            <input type="text" :value="location.pending || location.current" readonly />
            <small>{{ location.error || t('更改后需重启，迁移完成前不会删除原目录。') }}</small>
            <div class="row end">
              <button class="outline" @click="migrate(false, true)">{{ t('恢复默认目录') }}</button>
              <button class="action" @click="migrate(false)">{{ t('选择…') }}</button>
              <button v-if="location.pending" class="outline" @click="migrate(true)">
                {{ t('取消迁移') }}
              </button>
            </div>
          </section>
        </template>
        <template v-if="(page === 'system' || page === 'desktop') && tab === 1">
          <Extensions :pets="page === 'desktop'" />
          <template v-if="page === 'system'">
            <details class="card">
              <summary>{{ t('来源与许可') }}</summary>
              <pre>{{ [appLicense, iconsNotes, iconsLicense, petNotes].join('\n') }}</pre>
            </details>
          </template>
        </template>
      </div>
    </template>
  </div>
</template>
<style scoped>
.home {
  gap: 16px;
}
.settings-page .platform-home {
  gap: 12px;
}
.platform-home p {
  margin-top: 2px;
}
.chips {
  gap: 6px;
}
.chips .chip {
  font-size: 11px;
  padding-inline: 11px;
  flex-shrink: 1;
  min-width: 0;
}
.chips .logo {
  width: 14px;
  height: 14px;
}
.section > p {
  margin: 0 4px 6px;
}
.section .card {
  padding: 0;
  gap: 0;
}
.home-link {
  justify-content: start;
  gap: 12px;
  padding: 0 16px;
  height: 74px;
  position: relative;
  text-align: left;
}
.home-link + .home-link:before {
  content: '';
  position: absolute;
  top: 0;
  left: 64px;
  right: 16px;
  height: 1px;
  background: var(--line);
}
.home-link .tile {
  display: grid;
  place-items: center;
  width: 36px;
  height: 36px;
  flex-shrink: 0;
  color: var(--tile);
  background: color-mix(in srgb, var(--tile) 13%, transparent);
  border-radius: 9px;
}
[data-theme='light'] .tile {
  filter: saturate(1.3) brightness(0.75);
}
.tile svg {
  width: 19px;
  height: 19px;
  stroke-width: 1.5;
}
.home-link > svg {
  width: 12px;
  opacity: 0.75;
}
.description b,
.description small {
  display: block;
}
.description b {
  font-size: 14px;
  line-height: 20px;
  margin-bottom: 2px;
}
.themes button {
  display: flex;
  flex: 1;
  flex-direction: column;
  height: 72px;
  background: var(--control);
  min-width: 0;
}
.themes button.selected {
  background: var(--tint);
  box-shadow: inset 0 0 0 2px var(--accent);
  color: var(--link);
}
.themes span {
  height: 24px;
  width: 46px;
  border: 1px solid #9299a4;
  background: #e5e9f0;
  border-radius: 3px;
  padding: 5px 3px 3px;
  display: flex;
  gap: 2px;
}
.themes span.dark {
  background: #232937;
}
.themes span.system {
  background: linear-gradient(to right, #e5e9f0 50%, #232937 50%);
}
.themes i {
  flex: 1;
  background: #ffffffb0;
  border: 1px solid #98a3b081;
  border-radius: 2px;
}
.themes i + i {
  max-width: 10px;
  background: #9eacc16e;
}
.themes .dark i {
  background: #78829670;
}
.palettes {
  gap: 14px;
}
.palettes button {
  width: 18px;
  height: 18px;
  padding: 0;
  border-radius: 50%;
}
.palettes .picked {
  outline: 1.5px solid var(--value);
  outline-offset: 3px;
}
.palettes input[type='text'] {
  width: 98px;
}
.palettes input[type='color'] {
  width: 35px;
  padding: 0;
  cursor: pointer;
  border-radius: 8px;
}
input[type='range'] {
  width: 54%;
}
.provider-grid {
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  gap: 7px 12px;
}
.with-unit {
  position: relative;
}
.with-unit small {
  position: absolute;
  left: 56px;
  top: 8px;
  pointer-events: none;
}
summary {
  cursor: pointer;
}
pre {
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  user-select: text;
}
</style>
