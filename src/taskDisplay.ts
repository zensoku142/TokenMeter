import {
  CircleCheck,
  CircleStop,
  ClockAlert,
  ShieldQuestionMark,
  ShieldCheck,
  Timer,
  TriangleAlert,
} from '@lucide/vue'
import { t } from './i18n'
import type { Preferences, Task } from './types'

export function monitoredCount(monitor: Preferences['task_monitor']) {
  return (
    Number(!!monitor?.codex?.enabled) +
    Object.values(monitor?.sources ?? {}).filter((o) => o.enabled).length
  )
}

export function taskPlatform(task: Task) {
  return (
    task.platform ||
    (task.provider === 'dsh'
      ? 'DeepSeek Harness'
      : task.provider && task.provider !== 'codex'
        ? task.provider
        : 'Codex')
  )
}

export const states = {
  running: ['运行中', Timer],
  approval: ['已请求审批', ShieldQuestionMark],
  reviewing: ['自动审核中', ShieldCheck],
  completed: ['已完成', CircleCheck],
  failed: ['任务失败', TriangleAlert],
  interrupted: ['已中断', CircleStop],
  stale: ['状态未知', ClockAlert],
} as const

export function activeTask(task: Task) {
  return ['running', 'approval', 'reviewing'].includes(task.state)
}

export function taskTitle(task: Task) {
  return (
    task.title || (task.project || taskPlatform(task)) + ' · #' + (task.session_key || task.id).slice(-5)
  )
}

export function recentTool(task: Task) {
  const labels: Record<string, string> = {
    shell: '运行命令',
    edit: '编辑文件',
    read: '读取文件',
    search: '搜索',
    mcp: 'MCP',
    other: '调用工具',
  }
  return t(labels[task.tool || task.operation || ''] || '')
}

export function activeSessions(rows: Task[]) {
  // 同项目可以有多条会话；同会话只显示最新一轮，不累加累计 Token。
  const newest = new Map<string, Task>()
  for (const row of rows) {
    const key = (row.provider || 'codex') + ':' + (row.session_key || row.id)
    const old = newest.get(key)
    if (!old || (row.started || row.updated) > (old.started || old.updated)) newest.set(key, row)
  }
  // 先合并再筛选，避免同一会话结束后旧轮次又显示为运行中。
  const order = (r: Task) => (r.state === 'approval' ? 0 : 1)
  // 同类会话按开始时间排，避免并行工具每次更新都把行挪到鼠标下面。
  return Array.from(newest.values())
    .filter(activeTask)
    .sort(
      (a, b) =>
        order(a) - order(b) ||
        (a.started || a.updated) - (b.started || b.updated) ||
        a.id.localeCompare(b.id),
    )
}
