<script setup lang="ts">
import { t } from '../i18n'
import { nativeDialog } from '../widget/management'
import { restoreQuotaProvider, useAccountVisibility } from '../widget/bridge'
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { invoke } from '@tauri-apps/api/core'
import { open as pick } from '@tauri-apps/plugin-dialog'
import { Bell, FolderOpen, GripVertical, Plus, Users } from '@lucide/vue'
import CheckinSchedule from './CheckinSchedule.vue'
import type { Account } from '../types'
import { startReorder } from '../reorder'
import {
  config,
  accounts,
  checkinAccounts,
  creditProviders,
  extraPins,
  active,
  error,
  icon,
  name,
  message,
  notify,
  prefs,
  providers,
  platformEntries,
  reorderEntries,
  shortName,
  status,
} from '../state'

const props = defineProps<{
  editor?: { id?: string; provider?: string }
  choosing?: boolean
}>()
const emit = defineEmits<{
  edit: [account?: Account, provider?: string]
  select: [account: Account]
  multi: []
  add: []
  alerts: []
  done: []
}>()
const advanced = ref(false)
// 新增时沿用细环快捷入口的原有默认值，只在确认保存后写入账户。
const newPinned = ref(extraPins.value.includes(props.editor?.provider || ''))
const query = ref('')
const provider = ref('')
const saving = ref(false)
const signingIn = ref(false)
const verified = ref(false)
let generation = 0
function cancelLogin() {
  generation++
  if (signingIn.value) void invoke('cancel_login', { provider: provider.value }).catch(notify)
  signingIn.value = false
  saving.value = false
  verified.value = false
}
async function signIn() {
  if (saving.value) return
  failure.value = ''
  saving.value = true
  const key = provider.value
  const run = ++generation
  try {
    if (signingIn.value) {
      await invoke('finish_login', {
        provider: key,
        accountId: current.value?.id,
        name: title.value,
        pinned: formPinned.value,
      })
      if (run === generation) {
        // finish_login 已关闭授权窗。卸载表单时不能再按平台取消下一次登录。
        signingIn.value = false
        saved()
      }
    } else {
      await nativeDialog(() => invoke('start_login', { provider: key }))
      if (run !== generation) {
        await invoke('cancel_login', { provider: key })
        return
      }
      signingIn.value = true
    }
  } catch (e) {
    if (run === generation) failure.value = t(String(e))
  } finally {
    if (run === generation) saving.value = false
  }
}
async function verify() {
  failure.value = ''
  saving.value = true
  const run = ++generation
  try {
    await invoke('test_connection', {
      provider: provider.value,
      accountId: current.value?.id,
      fields: fields.value,
    })
    if (run === generation) verified.value = true
  } catch (e) {
    if (run === generation) failure.value = error(String(e))
  } finally {
    if (run === generation) saving.value = false
  }
}
const fields = ref<Record<string, string>>({})
function fieldChanged() {
  verified.value = false
  // 手动填写时验证新凭据，不能沿用已保存的浏览器会话。
  if (provider.value === 'openai') delete fields.value.OPENAI_PROFILE
}
const title = ref('')
const current = ref<Account>()
const removing = ref<Account>()
const search = ref<HTMLInputElement>()
const definitions: Record<string, string[]> = {
  codex: ['HOME'],
  cursor: ['GLOBAL_STORAGE'],
  claude: ['ACCESS_TOKEN', 'CREDENTIALS_FILE', 'STATUSLINE_FILE'],
  antigravity: [
    'STATUSLINE_FILE',
    'ACCESS_TOKEN',
    'CREDENTIALS_FILE',
    'PROJECT_ID',
    'MAGPIE_USER',
    'WEB_MAGPIE_USER',
  ],
  openai: ['AUTH', 'ORGANIZATION'],
  workbuddy: ['COOKIE', 'USER_AGENT'],
  trae: ['SESSION'],
  qoder: ['PAT'],
  mimo: ['COOKIE', 'API_PLATFORM_PH'],
  deepseek: ['API_KEY', 'AUTH', 'COOKIE'],
}
const fieldNames: Record<string, string> = {
  MAGPIE_USER: 'Antigravity · Magpie 账号',
  WEB_MAGPIE_USER: 'Gemini Web · Magpie 账号',
  HOME: 'Codex 主目录',
  GLOBAL_STORAGE: 'Cursor 存储目录',
  ACCESS_TOKEN: 'OAuth Access Token',
  CREDENTIALS_FILE: 'CLI 凭据文件',
  STATUSLINE_FILE: '状态栏快照',
  PROJECT_ID: 'Google Cloud 项目 ID',
  AUTH: 'Authorization',
  ORGANIZATION: 'OpenAI-Organization',
  COOKIE: 'Cookie',
  SESSION: 'X-Cloudide-Session',
  PAT: '个人访问令牌（PAT）',
  USER_AGENT: 'User-Agent',
  API_PLATFORM_PH: 'api-platform_ph',
  API_KEY: 'API Key',
}
const hints: Record<string, string> = {
  codex: '先在 Codex 登录，然后点击“测试连接”。默认读取本机登录，无需填写凭据。',
  cursor: '默认使用本机 Cursor 登录。可指定包含 state.vscdb 的 globalStorage 目录。',
  claude: '可直接使用 Claude Code 本机登录。指定状态栏快照时优先读取快照。',
  antigravity:
    '桌面版未运行时，可通过已登录的 Antigravity CLI（agy）独立查询额度。也可指定用量快照或 Magpie 账号。',
  deepseek: '仅查余额可使用官方 API Key。查询消费摘要需要平台授权。',
  workbuddy: '请使用同一次登录的 Cookie 和浏览器标识。',
  trae: '授权后可查积分。签到时会读取本机 TRAE CN 客户端的设备号。',
  qoder: '请在 Qoder CN 的“设置 → 个人访问令牌”创建令牌，用于查询积分和签到。',
  mimo: '请填写小米 MiMo 平台 Cookie。已包含 api-platform_ph 时可留空第二项。',
  openai: '登录后选择组织，等待账单页显示余额，再回来验证并保存。也可手动填写两项凭据。',
}
const secret = (k: string) =>
  ['AUTH', 'ORGANIZATION', 'COOKIE', 'SESSION', 'PAT', 'API_KEY', 'ACCESS_TOKEN', 'API_PLATFORM_PH']
    .includes(k)
