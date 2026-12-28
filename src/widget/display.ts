export type WidgetSettings = Record<string, unknown>
export const widgetKey = 'tokenmeter.widget'
const uiFields = new Set([
  'showLiveDot', 'showToolIcons', 'titleIconOnly', 'settingsInTitlebar', 'tokenNumberAnimation',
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

