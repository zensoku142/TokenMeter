import type { Page } from '@playwright/test'
import type { DashboardState } from '../src/types'
import { monitorSnapshot, widgetStats, type Snapshot } from '../src/dashboard/model'

// 只读取原生层的合成输入和页面时钟，测试模型无需在产品窗口挂出内部 API。
export function usageInput(page: Page) {
  return page.evaluate(() => {
    const host = window as unknown as { snapshot: Snapshot; sample: DashboardState }
    return { snapshot: host.snapshot, sample: host.sample, now: Date.now() }
  })
}

export async function dashboardUsage(page: Page) {
  const { snapshot, sample, now } = await usageInput(page)
  return monitorSnapshot(snapshot, sample, 1, now)
}

export async function panelUsage(page: Page) {
  const { snapshot, sample, now } = await usageInput(page)
  return widgetStats(snapshot, sample, 1, now)
}
