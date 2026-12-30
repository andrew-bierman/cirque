import { defineConfig } from "@playwright/test";
import {
  API_PORT,
  API_URL,
  FEEDS_URL,
  STATE_DIR,
  WEB_PORT,
  WEB_URL,
} from "./e2e/stack/ports";

/**
 * Runs the built website against the real API Worker with local storage. Only the third-party feeds
 * are stubbed. The feeds and storage are shared, so tests run one at a time.
 */
const wranglerState = `--config wrangler.e2e.toml --local --persist-to ${STATE_DIR}/state`;

export default defineConfig({
  testDir: "./e2e/stack",
  outputDir: "./test-results/stack",
  fullyParallel: false,
  forbidOnly: Boolean(process.env.CI),
  retries: process.env.CI ? 1 : 0,
  workers: 1,
  timeout: 90_000,
  expect: { timeout: 15_000 },
  reporter: process.env.CI ? [["html", { open: "never" }], ["list"]] : "list",
  use: {
    baseURL: WEB_URL,
    headless: true,
    trace: "retain-on-failure",
    // Playwright cannot route requests that a service worker answers. offline-shell.spec.ts allows it.
    serviceWorkers: "block",
  },
  projects: [
    {
      name: "desktop-chromium",
      use: { browserName: "chromium", viewport: { width: 1440, height: 900 } },
    },
    {
      name: "mobile-chromium",
      use: {
        browserName: "chromium",
        viewport: { width: 390, height: 844 },
        isMobile: true,
        hasTouch: true,
      },
    },
  ],
  webServer: [
    {
      command: "bun e2e/stack/feeds.ts",
      url: `${FEEDS_URL}/health`,
      reuseExistingServer: false,
      timeout: 30_000,
    },
    {
      command: [
        `bun run wrangler d1 migrations apply DB ${wranglerState}`,
        `bun run wrangler dev ${wranglerState} --ip 127.0.0.1 --port ${API_PORT} --inspector-port 0 --var FEED_STUB_URL:${FEEDS_URL}`,
      ].join(" && "),
      cwd: "../api",
      url: `${API_URL}/v1/health`,
      reuseExistingServer: false,
      timeout: 180_000,
    },
    {
      command: [
        `bun run vite build --outDir ${STATE_DIR}/site --emptyOutDir`,
        `bun run vite preview --outDir ${STATE_DIR}/site --host 127.0.0.1 --port ${WEB_PORT} --strictPort`,
      ].join(" && "),
      url: `${WEB_URL}/about`,
      reuseExistingServer: false,
      env: { VITE_API_URL: API_URL },
      timeout: 300_000,
    },
  ],
});
