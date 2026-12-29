import { expect, test, type Page } from '@playwright/test'
import { monitorFixture } from './monitor-fixture'

test.use({ viewport: { width: 1180, height: 760 } })

async function open(page: Page, mac = false) {
  const errors: string[] = []
  page.on('pageerror', e => errors.push(e.message))
  await page.addInitScript(monitorFixture)
  await page.addInitScript((mac) => {
    const w = window as any
    w.startFleet = () => {
      const day = w.snapshot.groups[0].day
      const yesterday = new Date(day + 'T12:00:00')
      yesterday.setDate(yesterday.getDate() - 1)
      const row = (date: string, tokens: number) => ({
        date, tokens, cost: tokens / 1000, tokenComponentsAvailable: true,
        outputTokens: 100, perClient: { claude: { tokens, cost: tokens / 1000, outputTokens: 100 } },
        perModel: { 'claude-sonnet': { tokens, cost: tokens / 1000, outputTokens: 100 } },
      })
      if (mac) Object.assign(w.sample, { platform: 'darwin', device_name: 'MacBook', accounts: [], glass: false })
      w.snapshot.sync = {
        name: mac ? 'MacBook' : 'Windows', last_sync: Date.now() / 1000, error: '',
        peers: [{
          deviceId: 'remote', hostname: mac ? 'Windows' : 'MacBook', platform: mac ? 'win32' : 'darwin',
          updatedAt: new Date().toISOString(), daily: [row(yesterday.toLocaleDateString('sv-SE'), 500), row(day, 1000)],
        }],
      }
      const invoke = w.__TAURI_INTERNALS__.invoke
      w.__TAURI_INTERNALS__.invoke = async (cmd: string, args: any) => {
        if (cmd === 'sync_status') return {
          ...w.snapshot.sync, enabled: true, address: 'https://hub.example.org', allow_http: false, models: true,
          devices: [{ id: 'remote', name: 'Windows', platform: 'win32', updated_at: new Date().toISOString() }],
        }
        if (cmd === 'mac_sources' || cmd === 'mac_source') return {
          roots: { codex: '/Users/fixture/.codex', antigravity: '/Users/fixture/.gemini' },
          disabled_clients: args?.enabled === false ? [args.client] : [],
        }
        return invoke(cmd, args)
      }
    }
  }, mac)
  // 两个初始化脚本都已安装后再改合成数据。
  await page.addInitScript(() => {
    document.addEventListener('readystatechange', () => {
      if (document.readyState === 'interactive') (window as any).startFleet()
    }, { once: true })
  })
  await page.goto('/#dashboard')
  await expect(page.locator('#dashHeroTokens')).toHaveText('108,650,564')
  return errors
}

async function select(page: Page, device: string) {
  await page.locator('#dashDeviceTrigger').click()
  await page.locator('#dashDeviceMenu [data-device="' + device + '"]').click()
}

test('多设备面板按日合并，切换设备、刷新和离线后保留正确口径', async ({ page }, info) => {
  const errors = await open(page)
  const totals = await page.evaluate(async () => {
    const w = window as any
    const stats = await w.tokenMonitor.getStats()
    const history = await w.tokenMonitor.getDashboardHistory()
    const expected = stats.devices.every((d: any) => d.periods.allTime.totalTokens ===
      history.deviceHistories.find((h: any) => h.deviceId === d.deviceId).history.daily
        .reduce((sum: number, row: any) => sum + row.tokens, 0))
    const conserved = Object.entries<any>(stats.periods).every(([period, p]) => {
      const groups = stats.devices.map((d: any) => d.periods[period])
      return p.totalTokens === groups[0].totalTokens + groups[1].totalTokens &&
        Math.abs(p.costUsd - groups[0].costUsd - groups[1].costUsd) < .00001
    })
    return [expected, conserved, stats.limits.providers.length, history.daily.at(-1).tokens,
      stats.periods.today.models['claude-sonnet'], stats.devices[1].periods.yesterday.totalTokens]
  })
  expect(totals).toEqual([true, true, 2, 108650564, 1000, 500])
  await expect(page.locator('#dashDeviceTrigger')).toBeVisible()
  await page.screenshot({ path: info.outputPath('all-devices.png') })
  await select(page, 'remote')
  await expect(page.locator('#dashDeviceTrigger')).toContainText('MacBook')
  await expect(page.locator('#dashHeroTokens')).toHaveText('1,000')
  await expect(page.locator('#dashQuotas')).not.toContainText('Pro 100')
  await expect(page.locator('#dashWorkPanel')).not.toContainText('TokenSpider')
  await expect(page.locator('[data-stat=activeTimeMs] .dash-card-v')).toHaveText('0m')
  await expect(page.locator('[data-stat=messages] .dash-card-v')).toHaveText('0')
  await page.screenshot({ path: info.outputPath('remote-device.png') })
  await page.locator('#trendsTab').click()
  await expect(page.locator('#dashDailyLedger')).toContainText('$1.00')
  await page.locator('[data-mode=intraday]').click()
  await expect(page.locator('#dashChart')).toContainText('分时和速度仅保留在本机')
  expect(await page.evaluate(() => (window as any).calls.some((v:any) => v.command === 'dashboard_intraday'))).toBe(false)
  await page.locator('#activityTab').click()
  await select(page, 'local')
  await expect(page.locator('#dashHeroTokens')).toHaveText('108,649,564')
  await expect(page.locator('#dashQuotas')).toContainText('Pro 100')
  await select(page, 'all')
  await page.evaluate(() => {
    const w = window as any
    w.snapshot.sync.error = '网络错误'
    w.send('sync-usage')
  })
  await expect(page.locator('#meterError')).toContainText('同步失败')
  await expect(page.locator('#dashHeroTokens')).toHaveText('108,650,564')
  await page.evaluate(() => {
    const w = window as any
    const day = w.snapshot.groups[0].day
    w.snapshot.sync.excluded = [[day, day]]
    w.send('sync-usage')
  })
  await expect(page.locator('#dashHeroTokens')).toHaveText('1,000')
  await page.evaluate(() => {
    const w = window as any
    delete w.snapshot.sync
    w.send('sync-usage')
  })
  await expect(page.locator('#dashHeroTokens')).toHaveText('108,649,564')
  await expect(page.locator('#dashDeviceScope')).toBeHidden()
  expect(errors).toEqual([])
})

