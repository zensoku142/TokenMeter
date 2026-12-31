import { computed, watch, watchEffect } from 'vue'
import { invoke } from '@tauri-apps/api/core'
import { desktopReading, trayPixels } from './desktopReading'
import { t } from './i18n'
import { active, current, notify, now, prefs, providers } from './state'

// 主窗口每次只挂载一个面板。跟随调用方的 Vue 作用域释放，不另行订阅账户事件。
export function usePanelTray() {
  const trayValue = computed(() => {
    const preset = prefs.value.tray_reading
    if (!preset || preset === 'icon') return undefined
    const provider = active.value?.provider ?? ''
    const data = current.value?.data
    const { value, label, windows } = desktopReading(preset, provider, data, now.value)
    const quota = windows[0]
    const stale = !!(current.value?.error || data?.warning || (quota?.reset && quota.reset * 1000 <= now.value))
    const low = !!quota && quota.remaining <= prefs.value.threshold
    const tooltip = ['TokenMeter', providers[provider], label, value, stale && t('缓存数据')].filter(Boolean).join(' · ')
    return { value, stale, low, tooltip }
  })
  watchEffect(() => {
    const titles = ['打开 TokenMeter', '显示/隐藏', '刷新', '设置', '退出', '额度条排序', '仪表盘'].map(t)
    void invoke('localize_tray', { titles }).catch(notify)
  })
  // 只在可见文本、状态或预设变化时更新原生图标，计时器触发不重复绘制。
  watch(() => JSON.stringify(trayValue.value), () => {
    const entry = trayValue.value
    const pixels = entry ? trayPixels(entry.value, entry.stale, entry.low) : null
    void invoke('tray_reading', { tooltip: entry?.tooltip ?? 'TokenMeter', pixels }).catch(notify)
  }, { immediate: true })
}
