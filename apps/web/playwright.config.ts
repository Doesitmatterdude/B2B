import { defineConfig, devices } from '@playwright/test';

/**
 * Playwright configuration for the BLS web app end-to-end suite (design
 * "Testing Strategy → End-to-End Tests").
 *
 * The suite drives BOTH experiences served by the single React app:
 *  - the desktop Admin portal (chromium / desktop viewport), and
 *  - the worker PWA (chromium / mobile viewport — Pixel 5), since field workers
 *    operate the count flows one-handed on a phone.
 *
 * Everything is environment-driven so the same specs run unchanged locally and
 * in CI against a real, running stack:
 *  - `E2E_BASE_URL`        the app origin under test (default vite preview :4173).
 *  - `VITE_API_BASE_URL`   the API origin the built app talks to; forwarded to
 *                          the dev/preview web server so the SPA points at the
 *                          live API brought up in CI (defaults to `/api` so the
 *                          nginx proxy / dev proxy handles routing).
 *  - `E2E_WEB_COMMAND`     overrides how the web server is started (preview by
 *                          default; set to the dev server when iterating).
 *  - `E2E_NO_WEB_SERVER`   set to skip the managed web server entirely and test
 *                          an already-running origin (e.g. the full nginx stack).
 *
 * These specs are written to run against the dev/preview server + a LIVE API and
 * are exercised in CI where the stack is brought up; they are not expected to
 * pass without that running stack.
 */
const BASE_URL = process.env.E2E_BASE_URL ?? 'http://localhost:4173';

/** How to launch the web server under test (a built preview by default). */
const WEB_COMMAND =
  process.env.E2E_WEB_COMMAND ??
  'pnpm --filter @bls/web preview --port 4173 --host 127.0.0.1';

/** Allow pointing the suite at an already-running origin (e.g. nginx stack). */
const USE_WEB_SERVER = process.env.E2E_NO_WEB_SERVER !== '1';

export default defineConfig({
  testDir: './e2e',
  // Stage flows are inherently sequential per worker; keep determinism in CI.
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  workers: process.env.CI ? 1 : undefined,
  reporter: process.env.CI
    ? [['html', { open: 'never' }], ['list']]
    : [['list']],
  timeout: 30_000,
  expect: { timeout: 10_000 },

  use: {
    baseURL: BASE_URL,
    // Capture a trace for the first retry only, per the workstream requirement.
    trace: 'on-first-retry',
    screenshot: 'only-on-failure',
    video: 'retain-on-failure',
  },

  projects: [
    {
      name: 'admin-chromium',
      testDir: './e2e/admin',
      use: { ...devices['Desktop Chrome'] },
    },
    {
      name: 'worker-mobile',
      testDir: './e2e/worker',
      // Mobile viewport for the worker PWA (touch-first, one-handed field use).
      use: { ...devices['Pixel 5'] },
    },
  ],

  webServer: USE_WEB_SERVER
    ? {
        command: WEB_COMMAND,
        url: BASE_URL,
        reuseExistingServer: !process.env.CI,
        timeout: 120_000,
        env: {
          // Forward the API origin so the built/served app targets the live API.
          VITE_API_BASE_URL: process.env.VITE_API_BASE_URL ?? '/api',
        },
      }
    : undefined,
});