const isPath = (k: string) => k.endsWith('_FILE') || ['HOME', 'GLOBAL_STORAGE'].includes(k)
const aliases: Record<string, string> = {
  deepseek: '深度求索 深度搜索',
  mimo: 'Xiaomi MiMo 小米 米模',
  codex: 'OpenAI ChatGPT GPT coding 编程',
  cursor: 'Anysphere IDE 编辑器',
  claude: 'Anthropic Claude Code 克劳德 编程',
  openai: 'ChatGPT Open AI 开放平台',
  workbuddy: '腾讯 Buddy AI 积分 签到',
  trae: '字节跳动 Trae Work Solo 积分 签到',
  qoder: '阿里 通义灵码 积分 签到',
  antigravity: 'Google Gemini CLI Gemini Web Code Assist Magpie agy 谷歌 反重力 双子座 网页版',
}
function matches(a: Account) {
  const terms = [name(a), a.provider, providers[a.provider], aliases[a.provider]].join(' ').toLowerCase()
  return query.value
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .every((word) => terms.includes(word))
}
const { shown, setPinned } = useAccountVisibility()
const rows = computed(() => {
  if (!props.choosing) return platformEntries.value.filter(a => accounts.value.includes(a) && matches(a))
  // 普通添加只提供未连接的平台，新增同平台档案时每个平台只列一次。
  const seen = new Set<string>()
  return platformEntries.value.filter(a => {
    if ((!prefs.value.multi && a.revision) || seen.has(a.provider)) return false
    seen.add(a.provider)
    return matches({ ...a, name: '' })
  })
})
const selected = ref('')
const list = ref<HTMLElement>()
const cancelButton = ref<HTMLButtonElement>()
const removeButton = ref<HTMLButtonElement>()
// 列表切到删除确认时原按钮会卸载，让 Esc 和键盘焦点留在确认区域。
watch(removing, account => {
  if (account) cancelButton.value?.focus()
  else if (props.editor) removeButton.value?.focus({ preventScroll: true })
  else search.value?.focus()
}, { flush: 'post' })
function showRow(a?: Account) {
  selected.value = a?.id || ''
  const button = Array.from(list.value?.querySelectorAll<HTMLElement>('.provider-entry') || []).find(
    (el) => el.dataset.entry === selected.value,
  )
  button?.scrollIntoView({ block: 'nearest' })
}
function shift(a: Account, offset: number) {
  if (props.choosing) return
  const group = rows.value
  const other = group[group.indexOf(a) + offset]
  if (other) void reorderEntries(group, a, other)
}
function handleListKey(e: KeyboardEvent) {
  if (removing.value && e.key === 'Escape') {
    e.preventDefault()
    cancelRemoval()
    return
  }
  // 签到时间的方向键和删除键只编辑时间，不能操作选中的账户。
  if (removing.value || e.isComposing || (e.target as Element).closest('.schedule')) return
  const index = Math.max(
    0,
    rows.value.findIndex((a) => a.id === selected.value),
  )
  const a = rows.value[index]
  if (!a) return
  const searching = e.target === search.value
  if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
    e.preventDefault()
    const delta = e.key === 'ArrowUp' ? -1 : 1
    if (e.altKey) {
      shift(a, delta)
      return
    }
    showRow(searching ? a : rows.value[index + delta] || a)
    list.value?.focus({ preventScroll: true })
  } else if (e.key === 'Enter' && (searching || e.target === list.value)) {
    e.preventDefault()
    selectAccount(a)
  } else if (e.key === 'Delete' && !searching && !props.choosing) {
    e.preventDefault()
    removing.value = a
  } else if (!props.choosing && e.ctrlKey && e.key.toLowerCase() === 'd') {
    e.preventDefault()
    void setPinned(a)
  }
}
const formLocal = computed(() => ['codex', 'cursor', 'claude', 'antigravity'].includes(provider.value))
// 只改名称仍可能读到相同的本机登录，添加同平台账户时直接展示凭据和路径。
const anotherLocal = computed(() => formLocal.value && !current.value && prefs.value.multi &&
  accounts.value.some(a => a.provider === provider.value && !a.fields.CC_SWITCH_ACCOUNT_ID))
