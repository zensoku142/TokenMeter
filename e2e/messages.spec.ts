import { expect, test } from '@playwright/test'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import { parseAst } from 'rollup/parseAst'
import { compactMessages } from '../scripts/compact-messages'
import { applyChanges, prepareRenderer } from '../scripts/monitor-renderer'

test('界面补丁在任意合法区间都等价于逐行替换，原文之外的行保持不变', () => {
  const lines = ['first', '', '汉字', 'a0 1', 'last'].map(line => line + '\n')
  for (let length = 0; length <= lines.length; length++) {
    for (let start = 0; start <= length; start++) {
      for (let end = start; end <= length; end++) {
        for (const insert of [[], ['\n'], ['d2 4\n', '新行\n']]) {
          const patch = (end === start ? '' : `d${start + 1} ${end - start}\n`)
            + (insert.length ? `a${end} ${insert.length}\n` + insert.join('') : '')
          const expected = lines.slice(0, length)
          expected.splice(start, end - start, ...insert)
          const text = lines.slice(0, length).join('')
          for (const eol of ['\n', '\r\n'])
            expect(applyChanges(text, patch.replaceAll('\n', eol))).toBe(expected.join(''))
        }
      }
    }
  }
  for (const invalid of ['a0 2\nonly\n', 'd0 1\n', 'd1 3\n', 'd1 1\nd1 1\n', 'garbage'])
    expect(() => applyChanges('line\n', invalid)).toThrow()
})

function renderer(code: string) {
  const window = {} as { TokenMonitorI18n: {
    MESSAGES: Record<string, Record<string, string>>
    translate: (language: string, key: string, params: object, platform?: string) => string
  } }
  runInNewContext(code, { window })
  return window.TokenMonitorI18n
}

test('共享翻译键后，各语言仍按需初始化并保留原顺序、变量和平台文案', async () => {
  const source = readFileSync((await prepareRenderer()) + '/electron/renderer/i18n.js', 'utf8')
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
