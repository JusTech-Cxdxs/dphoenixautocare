import { defineConfig, devices } from '@playwright/test';

/**
 * The speed measurements (scripts/perf/README.md): one worker, one request at a time, so every query in the
 * portal's log between two marks belongs to the request being measured.
 */
export default defineConfig({
  testDir: '.',
  testMatch: /.*\.perf\.ts/,
  timeout: 40 * 60_000,
  expect: { timeout: 15_000 },
  workers: 1,
  retries: 0,
  reporter: [['list']],
  use: {
    baseURL: process.env.E2E_BASE_URL ?? 'http://localhost:3001',
    actionTimeout: 30_000,
    navigationTimeout: 60_000,
    ...(process.env.PW_CHROMIUM ? { launchOptions: { executablePath: process.env.PW_CHROMIUM } } : {}),
  },
  projects: [{ name: 'desktop', use: { ...devices['Desktop Chrome'], viewport: { width: 1366, height: 860 } } }],
});
