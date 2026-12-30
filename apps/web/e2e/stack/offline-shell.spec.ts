import type { Page } from "@playwright/test";
import { expect, openForecast, test } from "./test";

test.use({ serviceWorkers: "allow" });

/** Waits until the worker controls the page and has saved it with every script and style it used. */
async function waitUntilSaved(page: Page): Promise<void> {
  await page.evaluate(async () => {
    await navigator.serviceWorker.ready;
  });
  await expect
    .poll(() => page.evaluate(() => navigator.serviceWorker.controller !== null))
    .toBe(true);
  await expect
    .poll(() =>
      page.evaluate(async () => {
        const assets = performance
          .getEntriesByType("resource")
          .map(({ name }) => name)
          .filter((name) => name.startsWith(`${window.location.origin}/assets/`));
        const missing: string[] = [];
        for (const url of [window.location.href, ...assets]) {
          if (!(await caches.match(url, { ignoreVary: true }))) missing.push(url);
        }
        return missing;
      }),
    )
    .toEqual([]);
}

test("a forecast seen before opens without a connection, and other pages list it", async ({
  page,
  context,
}) => {
  await openForecast(page, "alta", "Alta Ski Area");
  await waitUntilSaved(page);

  await context.setOffline(true);
  await page.reload();
  await expect(page.getByRole("heading", { level: 1, name: "Alta Ski Area" })).toBeVisible();
  // Only the running app shows this, so the saved scripts loaded too
  await expect(page.getByTestId("offline-status-indicator")).toContainText("Offline");
  await expect(page.getByText("7-Day Snowfall Outlook")).toBeVisible();

  await page.goto("/forecast/snowbird");
  await expect(page.getByRole("heading", { level: 1, name: "No connection" })).toBeVisible();
  await page.getByRole("link", { name: "Alta", exact: true }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Alta Ski Area" })).toBeVisible();

  await context.setOffline(false);
  await openForecast(page, "snowbird", "Snowbird");
  await expect(page.getByTestId("offline-status-indicator")).toHaveCount(0);
});

test("the site links a manifest that the browser can read", async ({ page, request }) => {
  await page.goto("/about");
  const href = await page.locator('link[rel="manifest"]').getAttribute("href");
  expect(href).toBe("/manifest.webmanifest");
  const response = await request.get(href!);
  expect(response.status()).toBe(200);
  expect(await response.json()).toMatchObject({ short_name: "Cirque", start_url: "/" });
});
