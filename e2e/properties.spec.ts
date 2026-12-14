import { test, expect } from '@playwright/test'
import { activitySeries } from '../src/activity'
import { railOutline, railPlacement } from '../src/railGeometry'

test('分时粒度和输入顺序不改变用量或单模型加权均速', () => {
  const rows = Array.from({ length: 1440 }, (_, minute) => ({
    minute,
    at: minute * 60000,
    model: minute % 2 ? 'one' : 'two',
    read: minute % 37,
    miss: minute % 11,
    output: 199 + (minute % 101),
    duration: [999, 1000, 2210, 3600000, 3600001, null, 2000][minute % 7],
  }))
  const baseline = activitySeries(rows, 1)
  const total = rows.reduce((sum, r) => sum + r.read + r.miss + r.output, 0)
  const reversed = [...rows].reverse()
  for (let interval = 1; interval <= 60; interval++) {
    const data = activitySeries(reversed, interval)
    expect(data.total).toBe(total)
    expect(data.points.reduce((sum, p) => sum + p.total, 0)).toBe(total)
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
      const last = new Map(requests.map((r) => [r.minute - (r.minute % interval), r.at]))
      expect(m.points.map((p) => [p.minute, p.at])).toEqual([...last])
    }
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
          for (const content of [70, 300, 3000]) {
            const r = railPlacement(area, scale, { x, y: 920 }, pixels, w, content)
            const end = left + 1920 - r.width
            if (r.x < left || r.x > end || r.y < -120 || r.y + r.height > 960)
              throw Error(JSON.stringify(r))
            expect(railPlacement(area, scale, r, r.width, w, content)).toEqual(r)
            expect(r.edge).toBe(x <= left + 20 * scale ? 'left' : x >= end - 20 * scale ? 'right' : '')
          }
        }
      }
    }
  }
})
