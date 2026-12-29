export type WidgetSettings = Record<string, unknown>
export const widgetKey = 'tokenmeter.widget'
const uiFields = new Set([
  'showToolIcons', 'titleIconOnly', 'settingsInTitlebar', 'tokenNumberAnimation',
  'showCompactTotalTokens', 'compactTokenUnits', 'showLiveTokenRate', 'liveTokenRateScope', 'tokenRateMode',
  'periodMonthMode', 'periodTabOrder', 'vendorColors', 'interfaceFontFamily', 'displayFontFamily', 'zoomFactor',
  'homeLimitDisplayMode', 'homeLimitAccountCount',
  'homeLimitProviderOrder', 'hiddenHomeLimitProviders', 'showHomeLimitBars', 'homeVendorColors',
  'showHomeLimitProviderNames', 'showLimitUsed', 'showLimitSource', 'limitProviderOrder',
  'limitProviderHiddenItems', 'hiddenLimitProviders', 'showCodexAdditionalLimits',
  'lastViewState',
  'currency', 'currencyRates', 'currencyRateMode',
  // 仍由独立仪表盘读取，保存小窗偏好时不能误清。
  'deviceIconOverrides', 'sessionContextMetric', 'sessionTitlesEnabled',
])
// 仅把原版独有的视图偏好保存在 WebView，登录、账户、订阅及全局外观仍由 Tauri 管理。
function viewFields(source: WidgetSettings) {
  const view = Object.fromEntries(Object.entries(source).filter(([name]) => uiFields.has(name)))
  const last = view.lastViewState as { period?: string; breakdown?: string } | undefined
  // 旧版额度页和状态页都回到主页，沿用之前的统计时段。
  if (last && last.breakdown !== 'home') {
    view.lastViewState = { period: last.period, breakdown: 'home' }
  }
  return view
}
export function readView() {
  try { return viewFields(JSON.parse(localStorage.getItem(widgetKey) || '{}')) }
  catch { return {} }
}

export function saveView(patch: WidgetSettings) {
  const changes = viewFields(patch)
  if (!Object.keys(changes).length) return
  const ui = { ...readView(), ...changes }
  localStorage.setItem(widgetKey, JSON.stringify(ui))
}

// 老配置按平台保存隐藏项。不同编码的同一项只占一个名额，损坏的键不占名额。
function storedQuotaKey(raw: unknown) {
  if (typeof raw !== 'string') return
  const key = raw.trim()
  if (key === 'credits' || key === 'spend' || key === 'resets') return key
  if (key.length > 400 || !key.startsWith('[')) return
  let parts
  try { parts = JSON.parse(key) } catch { return }
  if (!Array.isArray(parts)) return
  if (parts.length === 4) {
    const [kind, label, metric, extra] = parts
    if (typeof kind === 'string' && kind && typeof label === 'string' &&
        typeof metric === 'string' && typeof extra === 'boolean') return JSON.stringify(parts)
  }
  // 有独立额度 ID 的项也计入旧设置的 64 项上限，不与同名的本机周期混用。
  if (parts.length === 6 && parts[0] === 'id') {
    const [, id, kind, metric, extra, minutes] = parts
    if (typeof id !== 'string' || !id.trim() || typeof kind !== 'string' || !kind ||
        typeof metric !== 'string' || typeof extra !== 'boolean' ||
        !(minutes === null || typeof minutes === 'number' && minutes > 0)) return
    return JSON.stringify(['id', id.trim(), kind, metric, extra, minutes])
  }
}

export function hiddenQuotaKeys(value: unknown, provider: string) {
  const id = provider.trim().toLowerCase()
  const saved = value && typeof value === 'object' && !Array.isArray(value)
    ? (value as WidgetSettings)[id] : undefined
  const hidden = new Set<string>()
  if (Array.isArray(saved)) {
    for (const item of saved) {
      const key = storedQuotaKey(item)
      if (key) hidden.add(key)
      if (hidden.size === 64) break
    }
  }
  return hidden
}

// 旧偏好用 credits 代表货币余额，与 WorkBuddy 等账户的积分读数是不同的显示项。
export function quotaItemKey(provider: string, item: {kind: string; label: string; metric?: unknown}) {
  if (item.kind === 'balance' && item.metric === 'credits') return 'credits'
  if (provider === 'claude' && item.kind === 'billing' && item.label === 'Usage credits') return 'spend'
  return JSON.stringify([item.kind, item.label, '', false])
}

export function visibleQuota(value: unknown, provider: string) {
  const id = provider.trim().toLowerCase()
  const hidden = hiddenQuotaKeys(value, id)
  return (item: Parameters<typeof quotaItemKey>[1]) => !hidden.has(quotaItemKey(id, item))
}

