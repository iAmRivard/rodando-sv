import { defineConfig, devices } from '@playwright/test';

const baseURL = process.env.PLAYWRIGHT_BASE_URL ?? 'http://127.0.0.1:5173';
const useExternalServer = Boolean(process.env.PLAYWRIGHT_BASE_URL);
const realtimePort = process.env.PLAYWRIGHT_REALTIME_PORT ?? '3100';
const webServerEnvironment = {
  ...process.env,
  GUIDES_ENABLED: process.env.GUIDES_ENABLED ?? 'true',
  PORT: realtimePort,
  REALTIME_PROXY_TARGET: `http://127.0.0.1:${realtimePort}`,
};

export default defineConfig({
  testDir: './tests/e2e',
  timeout: 45_000,
  expect: { timeout: 15_000 },
  fullyParallel: false,
  retries: process.env.CI ? 1 : 0,
  workers: 1,
  reporter: process.env.CI ? [['line'], ['html', { open: 'never' }]] : 'list',
  use: {
    baseURL,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    video: 'retain-on-failure',
  },
  projects: [
    {
      name: 'mobile-chromium',
      use: {
        ...devices['Pixel 7'],
      },
    },
    {
      name: 'desktop-chromium',
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 1440, height: 900 },
      },
    },
  ],
  webServer: useExternalServer
    ? undefined
    : [
        {
          command: 'node --import tsx server/index.ts',
          url: `http://127.0.0.1:${realtimePort}/api/healthz`,
          env: webServerEnvironment,
          reuseExistingServer: !process.env.CI,
          timeout: 120_000,
          stdout: 'pipe',
          stderr: 'pipe',
        },
        {
          command: 'node node_modules/vite/bin/vite.js --host 0.0.0.0',
          url: baseURL,
          env: webServerEnvironment,
          reuseExistingServer: !process.env.CI,
          timeout: 120_000,
          stdout: 'pipe',
          stderr: 'pipe',
        },
      ],
});
