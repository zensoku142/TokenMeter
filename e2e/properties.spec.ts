import { test, expect } from '@playwright/test'
import { activitySeries } from '../src/activity'
import { overviewCalendar, overviewCells, overviewSources } from '../src/overview'
import { railDock, railOutline, railPlacement } from '../src/railGeometry'

test('年历覆盖连续 365 个本地日期，跨年、闰日和首尾补位不改变各周期用量', () => {
  // 用 UTC 日期算术生成独立的公历序列，避开本地夏令时的长短日。
  for (const end of ['2024-02-29', '2025-01-01', '2026-03-10']) {
    for (let weekday = 0; weekday < 7; weekday++) {
      const key = (i: number) =>
        new Date(Date.parse(end) + (weekday + i) * 86400000).toISOString().slice(0, 10)
      const counts = Object.fromEntries(Array.from({ length: 377 }, (_, i) => [key(6 - i), i]))
      const { days, totals } = overviewCalendar(key(0), { codex: counts })
      expect(days).toHaveLength(371)
      expect(new Date(days[0].key).getUTCDay()).toBe(1)
      expect(days.filter((d) => !d.padding).map((d) => d.key)).toEqual(
        Array.from({ length: 365 }, (_, i) => key(i - 364)),
      )
      expect(days.filter((d) => d.padding).every((d) => d.value == null)).toBe(true)
      for (const { span, total } of totals) expect(total).toBe(6 * span + (span * (span - 1)) / 2)
      const weeks = overviewCells(days, 'week').filter((_, i) => i % 7 === 0)
      const year = totals[3].total
      expect(weeks.reduce((sum, week) => sum + week.value!, 0)).toBe(year)
      expect(overviewCells(days, 'total').at(-1)?.value).toBe(year)
    }
  }
})

test('账单零值覆盖 Harness 同日读数，缺失日才补齐，空来源不回退到全平台', () => {
  const today = '2024-03-01'
  const days = {
    dsh: { [today]: 7, '2024-02-29': 3 },
    deepseek: { [today]: 0 },
    codex: { [today]: 5 },
  }
  const sources = overviewSources(days)
  expect(overviewSources(sources)).toEqual(sources)
  expect(days.dsh[today]).toBe(7)
  for (const [id, sums] of [
    ['', [5, 8, 8, 8]],
    ['deepseek', [0, 3, 3, 3]],
    ['missing', [undefined, undefined, undefined, undefined]],
  ] as const) {
    expect(overviewCalendar(today, sources, id).totals.map((r) => r.total)).toEqual(sums)
  }
})

test('分时粒度和输入顺序不改变用量或单模型加权均速', () => {
  const rows = Array.from({ length: 1440 }, (_, minute) => ({
    minute,
    at: (minute - 720) * 60000,
    model: minute % 2 ? 'one' : 'two',
    read: minute % 37,
    miss: minute % 11,
    output: 199 + (minute % 101),
    cost: minute % 3 ? (minute % 19) / 100 : null,
    duration: [999, 1000, 2210, 3600000, 3600001, null, 2000][minute % 7],
    first: [0, 1000, -1, 3600001, null][minute % 5],
  }))
  const baseline = activitySeries(rows, 1)
  const total = rows.reduce((sum, r) => sum + r.read + r.miss + r.output, 0)
  const cost = rows.reduce((sum, r) => sum + (r.cost ?? 0), 0)
  const reversed = [...rows].reverse()
  for (let interval = 1; interval <= 60; interval++) {
    const data = activitySeries(reversed, interval)
    expect(data.total).toBe(total)
    expect(data.points.reduce((sum, p) => sum + p.total, 0)).toBe(total)
    expect(data.points.reduce((sum, p) => sum + (p.cost ?? 0), 0)).toBeCloseTo(cost, 9)
    expect(data.rate).toBe(baseline.rate)
    expect(data.models.map((m) => m.name).sort()).toEqual(['one', 'two'])
    for (const m of data.models) {
      const requests = rows.filter(
        (r) =>
          r.model === m.name &&
          r.output >= 200 &&
          r.duration != null &&
          r.duration >= 1000 &&
          r.duration <= 3600000,
      )
      const avg =
        (1000 * requests.reduce((sum, r) => sum + r.output, 0)) /
        requests.reduce((sum, r) => sum + r.duration!, 0)
      expect(m.avg).toBeCloseTo(avg, 10)
      expect(m.peak).toBeGreaterThanOrEqual(m.avg)
      const last = new Map(requests.map((r) => [r.minute - (r.minute % interval), r]))
      expect(m.points.map((p) => [p.minute, p.at, p.speed, p.first])).toEqual(
        [...last].map(([minute, r]) => [
          minute,
          r.at,
          (r.output * 1000) / r.duration!,
          r.first != null && r.first >= 0 && r.first <= r.duration! ? r.first : null,
        ]),
      )
    }
  }
})

test('细环贴顶后保持在工作区内，拖出阈值恢复竖排', () => {
  const area = { position: { x: -1920, y: -120 }, size: { width: 1920, height: 1080 } }
  const left = railOutline(78, 346, 'left')
  expect(railOutline(346, 78, 'top')).toEqual(left.map(([x, y]) => [y, x]))
  for (const scale of [1, 1.25, 1.5, 1.75, 2]) {
    const y = area.position.y + 20 * scale
    for (const x of [-1930, -960, -30]) {
      for (const count of [1, 5, 45]) {
        const r = railPlacement(area, scale, { x, y }, 58, 58, count)
        expect(r).toMatchObject({ edge: 'top', y: -120, height: Math.round(78 * scale) })
        expect(r.x).toBeGreaterThanOrEqual(-1920)
        expect(r.x + r.width).toBeLessThanOrEqual(0)
        expect(railPlacement(area, scale, r, r.width, 58, count)).toEqual(r)
        const free = railPlacement(area, scale, { x: -960, y: y + 1 }, r.width, 58, count, {
          fromHorizontal: true,
          x: 29,
          y: 39,
          height: r.height,
        })
        expect(free).toMatchObject({ edge: '', width: Math.round(58 * scale), y: y + 1 })
      }
    }
  }
})

