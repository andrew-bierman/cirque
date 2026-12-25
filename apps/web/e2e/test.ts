import { type Page, test as base, expect } from "@playwright/test";

export { expect };

export const isExternalBaseUrl = Boolean(process.env.PLAYWRIGHT_BASE_URL);

/**
 * Every spec imports `test` from here so each test also fails on:
 * - an uncaught page error, and
 * - an API or third-party request that no mock answered. On the dev server an unanswered
 *   /v1 request silently resolves to bundled fixtures, which would hide a missing mock.
 *
 * The guard sits on the context, so any `page.route` mock takes precedence over it.
 */
export const test = base.extend<{ pageGuard: void }>({
  pageGuard: [
    async ({ context, baseURL }, use) => {
      const pageErrors: Error[] = [];
      context.on("weberror", (webError) => {
        pageErrors.push(webError.error());
      });

      const unmockedRequests: string[] = [];
      if (!isExternalBaseUrl) {
        const appOrigin = new URL(baseURL ?? "").origin;
        await context.route(
          (url) =>
            url.protocol.startsWith("http") &&
            (url.origin !== appOrigin || url.pathname.startsWith("/v1/")),
          (route) => {
            unmockedRequests.push(`${route.request().method()} ${route.request().url()}`);
            return route.abort();
          },
        );
      }

      await use();

      expect(pageErrors).toEqual([]);
      expect(unmockedRequests, "Requests without a mock").toEqual([]);
    },
    { auto: true },
  ],
});

/**
 * Opens the Settings popover. The trigger is server-rendered, so a click can land before
 * hydration and do nothing; it is also a toggle, so only click again while still closed.
 */
export async function openSettings(page: Page) {
  const dialog = page.getByRole("dialog", { name: "Settings" });
  await expect(async () => {
    if (!(await dialog.isVisible())) {
      await page.getByRole("button", { name: "Settings" }).click();
    }
    await expect(dialog).toBeVisible({ timeout: 1_000 });
  }).toPass({ timeout: 15_000 });
  return dialog;
}