test('Mac 隐藏期间不轮询，恢复与下一次定时检查只各读取一次', async ({ page }) => {
  // 暂停时钟前关闭数字滚动，否则新旧两层文本会停留在同一帧。
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.clock.install({ time: new Date('2026-12-10T08:00:00Z') })
  await page.clock.pauseAt(new Date('2026-12-10T08:01:00Z'))
  const errors = await open(page, true)
  const requests = () => page.evaluate(() => (window as any).calls.filter((c: any) => c.command === 'dashboard_snapshot').length)
  const hidden = (value: boolean) => page.evaluate(value => {
    Object.defineProperty(document, 'hidden', { configurable: true, value })
    document.dispatchEvent(new Event('visibilitychange'))
  }, value)
  expect(await requests()).toBe(1)
  await hidden(true)
  await page.evaluate(() => (window as any).send('sync-usage'))
  await page.clock.fastForward(90_000)
  expect(await requests()).toBe(1)
  await hidden(false)
  await page.clock.fastForward(150)
  await expect.poll(requests).toBe(2)
  await page.clock.fastForward(30_200)
  await expect.poll(requests).toBe(3)
  expect(errors).toEqual([])
})

test('Mac 仪表盘打开采集与同步，独立切换工具，不调用 Windows 窗口命令', async ({ page }, info) => {
  const errors = await open(page, true)
  await expect(page.locator('#minBtn')).toBeHidden()
  await page.locator('#dashSettingsTrigger').click()
  await page.locator('#meterLocal').click()
  const dialog = page.locator('#macSettings')
  await expect(dialog).toContainText('https://hub.example.org')
  await expect(dialog).toContainText('Windows')
  await page.screenshot({ path: info.outputPath('mac-settings.png') })
  await dialog.getByText('本机日志目录').click()
  await expect(dialog.getByLabel('Codex')).toBeChecked()
  await dialog.getByLabel('Codex').uncheck()
  await expect(dialog.getByLabel('Codex')).not.toBeChecked()
  await expect(dialog.getByLabel('Claude Code')).toBeChecked()
  await dialog.getByRole('button', { name: '关闭' }).click()
  await expect(dialog).toHaveCount(0)
  const calls = await page.evaluate(() => (window as any).calls.map((v: any) => v.command))
  for (const name of ['read_background', 'dashboard_ready', 'dashboard_background', 'dashboard_open_settings'])
    expect(calls).not.toContain(name)
  expect(errors).toEqual([])
})

test('多机流向点击节点切到单机，再点返回全部，设备列表不混入远端私有明细',async({page})=>{
  const errors=await open(page)
  const peer=page.locator('[data-topo-kind=device][data-topo-id=remote]')
  await peer.click()
  await expect(page.locator('#dashHeroTokens')).toHaveText('1,000')
  await expect(page.locator('#dashDrawer')).not.toBeVisible()
  await expect(page.locator('#dashTopology .topo-edge[data-edge-id^="h2e:"]')).toHaveCount(0)
  await peer.click()
  await expect(page.locator('#dashHeroTokens')).toHaveText('108,650,564')
  await page.locator('[data-work=devices]').click()
  await page.locator('#dashWorkPanel [data-device-id=remote]').click()
  await expect(page.locator('#dashHeroTokens')).toHaveText('1,000')
  await expect(page.locator('#dashWorkPanel [data-device-id]')).toHaveCount(2)
  await expect(page.locator('#dashWorkPanel [data-device-id=remote]')).not.toContainText('TokenSpider')
  await page.locator('[data-work=sessions]').click()
  await expect(page.locator('#dashWorkPanel')).not.toContainText('TokenSpider')
  expect(await page.evaluate(()=>(window as any).calls.filter((x:any)=>x.command==='dashboard_session').length)).toBe(0)
  expect(errors).toEqual([])
})
