import { invoke } from '@tauri-apps/api/core'
import { reactive, ref, watch } from 'vue'
import { notify, prefs } from './state'

type UpdateInfo = {
  version: string
  hash: string
  notes: string
  size: number
  newer: boolean
  checked_at: number
  next_check_at: number
}
export const update = ref<UpdateInfo>()
export const updateStatus = reactive({ checking: false, lastCheckedAt: 0, lastError: false })
let nextCheck = 0

export async function checkUpdates(auto: boolean) {
  if (updateStatus.checking || (auto && !prefs.value.updates)) return
  updateStatus.checking = true
  const preview = prefs.value.preview
  const current = () => preview === prefs.value.preview && (!auto || prefs.value.updates)
  try {
    const info = await invoke<UpdateInfo>('check_update', { preview, auto })
    if (!current()) return
    nextCheck = info.next_check_at
    updateStatus.lastCheckedAt = info.checked_at
    updateStatus.lastError = false
    update.value = auto && (!info.newer || prefs.value.skipped === info.hash) ? undefined : info
    if (!auto && !info.newer) notify('已是最新版本')
  } catch (e) {
    if (!current()) return
    nextCheck = Date.now() + 5 * 60_000
    updateStatus.lastError = true
    if (!auto) notify(e)
  } finally {
    updateStatus.checking = false
  }
}

export function watchUpdates() {
  const stop = watch([() => prefs.value.updates, () => prefs.value.preview, () => updateStatus.checking],
    ([enabled, preview, busy], [wasEnabled, previous], onCleanup) => {
      if (preview !== previous) {
        update.value = undefined
        updateStatus.lastCheckedAt = 0
        updateStatus.lastError = false
        nextCheck = 0
      }
      if (!enabled || busy) return
      // 手动检查也会刷新下次检查时间。切换通道时先等旧请求结束，再查新通道。
      if (!wasEnabled || nextCheck <= Date.now()) return void checkUpdates(true)
      const timer = window.setTimeout(() => void checkUpdates(true), nextCheck - Date.now())
      onCleanup(() => clearTimeout(timer))
    }, { immediate: true })
  // 休眠期间 WebView 的定时器可能暂停，唤醒后只补查已到期的结果。
  const resume = () => { if (Date.now() >= nextCheck) void checkUpdates(true) }
  const online = () => { if (updateStatus.lastError) void checkUpdates(true) }
  window.addEventListener('focus', resume)
  window.addEventListener('online', online)
  return () => {
    stop()
    window.removeEventListener('focus', resume)
    window.removeEventListener('online', online)
  }
}
