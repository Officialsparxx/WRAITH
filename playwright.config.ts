import { defineConfig } from '@playwright/test';

const port = 1431;
const url = 'http://127.0.0.1:' + port;
export default defineConfig({
  testDir: './tests/e2e',
  outputDir: 'artifacts/browser/results',
  reporter: 'list',
  workers: 1,
  timeout: 45_000,
  expect: { timeout: 8_000 },
  use: {
    baseURL: url,
    channel:
      process.env.WRAITH_BROWSER_CHANNEL ?? (process.platform === 'win32' ? 'msedge' : undefined),
    viewport: { width: 1440, height: 940 },
    screenshot: 'only-on-failure',
    trace: 'retain-on-failure',
    launchOptions: { args: ['--enable-unsafe-swiftshader'] },
  },
  webServer: {
    command:
      'node node_modules/vite/bin/vite.js preview --host 127.0.0.1 --port ' +
      port +
      ' --strictPort',
    url,
    reuseExistingServer: false,
    timeout: 45_000,
  },
});
