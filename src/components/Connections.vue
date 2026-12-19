<script setup lang="ts">
import { t } from '../i18n'
import { computed, nextTick, ref } from 'vue'
import { invoke } from '@tauri-apps/api/core'
import { open as pick } from '@tauri-apps/plugin-dialog'
import { ChevronDown, ChevronRight, FolderOpen, Check, GripVertical } from '@lucide/vue'
import type { Account } from '../types'
import { startReorder } from '../reorder'
import {
  choose,
  config,
  creditProviders,
  active,
  error,
  icon,
  name,
  message,
  notify,
  option,
  page,
  prefs,
  providers,
  platformEntries,
  reorderEntries,
  shortName,
  extraPins,
  toggleExtra,
} from '../state'

const emit = defineEmits<{ edit: [account?: Account, provider?: string, add?: boolean] }>()
const advanced = ref(false),
  adding = ref(false)
const visible = ref(false)
const dialog = ref<HTMLDialogElement>()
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
        cancel()
        page.value = 'overview'
      }
    } else {
      await invoke('start_login', { provider: key })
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
  nayuto: ['AUTH'],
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
  trae: '授权后可查积分。手动签到时会读取本机 TRAE CN 客户端的设备号。',
  qoder: '请在 Qoder CN 的“设置 → 个人访问令牌”创建令牌，用于查询积分和手动签到。',
  mimo: '请填写小米 MiMo 平台 Cookie。已包含 api-platform_ph 时可留空第二项。',
  openai: '登录后选择组织，等待账单页显示余额，再回来验证并保存。也可手动填写两项凭据。',
  nayuto: '使用你自己的 NayutoAI 平台授权。',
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
  nayuto: 'Nayuto AI 中转 聚合',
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
const connected = computed(() => platformEntries.value.filter((a) => a.revision))
const existing = computed(() => connected.value.filter(matches))
const available = computed(() => platformEntries.value.filter((a) => !a.revision && matches(a)))
const rows = computed(() => [...existing.value, ...available.value])
const selected = ref('')
const list = ref<HTMLElement>()
function showRow(a?: Account) {
  selected.value = a?.id || ''
  const button = Array.from(list.value?.querySelectorAll<HTMLElement>('.provider-entry') || []).find(
    (el) => el.dataset.entry === selected.value,
  )
  button?.scrollIntoView({ block: 'nearest' })
}
function shift(a: Account, offset: number) {
  const group = a.revision ? existing.value : available.value
  const other = group[group.indexOf(a) + offset]
  if (other) void reorderEntries(group, a, other)
}
function handleListKey(e: KeyboardEvent) {
  if (removing.value || e.isComposing) return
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
    if (a.revision) selectAccount(a)
    else selectNew(a.provider)
  } else if (e.key === 'Delete' && !searching && a.revision) {
    e.preventDefault()
    removing.value = a
  } else if (e.ctrlKey && e.key.toLowerCase() === 'd') {
    e.preventDefault()
    if (a.revision) void option(a, { pinned: !a.pinned })
    else void toggleExtra(a.provider, !a.pinned)
  }
}
const formLocal = computed(() => ['codex', 'cursor', 'claude', 'antigravity'].includes(provider.value))
const verifyOnSave = computed(() => ['openai', 'trae', 'qoder'].includes(provider.value))
const builtIn = computed(() => !!current.value?.fields.CC_SWITCH_ACCOUNT_ID)
const endpoints: Record<string, string> = {
  deepseek: 'https://platform.deepseek.com',
  mimo: 'https://platform.xiaomimimo.com',
  nayuto: 'https://nayutoai.xyz',
}
const formPinned = computed(() =>
  current.value
    ? config.value?.accounts.find((a) => a.id === current.value?.id)?.pinned
    : extraPins.value.includes(provider.value),
)
const headings: Record<string, string> = {
  API_KEY: 'API Key（可选）',
  API_PLATFORM_PH: 'api-platform_ph',
}
async function setPinned(event: Event, a?: Account) {
  const field = event.target as HTMLInputElement
  const next = field.checked
  const ok = a?.revision
    ? await option(a, { pinned: next })
    : await toggleExtra(a?.provider || provider.value, next)
  // IPC 失败后没有新的配置事件会触发渲染，必须撤销浏览器先行切换的勾选。
  if (!ok) field.checked = !next
}
function editExisting(a: Account) {
  emit('edit', a)
  advanced.value = true
}
function resetSelection() {
  selected.value = ''
  if (list.value) list.value.scrollTop = 0
}
function open() {
  visible.value = true
  failure.value = ''
  removing.value = undefined
  query.value = ''
  if (!dialog.value?.open) dialog.value?.showModal()
  nextTick(() => {
    search.value?.focus()
    if (list.value) list.value.scrollTop = 0
    selected.value = active.value?.id || rows.value[0]?.id || ''
  })
}
function close() {
  dialog.value?.close()
  visible.value = false
}
function cancel() {
  cancelLogin()
  fields.value = {}
  close()
}
function edit(account?: Account, id = '', add = false) {
  cancel()
  failure.value = ''
  adding.value = add
  current.value = account
  title.value = account?.name || ''
  provider.value = account?.provider || id
  fields.value = { ...account?.fields }
  advanced.value = !!account?.profile || !!Object.keys(fields.value).length
  page.value = 'connections'
}
function setSource(event: Event) {
  // 测试连接会合并旧配置。切回自动时用空值显式覆盖已保存的来源。
  fields.value.ANTIGRAVITY_SOURCE = (event.target as HTMLSelectElement).value
  verified.value = false
}
function selectSource(id: string) {
  const existing = adding.value
    ? undefined
    : connected.value.find((a) => a.provider === id && !a.profile)
  edit(existing, id, adding.value)
}
function selectAccount(a: Account) {
  if (page.value !== 'connections' && !a.pinned) {
    notify('请先打开该账户的“显示”开关')
    return
  }
  close()
  if (page.value === 'connections') edit(a)
  else void choose(a)
}
function selectNew(id: string) {
  close()
  if (page.value === 'connections') selectSource(id)
  else emit('edit', undefined, id)
}
function nameFor(id: string) {
  return ({ claude: 'Claude', mimo: 'MiMo' } as Record<string, string>)[id] || providers[id]
}
async function browse(k: string) {
  const path = await pick({ directory: !k.endsWith('_FILE'), multiple: false })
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
  try {
    await invoke('save_connection', {
      accountId: current.value?.id,
      provider: provider.value,
      name: title.value,
      pinned: formPinned.value,
      fields: fields.value,
    })
    cancel()
    page.value = 'overview'
  } catch (e) {
    notify(e)
    failure.value = String(e)
  } finally {
    saving.value = false
  }
}
const failure = ref('')
async function remove() {
  try {
    await invoke('remove_connection', { id: removing.value!.id })
    removing.value = undefined
  } catch (e) {
    failure.value = String(e)
  }
}
defineExpose({ open, edit, visible, cancel, close })
</script>
<template>
  <form v-if="page === 'connections'" class="settings-page connection" @submit.prevent="submit">
    <section class="card">
      <div class="row source">
        <label>{{ t('数据来源') }}</label>
        <button type="button" class="outline" :disabled="!!current?.profile" @click="open">
          <img class="logo" :class="provider" :src="icon(provider)" alt="" />{{ nameFor(provider)
          }}<ChevronDown class="push" />
        </button>
        <button
          type="button"
          class="outline"
          @click="
            () => {
              cancelLogin()
              page = 'multi'
            }
          "
        >
          {{ t('管理多账户') }}
        </button>
      </div>
      <p v-if="!formLocal">{{ t('选择平台并按提示配置，再点“测试连接”。凭据仅在本机保存。') }}</p>
    </section>
    <section class="card account-fields">
      <h2>{{ formLocal ? t('本机登录') : providers[provider] + ' ' + t('凭据') }}</h2>
      <p v-if="formLocal">{{ builtIn ? 'CC Switch' : t(hints[provider]) }}</p>
      <p v-else-if="['nayuto', 'qoder'].includes(provider)">{{ t(hints[provider]) }}</p>
      <button
        v-if="['claude', 'antigravity', 'openai', 'workbuddy', 'trae', 'qoder'].includes(provider)"
        class="link disclosure"
        type="button"
        @click="invoke('provider_home', { provider }).catch(notify)"
      >
        {{ t(provider === 'qoder' ? '打开 Qoder 令牌设置' : '打开官方用量页面') }}
      </button>
      <label v-if="provider === 'antigravity'">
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
        class="link disclosure"
        @click="advanced = !advanced"
      >
        <ChevronRight :class="{ down: advanced }" />{{ t('高级设置') }}
      </button>
      <label v-if="advanced || adding || current?.profile || current?.name || prefs.multi"
        >{{ t('显示名称') }}<input v-model="title" :placeholder="providers[provider]" maxlength="80"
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
                v-model="fields[k]"
                :type="secret(k) ? 'password' : 'text'"
                autocomplete="off"
                spellcheck="false"
                :disabled="saving || signingIn"
                :class="{ cookie: k === 'COOKIE' }"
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
                class="outline"
                :title="t('选择路径')"
                @click="browse(k)"
              >
                <FolderOpen />
              </button>
            </span>
          </label>
          <div
            class="between"
            v-if="
              (provider === 'deepseek' && k === 'AUTH') ||
              (provider === 'openai' && k === 'ORGANIZATION') ||
              (provider === 'trae' && k === 'SESSION') ||
              (['mimo', 'workbuddy'].includes(provider) && k === 'COOKIE')
            "
          >
            <small>{{ t(signingIn ? '登录后，在此验证并保存本次会话。' : hints[provider]) }}</small>
            <button type="button" class="outline" :disabled="saving" @click="signIn">
              {{ t(signingIn ? '验证并保存' : '浏览器授权…') }}
            </button>
            <button v-if="signingIn" type="button" class="link" @click="cancelLogin">
              {{ t('手动填写') }}
            </button>
          </div>
        </template>
        <label v-if="endpoints[provider]"
          >{{ t('平台地址') }}<input :value="endpoints[provider]" readonly
        /></label>
      </template>
    </section>
    <p class="notice" v-if="failure">{{ failure }}</p>
    <div class="row controls">
      <button
        v-if="!builtIn && !(verifyOnSave && signingIn)"
        type="button"
        class="action"
        :disabled="saving || signingIn"
        @click="verify"
      >
        {{ t(verified ? '验证通过' : '测试连接') }}
      </button>
      <button
        v-if="
          !builtIn && !(verifyOnSave && signingIn) &&
          (!current || advanced || !formLocal || current.profile || provider === 'antigravity')
        "
        class="action"
        :disabled="saving || signingIn"
      >
        {{ t(verifyOnSave ? '验证并保存' : '保存并连接') }}
      </button>
      <label class="push"
        >{{ t('显示并自动采集')
        }}<input
          type="checkbox"
          class="switch"
          :checked="formPinned"
          @change="setPinned($event, current)"
      /></label>
    </div>
    <small v-if="creditProviders.includes(provider) && !formPinned">
      {{ t('开启显示后，可在积分面板手动签到。') }}
    </small>
  </form>
  <dialog
    ref="dialog"
    class="picker"
    :class="{ confirming: removing }"
    @cancel.prevent="removing ? (removing = undefined) : close()"
    @keydown="handleListKey"
    @click.self="close"
  >
    <div v-if="removing" class="confirm">
      <h2>{{ t('删除连接') }}</h2>
      <p v-if="failure" class="notice">{{ failure }}</p>
      <p>{{ t('删除') }} {{ name(removing) }} {{ t('的连接？本机 CLI 登录和用量历史会保留。') }}</p>
      <div class="row end">
        <button class="outline" @click="removing = undefined">{{ t('取消') }}</button>
        <button class="primary danger" @click="remove">{{ t('删除') }}</button>
      </div>
    </div>
    <div class="picker-body" v-else>
      <div class="between picker-title">
        <h1>{{ t('切换 AI 平台') }}</h1>
        <input ref="search" :placeholder="t('搜索 AI 平台')" v-model="query" @input="resetSelection" />
      </div>
      <small v-if="message" role="status" class="notice">{{ message }}</small>
      <div class="provider-list" ref="list" tabindex="0" :aria-label="t('切换 AI 平台')">
        <template v-for="(group, i) in [existing, available]" :key="i">
          <div v-if="group.length" class="group heading">
            <b>{{ t(i ? '可添加' : '已配置') }} · {{ group.length }}</b>
            <b :title="t('显示并自动采集')">{{ t('显示') }}</b>
          </div>
          <div
            v-for="a in group"
            :key="a.id"
            class="group provider-entry"
            :data-entry="a.id"
            :class="{ highlighted: selected === a.id }"
            @focusin="selected = a.id"
            @pointerdown="startReorder($event, a, group)"
          >
            <button
              class="grip"
              :title="t('拖动排序，调整顶部选项卡顺序')"
              :aria-label="t('排序') + ' ' + shortName(a)"
              :disabled="group.length < 2"
            >
              <GripVertical />
            </button>
            <button
              class="identity"
              :disabled="!!a.fields.CC_SWITCH_ACCOUNT_ID && !prefs.cc_switch"
              @click="a.revision ? selectAccount(a) : selectNew(a.provider)"
            >
              <img class="logo" :class="a.provider" :src="icon(a.provider)" alt="" />
              <strong class="clip">{{ shortName(a) }}</strong>
              <span v-if="active?.id === a.id">{{ t('当前') }}</span>
            </button>
            <input
              type="checkbox"
              class="switch"
              :aria-label="shortName(a) + ' ' + t('显示')"
              :checked="a.pinned"
              @pointerdown.stop
              @change="setPinned($event, a)"
            />
            <template v-if="a.revision">
              <button @pointerdown.stop @click="editExisting(a)">{{ t('编辑') }}</button>
              <button @pointerdown.stop @click="removing = a">{{ t('删除') }}</button>
            </template>
            <button v-else class="add link" @pointerdown.stop @click="selectNew(a.provider)">
              {{ t('添加连接') }}
            </button>
          </div>
        </template>
        <p v-if="!available.length && !existing.length">{{ t('没有找到匹配的平台') }}</p>
      </div>
    </div>
  </dialog>
