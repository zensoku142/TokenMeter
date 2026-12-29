import { expect, test } from '@playwright/test'
import dashboard from '../src/dashboard/labels.json' with { type: 'json' }
import settings from '../src/widget/settingsLabels.json' with { type: 'json' }
import { interfaceLocale } from '../src/presentation/language'
import { homeLabel } from '../src/widget/labels'
import { monitorFixture } from './monitor-fixture'

const languages = ['zh-CN', 'en', 'zh-TW', 'ja', 'ko', 'es', 'pt-BR']

test('仪表盘和设置七种译文都完整保留每个替换参数', () => {
  const variables = (s: string) => (s.match(/\{\w+\}/g) ?? []).sort()
  const errors: string[] = []
  for (const table of [dashboard, settings]) {
    for (const [key, row] of Object.entries(table)) {
      if (row.length !== languages.length || row.some(s => !s.trim() ||
        variables(s).join() !== variables(row[0]).join())) errors.push(key)
    }
  }
  expect(errors).toEqual([])
  expect(settings['appearance.windowsBackdropMica']).toEqual(['Mica（云母）', 'Mica', 'Mica（雲母）', 'Mica', 'Mica', 'Mica', 'Mica'])
  expect(variables(dashboard['sessions.pageRange'][0])).toEqual(['{end}', '{start}', '{total}'])
})

test('系统语言回退与小窗文案使用相同的七种语言顺序', () => {
  const values = ['zh_Hans', 'en-GB', 'zh-HK', 'ja-JP', 'ko-KR', 'es-MX', 'pt-PT']
  const mapped = values.map(tag => interfaceLocale('system', ['fr', tag]))
  expect(mapped).toEqual(languages)
  expect(mapped.map(tag => homeLabel(tag, 'today'))).toEqual(['今日', 'Today', '今日', '今日', '오늘', 'Hoy', 'Hoje'])
  expect(homeLabel('unknown', 'today')).toBe('Today')
  expect(mapped.map(tag => homeLabel(tag, 'search'))).toEqual(settings['trayComposer.search'])
})

test('七种语言在原窗口内即时更新总览、趋势和周期，不触发新扫描', async ({ page }) => {
  await page.setViewportSize({width:1180,height:760})
  await page.addInitScript(monitorFixture)
  await page.goto('/#dashboard')
  await expect(page.locator('html')).toHaveClass(/meter-ready/)
  for (const [i, language] of languages.entries()) {
    await page.evaluate(language => {
      const w = window as any
      w.sample.language = language
      w.send('dashboard-state')
    }, language)
    await expect(page.locator('#activityTab')).toHaveText(dashboard['tab.activity'][i])
    await expect(page.locator('#trendsTab')).toHaveText(dashboard['tab.trends'][i])
    await expect(page.locator('#periodSelect [data-period=today]')).toHaveText(dashboard['period.today'][i])
  }
  expect(await page.evaluate(() => (window as any).calls.filter((c: any) => c.command === 'dashboard_snapshot'))).toHaveLength(1)
})
