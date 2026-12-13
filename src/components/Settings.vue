<script setup lang="ts">
import { t } from '../i18n'
import Extensions from './Extensions.vue'
import iconsLicense from '../../assets/providers/LICENSE.lobe-icons?raw'
import iconsNotes from '../../assets/providers/README.md?raw'
import petNotes from '../../pet_host/THIRD_PARTY_NOTICES.md?raw'
import appLicense from '../../LICENSE?raw'
import { onMounted, ref } from 'vue'
import { invoke } from '@tauri-apps/api/core'
import { open } from '@tauri-apps/plugin-dialog'
import { ChevronRight, FolderOpen, Settings2 } from '@lucide/vue'
import { error, local, notify, prefs, save } from '../state'
import type { Preferences } from '../types'

defineEmits<{ connections: [] }>()
type Flag = { [K in keyof Preferences]: Preferences[K] extends boolean ? K : never }[keyof Preferences]
const behavior: [Flag, string][] = [
  ['edge_hide', '贴边自动隐藏'],
  ['counterclockwise', '周额度逆时针显示'],
  ['auto_collapse', '主面板失去焦点时收起'],
  ['autostart', '开机启动'],
]
const switches: [Flag, string][] = [
  ['multi', '多账户'],
  ['alerts', '低额度提醒'],
  ['recovery', '额度恢复提醒'],
  ['quiet', '静默时段'],
  ['forecast', '消耗预测'],
  ['reset_news', 'Codex 公开重置提醒'],
]
const styles: [Preferences['floating'], string][] = [
  ['ball', '悬浮球'],
  ['light_ring', '细环'],
  ['pill', '胶囊'],
  ['hidden', '仅托盘'],
]
const themes: [Preferences['theme'], string][] = [
  ['light', '浅色'],
  ['dark', '深色'],
  ['system', '跟随系统'],
]
type Location = { current: string; pending?: string; error: string }
const location = ref<Location>()
onMounted(async () => {
  location.value = await invoke<Location>('data_location')
})
async function migrate(cancel: boolean) {
  const target = cancel ? null : await open({ directory: true, multiple: false })
  if (!target && !cancel) return
  try {
    location.value = await invoke<Location>('move_data', { target })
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
function pricing(change: Partial<Preferences['pricing']>) {
  save({ pricing: { ...prefs.value.pricing, ...change } })
}
function editPeriod(row: number, col: number, event: Event) {
  const periods = prefs.value.pricing.periods.map((pair) => pair.slice())
  periods[row][col] = (event.target as HTMLInputElement).value
  pricing({ periods })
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
</script>
<template>
  <div class="heading">
    <h1>{{ t('设置') }}</h1>
  </div>
  <section class="card">
    <label
      >{{ t('语言')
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
  <h2>{{ t('账户与采集') }}</h2>
  <section class="card">
    <button class="entry" @click="$emit('connections')">
      <Settings2 />{{ t('管理连接') }}<ChevronRight class="push" />
    </button>
    <label
      >{{ t('刷新间隔（秒）')
      }}<input
        type="number"
        min="5"
        max="86400"
        :value="prefs.interval"
        @change="update('interval', $event)"
    /></label>
    <label v-for="[key, title] in switches" :key="key"
      >{{ t(title) }}
      <input
        type="checkbox"
        class="switch"
        :checked="prefs[key]"
        @change="save({ [key]: !prefs[key] })"
      />
    </label>
    <template v-if="prefs.multi">
      <label
        >{{ t('启用 CC Switch')
        }}<input
          type="checkbox"
          class="switch"
          :checked="prefs.cc_switch"
          @change="save({ cc_switch: !prefs.cc_switch })"
      /></label>
      <div v-if="prefs.cc_switch" class="row between">
        <p class="small">{{ t('连接将为 CC Switch 启用仅本机可用的调试端口，查询其托管账户额度。') }}</p>
        <button class="outline" :disabled="connecting" @click="connectCC">
          {{ t('连接 CC Switch') }}
        </button>
      </div>
    </template>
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
      <label
        >{{ t('空闲日期')
        }}<input
          type="text"
          :value="prefs.pricing.holidays"
          placeholder="YYYY-MM-DD..YYYY-MM-DD"
          @change="pricing({ holidays: ($event.target as HTMLInputElement).value })"
      /></label>
    </template>
    <label v-if="prefs.alerts"
      >{{ t('剩余额度阈值（%）')
      }}<input
        type="number"
        min="1"
        max="50"
        :value="prefs.threshold"
        @change="update('threshold', $event)"
    /></label>
    <label v-if="prefs.quiet"
      >{{ t('静默时间') }}
      <div class="row">
        <input type="time" :value="prefs.quiet_start" @change="update('quiet_start', $event)" />{{
          t('至')
        }}
        <input type="time" :value="prefs.quiet_end" @change="update('quiet_end', $event)" />
      </div>
    </label>
  </section>
  <h2>{{ t('外观与悬浮窗') }}</h2>
  <section class="card">
    <div class="entry between">
      {{ t('主题') }}
      <div class="segments">
        <button
          v-for="[id, label] in themes"
          :key="id"
          :class="{ selected: prefs.theme === id }"
          @click="save({ theme: id })"
        >
          {{ t(label) }}
        </button>
      </div>
    </div>
    <label
      >{{ t('强调色') }}<input type="color" :value="prefs.accent" @change="update('accent', $event)"
    /></label>
    <label
      >{{ t('面板不透明度')
      }}<input
        type="range"
        min="70"
        max="100"
        :value="prefs.opacity"
        @change="update('opacity', $event)"
    /></label>
    <div class="entry between">
      {{ t('悬浮样式') }}
      <div class="segments">
        <button
          v-for="[id, label] in styles"
          :key="id"
          :class="{ selected: prefs.floating === id }"
          @click="save({ floating: id })"
        >
          {{ t(label) }}
        </button>
      </div>
    </div>
    <label
      >{{ t('悬浮窗尺寸')
      }}<input
        type="range"
        min="72"
        max="124"
        step="4"
        :value="prefs.size"
        @change="update('size', $event)"
    /></label>
    <label v-for="[key, title] in behavior" :key="key"
      >{{ t(title) }}
      <input
        type="checkbox"
        class="switch"
        :checked="prefs[key]"
        @change="save({ [key]: !prefs[key] })"
      />
    </label>
  </section>
  <h2>{{ t('本机日志目录') }}</h2>
  <section class="card">
    <button class="entry" v-for="(dir, key) in prefs.roots" :key="key" @click="selectRoot(String(key))">
      {{ key === 'antigravity' ? 'Gemini / Antigravity' : local[key] }}
      <small class="push clip" :title="dir">{{ dir }}</small
      ><FolderOpen />
    </button>
  </section>
  <h2>{{ t('数据存储') }}</h2>
  <section class="card" v-if="location">
    <div class="entry">
      <span class="clip" :title="location.current">{{ location.current }}</span>
      <button class="outline push" @click="migrate(false)">{{ t('迁移目录') }}</button>
    </div>
    <div class="entry" v-if="location.pending">
      <small class="clip" :title="location.pending"
        >{{ t('下次启动复制到') }} {{ location.pending }}</small
      >
      <button class="push" @click="migrate(true)">{{ t('取消迁移') }}</button>
    </div>
    <p class="small" v-if="location.error">{{ location.error }}</p>
    <p class="small">{{ t('目标需为空文件夹。迁移将在下次启动时执行，原目录保留。') }}</p>
  </section>
  <Extensions />
  <details class="card">
    <summary>{{ t('来源与许可') }}</summary>
    <pre>{{ [appLicense, iconsNotes, iconsLicense, petNotes].join('\n') }}</pre>
  </details>
</template>
<style scoped>
summary {
  cursor: pointer;
  padding: 10px 0;
}
pre {
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  font: 12px/1.6 monospace;
  user-select: text;
}
.card {
  padding: 4px 18px;
  margin: 11px 0 22px;
}
label,
.entry {
  display: flex;
  align-items: center;
  width: 100%;
  height: 49px;
  gap: 10px;
  padding: 0 2px;
  font-size: 14px;
  border-bottom: 1px solid var(--line);
  border-radius: 0;
}
label,
.between {
  justify-content: space-between;
}
label:last-child,
.entry:last-child {
  border: 0;
}
.entry small {
  max-width: 60%;
}
input[type='number'] {
  width: 98px;
}
.switch {
  appearance: none;
  border: 0;
  width: 35px;
  height: 20px;
  border-radius: 12px;
  padding: 3px;
  background: var(--muted);
  cursor: pointer;
}
.switch::before {
  display: block;
  content: '';
  background: white;
  width: 14px;
  height: 14px;
  border-radius: 50%;
  transition: transform 0.15s;
}
.switch:checked {
  background: var(--accent);
}
.switch:checked::before {
  transform: translateX(15px);
}
</style>
