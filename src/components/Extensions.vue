<script setup lang="ts">
import { t } from '../i18n'
import { computed, onMounted, onUnmounted, ref } from 'vue'
import { invoke } from '@tauri-apps/api/core'
import { getVersion } from '@tauri-apps/api/app'
import { listen } from '@tauri-apps/api/event'
import { Check, Minus, Plus, RefreshCw, Trash2 } from '@lucide/vue'
import { notify, prefs, save } from '../state'
import { update } from '../updates'
import bailong from '../../assets/pet/bailong-portrait.png'
import vpet from '../../assets/pet/vpet-preview.png'
import whale from '../../assets/pet/whale-portrait.png'
const props = defineProps<{ pets: boolean }>()
const roles = [
  { key: 'vpet', name: '萝莉斯', icon: vpet },
  { key: 'whale', name: '鲸鱼娘', icon: whale },
  { key: 'bailong', name: '小龙娘', icon: bailong },
]
const selected = ref(localStorage.getItem('tokenmeter.pet.default') || 'vpet')
function selectRole(role: string) {
  selected.value = role
  localStorage.setItem('tokenmeter.pet.default', role)
  save({ pets: [role, ...prefs.value.pets.slice(1)] })
}
function enable() {
  if (prefs.value.pets.length) save({ pets: [] })
  else if (installed.value?.roles.length)
    selectRole(
      installed.value.roles.includes(selected.value) ? selected.value : installed.value.roles[0],
    )
}
const installed = ref<{ roles: string[]; version: string; active: boolean }>()
const version = ref('')
const confirm = ref('')
const busy = ref('')
const progress = ref(0)
const downloading = computed(() => busy.value !== '')
async function reload() {
  installed.value = await invoke('pet_state')
}
const progressListener = listen<number>('download_progress', e => { progress.value = e.payload })
onMounted(async () => {
  if (props.pets) await reload()
  else version.value = await getVersion()
})
onUnmounted(() => { void progressListener.then(off => off()) })
function count(role: string) {
  return prefs.value.pets.filter((v) => v === role).length
}
function adjust(role: string, add: boolean) {
  const list = prefs.value.pets.slice()
  if (add) list.push(role)
  else if (list.includes(role)) list.splice(list.lastIndexOf(role), 1)
  save({ pets: list })
}
async function change(role: string, remove = false) {
  if (remove && confirm.value !== role) {
    confirm.value = role
    return
  }
  confirm.value = ''
  busy.value = role
  progress.value = 0
  try {
    await invoke('change_pet', { role, remove })
    await reload()
    notify(remove ? '已移除角色' : '角色安装完成')
  } catch (e) {
    notify(e)
  } finally {
    busy.value = ''
  }
}
function skip() {
  if (update.value) save({ skipped: update.value.hash })
  update.value = undefined
}
async function install() {
  if (!update.value) return
  // 自动检查可能在两次点击之间发现同版本的新安装包。
  if (confirm.value !== update.value.hash) {
    confirm.value = update.value.hash
    return
  }
  confirm.value = ''
  busy.value = 'app'
  progress.value = 0
  try {
    await invoke('install_update', { version: update.value.version, hash: update.value.hash })
  } catch (e) {
    notify(e)
  } finally {
    busy.value = ''
  }
}
</script>
<template>
  <template v-if="pets">
    <p>{{ t('下载安装桌宠扩展包后可启用。扩展独立更新，不影响主程序。') }}</p>
    <section class="settings-page-card">
      <label class="tm-ui-row settings-item">
        <span class="settings-item-text">
          <span class="settings-item-title">{{ t('启用桌宠') }}</span>
          <small class="settings-item-desc">{{ t('启用后显示桌宠，可选择同时显示悬浮球。') }}</small>
        </span>
        <input
          type="checkbox"
          class="tm-ui-checkbox settings-switch"
          :aria-label="t('启用桌宠')"
          :disabled="!installed?.roles.length"
          :checked="!!prefs.pets.length"
          @change="enable"
        />
      </label>
      <label class="tm-ui-row settings-item">
        <span class="settings-item-text">
          <span class="settings-item-title">{{ t('同时显示悬浮球') }}</span>
          <small class="settings-item-desc">{{ t('开启后，桌宠运行时仍显示悬浮球。') }}</small>
        </span>
        <input type="checkbox" class="tm-ui-checkbox settings-switch" :checked="prefs.pet_show_ball"
          @change="save({ pet_show_ball: !prefs.pet_show_ball })" />
      </label>
    </section>
    <section class="settings-page-card">
      <h2 class="settings-group-header">{{ t('角色') }}</h2>
      <div v-for="role in roles" :key="role.key" class="role row">
        <span class="row role-name"><img :src="role.icon" alt="" />{{ t(role.name) }}</span>
        <div class="push row" v-if="installed?.roles.includes(role.key)">
          <button
            :disabled="!count(role.key) || downloading"
            :title="t('减少实例')"
            @click="adjust(role.key, false)"
          >
            <Minus />
          </button>
          {{ count(role.key)
          }}<button :title="t('新增实例')" :disabled="downloading" @click="adjust(role.key, true)">
            <Plus />
          </button>
          <button :title="t('更新角色')" :disabled="downloading" @click="change(role.key)">
            <RefreshCw />
          </button>
          <button :title="t('移除角色')" :disabled="downloading" @click="change(role.key, true)">
            <Trash2 />{{ confirm === role.key ? t('确认删除') : '' }}
          </button>
        </div>
        <button class="tm-ui-button push" v-else :disabled="downloading" @click="change(role.key)">
          {{ t('安装') }}
        </button>
        <button
          class="tm-ui-button"
          :disabled="!installed?.roles.includes(role.key) || downloading"
          @click="selectRole(role.key)"
        >
          <Check v-if="prefs.pets[0] === role.key" />{{
            t(prefs.pets[0] === role.key ? '默认' : '设为默认')
          }}
        </button>
      </div>
      <button v-if="prefs.pets.length" class="link push" @click="save({ pets: [] })">
        {{ t('关闭全部桌宠') }}
      </button>
      <small v-else>{{ t('多开请使用桌宠右键菜单。') }}</small>
    </section>
    <section class="settings-page-card">
      <h2 class="settings-group-header">{{ t('桌宠更新') }}</h2>
      <div class="tm-ui-row settings-item">
        {{ t('当前版本') }}<span>{{ installed?.version || t('未安装') }}</span>
      </div>
      <label class="tm-ui-row settings-item"
        >{{ t('更新通道')
        }}<select
          :value="prefs.pet_preview ? 'preview' : 'stable'"
          @change="save({ pet_preview: !prefs.pet_preview })"
        >
          <option value="stable">{{ t('正式版') }}</option>
          <option value="preview">{{ t('体验版') }}</option>
        </select></label
      >
    </section>
  </template>
  <template v-else>
    <section v-if="update?.newer" class="settings-page-card">
      <h2>{{ t('发现 v') }}{{ update.version }}</h2>
      <p class="notes">{{ update.notes }}</p>
      <div class="row end">
        <button class="tm-ui-button" :disabled="downloading" @click="skip">{{ t('跳过此版本') }}</button>
        <button class="primary" :disabled="downloading" @click="install">
          {{ t(confirm === update.hash ? '确认退出并安装' : '下载并安装') }}
        </button>
      </div>
    </section>
    <section class="settings-page-card">
      <h2 class="display-settings-hero-title">TokenMeter v{{ version }}</h2>
      <p>{{ t('如果 TokenMeter 对你有帮助，欢迎在 GitHub 点个 Star，帮助更多人发现它。') }}</p>
      <button class="tm-ui-button push" @click="invoke('project_home').catch(notify)">
        {{ t('GitHub 项目主页') }}
      </button>
    </section>
  </template>
  <div v-if="busy" class="toast row">
    {{ progress === 100 ? t('正在处理文件…') : t('正在下载 ') + progress + '%' }}
    <button v-if="progress < 100" @click="invoke('cancel_download')">{{ t('取消') }}</button>
  </div>
</template>
<style scoped>
.role {
  justify-content: flex-end;
  min-height: 34px;
  gap: 6px;
}
.role + .role {
  padding-top: 6px;
  border-top: 1px solid var(--row-divider);
}
.role .role-name { gap: 7px; }
.role .tm-ui-button { padding: 4px 7px; }
.role img {
  width: 24px;
  height: 24px;
  object-fit: contain;
}
.role .row {
  gap: 2px;
}
.role .row button {
  height: 26px;
  min-width: 23px;
  padding: 0 4px;
  color: var(--muted);
}
.role .row button:enabled:hover { color: var(--text); }
.notes {
  white-space: pre-wrap;
  overflow: auto;
  max-height: 145px;
}
</style>
