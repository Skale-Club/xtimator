import { defineConfig, devices } from '@playwright/test'

const firefoxExecutable = process.env.PLAYWRIGHT_I18N_FIREFOX_EXECUTABLE

export default defineConfig({
  testDir: './tests/i18n-browser',
  timeout: 90_000,
  workers: 1,
  forbidOnly: !!process.env.CI,
  reporter: 'list',
  use: {
    baseURL: process.env.PLAYWRIGHT_I18N_ORIGIN ?? (
      process.env.PLAYWRIGHT_I18N_PRODUCTION === '1' ? 'http://127.0.0.1:9642' : 'http://localhost:9641'
    ),
    trace: 'retain-on-failure',
  },
  projects: [
    { name: 'desktop-chromium', use: { ...devices['Desktop Chrome'] } },
    {
      name: 'desktop-firefox',
      use: {
        ...devices['Desktop Firefox'],
        ...(firefoxExecutable ? { launchOptions: { executablePath: firefoxExecutable } } : {}),
      },
    },
    { name: 'mobile-chrome', use: { ...devices['Pixel 7'] } },
    { name: 'mobile-safari', use: { ...devices['iPhone 13'] } },
  ],
})
