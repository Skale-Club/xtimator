import { defineConfig, devices } from '@playwright/test'

export default defineConfig({
  testDir: './tests/qa-drawers',
  fullyParallel: false, workers: 1, retries: 0, timeout: 30_000,
  reporter: 'list', outputDir: '.local/ui-explorer/drawer-results',
  use: { baseURL: 'http://127.0.0.1:5193', trace: 'retain-on-failure' },
  projects: [
    { name: 'chromium', use: { ...devices['Desktop Chrome'] } },
    { name: 'webkit', use: { ...devices['Desktop Safari'] } },
    { name: 'firefox', use: { ...devices['Desktop Firefox'] } },
  ],
  webServer: {
    command: 'node scripts/qa/drawer-motion-server.mjs', url: 'http://127.0.0.1:5193/ui-explorer/drawer-motion.html',
    timeout: 60_000, reuseExistingServer: !process.env.CI,
  },
})
