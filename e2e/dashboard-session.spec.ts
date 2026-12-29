import { test, expect, type Page } from '@playwright/test'
import { monitorFixture } from './monitor-fixture'

test.use({viewport:{width:1180,height:800}})

async function openUsage(page:Page) {
  await page.emulateMedia({reducedMotion:'reduce'})
  await page.addInitScript(monitorFixture)
  await page.goto('/#dashboard')
  await expect(page.locator('#dashHeroTokens')).toHaveText('108,649,564')
}

test('会话组只读详情一次，迟到的旧成员不能覆盖新成员，构成来自全部 53 条记录',async({page})=>{
  await openUsage(page)
  await page.evaluate(()=>{
    const h=window as any
    const original=h.__TAURI_INTERNALS__.invoke
    const calls:any[]=h.detailCalls=[]
    h.__TAURI_INTERNALS__.invoke=async(command:string,args:any)=>{
      if(command!=='dashboard_session')return original(command,args)
      calls.push(args)
      if(calls.length===1) {
        await new Promise(resolve=>{h.releaseDetail=()=>resolve(null)})
        return {totals:{total:2000,output:11},breakdown:{uncached:1989,read:0,write:0}}
      }
      return {
        totals:{total:5300,output:1060},breakdown:{uncached:4240,read:0,write:0},
        records:Array.from({length:50},()=>({total:100,input:80,output:20})),
      }
    }
  })
  const drawer=page.locator('#dashDrawer')
  const calls=()=>page.evaluate(()=>(window as any).detailCalls)
  await page.locator('#dashWorkPanel [data-session-key]').filter({hasText:'读取 docs/iteration-plan'}).click()
  await expect(drawer.locator('.dash-drawer-member-row')).toHaveCount(3)
  expect(await calls()).toHaveLength(0)
  await drawer.locator('.dash-drawer-member-row').nth(1).click()
  await expect.poll(calls).toHaveLength(1)
  await drawer.locator('[data-drawer-back]').click()
  await drawer.locator('.dash-drawer-member-row').nth(2).click()
  await expect(drawer.locator('#dashDrawerTitle')).toHaveText('核对工作区')
  const parts=drawer.locator('.dash-component')
  await expect(parts.filter({hasText:'输入'})).toContainText('4240')
  await expect(parts.filter({hasText:'输出'})).toContainText('1060')
  await page.evaluate(async()=>{
    ;(window as any).releaseDetail()
    await new Promise(requestAnimationFrame)
  })
  await expect(parts.filter({hasText:'输入'})).toContainText('4240')
  await expect(drawer).not.toContainText('1989')
  expect((await calls()).map((item:any)=>item.filter)).toMatchObject([
    {provider:'codex',session_key:'4'.repeat(64),record_page:0},
    {provider:'codex',session_key:'5'.repeat(64),record_page:0},
  ])
})

test('同名会话按工具和完整标识独立打开，不能按显示标题合并',async({page})=>{
  await openUsage(page)
  const ids=['a'.repeat(63)+'1','a'.repeat(63)+'2','a'.repeat(63)+'3']
  await page.evaluate(ids=>{
    const h=window as any
    const src=h.snapshot.groups[0]
    h.snapshot.groups=ids.map((id,i)=>({...src,project:'Demo',model:'m'+i,session:id,
      provider:i===2?'claude':'codex',input:(i+1)*100,output:0,read:0,write:0,at:Date.now()-1000*i}))
    for(const id of ids){
      h.snapshot.live[id]={turnEnded:true}
      h.snapshot.titles[id]='同名记录'
    }
    h.send('dashboard-usage')
  },ids)
  await expect(page.locator('#dashHeroTokens')).toHaveText('600')
  const rows=page.locator('#dashWorkPanel .dash-session-row').filter({hasText:'同名记录'})
  await expect(rows).toHaveCount(3)
  for(let i=0;i<3;i++){
    await rows.nth(i).click()
    await expect(page.locator('#dashDrawerTitle')).toHaveText('同名记录')
    await page.locator('#dashDrawerClose').click()
  }
  const requests=await page.evaluate(()=>(window as any).calls.filter((x:any)=>x.command==='dashboard_session').map((x:any)=>x.args.filter))
  expect(requests.map((r:any)=>r.provider+':'+r.session_key).sort()).toEqual(['codex:'+ids[0],'codex:'+ids[1],'claude:'+ids[2]].sort())
})

test('跨日续聊只恢复活动状态，前一天费用不转入今天，未来时间和已归档记录不复活',async({page})=>{
  await page.clock.setFixedTime(new Date('2026-12-26T04:00:00Z'))
  await openUsage(page)
  const changes=await page.evaluate(()=>{
    const h=window as any
    const {groups,live}=h.snapshot
    const before=groups[0].priced_usd
    groups[0].day='2026-12-25'
    groups[0].at=Date.now()-86400000
    Object.assign(live[groups[0].session],{turnEnded:false,lastActivityMs:Date.now()-3000})
    groups[2].at=Date.now()-1800000
    Object.assign(live[groups[2].session],{turnEnded:false,lastActivityMs:Date.now()+60000})
    Object.assign(live[groups[1].session],{turnEnded:false,archived:true,lastActivityMs:Date.now()})
    h.send('dashboard-usage')
    return {before,yesterday:groups.filter((g:any)=>g.day==='2026-12-25').reduce((n:number,g:any)=>n+g.priced_usd,0)}
  })
  await expect(page.locator('#dashHeroTokens')).toHaveText('5,804,000')
  await expect(page.locator('#dashHeroCost')).toContainText('$4.47')
  const state=await page.evaluate(async()=>{
    const h=window as any
    const stats=await h.tokenMonitor.getStats()
    const key='codex:'+h.snapshot.groups[0].session
    return {
      old:stats.periods.yesterday.sessions[key].totalTokens,
      cost:stats.periods.yesterday.costUsd,
      today:stats.periods.today.sessions[key]?.totalTokens??0,
      recent:stats.periods.month.sessions[key].lastUsedAt,
    }
  })
  expect(state).toMatchObject({old:102845564,today:0,recent:'2026-12-26T03:59:57.000Z'})
  expect(state.cost).toBeCloseTo(changes.yesterday,6)
  expect(changes.before).toBe(51.5)
  await expect(page.locator('.topo-node--endpoint.is-active')).toHaveCount(1)
})

