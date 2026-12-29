<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, reactive, ref } from 'vue'
import { invoke } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'
import { Cloud, FolderOpen, Laptop, Monitor, RefreshCw, X } from '@lucide/vue'
import { languageTag, t } from '../i18n'

const props = defineProps<{ mac?: boolean }>()
defineEmits<{ close: [] }>()
interface Profile {
  name: string
  address: string
  allow_http: boolean
  models: boolean
}
interface Status extends Profile {
  enabled: boolean
  busy: boolean
  error: string
  last_sync: number | null
  devices: { id: string; platform: string; name: string; updated_at: string }[]
}
interface Sources {
  roots: Record<string, string>
  disabled_clients: string[]
}
const tools: Record<string, string> = {
  codex: 'Codex', claude: 'Claude Code', gemini: 'Gemini CLI', antigravity: 'Antigravity',
  opencode: 'OpenCode', dsh: 'DeepSeek Harness', zcode: 'ZCode', workbuddy: 'WorkBuddy',
}
const collecting = ref(false)
const sources = ref<Sources>()
const status = ref<Status>()
const draft = reactive({ address: '', name: '', secret: '', allow_http: false, models: false })
const working = ref(false)
const editing = ref(false)
const confirming = ref(false)
const removeRemote = ref(false)
const error = ref('')
const pending = computed(() => working.value || !!status.value?.busy)
const insecure = computed(() => /^http:\/\//i.test(draft.address.trim()) &&
  !/^http:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?\/?$/i.test(draft.address.trim()))
const sameHub = computed(() => status.value?.enabled && draft.address.trim().replace(/\/$/, '') === status.value.address)
const canConnect = computed(() => draft.name.trim() && draft.address.trim() && (sameHub.value || draft.secret.trim())
  && (!insecure.value || draft.allow_http))
const label = computed(() => !status.value?.enabled ? '仅本机' : status.value.busy ? '正在同步…'
  : status.value.error ? '同步失败' : status.value.last_sync ? '已连接' : '等待同步')
const last = (date: number | string) => new Date(date).toLocaleString(languageTag.value, {
  month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit',
})
let unlisten: (() => void) | undefined
let disposed = false
let revision = 0

function resetDraft(edit: boolean) {
  if (!status.value) return
  const { address, name, allow_http, models } = status.value
  Object.assign(draft, { address, name, allow_http, models, secret: '' })
  editing.value = edit
  error.value = ''
  confirming.value = removeRemote.value = false
}

async function refresh() {
  const ticket = ++revision
  try {
    const current = await invoke<Status>('sync_status')
    if (ticket !== revision || disposed) return
    const initial = !status.value
    status.value = current
    if (initial) resetDraft(!current.enabled)
  } catch (e) {
    if (ticket === revision) error.value = String(e)
  }
}

async function run(command: 'sync_configure' | 'sync_now' | 'sync_disconnect') {
  if (pending.value) return
  working.value = true
  error.value = ''
  try {
    if (command === 'sync_configure') {
      await invoke(command, { input: { ...draft, allow_http: insecure.value && draft.allow_http } })
    } else if (command === 'sync_disconnect') await invoke(command, { removeRemote: removeRemote.value })
    else await invoke(command)
    await refresh()
    resetDraft(!status.value?.enabled)
  } catch (e) {
    error.value = String(e)
  } finally {
    draft.secret = ''
    working.value = false
  }
}

async function changeSource(client?: string, enabled?: boolean) {
  if (working.value) return
  working.value = true
  error.value = ''
  try {
    sources.value = client ? await invoke<Sources>('mac_source', { client, enabled: enabled ?? null })
      : await invoke<Sources>('mac_sources')
    collecting.value = true
  } catch (e) { error.value = String(e) }
  finally { working.value = false }
}

