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
const roles = [
  { key: 'vpet', name: '萝莉斯', icon: vpet },
  { key: 'whale', name: '鲸鱼娘', icon: whale },
  { key: 'bailong', name: '小龙娘', icon: bailong },
]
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
  <h2>{{ t('桌宠') }}</h2>
  <section class="card">
    <label
      >{{ t('与悬浮窗同时显示')
      }}<input
        type="checkbox"
        class="switch"
        :checked="prefs.pet_show_ball"
        @change="save({ pet_show_ball: !prefs.pet_show_ball })"
    /></label>
    <label
      >{{ t('接收桌宠体验版')
      }}<input
        type="checkbox"
        class="switch"
        :checked="prefs.pet_preview"
        @change="save({ pet_preview: !prefs.pet_preview })"
    /></label>
    <div v-for="role in roles" :key="role.key" class="role row">
      <img :src="role.icon" alt="" /><b>{{ t(role.name) }}</b>
      <div class="push row" v-if="installed?.roles.includes(role.key)">
        <button
          :disabled="!count(role.key) || downloading"
          :title="t('减少实例')"
          @click="adjust(role.key, false)"
        >
          <Minus />
        </button>
        {{ count(role.key) }}
        <button :title="t('新增实例')" :disabled="downloading" @click="adjust(role.key, true)">
          <Plus />
        </button>
        <button
          :disabled="downloading"
          :title="t('设为默认并启用')"
          @click="save({ pets: [role.key, ...prefs.pets.slice(1)] })"
        >
          <Check v-if="prefs.pets[0] === role.key" />{{ t('默认') }}
        </button>
        <button :title="t('更新角色')" :disabled="downloading" @click="change(role.key)">
          <RefreshCw />
        </button>
        <button :title="t('移除角色')" :disabled="downloading" @click="change(role.key, true)">
          <Trash2 />{{ confirm === role.key ? t('确认删除') : '' }}
        </button>
      </div>
      <button v-else :disabled="downloading" class="outline push" @click="change(role.key)">
        <Download />{{ t('安装') }}
      </button>
    </div>
    <div class="row between entry">
      <small>{{
        installed?.version ? t('扩展 v') + installed.version : t('首次使用请先安装角色')
      }}</small>
      <button v-if="prefs.pets.length" @click="save({ pets: [] })">{{ t('关闭全部桌宠') }}</button>
    </div>
  </section>
  <h2>{{ t('应用更新') }}</h2>
  <section class="card">
    <label
      >{{ t('启动时自动检查')
      }}<input
        type="checkbox"
        class="switch"
        :checked="prefs.updates"
        @change="save({ updates: !prefs.updates })"
    /></label>
    <label
      >{{ t('接收体验版')
      }}<input
        type="checkbox"
        class="switch"
        :checked="prefs.preview"
        @change="togglePreview"
    /></label>
    <div class="row between entry">
      <span>TokenMeter · {{ version }}</span>
      <button class="outline" :disabled="checking || downloading" @click="checkUpdates(false)">
        <RefreshCw :class="{ spin: checking }" />{{ t('检查更新') }}
      </button>
    </div>
    <div v-if="update?.newer">
      <b>{{ t('发现 v') }}{{ update.version }}</b>
      <p>{{ update.notes }}</p>
      <div class="row end">
        <button
          @click="skip"
        >
          {{ t('跳过此版本') }}
        </button>
        <button class="primary" :disabled="downloading" @click="install">
          {{ confirm === 'app' ? t('确认退出并安装') : t('下载并安装') }}
        </button>
      </div>
    </div>
  </section>
  <div v-if="busy" class="toast row">
    {{ progress === 100 ? t('正在处理文件…') : t('正在下载 ') + progress + '%' }}
    <button v-if="progress < 100" @click="invoke('cancel_download')">{{ t('取消') }}</button>
  </div>
</template>
<style scoped>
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

.role {
  min-height: 64px;
  border-bottom: 1px solid var(--line);
}
.role img {
  width: 44px;
  height: 44px;
  object-fit: contain;
}
.role button {
  padding-inline: 6px;
}
p {
  white-space: pre-wrap;
  max-height: 140px;
  overflow: auto;
}
.end {
  margin-bottom: 12px;
}
</style>
