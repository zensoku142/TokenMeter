import { defineConfig } from '@playwright/test'

export default defineConfig({
  testDir: 'e2e',
  outputDir: 'build/e2e',
  workers: 1,
  timeout: 60_000,
  reporter: 'line',
  use: {
    baseURL: 'http://127.0.0.1:1420',
    ...(process.env.TOKENMETER_TEST_WEBKIT === '1' ? { browserName: 'webkit' as const } : { channel: 'chrome' }),
    viewport: { width: 460, height: 612 },
  },
  // 冷构建可能先准备固定版界面源码。只延长启动等待，不放宽任何用例或断言超时。
  webServer: { command: 'npm run dev', url: 'http://127.0.0.1:1420', reuseExistingServer: false, timeout: 210_000 },
})
