import { expect, test, type Page } from '@playwright/test'

async function launch(page: Page, floating = false) {
  const issues: string[] = []
  page.on('pageerror', (e) => issues.push(e.message))
  // 测试桥只在 Playwright 注入，发布包内无预览账户或随机读数。
  await page.addInitScript(() => {
    const prefs = {
      active: 'codex',
      language: 'zh-cn',
      theme: 'dark',
      accent: '#3478F6',
      opacity: 95,
      threshold: 10,
      pets: [],
      pet_show_ball: true,
      multi: false,
      pricing: {
        enabled: false,
        periods: [
          ['09:00', '12:00'],
          ['14:00', '18:00'],
        ],
        weekdays: [0, 1, 2, 3, 4],
        holidays: '',
      },
      interval: 60,
      size: 88,
      floating: 'ball',
      roots: { codex: 'C:/example' },
      alerts: false,
      quiet: false,
      edge_hide: true,
      auto_collapse: true,
    }
    const accounts = ['codex', 'claude', 'cursor'].map((id) => ({
      id,
      provider: id,
      name: '',
      pinned: true,
      revision: id,
      fields: {},
      background: id !== 'codex',
    }))
    const config = { prefs, accounts }
    const snapshots = Object.fromEntries(
      accounts.map((a, i) => [
        a.id,
        {
          revision: a.revision,
          data: {
            at: Date.now() / 1000,
            plan: i ? 'Pro' : 'Plus',
            metrics: {},
            windows: [
              { title: '5h', remaining: 82 - i * 18, reset: Date.now() / 1000 + 9620 },
              { title: '7d', remaining: 53 - i * 11, reset: Date.now() / 1000 + 356620 },
            ],
          },
        },
      ]),
    )
    let next = 0
    const callbacks: Record<number, Function> = {}
    const handlers: Record<string, number[]> = {}
    const emit = (event: string, payload: unknown) =>
      (handlers[event] || []).forEach((id) => callbacks[id]({ event, payload }))
    window.addEventListener('fixture-reading', (e) => emit('reading', (e as CustomEvent).detail))
    window.addEventListener('fixture-style', (e) => {
      prefs.floating = (e as CustomEvent).detail
      emit('configuration', structuredClone(config))
    })
    const total = {
      input: 12000,
      output: 4000,
      read: 2100,
      write: 500,
      calls: 85,
      total: 16000,
      timed_output: 3000,
      duration: 60000,
      first: 3000,
      first_count: 3,
      usd: null,
    }
    const daily = Object.fromEntries(
      [2000, 1200, 1500, 5300, 2700, 1800, 1500].map((v, i) => {
        const d = new Date()
        d.setDate(d.getDate() - 6 + i)
        return [d.toLocaleDateString('sv-SE'), { total: v }]
      }),
    )
    Object.assign(window, {
      __TAURI_EVENT_PLUGIN_INTERNALS__: { unregisterListener() {} },
      __TAURI_INTERNALS__: {
        metadata: {
          currentWindow: { label: location.hash ? 'floating' : 'main' },
          currentWebview: { label: 'main' },
        },
        transformCallback(fn: Function) {
          callbacks[++next] = fn
          return next
        },
        unregisterCallback() {},
        async invoke(cmd: string, args: any) {
          switch (cmd) {
            case 'plugin:event|unlisten':
              return
            case 'plugin:event|listen':
              ;(handlers[args.event] ??= []).push(args.handler)
              return args.handler
            case 'notices':
              return {}
            case 'configuration':
              return structuredClone(config)
            case 'snapshots':
              return snapshots
            case 'account_options':
              Object.assign(accounts.find((a) => a.id === args.id)!, args)
              emit('configuration', structuredClone(config))
              return
            case 'save_preferences':
              Object.assign(prefs, args.patch)
              emit('configuration', structuredClone(config))
              return
            case 'billing_history':
              return {
                at: Date.now() / 1000,
                days: Object.fromEntries(
                  Object.entries(daily).map(([d, row]) => [
                    d,
                    { model: { tokens: row.total, cost: 0 } },
                  ]),
                ),
                minutes: {},
                stats: {},
                unit: '',
                stale: false,
              }
            case 'local_report':
              return {
                files: 12,
                issues: 0,
                models: ['sample'],
                projects: ['notes'],
                totals: total,
                daily,
                by_model: { sample: total },
                by_project: { notes: total },
                minutes: { 0: total },
              }
            case 'export_usage':
              return true
            case 'rendered':
              return false
            case 'data_location':
              return { current: 'C:/example/data', error: '' }
            case 'pet_state':
              return { roles: ['whale'], version: '0.3.2', active: false }
            case 'plugin:window|available_monitors':
              return []
            case 'plugin:window|current_monitor':
              return null
            case 'localize_tray':
            case 'test_connection':
            case 'start_login':
            case 'cancel_login':
            case 'scan_usage':
            case 'refresh':
              return
            default:
              if (!cmd.startsWith('plugin:')) throw new Error('unexpected ' + cmd)
          }
        },
      },
    })
  })
  await page.goto('/' + (floating ? '#floating' : ''), { waitUntil: 'domcontentloaded' })
  return issues
}
test('panel switches accounts, handles pins, charts and settings', async ({ page }, info) => {
  const issues = await launch(page)
  await expect(page.locator('.dial strong')).toHaveText('82%')
  await page.screenshot({ path: info.outputPath('overview.png') })
  await expect(page.locator('.billing .bars button')).toHaveCount(7)
  await page.locator('.billing .bars button').last().click()
  await page.getByText('查看当天本机记录').click()
  await expect(page.getByLabel('来源')).toHaveValue('codex')
  await expect(page.getByText(/恢复筛选/)).toBeVisible()
  await page.locator('.pins button').nth(1).click()
  await expect(page.locator('.dial strong')).toHaveText('64%')
  await page.keyboard.press('Control+k')
  await page.getByPlaceholder('搜索平台或账户').fill('Cursor')
  await expect(page.locator('dialog .entry')).toHaveCount(1)
  await page.getByTitle('取消固定').click()
  await page.getByTitle('编辑', { exact: true }).click()
  await expect(page.getByText('Cursor 存储目录')).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.locator('.pins button')).toHaveCount(2)
  await page.getByRole('button', { name: '本机统计' }).click()
  await expect(page.locator('.bars button')).toHaveCount(7)
  await page.screenshot({ path: info.outputPath('usage.png') })
  await page.locator('.bars button').nth(3).click()
  await expect(page.getByText(/恢复筛选/)).toBeVisible()
  await page.getByText('按项目').click()
  await expect(page.locator('tbody')).toContainText('notes')
  await page.getByText('导出 Excel').click()
  await expect(page.getByRole('status')).toContainText('已导出')
  await page.keyboard.press('Control+,')
  await page.getByText('浅色', { exact: true }).click()
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light')
  await page.setViewportSize({ width: 740, height: 530 })
  await page.getByText('低额度提醒').click()
  await expect(page.getByText('剩余额度阈值', { exact: false })).toBeVisible()
  await page.screenshot({ path: info.outputPath('settings.png') })
  for (const [language, label] of [
    ['en', 'Settings'],
    ['zh-tw', '設定'],
    ['ja', '設定'],
    ['ko', '설정'],
    ['zh-cn', '设置'],
  ]) {
    await page.getByLabel('Language').selectOption(language)
    await expect(page.locator('main h1')).toHaveText(label)
    expect(await page.locator('main').evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
  }
  await page.getByTitle('新增实例').click()
  await expect(page.getByText('关闭全部桌宠')).toBeVisible()
  await page.getByText('关闭全部桌宠').click()
  await expect(page.getByText('关闭全部桌宠')).toHaveCount(0)
  expect(await page.locator('main').evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
  expect(issues).toEqual([])
})
test('connection verification stays in the dialog, user can cancel isolated sign in', async ({
  page,
}) => {
  const issues = await launch(page)
  await page.getByTitle('添加连接').click()
  await page.locator('.catalogue button').filter({ hasText: 'MiMo' }).click()
  await page.getByText('网页登录', { exact: true }).click()
  await expect(page.getByText('验证并保存', { exact: true })).toBeVisible()
  await page.getByText('手动填写', { exact: true }).click()
  await page.getByText('测试连接', { exact: true }).click()
  await expect(page.getByText('验证通过', { exact: true })).toBeVisible()
  await expect(page.locator('dialog')).toBeVisible()
  expect(issues).toEqual([])
})
test('floating window renders remaining percentages and separate rings', async ({ page }, info) => {
  await page.setViewportSize({ width: 88, height: 88 })
  const issues = await launch(page, true)
  await expect(page.locator('.float b')).toHaveText('82%')
  await expect(page.locator('.rings circle')).toHaveCount(4)
  await page.screenshot({ path: info.outputPath('ball.png') })
  expect(issues).toEqual([])
})

test('rejects a stale account result and only pairs matching weekly windows', async ({ page }) => {
  const issues = await launch(page, true)
  await expect(page.locator('.float b')).toHaveText('82%')
  await page.evaluate(() => {
    window.dispatchEvent(
      new CustomEvent('fixture-reading', {
        detail: [
          'codex',
          {
            revision: 'codex',
            data: {
              windows: [
                { title: 'Gemini · 5h', minutes: 300, remaining: 60 },
                { title: 'Claude/GPT · 7d', minutes: 10080, remaining: 30 },
              ],
            },
          },
        ],
      }),
    )
  })
  await expect(page.locator('.float b')).toHaveText('60%')
  await expect(page.locator('.rings circle')).toHaveCount(2)
  await page.evaluate(() => {
    window.dispatchEvent(
      new CustomEvent('fixture-reading', {
        detail: [
          'codex',
          {
            revision: 'old',
            data: { windows: [{ title: '5h', remaining: 7 }] },
          },
        ],
      }),
    )
  })
  await expect(page.locator('.float b')).toHaveText('60%')
  expect(issues).toEqual([])
})

test('floating styles respond to changes without restarting', async ({ page }) => {
  await page.setViewportSize({ width: 380, height: 380 })
  const issues = await launch(page, true)
  await expect(page.locator('.float.ball')).toBeVisible()
  await page.evaluate(() => window.dispatchEvent(new CustomEvent('fixture-style', { detail: 'pill' })))
  await expect(page.locator('.float.horizontal button')).toHaveCount(3)
  await page.evaluate(() =>
    window.dispatchEvent(new CustomEvent('fixture-style', { detail: 'light_ring' })),
  )
  await expect(page.locator('.float.horizontal')).toHaveCount(0)
  await expect(page.locator('.float button')).toHaveCount(3)
  expect(issues).toEqual([])
})
