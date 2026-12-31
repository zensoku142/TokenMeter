import { shallowRef } from 'vue'
import { accounts, prefs, providers, tasksAvailable } from '../state'

export const pageTitles = {
  platforms: '额度账户', add: '选择平台', connections: '编辑账户', multi: '多账户',
  pets: '桌宠', system: '系统与数据',
  get rings() {
    return prefs.value.ring_auto_fold && prefs.value.ring_fold_quota ? '额度条图标、颜色、排序与水位' : '额度条图标、颜色与排序'
  },
  collection: '刷新与提醒', sync: '多设备同步',
  sessions: '当前任务', tasks: '任务监控', 'ring-order': '额度条排序',
}
export type Page = keyof typeof pageTitles
export interface ManagementPage {
  page: Page
  id?: string
  provider?: string
  updates?: boolean
  previous?: ManagementPage
}

// 子页只保存目的地。主面板始终挂载，返回时沿用原来的页签、时段和设置滚动位置。
export const management = shallowRef<ManagementPage>()

// Windows 的文件选择和授权会让主窗暂时失焦，等待操作结束后再恢复自动收起。
export let openingDialog = false
export async function nativeDialog<T>(open: () => Promise<T>) {
  openingDialog = true
  try {
    return await open()
  } finally {
    openingDialog = false
  }
}

export function manage(target: string) {
  if (!tasksAvailable && (target === 'tasks' || target === 'sessions')) return
  if (target === 'updates') management.value = { page: 'system', updates: true }
  else if (target === 'connections') management.value = { page: 'platforms' }
  else if (target.startsWith('connect:')) {
    const provider = target.slice(8)
    if (Object.hasOwn(providers, provider)) management.value = { page: 'connections', provider }
  } else if (target.startsWith('edit:') || target.startsWith('profile:')) {
    const id = target.slice(target.indexOf(':') + 1)
    const account = accounts.value.find(a => a.id === id)
    if (account && (account.profile || target.startsWith('edit:'))) management.value = { page: 'connections', id }
  } else if (Object.hasOwn(pageTitles, target)) management.value = { page: target as Page }
}
