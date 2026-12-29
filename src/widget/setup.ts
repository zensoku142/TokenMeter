import './renderer'
import markup from '@monitor/electron/renderer/widget.html?raw'
import appIcon from '../../assets/TokenMeter.ico'
import { createApp, effectScope, watchEffect } from 'vue'
import { message } from '../state'
import { t } from '../i18n'
import { createWidgetBridge, showNote } from './bridge'
import { initialView } from './settings'
import WindowSurfaces from './WindowSurfaces.vue'
import './window.css'
import './quotaPanel.css'
import '../frosted.css'

// 先装载小窗模板，账户和额度内容由渲染器更新。
document.body.innerHTML = markup.replace('icons/app-icon.png', appIcon)
// 将窗口按钮移出页签容器，避免悬停或聚焦按钮时隐藏页签。
const titlebar = document.querySelector('.titlebar')!
titlebar.append(titlebar.querySelector('.window-actions')!)
titlebar.querySelector('.actions-hotspot')?.remove()
// 额度账户直接进入同窗列表。原模板里的表单控件仍由渲染器同步，避免出现第二套账户开关。
document.querySelector('[data-settings-section="limits"]')!.remove()
document.querySelector('[data-settings-section="sync"]')!.remove()
const settingsBack = document.getElementById('settingsPageBack')!
const dashboardLabel = document.querySelector('#dashboardButton .view-switcher-label')!
const usageLabel = document.querySelector('[data-settings-section="tools"] [data-i18n]')!
usageLabel.removeAttribute('data-i18n')
const notice = document.createElement('div')
notice.id = 'widgetNotice'
notice.role = 'status'
notice.hidden = true
document.body.append(notice)
const scope = effectScope()
scope.run(() => {
  watchEffect(() => {
    usageLabel.textContent = t('本机用量')
    dashboardLabel.textContent = t('仪表盘')
    settingsBack.ariaLabel = settingsBack.title = t('返回')
  })
  watchEffect(() => { if (message.value) showNote(message.value) })
  Object.assign(window, {
    __TOKEN_MONITOR_INITIAL_VIEW_STATE__: initialView(),
    tokenMonitor: createWidgetBridge(),
  })
})
window.TokenMonitorOverlayScrollbar.mount(window, 'widget')
// app.js 在本模块之后同步创建窗口页签。等它完成挂载后再把本机控件放入原有页面。
const surfaces = createApp(WindowSurfaces)
queueMicrotask(() => {
  // 渲染器已绑定原来的三态窗口按钮，换成独立挂载点，避免它继续改写图钉状态。
  const slot = document.createElement('span')
  slot.id = 'meterPinSlot'
  slot.style.display = 'contents'
  document.getElementById('pinButton')!.replaceWith(slot)
  surfaces.mount(document.createElement('div'))
})
window.addEventListener('pagehide', () => {
  surfaces.unmount()
  scope.stop()
}, { once: true })
