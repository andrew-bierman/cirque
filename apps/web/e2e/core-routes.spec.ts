import AxeBuilder from "@axe-core/playwright";
import type { CompareResortItem } from "@cirque/contracts";
import type { Page } from "@playwright/test";
import { getFixtureCompare, getFixtureForecast } from "../src/lib/fixtures";
import { installCirqueApiMocks } from "./api-mocks";
import { expect, isExternalBaseUrl, openSettings, test } from "./test";

type SnowMetric = (item: CompareResortItem) => number;

const byPowderScore: SnowMetric = (item) => item.powderScore;
const by24h: SnowMetric = (item) => item.snow24h.p50Cm;
const by48h: SnowMetric = (item) => item.snow48h.p50Cm;
const by7d: SnowMetric = (item) => item.snow7d.p50Cm;

const RESORTS = getFixtureCompare();
const RESORT_BY_NAME = new Map(RESORTS.map((item) => [item.name, item]));

/** Reads the ranked names on screen. Every row, on mobile and desktop, has one save button. */
async function readRankedNames(page: Page): Promise<string[]> {
  const labels = await page
    .getByRole("button", { name: /^Save .+ locally$/ })
    .evaluateAll((els) => els.map((el) => el.getAttribute("aria-label") ?? ""));
  return labels.map((label) => label.replace(/^Save (.+) locally$/, "$1"));
}

/** Asserts exactly `expected` is listed, ordered by `metric` descending (ties in any order). */
async function expectRanking(page: Page, expected: CompareResortItem[], metric: SnowMetric) {
  await expect
    .poll(async () => {
      const names = await readRankedNames(page);
      return {
        names: [...names].sort(),
        values: names.map((name) => {
          const item = RESORT_BY_NAME.get(name);
          return item ? metric(item) : null;
        }),
      };
    })
    .toEqual({
      names: expected.map((item) => item.name).sort(),
      values: expected.map(metric).sort((a, b) => b - a),
    });
}

