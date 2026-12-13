<script setup lang="ts">
import { t } from './i18n'
import { computed, onMounted, ref, watchEffect } from 'vue'
import { invoke } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'
import { getCurrentWindow } from '@tauri-apps/api/window'
import {
  Activity,
  ChartNoAxesCombined,
  Check,
  ChevronRight,
  CirclePlus,
  LayoutDashboard,
  Layers3,
  Minus,
  Moon,
  RefreshCw,
  Settings2,
  Square,
  Sun,
  X,
} from '@lucide/vue'
import {
  accounts,
  active,
  amount,
  choose,
  compact,
  current,
  dark,
  duration,
  error,
  icon,
  message,
  name,
  notify,
  notices,
  now,
  page,
  pinned,
  prefs,
  providers,
  refresh,
  rendered,
  save,
  status,
} from './state'
import { checkUpdates, update as release } from './updates'
import Connections from './components/Connections.vue'
import Billing from './components/Billing.vue'
import Analytics from './components/Analytics.vue'
import Settings from './components/Settings.vue'
import Rings from './components/Rings.vue'
import logo from '../assets/TokenMeter.ico'

const win = getCurrentWindow()
const data = computed(() => current.value?.data)
const dialog = ref<InstanceType<typeof Connections>>()
const flat = computed(() => data.value?.windows[0])
const overview = computed(() => page.value === 'overview')
const labels: Record<string, string> = {
  month_cost: '本月费用',
  month_tokens: '本月 Token',
  total_cost: '累计费用',
  today_tokens: '今日 Token',
  today_cost: '今日费用',
  total_tokens: '累计 Token',
  includedSpend: '套餐用量',
  limit: '套餐上限',
  bonusSpend: '赠送额度',
  autoSpend: '自动模式',
  apiSpend: '指定模型',
  plan_base: '套餐基础积分',
  plan_bonus: '赠送积分',
  addon: '购买积分',
  benefit: '平台奖励',
}
function update() {
  if (page.value === 'analytics') window.dispatchEvent(new Event('scan'))
  else if (active.value) void refresh()
}
function handleKey(e: KeyboardEvent) {
  if (e.key === 'Escape') {
    if (dialog.value?.visible) return
    if (page.value !== 'overview') page.value = 'overview'
    else void win.hide()
  } else if (e.key === 'F5') {
    e.preventDefault()
    update()
  } else if (e.ctrlKey && e.key.toLowerCase() === 'k') {
    e.preventDefault()
    dialog.value?.open()
  } else if (e.ctrlKey && e.key === ',') {
    e.preventDefault()
    page.value = 'settings'
  }
}
onMounted(async () => {
  window.addEventListener('keydown', handleKey)
  await listen<string>('navigate', (e) => {
    page.value = e.payload
  })
  await listen('refresh', () => void refresh())
  await win.onFocusChanged(({ payload: focus }) => {
    if (!focus && prefs.value.auto_collapse && overview.value && !dialog.value?.visible) void win.hide()
  })
  if (await rendered('main h1')) return
  await listen<string>('pet_error', (e) => notify(e.payload))
  watchEffect(() => {
    const titles = ['打开 TokenMeter', '显示/隐藏', '刷新', '设置', '退出'].map(t)
    void invoke('localize_tray', { titles }).catch(notify)
  })
  if (prefs.value.updates) void checkUpdates(true)
  if (!accounts.value.length || prefs.value.floating === 'hidden') await win.show()
})
</script>
<template>
  <div class="frame">
    <header class="titlebar" data-tauri-drag-region>
      <div class="brand" data-tauri-drag-region><img :src="logo" alt="" />TokenMeter</div>
      <div class="space" data-tauri-drag-region></div>
      <button :title="t('切换主题')" @click="save({ theme: dark ? 'light' : 'dark' })">
        <Sun v-if="dark" /><Moon v-else />
      </button>
      <i></i>
      <button :title="t('最小化')" @click="win.minimize()"><Minus /></button>
      <button :title="t('最大化')" @click="win.toggleMaximize()"><Square :size="13" /></button>
      <button class="close" :title="t('隐藏到托盘')" @click="win.hide()"><X /></button>
    </header>
    <aside>
      <button :class="{ selected: overview }" @click="page = 'overview'">
        <LayoutDashboard />{{ t('用量概览') }}
      </button>
      <button :class="{ selected: page === 'analytics' }" @click="page = 'analytics'">
        <ChartNoAxesCombined />{{ t('本机统计') }}
      </button>
      <div class="rule"></div>
      <div class="subhead">
        {{ t('已固定') }} <button :title="t('添加连接')" @click="dialog?.open()"><CirclePlus /></button>
      </div>
      <div class="pins">
        <button
          v-for="a in pinned"
          :key="a.id"
          :class="{ active: overview && a.id === active?.id }"
          @click="choose(a)"
          :title="name(a)"
        >
          <img :src="icon(a.provider)" class="logo" :class="a.provider" alt="" />
          <span class="clip">{{ name(a) }}</span>
          <small :class="{ problem: status(a)?.error }">{{ amount(status(a)?.data, true) }}</small>
        </button>
        <button v-if="!pinned.length" class="muted" @click="dialog?.open()">
          <CirclePlus />{{ t('添加连接') }}
        </button>
      </div>
      <footer>
        <button @click="dialog?.open()"><Layers3 />{{ t('管理连接') }}<kbd>Ctrl K</kbd></button>
        <button :class="{ selected: page === 'settings' }" @click="page = 'settings'">
          <Settings2 />{{ t('设置') }}<span class="dot" v-if="release?.newer"></span><kbd>Ctrl ,</kbd>
        </button>
      </footer>
    </aside>
    <main :key="page">
      <Settings v-if="page === 'settings'" @connections="dialog?.open()" />
      <Analytics v-else-if="page === 'analytics'" />
      <template v-else-if="active">
        <div class="heading">
          <div class="row">
            <img class="logo large" :class="active.provider" :src="icon(active.provider)" alt="" />
            <h1 class="clip">{{ name(active) }}</h1>
            <span class="badge" v-if="data?.plan">{{ data.plan }}</span>
          </div>
          <button class="outline" :disabled="current?.loading" @click="update">
            <RefreshCw :class="{ spin: current?.loading }" />{{ t('刷新') }}
          </button>
        </div>
        <div class="row small muted status">
          <span :class="['dot', { warn: current?.error }]"></span>
          {{
            current?.loading
              ? t('正在同步')
              : current?.error
                ? data
                  ? t('离线缓存')
                  : t('暂不可用')
                : data
                  ? t('已同步')
                  : t('等待同步')
          }}
          <span v-if="data">{{ new Date(data.at * 1000).toLocaleTimeString() }}</span>
          <span v-if="active.name">· {{ providers[active.provider] }}</span>
        </div>
        <div class="notice" v-if="current?.error || data?.warning">
          {{ error(current?.error || data?.warning || '') }}
          <button @click="dialog?.edit(active)">{{ t('编辑连接') }} <ChevronRight /></button>
        </div>
        <div
          v-if="
            active.provider === 'codex' &&
            prefs.reset_news &&
            notices.expires &&
            notices.expires * 1000 > now
          "
          class="notice"
        >
          <div>
            <div v-if="notices.reference && notices.reference * 1000 > now">
              {{ t('公开重置预告') }} · {{ new Date(notices.reference * 1000).toLocaleString() }}
            </div>
            <div v-if="notices.estimate && notices.estimate[1] * 1000 > now">
              {{ t('社区预测') }} ·
              {{ notices.estimate.map((n) => new Date(n * 1000).toLocaleString()).join(' – ') }}
            </div>
            <div v-if="!notices.reference && !notices.estimate && notices.announced">
              {{ t('上次公开重置') }} · {{ new Date(notices.announced * 1000).toLocaleString() }}
            </div>
            <small>{{ t('个人额度以实际刷新为准') }}</small>
          </div>
        </div>
        <div v-if="active.provider === 'deepseek' && notices.peak != null" class="notice">
          {{ t('北京时间') }} · {{ t(notices.peak ? '高峰时段' : '空闲时段') }}
        </div>
        <section v-if="data" class="card quota-summary">
          <div v-if="flat" class="dial">
            <Rings :windows="data.windows" />
            <strong>{{ amount(data) }}</strong
            ><small>{{ t('剩余额度') }}</small>
          </div>
          <div v-if="flat" class="quotas">
            <div v-for="(w, i) in data.windows" :key="w.title + i" class="quota">
              <div class="row between">
                <b>{{ t(w.title) }}</b
                ><strong>{{ +w.remaining.toFixed(1) }}%</strong>
              </div>
              <div class="meter">
                <div
                  :style="{
                    width: w.remaining + '%',
                    background:
                      w.remaining <= prefs.threshold
                        ? 'var(--warn)'
                        : i % 2
                          ? 'var(--mint)'
                          : 'var(--accent)',
                  }"
                ></div>
              </div>
              <small v-if="w.reset" :title="new Date(w.reset * 1000).toLocaleString()">
                {{
                  w.reset * 1000 > now
                    ? duration(w.reset - now / 1000) + t(' 后重置')
                    : t('等待平台重置')
                }}
              </small>
            </div>
          </div>
          <div v-else-if="data.balance != null" class="balance">
            <div class="muted">{{ data.currency === 'credits' ? t('剩余积分') : t('可用余额') }}</div>
            <strong>{{ amount(data) }}</strong>
          </div>
          <div v-if="data.unlimited" class="badge">Credits · {{ t('不限量') }}</div>
          <div v-if="Object.keys(data.metrics).length" class="metric-grid">
            <div v-for="(n, k) in data.metrics" :key="k">
              <small>{{ t(labels[k] || k) }}</small>
              <b>{{ n.toLocaleString(undefined, { maximumFractionDigits: 4 }) }}</b>
            </div>
          </div>
        </section>
        <div class="notice" v-if="prefs.forecast && current?.remaining_tokens">
          {{ t('预计剩余') }} {{ compact(current.remaining_tokens) }}
          {{ t('Token · 最近一小时本机用量估算') }}
        </div>
        <div class="notice" v-else-if="prefs.forecast && current?.forecast">
          {{ t('预计') }} {{ duration(current.forecast) }} {{ t('后耗尽额度') }}
        </div>
        <Billing
          v-if="
            !active.fields.CC_SWITCH_ACCOUNT_ID &&
            ['codex', 'cursor', 'mimo', 'deepseek', 'nayuto', 'workbuddy'].includes(active.provider)
          "
          :key="active.revision"
        />
        <div class="section-title">
          <h2>{{ t('账户一览') }}</h2>
          <button @click="dialog?.open()">{{ t('管理连接') }} <ChevronRight /></button>
        </div>
        <div class="account-grid">
          <button
            v-for="a in accounts"
            :key="a.id"
            class="card account"
            :class="{ highlight: a.id === active.id }"
            @click="choose(a)"
          >
            <div class="row">
              <img class="logo" :class="a.provider" :src="icon(a.provider)" alt="" /><span
                class="clip"
                >{{ name(a) }}</span
              >
              <Check v-if="active.id === a.id" class="accent" />
            </div>
            <strong>{{ amount(status(a)?.data) }}</strong>
            <small>{{
              status(a)?.loading
                ? t('同步中')
                : status(a)?.error
                  ? t('暂不可用')
                  : status(a)?.data
                    ? t('上次读数')
                    : t('点击查询')
            }}</small>
          </button>
        </div>
        <button class="card between local-link" @click="page = 'analytics'">
          <Activity />{{ t('查看本机 Token 趋势与模型明细') }} <ChevronRight />
        </button>
      </template>
      <div v-else class="empty">
        <img :src="logo" width="70" alt="" />
        <h1>{{ t('连接你的第一个平台') }}</h1>
        <p>{{ t('查看剩余额度、重置时间和 API 费用。') }}</p>
        <div class="row">
          <button class="primary" @click="dialog?.open()"><CirclePlus />{{ t('添加连接') }}</button>
          <button class="outline" @click="page = 'analytics'">{{ t('查看本机统计') }}</button>
        </div>
      </div>
    </main>
    <Connections ref="dialog" />
    <div role="status" class="toast" v-if="message">{{ message }}</div>
  </div>
</template>
