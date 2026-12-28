/**
 * Playwright config for the Expo-web thin-loop suite.
 *
 * Three servers come up automatically:
 *   1. cmd/e2eserver — the real API on :8099, strict in-memory repos + real WS hub
 *   2. driver web export (apps/driver/dist) on :8091
 *   3. rider web export (apps/rider/dist) on :8092
 *
 * The two apps are served from *different origins* on purpose. Each app owns its
 * own session storage; sharing an origin would let one role's credentials
 * overwrite the other's and turn a cross-role bug into a false pass.
 *
 * Web builds are produced BEFORE Playwright runs by the root script:
 *   npm run build:apps        # npx expo export --platform web for both apps
 *   npm run test              # -> npm --prefix e2e test
 * This config only serves the resulting dist/ folders; it never builds them.
 */

import { defineConfig, devices } from '@playwright/test';

const API_PORT = Number(process.env.E2E_API_PORT ?? 8099);
const DRIVER_PORT = Number(process.env.E2E_DRIVER_PORT ?? 8091);
const RIDER_PORT = Number(process.env.E2E_RIDER_PORT ?? 8092);

const API_URL = `http://127.0.0.1:${API_PORT}`;
const DRIVER_URL = `http://127.0.0.1:${DRIVER_PORT}`;
const RIDER_URL = `http://127.0.0.1:${RIDER_PORT}`;

const REPO_ROOT = '..';

export default defineConfig({
  testDir: './specs',
  // Two app boots, a signup/login pair, a location push, a dispatch offer and
  // the trip state machine all happen on a real socket. Give them room without
  // hiding a genuine hang.
  timeout: 240_000,
  expect: { timeout: 20_000 },
  fullyParallel: false,
  // e2eserver holds in-memory state; a single worker keeps runs deterministic.
  workers: 1,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [['list'], ['html', { open: 'never' }]] : [['list']],

  use: {
    baseURL: DRIVER_URL,
    // The map + sheet need vertical room for the route and the receipt actions.
    viewport: { width: 1280, height: 1000 },
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    video: 'retain-on-failure',
  },

  projects: [
    {
      name: 'edge',
      use: {
        ...devices['Desktop Edge'],
        // Use the Edge installed on the machine, not a downloaded Chromium.
        channel: 'msedge',
      },
    },
  ],

  webServer: [
    {
      command: `go run ./cmd/e2eserver -addr :${API_PORT}`,
      cwd: REPO_ROOT,
      url: `${API_URL}/health`,
      reuseExistingServer: !process.env.CI,
      timeout: 120_000,
      stdout: 'pipe',
      stderr: 'pipe',
    },
    {
      // No cwd override: webServer runs from this config's directory (e2e/),
      // where http-server is installed. The path is relative to e2e/ on purpose.
      command: `npx http-server ../apps/driver/dist -p ${DRIVER_PORT} -c-1 --silent`,
      url: DRIVER_URL,
      reuseExistingServer: !process.env.CI,
      timeout: 60_000,
    },
    {
      command: `npx http-server ../apps/rider/dist -p ${RIDER_PORT} -c-1 --silent`,
      url: RIDER_URL,
      reuseExistingServer: !process.env.CI,
      timeout: 60_000,
    },
  ],
});

export { API_URL, DRIVER_URL, RIDER_URL };