test('细环从顶部横排拖回左右两侧时按抓取点吸附', () => {
  const area = { position: { x: 0, y: 0 }, size: { width: 1920, height: 1080 } }
  const top = railPlacement(area, 1, { x: 1862, y: 10 }, 58, 58, 5)
  const drag = { fromHorizontal: true, x: top.width / 2, y: 39, height: top.height }
  const drop = (x: number) => railPlacement(area, 1, { x, y: 100 }, top.width, 58, 5, drag)
  expect(drop(30 - drag.x)).toMatchObject({ edge: 'left', x: 0, width: 58 })
  expect(drop(1890 - drag.x)).toMatchObject({ edge: 'right', x: 1862, width: 58 })
  expect(drop(top.x)).toMatchObject({ edge: '', x: top.x + drag.x - 29, width: 58 })
})

test('从设置选择停靠边后居中，重复选择和恢复位置时保持方向', () => {
  const area = { position: { x: -1920, y: -120 }, size: { width: 1920, height: 1080 } }
  for (const scale of [1, 1.25, 1.5, 1.75, 2]) {
    for (const count of [1, 5, 45]) {
      for (const edge of ['left', 'right', 'top', 'bottom', ''] as const) {
        const r = railDock(area, scale, 58, count, edge)
        expect(r.edge).toBe(edge)
        const x = edge === 'left' ? -1920 : edge === 'right' ? -r.width : -960 - r.width / 2
        const y = edge === 'top' ? -120 : edge === 'bottom' ? 960 - r.height : 420 - r.height / 2
        expect(r.x).toBe(Math.round(x))
        expect(r.y).toBe(Math.round(y))
        expect(railPlacement(area, scale, r, r.width, 58, count)).toEqual(r)
        const changed = railPlacement(area, scale, r, r.width, 120, count + 1)
        expect(changed.edge).toBe(edge)
        if (edge === 'bottom') expect(changed.y + changed.height).toBe(960)
      }
    }
  }
})

test('拖到下沿横排，拖离底边或改为贴顶时按当前窗口判断', () => {
  const area = { position: { x: -1920, y: -120 }, size: { width: 1920, height: 1080 } }
  expect(railOutline(346, 78, 'bottom')).toEqual(
    railOutline(78, 346, 'right').map(([x, y]) => [y, x]),
  )
  for (const scale of [1, 1.25, 1.5, 1.75, 2]) {
    const free = railDock(area, scale, 58, 5, '')
    const drag = { x: 29, y: 39, fromHorizontal: false, height: free.height }
    const y = 960 - drag.height - 20 * scale
    const place = (y: number) => railPlacement(area, scale, { x: -960, y }, free.width, 58, 5, drag)
    expect(place(y - 1).edge).toBe('')
    const r = place(y)
    expect(r).toMatchObject({ edge: 'bottom', height: Math.round(78 * scale), y: 960 - r.height })
    const move = (y: number) =>
      railPlacement(area, scale, { x: r.x, y }, r.width, 58, 5, {
        x: 173,
        y: 39,
        fromHorizontal: true,
        height: r.height,
      })
    expect(move(r.y - 20 * scale).edge).toBe('bottom')
    expect(move(r.y - 20 * scale - 1).edge).toBe('')
    expect(move(-120)).toEqual({ ...r, y: -120, edge: 'top' })
    const long = railDock(area, scale, 58, 45, 'left')
    const grip = { ...drag, y: long.height / (2 * scale), height: long.height }
    const drop = (y: number) =>
      railPlacement(area, scale, { x: -960, y }, long.width, 58, 45, grip)
    expect(drop(long.y).edge).toBe('')
    expect(drop(960 - long.height / 2)).toMatchObject({ edge: 'bottom', x: -1920, width: 1920 })
  }
})

test('细环在负坐标屏幕、不同缩放和宽度下吸附后位置稳定，左右轮廓镜像', () => {
  for (const w of [40, 41, 58, 88, 120]) {
    const right = railOutline(w, 200, 'right')
    expect(railOutline(w, 200, 'left')).toEqual(right.map(([x, y]) => [1 - x, y]))
    for (const scale of [1, 1.25, 1.5, 1.75, 2]) {
      for (const left of [-1920, 0, 1920]) {
        const area = { position: { x: left, y: -120 }, size: { width: 1920, height: 1080 } }
        const pixels = Math.round(w * scale)
        for (const x of [
          left - 30,
          left + 20 * scale,
          left + 20 * scale + 1,
          left + 600,
          left + 1920 - pixels - 20 * scale,
          left + 1930,
        ]) {
          for (const count of [1, 5, 45]) {
            const r = railPlacement(area, scale, { x, y: 920 }, pixels, w, count)
            const end = left + 1920 - r.width
            if (r.x < left || r.x > end || r.y < -120 || r.y + r.height > 960)
              throw Error(JSON.stringify(r))
            expect(railPlacement(area, scale, r, r.width, w, count)).toEqual(r)
            expect(r.edge).toBe(x <= left + 20 * scale ? 'left' : x >= end - 20 * scale ? 'right' : '')
          }
        }
      }
    }
  }
})