test.describe("Core route behavior", () => {
  test.skip(isExternalBaseUrl, "Requires deterministic mocked /v1 responses");

  test.beforeEach(async ({ page }) => {
    await installCirqueApiMocks(page);
  });

  test("/compare sort and region controls reorder and filter the actual rows", async ({ page }) => {
    await page.goto("/compare");
    await expectRanking(page, RESORTS, byPowderScore);

    await page.getByRole("button", { name: "7d Snow" }).click();
    await expectRanking(page, RESORTS, by7d);

    await page.getByRole("button", { name: "24h Snow" }).click();
    await expectRanking(page, RESORTS, by24h);

    const japan = RESORTS.filter((item) => item.country === "JP");
    expect(japan.length).toBeGreaterThan(0);
    expect(japan.length).toBeLessThan(RESORTS.length);
    await page.getByRole("tab", { name: "Japan" }).click();
    await expectRanking(page, japan, by24h);
  });

  test("/dashboard scope and sort controls rank the right resorts, and saving fills the Saved scope", async ({
    page,
  }) => {
    await page.goto("/dashboard");
    const scope = page.getByRole("group", { name: "Resort ranking scope" });
    const sort = page.getByRole("group", { name: "Sort rankings by" });

    // The count comes from client-fetched data, so the controls are hydrated once it shows.
    const all = scope.getByRole("button", { name: `All (${RESORTS.length})` });
    await expect(all).toBeVisible();
    await all.click();
    await expectRanking(page, RESORTS, by48h);

    await sort.getByRole("button", { name: "Score" }).click();
    await expectRanking(page, RESORTS, byPowderScore);
    await sort.getByRole("button", { name: "7d" }).click();
    await expectRanking(page, RESORTS, by7d);

    const saved = RESORTS.filter((item) => item.slug === "niseko" || item.slug === "alta");
    expect(saved).toHaveLength(2);
    for (const item of saved) {
      const save = page.getByRole("button", { name: `Save ${item.name} locally` });
      await save.click();
      await expect(save).toHaveAttribute("aria-pressed", "true");
    }
    await scope.getByRole("button", { name: "Saved (2)" }).click();
    await expectRanking(page, saved, by7d);
  });

  test("/map without WebGL lists the region's resorts, follows the snow window, passes axe-core, and opens a forecast", async ({
    page,
  }) => {
    await page.addInitScript(() => {
      const original = HTMLCanvasElement.prototype.getContext;
      HTMLCanvasElement.prototype.getContext = function (
        this: HTMLCanvasElement,
        type: string,
        ...rest: unknown[]
      ) {
        return type.includes("webgl") ? null : Reflect.apply(original, this, [type, ...rest]);
      } as typeof original;
    });

    await page.goto("/map");
    const fallback = page.getByTestId("map-webgl-fallback");
    await expect(fallback).toContainText("3D terrain requires WebGL");
    await expect(page.locator(".maplibregl-map")).toHaveCount(0);

    const japan = RESORTS.filter((item) => item.country === "JP");
    await page.getByRole("button", { name: "Japan" }).click();
    await expect(fallback.getByRole("button")).toHaveCount(japan.length);

    // Fixture snowfall for Niseko: 68 cm over 48h, 112 cm over 7 days.
    const niseko = fallback.getByRole("button", { name: /Niseko/ });
    await expect(niseko).toContainText('27"');
    await page.getByRole("tab", { name: "7-Day Snow" }).click();
    await expect(niseko).toContainText('44"');

    const axe = await new AxeBuilder({ page }).include("#main-content").analyze();
    expect(axe.violations).toEqual([]);

    await niseko.click();
    await expect(page).toHaveURL(/\/forecast\/niseko$/);
    await expect(page.getByRole("heading", { level: 1, name: /Niseko/ })).toBeVisible();
  });

  test("header does not move while the forecast loads or Settings opens, and Settings fits the viewport and returns focus", async ({
    page,
  }) => {
    let release: () => void = () => {};
    const released = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.route("**/v1/resorts/alta/forecast", async (route) => {
      await released;
      const { provenance, ...forecast } = getFixtureForecast("alta");
      // Sample data is what makes the header show its dot
      await route.fulfill({
        json: { ...forecast, provenance: { ...provenance, cacheStatus: "fallback" } },
      });
    });

    const header = page.getByRole("banner");
    const trigger = header.getByRole("button", { name: "Settings" });
    const measureHeader = async () => ({
      header: await header.boundingBox(),
      nav: await header.getByRole("navigation", { name: "Cirque views" }).boundingBox(),
      settings: await trigger.boundingBox(),
    });

    await page.goto("/forecast/alta");
    await expect(page.getByRole("status", { name: "Loading forecast" })).toBeVisible();
    const whileLoading = await measureHeader();
    expect(whileLoading.header).not.toBeNull();
    expect(whileLoading.nav).not.toBeNull();

    release();
    await expect(page.getByText("7-Day Snowfall Outlook")).toBeVisible();
    // The data-source dot only appears with the forecast, so it is the likeliest thing to shift.
    await expect(header.getByRole("img", { name: /^Preview data/ })).toBeVisible();
    expect(await measureHeader()).toEqual(whileLoading);

    const dialog = await openSettings(page);
    expect(await measureHeader()).toEqual(whileLoading);

    const dialogBox = (await dialog.boundingBox())!;
    const viewport = page.viewportSize()!;
    expect(dialogBox.x).toBeGreaterThanOrEqual(0);
    expect(dialogBox.x + dialogBox.width).toBeLessThanOrEqual(viewport.width);
    expect(dialogBox.y + dialogBox.height).toBeLessThanOrEqual(viewport.height);

    await dialog.getByRole("button", { name: "Dark" }).focus();
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    await expect(trigger).toBeFocused();
  });
});