const verifyOnSave = computed(() => ['openai', 'trae', 'qoder'].includes(provider.value))
const builtIn = computed(() => !!current.value?.fields.CC_SWITCH_ACCOUNT_ID)
const endpoints: Record<string, string> = {
  deepseek: 'https://platform.deepseek.com',
  mimo: 'https://platform.xiaomimimo.com',
}
const formPinned = computed(() =>
  current.value
    ? config.value?.accounts.find((a) => a.id === current.value?.id)?.pinned
    : newPinned.value,
)
const headings: Record<string, string> = {
  API_KEY: 'API Key（可选）',
  API_PLATFORM_PH: 'api-platform_ph',
}
function resetSelection() {
  selected.value = ''
  if (list.value) list.value.scrollTop = 0
}
function saved() {
  if (!current.value && newPinned.value) restoreQuotaProvider(provider.value)
  emit('done')
}
function cancelRemoval() {
  if (!removing.value) return false
  removing.value = undefined
  failure.value = ''
  return true
}
defineExpose({ cancelRemoval })
function cancel() {
  cancelLogin()
  fields.value = {}
}
function setSource(event: Event) {
  // 测试连接会合并旧配置。切回自动时用空值显式覆盖已保存的来源。
  fields.value.ANTIGRAVITY_SOURCE = (event.target as HTMLSelectElement).value
  verified.value = false
}
function selectAccount(a: Account) {
  if (props.choosing) return emit('edit', undefined, a.provider)
  if (!shown(a)) return notify('请先打开该账户的“显示”开关')
  emit('select', a)
}
function nameFor(id: string) {
  return ({ claude: 'Claude', mimo: 'MiMo' } as Record<string, string>)[id] || providers[id]
}
async function browse(k: string) {
  const path = await nativeDialog(() => pick({ directory: !k.endsWith('_FILE'), multiple: false }))
  if (path) {
    fields.value[k] = path
    verified.value = false
  }
}
async function submit() {
  if (saving.value || signingIn.value) return
  if (verifyOnSave.value && !verified.value) {
    await verify()
    if (!verified.value) return
  }
  saving.value = true
  const run = ++generation
  try {
    await invoke('save_connection', {
      accountId: current.value?.id,
      provider: provider.value,
      name: title.value,
      pinned: formPinned.value,
      fields: fields.value,
    })
    // 保存过程中可能已经切换了来源或离开表单，不能关闭后来打开的页面。
    if (run === generation) saved()
  } catch (e) {
    if (run === generation) failure.value = String(e)
  } finally {
    if (run === generation) saving.value = false
  }
}
const failure = ref('')
async function remove() {
  try {
    await invoke('remove_connection', { id: removing.value!.id })
    removing.value = undefined
    if (props.editor) emit('done')
  } catch (e) {
    failure.value = String(e)
  }
}
onMounted(() => {
  if (!props.editor) {
    selected.value = props.choosing ? '' : active.value?.id || ''
    void nextTick(() => search.value?.focus())
    return
  }
  const { id } = props.editor
  // 多账户关闭后，已保存的档案仍可从管理页编辑，但不会重新启用采集。
  const account = id ? config.value?.accounts.find(a => a.id === id) : undefined
  if (id && !account) return emit('done')
  current.value = account
  provider.value = account?.provider || props.editor.provider || ''
  title.value = account?.name || ''
  fields.value = { ...account?.fields }
  advanced.value = !!account || anotherLocal.value
})
onBeforeUnmount(cancel)
</script>
<template>
  <form v-if="editor" v-show="!removing" class="settings-page connection" :data-authorizing="signingIn || undefined" @submit.prevent="submit">
    <div class="source row">
      <img class="logo" :class="provider" :src="icon(provider)" alt="" />
      <h2>{{ nameFor(provider) }}</h2>
    </div>
    <section class="settings-page-card account-fields">
      <h2 class="settings-group-header">{{ formLocal ? t('本机登录') : providers[provider] + ' ' + t('凭据') }}</h2>
      <p v-if="anotherLocal && provider === 'codex'">{{ t('请选择另一个账户已登录的 Codex 主目录。留空会读取本机默认登录。') }}</p>
      <p v-else-if="anotherLocal">{{ t('请指定另一个账户的凭据或路径。只改显示名称仍可能读到原账户。') }}</p>
      <p v-else-if="formLocal">{{ builtIn ? 'CC Switch' : t(hints[provider]) }}</p>
      <p v-else-if="provider === 'qoder'">{{ t(hints[provider]) }}</p>
      <button
        v-if="['claude', 'antigravity', 'openai', 'workbuddy', 'trae', 'qoder'].includes(provider)"
        class="link disclosure"
        type="button"
        @click="invoke('provider_home', { provider }).catch(notify)"
      >
        {{ t(provider === 'qoder' ? '打开 Qoder 令牌设置' : '打开官方用量页面') }}
      </button>
      <label v-if="provider === 'antigravity'" class="tm-ui-row settings-item">
        {{ t('额度来源') }}
        <select :value="fields.ANTIGRAVITY_SOURCE || ''" :disabled="saving" @change="setSource">
          <option value="">{{ t('自动识别') }}</option>
          <option value="desktop">Antigravity {{ t('桌面版') }}</option>
          <option value="cli">Antigravity CLI (agy)</option>
        </select>
      </label>
      <button
        type="button"
        v-if="formLocal && !builtIn"
        class="main-view-link advanced"
        :aria-expanded="advanced"
        @click="advanced = !advanced"
      >
        <span class="main-view-link-title">{{ t('高级设置') }}</span>
      </button>
      <label v-if="advanced || current?.profile || current?.name || prefs.multi"
        >{{ t('显示名称') }}<input class="tm-ui-input" v-model="title" :placeholder="providers[provider]" maxlength="80"
      /></label>
      <template v-if="(!formLocal || advanced) && !builtIn">
        <template
          v-for="k in provider === 'antigravity' && fields.ANTIGRAVITY_SOURCE
            ? []
            : definitions[provider]"
          :key="k"
        >
          <label>
            {{
              k === 'AUTH' && provider === 'deepseek' ? 'Bearer Token' : t(headings[k] || fieldNames[k])
            }}
            <span class="row">
              <input
                class="tm-ui-input"
                v-model="fields[k]"
                :type="secret(k) ? 'password' : 'text'"
                autocomplete="off"
                spellcheck="false"
                :disabled="saving || signingIn"
                @input="fieldChanged"
                :placeholder="
                  secret(k) && current
                    ? t('留空不修改，清空已输入内容可移除')
                    : isPath(k)
                      ? t('自动识别')
                      : t(fieldNames[k])
                "
              />
              <button
                type="button"
                v-if="isPath(k)"
                class="tm-ui-button"
                :title="t('选择路径')"
                @click="browse(k)"
              >
                <FolderOpen />
              </button>
            </span>
          </label>
          <div
            class="authorization row"
            v-if="
              (provider === 'deepseek' && k === 'AUTH') ||
              (provider === 'openai' && k === 'ORGANIZATION') ||
              (provider === 'trae' && k === 'SESSION') ||
              (['mimo', 'workbuddy'].includes(provider) && k === 'COOKIE')
            "
          >
            <small>{{ t(signingIn ? '登录后，在此验证并保存本次会话。' : hints[provider]) }}</small>
            <button type="button" class="tm-ui-button" :disabled="saving" @click="signIn">
              {{ t(signingIn ? '验证并保存' : '浏览器授权…') }}
            </button>
            <button v-if="signingIn" type="button" class="link" @click="cancelLogin">
              {{ t('手动填写') }}
            </button>
          </div>
        </template>
        <label v-if="endpoints[provider]"
          >{{ t('平台地址') }}<input class="tm-ui-input" :value="endpoints[provider]" readonly
        /></label>
      </template>
    </section>
    <p class="notice" v-if="failure">{{ failure }}</p>
    <section v-if="!builtIn && !(verifyOnSave && signingIn)" class="settings-page-card">
      <label v-if="!current" class="tm-ui-row settings-item">
        <span class="settings-item-text">{{ t('显示并自动刷新') }}</span>
        <input type="checkbox" class="tm-ui-checkbox settings-switch" v-model="newPinned" />
      </label>
      <small v-if="creditProviders.includes(provider) && !formPinned">
        {{ t('开启显示后，可在积分面板手动签到。') }}
      </small>
      <div class="controls">
        <button type="button" class="tm-ui-button" :disabled="saving || signingIn" @click="verify">
          {{ t(verified ? '验证通过' : '测试连接') }}
        </button>
        <button
          v-if="!current || advanced || !formLocal || current.profile || provider === 'antigravity'"
          class="primary"
          :disabled="saving || signingIn"
        >
          {{ t(verifyOnSave ? '验证并保存' : '保存并连接') }}
        </button>
      </div>
    </section>
    <button v-if="current" ref="removeButton" type="button" class="remove link" :disabled="saving || signingIn"
      @click="removing = current">{{ t('删除连接') }}</button>
  </form>
  <section v-if="!editor || removing" class="picker inline" @keydown="handleListKey">
    <div v-if="removing" class="confirm settings-page-card">
      <h2>{{ t('删除连接') }}</h2>
      <p v-if="failure" class="notice">{{ failure }}</p>
      <p>{{ t('删除') }} {{ name(removing) }} {{ t('的连接？本机 CLI 登录和用量历史会保留。') }}</p>
      <div class="row end">
        <button ref="cancelButton" class="tm-ui-button" @click="cancelRemoval">{{ t('取消') }}</button>
        <button class="primary danger" @click="remove">{{ t('删除') }}</button>
      </div>
    </div>
    <div class="picker-body" v-else>
      <div class="toolbar">
        <div class="settings-list-search">
          <input ref="search" type="search" class="tm-ui-input settings-list-search-input"
            :aria-label="t(choosing ? '搜索 AI 平台' : '搜索平台或账户')"
            :placeholder="t(choosing ? '搜索 AI 平台' : '搜索平台或账户')" v-model="query" @input="resetSelection" />
        </div>
        <button v-if="!choosing" class="tm-ui-button" @click="emit('add')"><Plus />{{ t('添加账户') }}</button>
      </div>
      <small v-if="message" role="status" class="notice">{{ message }}</small>
      <div class="provider-list settings-page-card" ref="list" tabindex="0" :aria-label="t(choosing ? '选择平台' : '额度账户')">
        <div v-if="!choosing && rows.length" class="group heading settings-group-header">
          <span>{{ t('已连接') }} · {{ rows.length }}</span>
          <span :title="t('显示并自动刷新')">{{ t('显示') }}</span>
        </div>
        <template v-for="a in rows" :key="a.id">
          <button v-if="choosing" class="main-view-link provider-entry add" :data-entry="a.id"
            :class="{ highlighted: selected === a.id }" @focus="selected = a.id" @click="selectAccount(a)">
            <img class="logo" :class="a.provider" :src="icon(a.provider)" alt="" />
            <span class="main-view-link-title">{{ nameFor(a.provider) }}</span>
          </button>
          <div v-else class="group provider-entry" :data-entry="a.id" :class="{ highlighted: selected === a.id }"
            @focusin="selected = a.id" @pointerdown="startReorder($event, a, rows)">
            <button class="grip" :title="t('拖动排序')" :aria-label="t('排序') + ' ' + shortName(a)" :disabled="rows.length < 2">
              <GripVertical />
            </button>
            <button class="identity" @click="selectAccount(a)">
              <img class="logo" :class="a.provider" :src="icon(a.provider)" alt="" />
              <strong class="clip" :title="shortName(a)">{{ shortName(a) }}</strong>
              <span v-if="shown(a) && (status(a)?.error || status(a)?.data?.warning)" class="issue">{{ t('未更新') }}</span>
              <span v-else-if="active?.id === a.id && shown(a)">{{ t('当前') }}</span>
            </button>
            <input type="checkbox" class="switch tm-ui-checkbox settings-switch"
              :aria-label="shortName(a) + ' ' + t('显示')" :title="t('显示并自动刷新')"
              :checked="shown(a)" @pointerdown.stop @change="setPinned(a, $event)" />
            <button class="link" @pointerdown.stop @click="emit('edit', a)">{{ t('编辑') }}</button>
          </div>
        </template>
        <p v-if="!rows.length" class="empty">{{ t(query ? '没有找到匹配的平台' : choosing ? '所有平台均已添加' : '还没有额度账户') }}</p>
      </div>
      <div v-if="!choosing && checkinAccounts.length" class="settings-page-card schedule">
        <CheckinSchedule />
      </div>
      <div class="account-links">
        <button v-if="!choosing" class="settings-page-card main-view-link secondary" @click="emit('alerts')">
          <Bell aria-hidden="true" /><span class="main-view-link-title">{{ t('刷新与提醒') }}</span>
        </button>
        <button class="settings-page-card main-view-link secondary" @click="emit('multi')">
          <Users aria-hidden="true" /><span class="main-view-link-title">{{ t('管理多账户') }}</span>
        </button>
      </div>
    </div>
  </section>