onMounted(() => {
  void listen('sync-status-changed', refresh).then(off => disposed ? off() : unlisten = off)
  void refresh()
})
onBeforeUnmount(() => {
  disposed = true
  draft.secret = ''
  unlisten?.()
})
</script>

<template>
  <div class="settings-page device-sync" :class="{ 'mac-settings': mac }">
    <header v-if="mac" class="sync-row">
      <h2 id="mac-settings-title">{{ t('采集与同步') }}</h2>
      <button class="icon-button" type="button" :aria-label="t('关闭')" @click="$emit('close')"><X /></button>
    </header>
    <div v-if="mac" class="mac-tabs">
      <button type="button" :aria-pressed="!collecting" @click="collecting = false">{{ t('多设备同步') }}</button>
      <button type="button" :aria-pressed="collecting" @click="changeSource()">{{ t('本机日志目录') }}</button>
    </div>
    <p v-if="error" class="sync-error" role="alert">{{ t(error) }}</p>
    <section v-if="collecting && sources" class="settings-page-card">
      <div v-for="(name, id) in tools" :key="id" class="sync-row source">
        <label class="sync-option">
          <input type="checkbox" :checked="!sources.disabled_clients.includes(String(id))" :disabled="working"
            @change="changeSource(String(id), ($event.target as HTMLInputElement).checked)">
          {{ name }}
        </label>
        <button type="button" class="tm-ui-button" :title="sources.roots[id] || sources.roots.antigravity"
          :disabled="working" @click="changeSource(String(id))">
          <span>{{ sources.roots[id] || sources.roots.antigravity }}</span><FolderOpen />
        </button>
      </div>
    </section>
    <template v-else-if="status">
      <section class="settings-page-card">
        <div class="sync-row">
          <strong role="status"><Cloud />{{ t(label) }}</strong>
          <button v-if="status.enabled && !editing && !confirming" type="button" class="tm-ui-button"
            :disabled="pending" @click="run('sync_now')"><RefreshCw />{{ t('立即同步') }}</button>
        </div>
        <p v-if="status.enabled && status.last_sync">{{ t('上次同步') }} · {{ last(status.last_sync * 1000) }}</p>
        <p v-if="status.error && !error" role="alert" class="sync-error">{{ t(status.error) }}</p>
        <p v-if="!status.enabled">{{ t('在每台设备上填写相同的 Hub 地址和密钥，并为设备取不同的名字。') }}</p>
        <p v-else>{{ t('每分钟自动同步，离线时保留上次结果。') }}</p>
      </section>
      <form v-if="editing" class="settings-page-card" @input="error = ''" @submit.prevent="canConnect && run('sync_configure')">
        <label>{{ t('设备名称') }}
          <input v-model="draft.name" class="tm-ui-input" autocomplete="off" maxlength="48" required>
        </label>
        <label>{{ t('Hub 地址') }}
          <input v-model="draft.address" class="tm-ui-input" autocomplete="off" type="url" spellcheck="false"
            placeholder="https://hub.example.com" maxlength="512" required>
        </label>
        <label>{{ t('同步密钥') }}
          <input v-model="draft.secret" class="tm-ui-input" type="password" autocomplete="new-password"
            :placeholder="sameHub ? t('留空保留原密钥') : 'TOKEN_MONITOR_SECRET'" maxlength="512" :required="!sameHub">
        </label>
        <label v-if="insecure" class="sync-option sync-error">
          <input v-model="draft.allow_http" type="checkbox">
          {{ t('允许在可信局域网使用 HTTP，密钥和统计将以明文传输。') }}
        </label>
        <label class="sync-option"><input v-model="draft.models" type="checkbox">{{ t('同步模型名称和用量') }}</label>
        <p>{{ t('发送设备名称、系统类型、每日 Token、估算费用、消息数和活跃时长。项目、会话、账单和账户凭据留在本机。') }}</p>
        <div class="sync-actions">
          <button v-if="status.enabled" type="button" class="tm-ui-button" :disabled="working" @click="resetDraft(false)">{{ t('取消') }}</button>
          <button class="primary" type="submit" :disabled="pending || !canConnect">{{ t('连接并同步') }}</button>
        </div>
      </form>
      <template v-else>
        <section class="settings-page-card">
          <div class="sync-row">
            <strong>{{ status.name }} · {{ t('本机') }}</strong>
            <button type="button" class="tm-ui-button" @click="resetDraft(true)">{{ t('编辑') }}</button>
          </div>
          <p>{{ status.address }}</p>
          <div v-for="d in status.devices" :key="d.id" class="sync-row peer">
            <strong><component :is="d.platform === 'darwin' ? Laptop : Monitor" />{{ d.name || d.id }}</strong>
            <small>{{ last(d.updated_at) }}</small>
          </div>
          <p v-if="!status.devices.length">{{ t('等待其他设备加入') }}</p>
          <p v-else>{{ t('在仪表盘左上角切换全部设备或单台设备。') }}</p>
        </section>
        <button v-if="!confirming" type="button" class="link" :disabled="pending"
          @click="confirming = true">{{ t('断开同步') }}</button>
        <section v-else class="settings-page-card">
          <p>{{ t('断开后清除本机保存的连接和其他设备缓存。') }}</p>
          <label class="sync-option"><input v-model="removeRemote" type="checkbox">{{ t('同时删除 Hub 上的本机统计') }}</label>
          <div class="sync-actions">
            <button type="button" class="tm-ui-button" @click="resetDraft(false)">{{ t('取消') }}</button>
            <button type="button" class="primary danger" :disabled="pending" @click="run('sync_disconnect')">{{ t('确认断开') }}</button>
          </div>
        </section>
      </template>
    </template>
  </div>
