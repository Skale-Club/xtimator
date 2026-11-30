import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vitest/config'

const require = createRequire(import.meta.url)
const root = fileURLToPath(new URL('../../../../', import.meta.url))

export default defineConfig({
  root,
  envDir: false,
  plugins: [react()],
  test: {
    environment: 'jsdom',
    globals: true,
    maxWorkers: 1,
    include: ['docs/audits/prelaunch-2026-11-30/probes/*.probe.test.{ts,tsx}'],
    alias: {
      '@': root,
      'server-only': require.resolve('server-only').replace(/index\.js$/, 'empty.js'),
    },
  },
})