</template>
<style scoped>
.picker {
  position: fixed;
  top: 49px;
  bottom: auto;
  margin: 0 auto;
  padding: 0;
  max-height: calc(100vh - 49px);
  width: 440px;
  max-width: calc(100% - 14px);
  color: var(--text);
  border: 1px solid var(--stroke);
  border-radius: 15px;
  background: var(--popup);
  box-shadow: 0 10px 40px var(--shadow);
  overflow: hidden;
}
.picker::backdrop {
  background: transparent;
}
.picker.confirming {
  inset: 0;
  margin: auto;
  width: 355px;
}
.confirm {
  padding: 20px;
}
.confirm p {
  margin: 14px 0;
}
.picker-body {
  padding: 14px;
  display: flex;
  flex-direction: column;
  max-height: calc(100vh - 51px);
}
.picker-title {
  padding-left: 10px;
  margin-bottom: 8px;
}
.picker-title input {
  height: 33px;
  width: 50%;
  background: var(--control);
}
.provider-list {
  overflow: auto;
  min-height: 90px;
}
.group {
  display: grid;
  align-items: center;
  grid-template-columns: minmax(0, 1fr) 42px 65px 65px;
  padding: 0 8px 0 10px;
}
.group.heading {
  height: 30px;
  background: var(--control);
  border-radius: 8px;
}
.heading b {
  color: var(--muted);
}
.heading b + b {
  text-align: center;
}
.provider-entry {
  grid-template-columns: 19px minmax(0, 1fr) 42px 65px 65px;
  padding-left: 3px;
  height: 44px;
  border-radius: 8px;
}
.provider-list:focus {
  outline: none;
}
.provider-entry .grip {
  width: 18px;
  padding: 0;
  color: var(--muted);
  cursor: grab;
  opacity: 0.66;
  touch-action: none;
}
.provider-entry.sorting .grip {
  cursor: grabbing;
}
.provider-list:focus .highlighted,
.provider-entry:hover {
  background: var(--control);
}
.identity {
  min-width: 0;
  padding: 0;
  gap: 10px;
  justify-content: start;
}
.provider-entry .identity:hover:not(:disabled) {
  background: transparent;
}
.identity strong {
  font-size: 13px;
  line-height: 18px;
}
.identity span {
  font-size: 11px;
  color: var(--link);
  padding: 1px 10px;
  border-radius: 12px;
  background: var(--tint);
  margin-left: -3px;
}
.identity .logo {
  width: 22px;
  height: 22px;
}
.provider-entry .switch {
  transform: scale(0.86);
  transform-origin: left center;
}
.provider-entry .add {
  grid-column: 4/6;
}
.source .outline:first-of-type {
  flex: 1;
  justify-content: start;
  font-size: 13px;
}
.source .logo {
  width: 20px;
  height: 20px;
}
.connection .card {
  padding-block: 14.5px;
}
.connection .account-fields {
  gap: 10px;
}
.connection {
  gap: 8px;
}
.account-fields label {
  align-items: stretch;
  flex-direction: column;
  gap: 4px;
}
.account-fields input {
  width: 100%;
}
.account-fields .row input {
  flex: 1;
}
.account-fields input.cookie {
  height: 60px;
}
.controls label {
  font-size: 12px;
}
.disclosure {
  align-self: start;
}
.down {
  transform: rotate(90deg);
}
</style>
