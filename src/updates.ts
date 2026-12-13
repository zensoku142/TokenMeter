import { invoke } from '@tauri-apps/api/core'
import { ref } from 'vue'
import { notify, prefs } from './state'

export const update = ref<{
  version: string
  hash: string
  notes: string
  size: number
  newer: boolean
}>()
export const checking = ref(false)
export async function checkUpdates(auto: boolean) {
  if (checking.value) return
  checking.value = true
  const preview = prefs.value.preview
  try {
    const info = await invoke<NonNullable<typeof update.value>>('check_update', { preview, auto })
    if (preview !== prefs.value.preview) return
    if (auto && (!info.newer || prefs.value.skipped === info.hash)) return
    update.value = info
    if (!info.newer) notify('已是最新版本')
  } catch (e) {
    if (!auto) notify(e)
  } finally {
    checking.value = false
  }
}
