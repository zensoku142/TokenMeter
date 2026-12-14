<script setup lang="ts">
import { t } from '../i18n'
import { computed, onMounted, onUnmounted, ref } from 'vue'
import { invoke } from '@tauri-apps/api/core'
import { getVersion } from '@tauri-apps/api/app'
import { listen, type UnlistenFn } from '@tauri-apps/api/event'
import { Check, Download, Minus, Plus, RefreshCw, Trash2 } from '@lucide/vue'
import { notify, prefs, save } from '../state'
import { update, checking, checkUpdates } from '../updates'
import bailong from '../../assets/pet/bailong-portrait.png'
import vpet from '../../assets/pet/vpet-preview.png'
import whale from '../../assets/pet/whale-portrait.png'
defineProps<{ pets: boolean }>()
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
let unlisten: UnlistenFn | undefined
async function reload() {
  installed.value = await invoke('pet_state')
}
onMounted(async () => {
  unlisten = await listen<number>('download_progress', (e) => {
    progress.value = e.payload
  })
  version.value = await getVersion()
  await reload()
})
onUnmounted(() => unlisten?.())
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
function togglePreview() {
  update.value = undefined
  save({ preview: !prefs.value.preview })
}
function skip() {
  if (update.value) save({ skipped: update.value.hash })
  update.value = undefined
}
async function install() {
  if (!update.value) return
  if (confirm.value !== 'app') {
    confirm.value = 'app'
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
    <section class="card">
      <label class="entry"
        ><span
          ><h2>{{ t('启用桌宠') }}</h2>
          <small>{{ t('启用后显示桌宠，可选择同时显示悬浮球。') }}</small></span
        >
        <input
          type="checkbox"
          class="switch"
          :aria-label="t('启用桌宠')"
          :disabled="!installed?.roles.length"
          :checked="!!prefs.pets.length"
          @change="enable"
      /></label>
    </section>
    <section class="card">
      <label class="entry"
        ><span
          ><h2>{{ t('同时显示悬浮球') }}</h2>
          <small>{{ t('开启后，桌宠运行时仍显示悬浮球。') }}</small></span
        ><input
          type="checkbox"
          class="switch"
          :checked="prefs.pet_show_ball"
          @change="save({ pet_show_ball: !prefs.pet_show_ball })"
      /></label>
    </section>
    <section class="card">
      <h2>{{ t('角色') }}</h2>
      <div v-for="role in roles" :key="role.key" class="role row">
        <img :src="role.icon" alt="" />{{ t(role.name) }}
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
        <button class="outline push" v-else :disabled="downloading" @click="change(role.key)">
          {{ t('安装') }}
        </button>
        <button
          class="outline"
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
    <section class="card">
      <h2>{{ t('桌宠更新') }}</h2>
      <div class="between">
        {{ t('当前版本') }}<span>{{ installed?.version || t('未安装') }}</span>
      </div>
      <label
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
    <section class="card">
      <h2>{{ t('软件更新') }}</h2>
      <div class="between">
        {{ t('当前版本') }}<span>v{{ version }}</span>
      </div>
      <label
        >{{ t('启动后自动检查')
        }}<input
          class="switch"
          type="checkbox"
          :checked="prefs.updates"
          @change="save({ updates: !prefs.updates })"
      /></label>
      <label
        >{{ t('更新通道')
        }}<select :value="prefs.preview ? 'preview' : 'stable'" @change="togglePreview">
          <option value="stable">{{ t('正式版') }}</option>
          <option value="preview">{{ t('体验版') }}</option>
        </select></label
      >
      <template v-if="update?.newer"
        ><b>{{ t('发现 v') }}{{ update.version }}</b>
        <p class="notes">{{ update.notes }}</p></template
      >
      <div class="row end">
        <button class="outline" :disabled="!update?.newer" @click="skip">{{ t('跳过此版本') }}</button>
        <button class="action" :disabled="checking || downloading" @click="checkUpdates(false)">
          {{ t('检查更新') }}
        </button>
        <button v-if="update?.newer" class="primary" :disabled="downloading" @click="install">
          {{ t(confirm === 'app' ? '确认退出并安装' : '下载并安装') }}
        </button>
      </div>
    </section>
    <section class="card">
      <h2>TokenMeter</h2>
      <p>{{ t('如果 TokenMeter 对你有帮助，欢迎在 GitHub 点个 Star，帮助更多人发现它。') }}</p>
      <button class="outline push" @click="invoke('project_home').catch(notify)">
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
  min-height: 32px;
}
.role img {
  width: 28px;
  height: 28px;
  object-fit: contain;
}
.role .row {
  gap: 2px;
}
.role .row button {
  padding-inline: 5px;
}
.notes {
  white-space: pre-wrap;
  overflow: auto;
  max-height: 145px;
}
</style>
