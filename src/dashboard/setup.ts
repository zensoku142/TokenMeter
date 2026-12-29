import './renderer'
import markup from '@monitor/electron/renderer/dashboard/dashboard.html?raw'
import * as beams from '../../third_party/token-monitor/topologyBeams'
import { createBridge } from './bridge'
import { mountScrollbars } from '../presentation/scrollbars'
import './window.css'
import '../frosted.css'

// 只装载随应用打包的原版模板。用量、名称等动态内容交由上游渲染器转义。
document.body.innerHTML = markup
mountScrollbars('dashboard')
Object.assign(window, { TokenMonitorTopologyBeams: beams, tokenMonitor: createBridge() })
