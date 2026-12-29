import { defineConfig } from '@playwright/test'

export default defineConfig({
  testDir: 'e2e',
  outputDir: 'build/e2e',
  workers: 1,
  timeout: 60_000,
  reporter: 'line',
  use: {
    baseURL: 'http://127.0.0.1:1420',
    // 回放同一份快照时，浏览器和测试进程应使用同一个本地日；跨时区用例仍可单独指定。
    timezoneId: Intl.DateTimeFormat().resolvedOptions().timeZone,
    ...(process.env.TOKENMETER_TEST_WEBKIT === '1' ? { browserName: 'webkit' as const } : { channel: 'chrome' }),
    viewport: { width: 460, height: 612 },
  },
  // 冷启动只等待 Vite 就绪。页面和交互使用各自原有的验收时限。
  webServer: { command: 'npm run dev', url: 'http://127.0.0.1:1420', reuseExistingServer: false, timeout: 210_000 },
})
