import { computed, ref, watch, type Ref } from 'vue'
import { prefs, status } from './state'
import { widgetKey } from './widget/display'
import { rates, type RatePoint } from './tokenRate'
import type { Account } from './types'

type Speed = { revision: string; at: number; speed: number }
function readSpeed(key: string, revision: string) {
  try {
    const saved: Speed | null = JSON.parse(localStorage.getItem(key) || 'null')
    if (saved?.revision === revision && Number.isFinite(saved.speed) && saved.speed > 0 &&
      Number.isFinite(saved.at) && saved.at > 0 && saved.at <= Date.now()) return saved
  } catch { /* 缓存不可用时仍可实时测速。 */ }
}

// 主页和细环按同一账户连接读取、保存速度，切换账户时丢弃旧采样。
export function useAccountSpeed(
  account: Ref<Account | undefined>,
  sink: { onRate: ((points: RatePoint[]) => void) | null },
) {
  const reading = computed(() => status(account.value))
  const disconnected = computed(() => !reading.value?.data &&
    ['NOT_CONFIGURED', 'AUTH_EXPIRED'].includes(reading.value?.error ?? ''))

  const lastSpeed = ref<Speed>()
  const live = ref(false)
  const speedProvider = computed(() => {
    const id = account.value?.provider
    // 只接收原生端有输出计时的本机日志来源。
    return id && ['codex', 'claude', 'antigravity'].includes(id) ? id : undefined
  })
  const speedSource = computed(() => {
    const id = speedProvider.value
    if (!id || disconnected.value || !prefs.value.roots[id] || prefs.value.disabled_clients?.includes(id)) return
    return id
  })
  watch([speedSource, () => account.value?.id, () => account.value?.revision], ([source, id, revision], _, cleanup) => {
    lastSpeed.value = undefined
    live.value = false
    if (!id || !revision || !account.value) return
    const key = widgetKey + '.speed.' + id
    if (!source) {
      if (prefs.value.disabled_clients?.includes(account.value.provider)) {
        try { localStorage.removeItem(key) } catch { /* 缓存不可用 */ }
      }
      return
    }
    // 只缓存这个账户连接的最后一次测量，重新打开时不把缓存当成实时样本。
    lastSpeed.value = readSpeed(key, revision)
    const current = rates()
    current.subscribe(({ sample }) => {
      live.value = !!sample && !sample.idle
      // 空闲时采样器会从多模型汇总退回单一模型，不能覆盖刚刚显示的实时速度。
      if (!sample || (sample.idle && lastSpeed.value && sample.at <= lastSpeed.value.at)) return
      lastSpeed.value = { revision, at: sample.at, speed: sample.speed }
      try { localStorage.setItem(key, JSON.stringify(lastSpeed.value)) } catch { /* 保留本次读数 */ }
    })
    sink.onRate = points => {
      const batch = points.filter(p => p.provider === source)
      // 其它平台更新不能清空当前读数，原生空批次才代表基线重置。
      if (!points.length || batch.length) current.update(batch)
    }
    cleanup(() => {
      sink.onRate = null
      current.clear()
    })
  }, { immediate: true })
  return { speedProvider, lastSpeed, live, disconnected }
}
