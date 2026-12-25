import AxeBuilder from "@axe-core/playwright";
import type { Page } from "@playwright/test";
import { getFixtureDashboard } from "../src/lib/fixtures";
import { installCirqueApiMocks } from "./api-mocks";
import { expect, isExternalBaseUrl, test } from "./test";

/** The storm count renders only from client-fetched data, so controls are hydrated once it shows. */
async function waitForLiveDashboard(page: Page) {
  await expect(page.getByText(/featured resorts · \d+ tracked · \d+ active/)).toBeVisible();
}

test.describe("Powder alerts", () => {
  test.skip(isExternalBaseUrl, "Requires deterministic mocked forecasts");

  test.beforeEach(async ({ page }) => {
    await installCirqueApiMocks(page);
    await page.goto("/dashboard");
    await waitForLiveDashboard(page);
  });

  test("creates a resort alert, persists it, toggles it, and deletes it", async ({ page }) => {
    const card = page.getByTestId("powder-alerts-card");
    const triggered = card.getByRole("list", { name: "Triggered powder alerts" });
    await expect(card.getByText(/No alerts yet/)).toBeVisible();

    await card.getByRole("button", { name: "Add alert" }).click();
    const form = card.getByRole("form", { name: "New powder alert" });
    await form.getByLabel("Resort").selectOption("alta");
    await form.getByRole("button", { name: "Save alert" }).click();
    await expect(form).toHaveCount(0);
    await expect(triggered.getByRole("link")).toHaveCount(1);
    await expect(triggered.getByRole("link", { name: /Alta Ski Area/ })).toBeVisible();

    await page.reload();
    await expect(triggered.getByRole("link", { name: /Alta Ski Area/ })).toBeVisible();

    await card.getByRole("checkbox", { name: /Alta Ski Area/ }).uncheck();
    await expect(triggered).toHaveCount(0);
    await expect(card.getByText("No forecasts meet your alerts right now.")).toBeVisible();

    await card.getByRole("button", { name: /Delete alert: Alta Ski Area/ }).click();
    await expect(card.getByText(/No alerts yet/)).toBeVisible();
    await page.reload();
    await waitForLiveDashboard(page);
    await expect(card.getByText(/No alerts yet/)).toBeVisible();
  });

  test("any-resort alert matches exactly the resorts over the chosen thresholds", async ({
    page,
  }) => {
    const expected = getFixtureDashboard().leaders.filter(
      (item) => item.snow24h.p50Cm >= 30 && item.powderScore >= 9,
    );
    expect(expected.length).toBeGreaterThan(0);

    const card = page.getByTestId("powder-alerts-card");
    await card.getByRole("button", { name: "Add alert" }).click();
    await card.getByLabel(/Minimum 24h snow/).fill("30");
    await card.getByLabel(/Minimum powder score/).fill("9");
    await card.getByRole("button", { name: "Save alert" }).click();

    const links = card.getByRole("list", { name: "Triggered powder alerts" }).getByRole("link");
    await expect(links).toHaveCount(expected.length);
    for (const item of expected) {
      await expect(links.filter({ hasText: item.name })).toHaveCount(1);
    }

    await links.filter({ hasText: "Alta Ski Area" }).click();
    await expect(page).toHaveURL(/\/forecast\/alta/);
  });

  test("card and form pass axe-core without horizontal overflow", async ({ page }) => {
    const card = page.getByTestId("powder-alerts-card");
    await card.getByRole("button", { name: "Add alert" }).click();
    await card.getByRole("button", { name: "Save alert" }).click();
    await card.getByRole("button", { name: "Add alert" }).click();

    const results = await new AxeBuilder({ page })
      .include('[data-testid="powder-alerts-card"]')
      .disableRules(["color-contrast"])
      .analyze();
    expect(results.violations).toEqual([]);
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1),
    ).toBe(true);
  });
});
