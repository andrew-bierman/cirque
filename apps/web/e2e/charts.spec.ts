import AxeBuilder from "@axe-core/playwright";
import type { Locator, Page } from "@playwright/test";
import { getFixtureAlerts, getFixtureForecast } from "../src/lib/fixtures";
import { installCirqueApiMocks } from "./api-mocks";
import { expect, isExternalBaseUrl, test } from "./test";

const TABS = [
  { name: "Model Spread", tables: ["Snowfall by model", "Snowfall forecast"] },
  { name: "Snowpack & SNOTEL", tables: [] },
  { name: "Wind & Advisories", tables: ["Wind and ridge gusts"] },
  {
    name: "Upper-Air Physics",
    tables: [
      "Temperature and wind chill",
      "Snow by elevation",
      "Snow-to-liquid ratio and water",
    ],
  },
];

async function openTab(page: Page, name: string) {
  const tab = page.getByRole("tab", { name });
  await tab.click();
  await expect(tab).toHaveAttribute("aria-selected", "true");
}

/** Opens a chart's table with the keyboard alone. */
async function openTable(page: Page, title: string): Promise<Locator> {
  const toggle = page.getByRole("button", { name: `Show data table: ${title}`, exact: true });
  await toggle.focus();
  await page.keyboard.press("Enter");
  const table = page.getByRole("table", { name: title, exact: true });
  await expect(table).toBeVisible();
  return table;
}

test.describe("charts without sight", () => {
  test.skip(isExternalBaseUrl, "Requires deterministic mocked /v1 responses");

  test.beforeEach(async ({ page }) => {
    await installCirqueApiMocks(page);
    // Every amber and red warning on one page
    const { alerts, ...rest } = getFixtureAlerts("alta");
    const [alert] = alerts;
    await page.route("**/v1/resorts/alta/alerts", (route) =>
      route.fulfill({
        json: {
          ...rest,
          alerts: [
            { ...alert, id: "severe", severity: "severe" },
            { ...alert, id: "moderate", severity: "moderate", event: "Wind Advisory" },
          ],
        },
      }),
    );
  });

  test("the snowfall label and table follow the horizon, and match the forecast", async ({
    page,
  }) => {
    await page.goto("/forecast/alta");
    const { mid } = getFixtureForecast("alta").bands;
    const table = await openTable(page, "Snowfall forecast");
    const horizons = page.getByRole("tablist", { name: "Snowfall chart horizon" });

    for (const [label, name, hours] of [
      ["24h", "24 hours", 24],
      ["48h", "48 hours", 48],
      ["72h", "72 hours", 72],
      ["7d", "7 days", 168],
    ] as const) {
      await horizons.getByRole("tab", { name: label, exact: true }).click();
      const rows = Math.min(hours, mid.hourly.length);
      await expect(table.locator("tbody tr")).toHaveCount(rows);
      const total = await table.locator("tbody tr").last().locator("td").nth(3).innerText();
      await expect(
        page.getByRole("group", {
          name: new RegExp(`^Snowfall over the next ${name}: ${total} in expected`),
        }),
      ).toBeVisible();
    }

    await horizons.getByRole("tab", { name: "Daily" }).click();
    await expect(table.locator("tbody tr")).toHaveCount(mid.daily.length);
  });

  test("a table opens, scrolls and closes with the keyboard", async ({ page }) => {
    await page.goto("/forecast/alta");
    const table = await openTable(page, "Snowfall forecast");
    await page.keyboard.press("Tab");
    const region = page.getByRole("region", { name: "Snowfall forecast data" });
    await expect(region).toBeFocused();
    await page.keyboard.press("End");
    await expect.poll(() => region.evaluate((element) => element.scrollTop)).toBeGreaterThan(0);
    await page.keyboard.press("Shift+Tab");
    await page.keyboard.press("Space");
    await expect(table).toHaveCount(0);
  });

  test("the track record table opens by keyboard and follows the units", async ({ page }) => {
    await page.goto("/forecast/alta");
    const table = await openTable(page, "Forecast track record");
    const missed = table.getByRole("row", { name: /Mon, Jan 4/ });
    await expect(missed.getByRole("cell")).toHaveText(['0.8"', '2"', '3.5"', '5.9"', "Station depth", "No"]);
    await page.getByRole("button", { name: "Settings" }).click();
    await page
      .getByRole("dialog", { name: "Settings" })
      .getByRole("group", { name: "Units" })
      .getByRole("button", { name: /metric|cm/i })
      .click();
    await page.keyboard.press("Escape");
    await expect(missed.getByRole("cell")).toHaveText(["2 cm", "5 cm", "9 cm", "15 cm", "Station depth", "No"]);
    await expect(
      page.getByRole("img", { name: /Snowiest: Fri, Jan 8, measured 33 cm, forecast 18 cm to 41 cm/ }),
    ).toBeVisible();
  });

  for (const colorScheme of ["light", "dark"] as const) {
    for (const width of [390, 1280]) {
      test(`every chart label holds numbers and passes axe at ${width} px, ${colorScheme}`, async ({
        page,
      }) => {
        await page.setViewportSize({ width, height: 900 });
        await page.emulateMedia({ colorScheme });
        await page.goto("/forecast/alta");
        await expect(page.getByRole("button", { name: "Details" })).toHaveCount(2);

        await openTable(page, "Forecast track record");

        for (const { name, tables } of TABS) {
          await openTab(page, name);
          for (const title of tables) await openTable(page, title);
          // The drawing inside a labelled chart is part of it, not a second image
          const charts = page.getByRole("tabpanel").locator(
            ':is([role="img"], [aria-roledescription="interactive chart"]):has(.recharts-wrapper)',
          );
          for (const title of tables) {
            await page.getByRole("table", { name: title, exact: true }).scrollIntoViewIfNeeded();
          }
          await expect(charts).toHaveCount(tables.length);
          for (const chart of await charts.all()) {
            await expect(chart).toHaveAttribute("aria-label", /\d/);
          }
          const { violations } = await new AxeBuilder({ page })
            .exclude(".TanStackRouterDevtools")
            .analyze();
          expect(violations, `${name} tab`).toEqual([]);
        }
      });
    }
  }
});