</template>
<style scoped>
.picker, .picker-body {
  display: flex;
  flex-direction: column;
  min-height: 0;
  gap: 8px;
}
.confirm p { margin: 10px 0; }
.picker-body .provider-list {
  min-height: 0;
  padding: 4px 6px;
  overflow: auto;
  overscroll-behavior: contain;
}
.picker .settings-list-search-input {
  padding: 5px 9px 5px 24px;
  font-size: .6875rem;
}
.toolbar { display: flex; align-items: center; gap: 8px; }
.toolbar .settings-list-search { flex: 1; min-width: 0; }
.toolbar .tm-ui-button { flex: none; color: var(--accent); }
.picker .empty { padding: 16px 6px; text-align: center; }
.schedule { display: grid; gap: 6px; max-height: 42%; overflow: auto; }
.account-links { display: flex; gap: 8px; }
.picker .secondary { flex: 1; min-height: 38px; margin: 0; gap: 8px; }
.secondary svg { color: var(--muted); }
.group {
  display: grid;
  align-items: center;
  grid-template-columns: 18px minmax(0, 1fr) 48px max(42px, 2.85rem);
  padding-inline: 4px;
}
.group.heading { min-height: 27px; grid-template-columns: minmax(0, 1fr) 48px max(42px, 2.85rem); }
.heading span + span { text-align: center; letter-spacing: normal; }
.provider-entry { min-height: 39px; }
.provider-entry + .provider-entry, .heading + .provider-entry { border-top: 1px solid var(--row-divider); }
.provider-entry.add { width: 100%; margin: 0; padding-inline: 7px; gap: 8px; border-radius: 0; }
.provider-entry > button { min-width: 0; padding: 3px 2px; white-space: normal; overflow-wrap: anywhere; }
.provider-entry .grip {
  width: 18px;
  padding: 0;
  color: var(--muted);
  cursor: grab;
  opacity: .72;
  touch-action: none;
}
.provider-entry.sorting .grip { cursor: grabbing; }
.provider-list:focus .highlighted,
.provider-entry:hover { background: var(--control); }
.provider-entry .identity { gap: 5px; justify-content: start; }
.provider-entry .identity:hover:not(:disabled) { background: transparent; }
.identity strong { font-size: .6875rem; line-height: 1.4; font-weight: 500; }
.identity span {
  flex: none;
  font-size: .5625rem;
  color: var(--accent);
  padding: 1px 4px;
  border-radius: 6px;
  background: var(--tint);
}
.identity .issue { color: var(--warn); background: var(--control); }
.provider-entry .switch { justify-self: center; }
.source { padding: 4px 8px; }
.source .logo, .provider-entry .logo { width: 16px; height: 16px; }
.connection .remove { align-self: center; color: var(--red); }
.advanced { min-height: 25px; }
.advanced[aria-expanded=true]::after { transform: none; }
.account-fields label:not(.settings-item) {
  display: flex;
  flex-direction: column;
  gap: 4px;
  color: var(--muted);
}
.account-fields .row input { flex: 1; }
.account-fields .disclosure { align-self: flex-start; padding-inline: 0; }
.authorization small { flex-basis: 100%; }
.controls { display: flex; gap: 6px; }
.controls button { flex: 1 1 0; }
</style>
