import { defineConfig } from "@playwright/test";

const port = process.env.PLAYWRIGHT_LIVE_PORT || "4174";
const baseURL = process.env.PLAYWRIGHT_BASE_URL || `http://127.0.0.1:${port}`;
const isExternalBaseUrl = Boolean(process.env.PLAYWRIGHT_BASE_URL);
const apiPort = process.env.PLAYWRIGHT_API_PORT || "8787";
const apiURL = process.env.PLAYWRIGHT_API_URL || `http://127.0.0.1:${apiPort}`;
const useLocalApi = !isExternalBaseUrl && !process.env.PLAYWRIGHT_API_URL;

const webServers = [];
if (useLocalApi) {
  webServers.push({
    command: `cd ../api && bunx wrangler dev --ip 127.0.0.1 --port ${apiPort} --inspector-port 0`,
    url: `http://127.0.0.1:${apiPort}/v1/health`,
    reuseExistingServer: !process.env.CI,
    timeout: 120_000,
    stdout: "pipe",
  });
}
if (!isExternalBaseUrl) {
  webServers.push({
    command: `VITE_API_URL=${apiURL} bun run dev -- --host 127.0.0.1 --port ${port} --strictPort`,
    url: `http://127.0.0.1:${port}`,
    reuseExistingServer: !process.env.CI,
    timeout: 120_000,
    stdout: "pipe",
  });
}

export default defineConfig({
  testDir: "./e2e/live",
  fullyParallel: false,
  forbidOnly: Boolean(process.env.CI),
  retries: process.env.CI ? 2 : 0,
  workers: 1,
  timeout: 60_000,
  reporter: process.env.CI ? [["html", { open: "never" }], ["list"]] : "list",
  use: {
    baseURL,
    headless: true,
    trace: "on-first-retry",
  },
  projects: [
    {
      name: "desktop-chromium",
      use: {
        browserName: "chromium",
        viewport: { width: 1440, height: 900 },
      },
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
  webServer: webServers.length > 0 ? webServers : undefined,
});
