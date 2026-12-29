import { invoke } from '@tauri-apps/api/core'
import type { DashboardState } from '../types'

// 只有 Windows 在等首屏回执。主模块或首次状态读取失败时，仍需让 Windows 显示错误页。
export async function revealDashboard(platform?: DashboardState['platform']) {
  if (platform === 'darwin' || (!platform && navigator.platform.startsWith('Mac'))) return
  await invoke('dashboard_ready')
}
