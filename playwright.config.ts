import { defineConfig } from '@playwright/test'

export default defineConfig({
  testDir: 'e2e',
  outputDir: 'build/e2e',
  workers: 1,
  timeout: 60_000,
  reporter: 'line',
  use: { baseURL: 'http://127.0.0.1:1420', channel: 'chrome', viewport: { width: 460, height: 612 } },
  webServer: { command: 'npm run dev', url: 'http://127.0.0.1:1420', reuseExistingServer: false },
})
