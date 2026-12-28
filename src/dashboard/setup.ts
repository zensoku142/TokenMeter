import './renderer'
import markup from '../../third_party/token-monitor/src/electron/renderer/dashboard/dashboard.html?raw'
import * as beams from '../../third_party/token-monitor/topologyBeams'
import { createBridge } from './bridge'
import './window.css'
import '../frosted.css'

declare global {
  interface Window {
    TokenMonitorOverlayScrollbar: { mount: (win: Window, surface: string) => void }
    TokenMonitorI18n: { resolveLocale: (value: string, languages: readonly string[]) => string }
  }
}

// 只装载随应用打包的原版模板。用量、名称等动态内容交由上游渲染器转义。
document.body.innerHTML = markup
window.TokenMonitorOverlayScrollbar.mount(window, 'dashboard')
Object.assign(window, { TokenMonitorTopologyBeams: beams, tokenMonitor: createBridge() })
