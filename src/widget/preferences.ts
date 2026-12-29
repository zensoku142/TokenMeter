import { inject, provide, type InjectionKey } from 'vue'
import { t } from '../i18n'
import { showNote } from './bridge'
import type { Options, useHome } from './home'
import type { WidgetSettings } from './display'
import labels from './settingsLabels.json'

type Home = ReturnType<typeof useHome>
export const sections = ['general','main','window','appearance','tools'] as const
export type Section = typeof sections[number]

// 设置页仅保留实际可达的原界面译文，来自 Token Monitor v0.111.0（MIT，见 third_party/token-monitor/LICENSE）。
const languages = ['zh-CN','en','zh-TW','ja','ko','es','pt-BR']
function bindSettings(home: Home) {
  function label(key: string, values: Record<string, string | number> = {}) {
    const row = labels[key as keyof typeof labels]
    if (!row) return t(key)
    const index = languages.indexOf(home.options.value?.locale || 'zh-CN')
    return (row[index] ?? row[1]).replace(/\{(\w+)\}/g, (_, name) => String(values[name] ?? ''))
  }
  async function patch(change: WidgetSettings) {
    const bridge = home.api.value
    if (!bridge || !home.options.value) return false
    try {
      const result = await bridge.updateSettings(change)
      home.options.value = result
      return true
    } catch {
      showNote(t('保存失败，请重试'))
      return false
    }
  }
  async function input(event: Event, key: keyof Options) {
    const el = event.target as HTMLInputElement
    const value = el.type === 'checkbox' ? el.checked : el.value
    if (!await patch({ [key]: value })) {
      if (el.type === 'checkbox') el.checked = !!home.options.value?.[key]
      else el.value = String(home.options.value?.[key] ?? '')
    }
  }
  return { ...home, label, patch, input }
}

const context: InjectionKey<ReturnType<typeof bindSettings>> = Symbol('settings')
export function provideSettings(home: Home) {
  const editor = bindSettings(home)
  provide(context, editor)
  return editor
}

export function useSettings() {
  return inject(context)!
}
