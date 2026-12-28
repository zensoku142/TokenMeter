import { invoke } from '@tauri-apps/api/core'
import providers from '../../third_party/token-monitor/src/electron/serviceStatusProviders.json'
import '../../third_party/token-monitor/src/electron/serviceStatus.js'

type Options = { force?: boolean; providerIds?: string[] }
type Summary = { key: string; checkedAt: string; providers: Record<string, unknown>[] }

declare global {
  interface Window {
    TokenMonitorServiceStatus: {
      createServiceStatusClient(options: {
        providers: typeof providers
        read(id: string): Promise<unknown>
      }): { getServiceStatus(options?: Options): Promise<Summary> }
    }
  }
}

const client = window.TokenMonitorServiceStatus.createServiceStatusClient({
  providers,
  read: id => invoke('service_status', { id }),
})

export async function getServiceStatus(options?: Options) {
  // 原版先启动状态页计时器，再同步移除面板的 hidden。设置页勾选服务不能触发联网。
  await Promise.resolve()
  if (document.hidden || !document.querySelector('#serviceStatusPanel:not(.hidden)')) return null
  return client.getServiceStatus(options)
}

export async function openServiceStatus(url: string) {
  const source = providers.find(item => item.pageUrl === url)
  if (!source) return false
  return invoke('open_service_status', { id: source.id }).then(() => true, () => false)
}
