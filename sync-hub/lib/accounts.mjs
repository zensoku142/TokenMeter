import { text } from './values.mjs'

export const providers = new Set([
  'claude', 'codex', 'opencode', 'hermes', 'cursor', 'antigravity', 'cline', 'factory',
  'kimi', 'grok', 'copilot', 'zed', 'commandcode', 'mimo', 'muse', 'zai', 'zaiteam',
  'kiro', 'workbuddy', 'qoder', 'deepseek', 'devin', 'minimax', 'mistral', 'gemini',
  'typesafe', 'openrouter', 'volcengine', 'ollama', 'trae', 'alibaba', 'stepfun',
  'notion', 'manus', 'hark', 'opendesign', 'thirdparty',
])

// 只有用户设置的显示名可以是邮箱，额度快照中的计划标签和账号名要屏蔽邮箱和链接。
export function accountText(value, field) {
  const name = field === 'name'
  const display = field === 'display'
  const raw = text(value)
  const normalized = raw.normalize('NFC')
  if ((display ? normalized : raw).length > (name ? 512 : 256)) return ''
  if (display) {
    if (/[a-z][a-z0-9+.-]*:\/\//i.test(normalized.normalize('NFKC'))) return ''
    if (normalized.includes('@')) {
      const email = /^[\p{L}\p{M}\p{N}!#$%&'*+/=?^_`{|}~.-]+@[\p{L}\p{M}\p{N}.-]+$/u
      return email.test(normalized) && [...normalized].length <= 64 ? normalized : ''
    }
  } else if (/@|https?:\/\//i.test(raw.normalize('NFKC'))) return ''

  const invalid = name ? /[^\p{L}\p{M}\p{N} ._-]/gu : /[^\p{L}\p{M}\p{N} +._-]/gu
  const label = normalized.replace(invalid, '').replace(/ +/g, ' ').trim()
  return [...label].length <= (name ? 64 : 32) ? label : ''
}
