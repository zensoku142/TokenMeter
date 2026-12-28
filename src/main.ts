import { invoke } from '@tauri-apps/api/core'
import type { Component } from 'vue'

const route = location.hash
document.documentElement.classList.toggle('floating', route === '#floating')

// DOMContentLoaded 可能早于分包加载完成。只暂存主窗已有的快捷键，等对应面板接管。
const shortcuts: KeyboardEvent[] = []
function holdShortcut(event: KeyboardEvent) {
  if (event.key === 'F5' || (event.ctrlKey && (event.key.toLowerCase() === 'k' || event.key === ','))) {
    if (!event.repeat) shortcuts.push(new KeyboardEvent('keydown', event))
    event.preventDefault()
  }
}

// 每个 import 保持独立，避免生产压缩把条件分支合并后只预载最后一个组件的 CSS。
const panels: Record<string, () => Promise<{ default: Component }>> = {
  '#local-analysis': () => import('./components/Dashboard.vue'),
  '#ring-details': () => import('./components/RingDetails.vue'),
  '#task-dock': () => import('./components/TaskDock.vue'),
  '#floating': () => import('./components/Floating.vue'),
}

async function mount() {
  // 旧版 WebView2 不识别 :popover-open，渲染器会在首次请求用量前中断。
  if (route !== '#floating' && route !== '#ring-details' && typeof HTMLElement.prototype.showPopover !== 'function') {
    await import('@oddbird/popover-polyfill')
  }
  // 独立仪表盘不需要主面板的账户监听、全局样式和其他窗口组件。
  if (route === '#dashboard') return import('./dashboard')
  const panel = panels[route]
  // 旧版本留下的页面地址也回到主面板，不再保留第二个主窗口入口。
  if (!panel && route) history.replaceState(null, '', location.pathname + location.search)
  if (!panel) window.addEventListener('keydown', holdShortcut)
  const state = await import('./state')
  try {
    if (route !== '#local-analysis') await state.start()
    if (!panel) return await import('./widget')

    // 提前占位，让各窗口的组件样式始终排在基础样式之后。
    const sheet = document.createElement('style')
    document.head.append(sheet)
    const [{ createApp }, { default: style }, { default: root }] = await Promise.all([
      import('vue'),
      import('./style.css?inline'),
      panel(),
    ])
    sheet.textContent = style
    createApp(root).mount('#app')
  } catch (error) {
    if (route !== '#local-analysis') state.notify(error)
    throw error
  }
}
mount().then(() => {
  window.removeEventListener('keydown', holdShortcut)
  for (const key of shortcuts.splice(0)) window.dispatchEvent(key)
}, (error) => {
  window.removeEventListener('keydown', holdShortcut)
  if (route === '#dashboard' || route === '#local-analysis') {
    console.error('Dashboard initialization failed', error)
    document.body.textContent = '仪表盘初始化失败，请重新打开。'
    void invoke('dashboard_ready').catch(() => {})
    return
  }
  const target = document.getElementById('app') ?? document.body
  target.textContent = 'TokenMeter 初始化失败，请重新打开应用。'
})