test('连续修改大窗偏好时，第二项保存失败只回滚该项，重开沿用已保存值',async({page})=>{
  await openUsage(page)
  await page.locator('#dashSettingsTrigger').click()
  const velocity=page.locator('#dashShowVelocity')
  const quotas=page.locator('#dashShowQuotas')
  const options=()=>page.evaluate(()=>(window as any).calls.filter((x:any)=>x.command==='save_dashboard_settings').map((x:any)=>x.args.options))
  await velocity.uncheck()
  await expect.poll(options).toHaveLength(1)
  await expect(page.locator('#dashVelocity')).toBeHidden()
  await page.evaluate(()=>{(window as any).failSave=true})
  await quotas.click()
  await expect(page.locator('#dashSettingsError')).toBeVisible()
  await expect(quotas).toBeChecked()
  await expect(velocity).not.toBeChecked()
  await expect(page.locator('#dashQuotasCard')).toBeVisible()
  expect(await options()).toMatchObject([
    {show_velocity:false,show_quotas:true},
    {show_velocity:false,show_quotas:false},
  ])
  await page.reload()
  await expect(page.locator('#dashHeroTokens')).toHaveText('108,649,564')
  await expect(page.locator('#dashVelocity')).toBeHidden()
  await expect(page.locator('#dashQuotasCard')).toBeVisible()
  expect(await options()).toHaveLength(0)
})

test('运行、等待、结束、空闲按状态排序，十分钟边界和不足半格的上下文与日志一致',async({page})=>{
  await page.clock.install({time:new Date('2026-12-26T04:00:00Z')})
  await page.clock.pauseAt(new Date('2026-12-26T04:01:00Z'))
  await openUsage(page)
  await page.evaluate(()=>{
    const h=window as any
    const source=h.snapshot.groups[0]
    h.snapshot.groups=['刚结束','已归档','等输入','仍在运行','刚满十分钟','已经超时'].map((name,i)=>{
      const session=String(i).repeat(64)
      h.snapshot.titles[session]=name
      h.snapshot.live[session]={turnEnded:i===0,archived:i===1,waitingForInput:i===2,
        contextTokens:405,contextWindow:1000}
      return {...source,session,at:Date.now()-[900,100,3000,460000,600000,600001][i],input:100,output:0,read:0,write:0}
    })
    h.send('dashboard-usage')
  })
  await expect(page.locator('#dashHeroTokens')).toHaveText('600')
  const rows=page.locator('#dashWorkPanel .dash-session-row')
  await expect(rows.locator('.dash-session-title-text')).toHaveText(['仍在运行','刚满十分钟','等输入','刚结束','已归档','已经超时'])
  await expect(rows.nth(2)).toHaveClass(/state-waiting/)
  await expect(rows.nth(3)).toHaveClass(/state-ended/)
  await expect(rows.nth(4)).toHaveClass(/state-idle/)
  await expect(rows.nth(0).locator('.home-session-context')).toContainText('40%')
  await expect(rows.nth(4).locator('.home-session-context')).toHaveCount(0)
  await page.clock.runFor(1100)
  await expect(rows.locator('.dash-session-title-text')).toHaveText(['仍在运行','等输入','刚结束','已归档','刚满十分钟','已经超时'])
  expect(await page.evaluate(()=>(window as any).calls.filter((x:any)=>x.command==='dashboard_snapshot').length)).toBe(2)
})

test('用量条展示精确构成，归因联动会话和模型，成员返回时恢复键盘焦点',async({page})=>{
  await openUsage(page)
  const tip=page.locator('#dashTooltip')
  await page.locator('#dashHeroRibbon .dash-ribbon-seg').first().hover()
  await expect(tip).toContainText('Codex')
  await expect(tip).toContainText('1.09亿')
  const anatomy=page.locator('#dashHeroAnatomy')
  await anatomy.focus()
  await expect(tip).toContainText('1,484,152')
  await expect(tip).toContainText('107,050,788')
  await expect(tip).toContainText('114,624')
  await page.keyboard.press('Escape')
  await expect(tip).not.toBeVisible()
  const client=page.locator('[data-bd-kind=client][data-bd-id=codex]')
  await client.hover()
  await expect(page.locator('[data-bd-kind=model].is-linked')).toHaveCount(2)
  await expect(page.locator('#dashWorkPanel .dash-session-row.is-linked')).toHaveCount(3)
  await client.click()
  const drawer=page.locator('#dashDrawer')
  await drawer.locator('[data-related-kind=model][data-related-id="gpt-6.3-astra"]').click()
  await expect(page.locator('#dashDrawerTitle')).toHaveText('gpt-6.3-astra')
  await drawer.locator('[data-related-session]').first().click()
  const child=drawer.locator('[data-drawer-member-idx="1"]')
  await child.press('Enter')
  await drawer.locator('[data-drawer-back]').press('Enter')
  await expect(child).toBeFocused()
  await page.keyboard.press('Escape')
  await page.locator('.topo-node--hub').first().click()
  await drawer.locator('[data-workspace-axis=model]').click()
  await expect(drawer).toContainText('gpt-6.3-astra')
  await expect(drawer).toContainText('codex-auto-review')
})
