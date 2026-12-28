import { expect, test } from '@playwright/test'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import { parseAst } from 'rollup/parseAst'
import { compactMessages } from '../scripts/compact-messages'

const source = readFileSync('third_party/token-monitor/src/electron/renderer/i18n.js', 'utf8')

function renderer(code: string) {
  const window = {} as { TokenMonitorI18n: {
    MESSAGES: Record<string, Record<string, string>>
    translate: (language: string, key: string, params: object, platform?: string) => string
  } }
  runInNewContext(code, { window })
  return window.TokenMonitorI18n
}

test('共享翻译键后，各语言仍按需初始化并保留原顺序、变量和平台文案', () => {
  const packed = compactMessages(source, parseAst)
  expect(Buffer.byteLength(packed)).toBeLessThan(Buffer.byteLength(source))
  const before = renderer(source)
  const after = renderer(packed)
  expect(Object.keys(after.MESSAGES)).toEqual(Object.keys(before.MESSAGES))
  for (const locale of Object.keys(before.MESSAGES)) {
    expect(typeof Object.getOwnPropertyDescriptor(after.MESSAGES, locale)?.get).toBe('function')
    const entries = Object.entries(before.MESSAGES[locale])
    expect(Object.entries(after.MESSAGES[locale])).toEqual(entries)
    expect(Object.getOwnPropertyDescriptor(after.MESSAGES, locale)?.writable).toBe(true)
    for (const platform of [undefined, 'win32', 'darwin']) {
      const render = (api: typeof before) => entries.map(([key]) => api.translate(locale, key, { count: 2, port: 80 }, platform))
      expect(render(after)).toEqual(render(before))
    }
  }
})

test('上游改用动态词典时保留整个原模块', () => {
  const code = `(function(){})(null, function() { const dictionaries = { en: () => ({ 'key': resolve() }) } })`
  expect(compactMessages(code, parseAst)).toBe(code)
})
