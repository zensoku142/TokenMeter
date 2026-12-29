import { expect, test, type Page } from '@playwright/test'
import { monitorFixture } from './monitor-fixture'

test.use({viewport:{width:1180,height:800},timezoneId:'Asia/Shanghai'})

async function openCalendar(page:Page,date:string){
  await page.clock.setFixedTime(new Date(date+'T04:00:00Z'))
  await page.emulateMedia({reducedMotion:'reduce'})
  await page.addInitScript({content:'('+monitorFixture.toString()+')();window.sample.options.stage="2d"'})
  await page.goto('/#dashboard')
  await expect(page.locator('#dashHeroTokens')).toHaveText('108,649,564')
}

test('闰日年历从起始月所在周日排列，键盘只走有记录的日期，零值仍可查看并返回',async({page})=>{
  await openCalendar(page,'2024-02-29')
  const grid=page.locator('#dashHeatmap .heat-base-layer')
  await expect(grid.locator('.heat')).toHaveCount(369)
  await expect(grid.locator('.heat').first()).toHaveAttribute('data-d','2023-02-26')
  await expect(grid.locator('.heat').last()).toHaveAttribute('data-d','2024-02-29')
  await page.evaluate(()=>{
    const h=window as any
    const g=h.snapshot.groups[0]
    h.snapshot.groups=[
      {...g,day:'2024-02-29',input:0,read:0,output:0,priced_usd:0},
      {...g,day:'2024-02-26',input:1,read:0,output:1,priced_usd:0,unpriced_tokens:2},
      {...g,day:'2023-03-01',input:9,read:0,output:1,priced_usd:1},
    ]
    h.send('dashboard-usage')
  })
  const keys=grid.locator('[role=button]')
  await expect(keys).toHaveCount(3)
  await expect(keys.last()).toHaveAttribute('data-t','0')
  await expect(keys.last()).toHaveAttribute('tabindex','0')
  await keys.last().press('ArrowUp')
  await expect(keys.nth(1)).toBeFocused()
  await page.keyboard.press('Home')
  await expect(keys.first()).toBeFocused()
  await page.keyboard.press('End')
  await page.keyboard.press('Enter')
  await expect(page.locator('#dashDrawerSubtitle')).toHaveText('2024-02-29')
  await expect(page.locator('#dashDrawerClose')).toBeFocused()
  await expect(page.locator('#dashDrawer')).toContainText('$0.00')
  await page.keyboard.press('Escape')
  await expect(keys.last()).toBeFocused()
  await grid.locator('[data-d="2024-02-28"]').hover()
  await expect(page.locator('#dashTooltip')).toContainText('无记录')
  await keys.nth(1).hover()
  await expect(page.locator('#dashTooltip')).toContainText('2 tokens 未计入费用估算')
  await expect(page.locator('#dashTooltip')).not.toContainText('$0.00')
})

test('元旦年历横跨十二个月，指标切换与缩放不重复读取快照',async({page})=>{
  await openCalendar(page,'2025-01-01')
  const grid=page.locator('#dashHeatmap')
  await expect(grid.locator('.heat-base-layer rect')).toHaveCount(340)
  await expect(grid.locator('.heat-month')).toHaveText(['2月','3月','4月','5月','6月','7月','8月','9月','10月','11月','12月','1月'])
  const target=grid.locator('.heat-base-layer [data-d="2025-01-01"]')
  await expect(target).toHaveClass(/lvl-4/)
  await page.locator('#dashHeatmapMetricControl [data-val=tokens]').click()
  await expect(target).toHaveClass(/lvl-1/)
  await page.setViewportSize({width:700,height:670})
  await expect.poll(()=>grid.evaluate(el=>el.querySelector('svg')!.getBoundingClientRect().width)).toBeLessThan(630)
  await expect(target).toHaveAttribute('data-cost','55.97')
  await expect(page.locator('#dashHeatSummary')).toContainText('172 活跃天数')
  expect(await page.evaluate(()=>(window as any).calls.filter((c:any)=>c.command==='dashboard_snapshot').length)).toBe(1)
})

test('3D 在实际柱面命中日期，旋转平移和重置不触发日志读取或误开详情',async({page})=>{
  await openCalendar(page,'2026-12-29')
  await page.locator('[data-view="3d"]').click()
  const canvas=page.locator('#dashSkylineCanvasHost canvas')
  await expect(canvas).toBeVisible()
  const view=()=>canvas.evaluate(async el=>{
    await new Promise(requestAnimationFrame)
    await new Promise(requestAnimationFrame)
    return (el as HTMLCanvasElement).toDataURL()
  })
  const box=(await canvas.boundingBox())!
  const px=(r:number)=>box.x+box.width*r
  const py=(r:number)=>box.y+box.height*r
  await page.mouse.move(1,1)
  const initial=await view()
  await page.mouse.move(px(.6),py(.415))
  await expect(page.locator('#dashTooltip')).toContainText('8月11日')
  await page.mouse.click(px(.6),py(.415))
  await expect(page.locator('#dashDrawerSubtitle')).toHaveText('2026-08-11')
  await page.keyboard.press('Escape')
  await page.mouse.move(px(.7),py(.5))
  await page.mouse.down()
  await page.mouse.move(px(.24),py(.75),{steps:5})
  await page.mouse.up()
  await page.mouse.move(1,1)
  await expect(page.locator('#dashDrawer')).not.toBeVisible()
  const turned=await view()
  expect(turned!==initial).toBeTruthy()
  await canvas.press('Shift+ArrowUp')
  expect((await view())!==turned).toBeTruthy()
  await canvas.press('0')
  expect((await view())===initial).toBeTruthy()
  await page.locator('[data-color=tool]').click()
  await expect(page.locator('#dashSkylineToolLegend')).toContainText('Claude')
  await page.locator('[data-view="2d"]').click()
  await page.locator('[data-view="3d"]').click()
  await expect(page.locator('[data-color=tool]')).toHaveAttribute('aria-pressed','true')
  expect(await page.evaluate(()=>(window as any).calls.filter((v:any)=>v.command==='dashboard_snapshot').length)).toBe(1)
})