</template>

<style scoped>
.device-sync { overflow-wrap: anywhere; }
.device-sync .settings-page-card { display: flex; flex-direction: column; gap: 8px; }
.device-sync section.settings-page-card > * + * { margin: 0; }
.device-sync p { margin: 0; color: var(--muted); }
.device-sync .sync-error { color: var(--red); }
.sync-row, .sync-actions, .sync-option, strong { display: flex; align-items: center; gap: 7px; }
.sync-row { justify-content: space-between; }
.sync-actions { justify-content: flex-end; flex-wrap: wrap; }
.sync-option { cursor: pointer; }
.sync-option input { flex: none; margin: 0; accent-color: var(--accent); }
.sync-row small { flex: none; color: var(--muted); }
.device-sync .tm-ui-input { display: block; width: 100%; margin-top: 4px; }
.peer, .source + .source { padding-top: 8px; border-top: 1px solid var(--line); }
.device-sync svg { width: 15px; height: 15px; flex: none; }
.device-sync button { display: inline-flex; gap: 5px; align-items: center; justify-content: center; }
.device-sync button:disabled { opacity: .5; cursor: default; }
.mac-settings { font-size: 13px; line-height: 1.5; display: flex; flex-direction: column; gap: 14px; }
.mac-settings h2 { font-size: 16px; margin: 0; }
.mac-settings .settings-page-card { background: rgba(var(--overlay-rgb), .045); border: 1px solid var(--line); padding: 14px; border-radius: 12px; }
.mac-settings .tm-ui-input, .mac-settings button:not(.icon-button) {
  font: inherit; min-height: 32px; padding: 5px 10px; border: 1px solid var(--line);
  background: rgba(var(--overlay-rgb), .05); border-radius: 8px; color: inherit;
}
.mac-settings button:not(:disabled) { cursor: pointer; }
.mac-settings .mac-tabs { display: flex; gap: 8px; }
.mac-settings button.primary, .mac-settings button[aria-pressed=true] { background: var(--accent); color: rgb(var(--panel-rgb)); }
.mac-settings button.danger { color: white; background: var(--red); }
.source button { max-width: 55%; }
.source button span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
</style>
