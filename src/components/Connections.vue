<script setup lang="ts">
import { t } from '../i18n'
import { computed, nextTick, ref } from 'vue'
import { invoke } from '@tauri-apps/api/core'
import { open as pick } from '@tauri-apps/plugin-dialog'
import {
  ArrowLeft,
  Check,
  ChevronRight,
  CirclePlus,
  FolderOpen,
  Pencil,
  Pin,
  PinOff,
  Search,
  Trash2,
  X,
} from '@lucide/vue'
import type { Account } from '../types'
import { choose, config, error, icon, name, notify, option, page, prefs, providers } from '../state'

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
      await invoke('finish_login', { provider: key, accountId: current.value?.id, name: title.value })
      if (run === generation) {
        close()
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
  USER_AGENT: 'User-Agent',
  API_PLATFORM_PH: 'api-platform_ph',
  API_KEY: 'API Key',
}
const hints: Record<string, string> = {
  codex: '默认只读本机 Codex 登录。自定义目录请选择包含 auth.json 的文件夹。',
  cursor: '默认使用本机 Cursor 登录。可指定包含 state.vscdb 的 globalStorage 目录。',
  claude: '可直接使用 Claude Code 本机登录。指定状态栏快照时优先读取快照。',
  antigravity: '默认识别 Antigravity 桌面版和 Gemini CLI。也可指定用量快照或 Magpie 账号。',
  deepseek: '仅查余额可使用官方 API Key。查询消费摘要需要平台授权。',
  workbuddy: '请使用同一次登录的 Cookie 和浏览器标识。',
  mimo: '请填写小米 MiMo 平台 Cookie。已包含 api-platform_ph 时可留空第二项。',
  openai: '请同时填写授权信息和组织 ID。API 余额与 Codex 订阅单独统计。',
  nayuto: '使用你自己的 NayutoAI 平台授权。',
}
const secret = (k: string) =>
  ['AUTH', 'ORGANIZATION', 'COOKIE', 'API_KEY', 'ACCESS_TOKEN', 'API_PLATFORM_PH'].includes(k)
