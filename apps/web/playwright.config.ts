import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { defineConfig } from "@playwright/test";

/**
 * Several checkouts of this repo can run E2E on one machine. A shared default port would let
 * a run attach to a server from another checkout, so each checkout path maps to its own port
 * (below the ephemeral range). CI has a single checkout and keeps 4173.
 */
function getDefaultPort(): string {
  if (process.env.CI) {
    return "4173";
  }
  const checkoutPath = fileURLToPath(new URL(".", import.meta.url));
  const hash = createHash("sha256").update(checkoutPath).digest().readUInt32BE(0);
  return String(20_000 + (hash % 10_000));
}

const port = process.env.PLAYWRIGHT_PORT || getDefaultPort();
const baseURL = process.env.PLAYWRIGHT_BASE_URL || `http://127.0.0.1:${port}`;
const isExternalBaseUrl = Boolean(process.env.PLAYWRIGHT_BASE_URL);

export default defineConfig({
  testDir: "./e2e",
  testIgnore: ["**/live/**", "**/stack/**"],
  fullyParallel: true,
  forbidOnly: Boolean(process.env.CI),
  retries: process.env.CI ? 2 : 0,
  workers: 1,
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
  webServer: isExternalBaseUrl
    ? undefined
    : {
        command: `bun run dev -- --host 127.0.0.1 --port ${port} --strictPort`,
        url: `http://127.0.0.1:${port}`,
        // An occupied port is an error, never a server to trust. Opt in to reuse only for a
        // dev server you started from this checkout.
        reuseExistingServer: process.env.PLAYWRIGHT_REUSE_SERVER === "1",
        // Override any shell or .env value: a configured API origin turns on SSR loaders,
        // which fetch on the server where the browser mocks cannot intercept.
        env: { VITE_API_URL: "" },
        timeout: 120_000,
      },
});