const isPath = (k: string) => k.endsWith('_FILE') || ['HOME', 'GLOBAL_STORAGE'].includes(k)
const matches = (label: string) => label.toLowerCase().includes(query.value.trim().toLowerCase())
const results = computed(() =>
  Object.keys(providers).filter((k) =>
    matches(providers[k] + ' ' + k + ' ' + (k === 'antigravity' ? '反重力' : '')),
  ),
)
const existing = computed(() =>
  config.value!.accounts.filter((a) => matches(name(a) + ' ' + a.provider)),
)
function open() {
  cancelLogin()
  fields.value = {}
  failure.value = ''
  visible.value = true
  provider.value = ''
  query.value = ''
  removing.value = undefined
  if (!dialog.value?.open) dialog.value?.showModal()
  nextTick(() => search.value?.focus())
}
function edit(account?: Account, id = '') {
  if (!visible.value) open()
  failure.value = ''
  current.value = account
  title.value = account?.name || ''
  provider.value = account?.provider || id
  fields.value = { ...account?.fields }
}
function selectAccount(a: Account) {
  void choose(a)
  close()
}
function close() {
  cancelLogin()
  dialog.value?.close()
  fields.value = {}
  visible.value = false
}
async function browse(k: string) {
  const path = await pick({ directory: !k.endsWith('_FILE'), multiple: false })
  if (path) fields.value[k] = path
}
async function submit() {
  if (saving.value || signingIn.value) return
  saving.value = true
  try {
    await invoke('save_connection', {
      accountId: current.value?.id,
      provider: provider.value,
      name: title.value,
      fields: fields.value,
    })
    close()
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
defineExpose({ open, edit, visible })
</script>
<template>
  <dialog ref="dialog" @cancel.prevent="close" @click.self="close">
    <div class="modal">
      <header class="row">
        <button v-if="provider || removing" @click="open">
          <ArrowLeft />
        </button>
        <h2>
          {{
            removing
              ? t('删除连接')
              : provider
                ? current
                  ? t('编辑连接')
                  : t('添加连接')
                : t('管理连接')
          }}
        </h2>
        <button class="push" :title="t('关闭')" @click="close"><X /></button>
      </header>
      <div class="notice" v-if="failure">{{ failure }}</div>
      <div v-if="removing" class="confirm">
        <p>{{ t('删除') }} {{ name(removing) }} {{ t('的连接？本机 CLI 登录和用量历史会保留。') }}</p>
        <div class="row end">
          <button class="outline" @click="removing = undefined">{{ t('取消') }}</button
          ><button class="primary danger" @click="remove">{{ t('删除') }}</button>
        </div>
      </div>
      <form v-else-if="provider" @submit.prevent="submit">
        <h2 class="row">
          <img :src="icon(provider)" :class="provider" class="logo large" alt="" />{{
            t(providers[provider])
          }}
        </h2>
        <p>{{ t(hints[provider]) }}</p>
        <label
          >{{ t('显示名称') }}<input v-model="title" :placeholder="providers[provider]" maxlength="80"
        /></label>
        <div v-if="['workbuddy', 'mimo', 'deepseek'].includes(provider)" class="row">
          <button type="button" class="outline" :disabled="saving" @click="signIn">
            {{ t(signingIn ? '验证并保存' : '网页登录') }}
          </button>
          <button v-if="signingIn" type="button" @click="cancelLogin">{{ t('手动填写') }}</button>
        </div>
        <p v-if="signingIn">{{ t('登录后，在此验证并保存本次会话。') }}</p>
        <template v-else>
          <label v-for="k in current?.fields.CC_SWITCH_ACCOUNT_ID ? [] : definitions[provider]" :key="k"
            >{{ t(fieldNames[k]) }}
            <span class="row">
              <input
                v-model="fields[k]"
                :disabled="saving"
                @input="verified = false"
                :type="secret(k) ? 'password' : 'text'"
                autocomplete="off"
                spellcheck="false"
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
          <small>{{ t('密钥保存到 Windows 凭据管理器。') }}</small>
          <div class="row end">
            <button
              v-if="!current?.fields.CC_SWITCH_ACCOUNT_ID"
              type="button"
              class="outline"
              :disabled="saving"
              @click="verify"
            >
              {{ t(verified ? '验证通过' : '测试连接') }}
            </button>
            <button class="primary" :disabled="saving"><Check />{{ t('保存并连接') }}</button>
          </div>
        </template>
      </form>
      <template v-else>
        <div class="search row">
          <Search /><input ref="search" :placeholder="t('搜索平台或账户')" v-model="query" />
        </div>
        <div v-if="existing.length" class="subhead">{{ t('已连接') }}</div>
        <div class="entry row" v-for="a in existing" :key="a.id">
          <button
            class="pick"
            :disabled="
              (a.profile && !prefs.multi) || (!!a.fields.CC_SWITCH_ACCOUNT_ID && !prefs.cc_switch)
            "
            @click="selectAccount(a)"
          >
            <img class="logo" :class="a.provider" :src="icon(a.provider)" alt="" />{{ name(a) }}
          </button>
          <label class="row"
            ><input
              type="checkbox"
              :checked="a.background"
              @change="option(a, { background: !a.background })"
            />{{ t('后台') }}</label
          >
          <button
            :class="{ accent: a.pinned }"
            :title="a.pinned ? t('取消固定') : t('固定')"
            @click="option(a, { pinned: !a.pinned })"
          >
            <Pin v-if="a.pinned" /><PinOff v-else />
          </button>
          <button :title="t('编辑')" @click="edit(a)"><Pencil /></button>
          <button :title="t('删除')" @click="removing = a"><Trash2 /></button>
        </div>
        <div class="subhead">{{ t('全部平台') }}</div>
        <div class="catalogue">
          <button
            v-for="id in results"
            :key="id"
            @click="
              edit(
                prefs.multi ? undefined : config?.accounts.find((a) => a.provider === id && !a.profile),
                id,
              )
            "
          >
            <img class="logo" :class="id" :src="icon(id)" alt="" />{{ t(providers[id]) }}
            <ChevronRight
              v-if="!prefs.multi && config?.accounts.some((a) => a.provider === id && !a.profile)"
              class="push"
            />
            <CirclePlus v-else class="push" />
          </button>
        </div>
        <p v-if="!existing.length && !results.length">{{ t('没有找到匹配的平台') }}</p>
      </template>
    </div>
  </dialog>
</template>
<style scoped>
dialog {
  width: 510px;
  max-height: 90vh;
  border: 1px solid var(--line);
  border-radius: 18px;
  background: var(--surface);
  color: var(--text);
  box-shadow: 0 16px 60px #0004;
  padding: 0;
}
dialog::backdrop {
  background: #06091966;
  backdrop-filter: blur(5px);
}
.modal {
  padding: 20px 24px 24px;
}
header {
  margin-bottom: 16px;
}
label {
  font-size: 13px;
}
form label {
  display: grid;
  gap: 6px;
  margin: 14px 0;
}
input:not([type='checkbox']) {
  width: 100%;
  user-select: text;
}
.catalogue {
  display: grid;
  gap: 7px;
  grid-template-columns: repeat(2, minmax(0, 1fr));
}
.catalogue button {
  padding: 0 11px;
  border: 1px solid var(--line);
  height: 43px;
  justify-content: flex-start;
}
.catalogue svg {
  color: var(--muted);
}
.search {
  border: 1px solid var(--line);
  background: var(--bg);
  border-radius: 10px;
  padding: 0 12px;
  color: var(--muted);
}
.search input {
  border: 0;
  background: none;
  outline: 0;
  padding-left: 0;
}
.pick {
  flex: 1;
  overflow: hidden;
  justify-content: flex-start;
}
.entry {
  gap: 5px;
  border-bottom: 1px solid var(--line);
  padding: 6px 0;
}
.end {
  margin-top: 20px;
}
</style>
