import AxeBuilder from "@axe-core/playwright";
import type { Page } from "@playwright/test";
import {
  getFixtureCompare,
  getFixtureDashboard,
  getFixtureForecast,
} from "../src/lib/fixtures";
import { installCirqueApiMocks } from "./api-mocks";
import { expect, isExternalBaseUrl, openSettings, test } from "./test";

/**
 * Starts waiting for a travel-corridor response. Call before the navigation that triggers
 * the request, then pass the result to `expectCorridorCardHiddenAfter`.
 */
function waitForCorridorResponse(page: Page, corridorId: string) {
  return page.waitForResponse((res) =>
    res.url().includes(`/v1/travel/corridors/${corridorId}`),
  );
}

/**
 * Asserts the corridor card is absent only after the corridor response has settled, so the
 * check cannot pass just because the request was still in flight.
 */
async function expectCorridorCardHiddenAfter(
  page: Page,
  corridorResponse: ReturnType<typeof waitForCorridorResponse>,
) {
  const res = await corridorResponse;
  expect(res.status()).toBe(200);
  await res.finished();
  await page.evaluate(
    () =>
      new Promise<void>((resolve) => {
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
      }),
  );
  await expect(page.getByText(/Ski-Access Road Status/)).toHaveCount(0);
}

test.describe("Cirque Web E2E", () => {
  test.beforeEach(async ({ page }) => {
    if (!isExternalBaseUrl) {
      await installCirqueApiMocks(page);
    }
  });

  test("forecast hero, elevation bands, telemetry switcher, and zero horizontal overflow", async ({
    page,
  }) => {
    await page.goto("/forecast/alta");

    await expect(
      page.getByRole("heading", { level: 1, name: "Alta Ski Area" }),
    ).toBeVisible();

    const shareButton = page.getByRole("button", { name: "Share" });
    await expect(shareButton).toBeVisible();
    await shareButton.click();
    await expect(page.getByRole("button", { name: "Copied" })).toBeVisible();

    await expect(page.getByTestId("wind-slab-advisory")).toHaveCount(0);

    const bandGroup = page.getByRole("group", { name: "Elevation band" });
    const baseBtn = bandGroup.getByRole("button", { name: /base/i });
    const midBtn = bandGroup.getByRole("button", { name: /mid/i });
    const summitBtn = bandGroup.getByRole("button", { name: /summit/i });

    await expect(midBtn).toHaveAttribute("aria-pressed", "true");

    await baseBtn.click();
    await expect(page).toHaveURL(/band=base/);
    await expect(baseBtn).toHaveAttribute("aria-pressed", "true");

    await summitBtn.click();
    await expect(page).toHaveURL(/band=summit/);
    await expect(summitBtn).toHaveAttribute("aria-pressed", "true");

    const modelSpreadTab = page.getByRole("tab", { name: "Model Spread" });
    const snowpackTab = page.getByRole("tab", { name: "Snowpack & SNOTEL" });
    const windTab = page.getByRole("tab", { name: "Wind & Advisories" });
    const physicsTab = page.getByRole("tab", { name: "Upper-Air Physics" });
    await expect(modelSpreadTab).toHaveAttribute("aria-selected", "true");
    await expect(
      page.getByText("HRRR, ECMWF, NBM, GFS, GEM and ICON spread alongside calibrated p10–p90 trajectory"),
    ).toBeVisible();

    await snowpackTab.click();
    await expect(snowpackTab).toHaveAttribute("aria-selected", "true");
    await expect(page.getByText("USDA SNOTEL Ground Truth")).toBeVisible();

    await windTab.click();
    await expect(windTab).toHaveAttribute("aria-selected", "true");
    await expect(page.getByText("48h Wind & Ridge Gusts")).toBeVisible();

    await physicsTab.click();
    await expect(physicsTab).toHaveAttribute("aria-selected", "true");
    await expect(
      page.getByText("48h Temperature, Wind Chill & Freezing Level"),
    ).toBeVisible();

    await modelSpreadTab.click();
    await expect(modelSpreadTab).toHaveAttribute("aria-selected", "true");

    const noHorizontalOverflow = await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth + 1,
    );
    expect(noHorizontalOverflow).toBe(true);
  });

  test("7-day snowfall range bars and flat model spread render cleanly without accordions", async ({
    page,
  }) => {
    await page.goto("/forecast/alta");

    await expect(
      page.getByRole("heading", { level: 1, name: "Alta Ski Area" }),
    ).toBeVisible();

    await expect(page.getByText("7-Day Snowfall Outlook")).toBeVisible();
    await expect(page.getByText("Multi-Model Consensus Spread")).toBeVisible();
    await expect(page.getByText("Cirque Consensus ML")).toBeVisible();
    await expect(page.locator("span", { hasText: /^ECMWF IFS$/ })).toBeVisible();

    const navLabels = await page
      .getByRole("banner")
      .getByRole("navigation", { name: "Cirque views" })
      .getByRole("link")
      .allTextContents();
    expect(navLabels).toEqual(["Dashboard", "Forecast", "Map", "Compare"]);

    const footerNav = page.getByRole("navigation", { name: "Footer navigation" });
    await expect(footerNav.getByRole("link", { name: "Accuracy" })).toBeVisible();
    await expect(footerNav.getByRole("link", { name: "About" })).toBeVisible();
    await expect(footerNav.getByRole("link", { name: "Privacy" })).toBeVisible();
    await expect(footerNav.getByRole("link", { name: "GitHub" })).toBeVisible();
  });

  test("168h hourly horizon switching, metric lenses, and 7-day to hourly drilldown", async ({
    page,
  }) => {
    await page.goto("/forecast/alta");

    await expect(
      page.getByRole("heading", { level: 1, name: "Alta Ski Area" }),
    ).toBeVisible();

    const hourlyCard = page.getByTestId("hourly-strip");
    const horizonGroup = hourlyCard.getByRole("group", { name: "Hourly horizon" });
    const hourCards = hourlyCard.locator("[data-hour-time]");

    // Defaults to 24h (not 48h).
    await expect(horizonGroup.getByRole("button", { name: "24h" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await expect(hourCards).toHaveCount(24);

    // Switch 24h -> 72h -> 7d (168h).
    await horizonGroup.getByRole("button", { name: "72h" }).click();
    await expect(horizonGroup.getByRole("button", { name: "72h" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await expect(hourCards).toHaveCount(72);

    await horizonGroup.getByRole("button", { name: "7d" }).click();
    await expect(horizonGroup.getByRole("button", { name: "7d" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await expect(hourCards).toHaveCount(168);

    // SnowfallChart in Model Spread tab is synced to 7d.
    await expect(
      page
        .getByRole("tablist", { name: "Snowfall chart horizon" })
        .getByRole("tab", { name: "7d" }),
    ).toHaveAttribute("aria-selected", "true");

    // Metric lens switching updates the hourly view and inspector bar remains visible.
    const lensGroup = hourlyCard.getByRole("group", { name: "Hourly metric lens" });
    await lensGroup.getByRole("button", { name: "Temp" }).click();
    await expect(lensGroup.getByRole("button", { name: "Temp" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await lensGroup.getByRole("button", { name: "Detail" }).click();
    await expect(hourlyCard.getByTestId("hourly-inspector")).toBeVisible();

    // Click a day row in the 7-day forecast list to drill into that day's hourly breakdown.
    const dayRows = page.locator("[data-daily-date]");
    await expect(dayRows.nth(2)).toBeVisible();
    await dayRows.nth(2).click();
    await expect(dayRows.nth(2)).toHaveAttribute("aria-pressed", "true");

    // HourlyStrip now shows that single day's hours (<= 24) and a clear-filter pill.
    const drilledCount = await hourCards.count();
    expect(drilledCount).toBeGreaterThan(0);
    expect(drilledCount).toBeLessThanOrEqual(24);

    const clearDayPill = hourlyCard.getByRole("button", { name: /Clear .* filter/ });
    await expect(clearDayPill).toBeVisible();
    await clearDayPill.click();
    await expect(dayRows.nth(2)).toHaveAttribute("aria-pressed", "false");
    await expect(hourCards).toHaveCount(168);
  });

  test("TanStack Router semantic deep-linking and legacy redirect preserves resort and transitions tab", async ({
    page,
  }) => {
    await page.goto("/?resort=mt-superior&tab=compare");

    await expect(page).toHaveURL(/\/compare/);
    const primaryNav = page.getByRole("navigation", { name: "Cirque views" });
    const compareLink = primaryNav.getByRole("link", { name: "Compare" });
    const forecastLink = primaryNav.getByRole("link", { name: "Forecast" });
    await expect(compareLink).toHaveAttribute("aria-current", "page");
    await expect(
      page.getByRole("heading", { level: 1, name: "Powder Chase Comparison" }),
    ).toBeVisible();
    await expect(
      page.getByRole("banner").locator("select"),
    ).toHaveCount(0);

    await forecastLink.click();
    await expect(page).toHaveURL(/\/forecast\/mt-superior/);
    await expect(
      page.getByRole("heading", { level: 1, name: "Mt. Superior / Cardiff Pass" }),
    ).toBeVisible();

    await page.goto("/?resort=alta&tab=map");
    await expect(page).toHaveURL(/\/map\/alta/);
    await expect(
      page.getByRole("banner").locator("select"),
    ).toHaveCount(0);
    await primaryNav.getByRole("link", { name: "Forecast" }).click();
    await expect(page).toHaveURL(/\/forecast\/alta/);
    await expect(
      page.getByRole("heading", { level: 1, name: "Alta Ski Area" }),
    ).toBeVisible();
  });

  test("Spotlight Search switches forecast to Jackson Hole", async ({ page }) => {
    await page.goto("/forecast/alta");
    await expect(
      page.getByRole("heading", { level: 1, name: "Alta Ski Area" }),
    ).toBeVisible();

    await page
      .getByRole("button", { name: "Search mountains worldwide" })
      .click();

    const searchDialog = page.getByRole("dialog", {
      name: "Mountain Spotlight Search",
    });
    await expect(searchDialog).toBeVisible();

    const searchInput = searchDialog.getByRole("combobox", {
      name: "Search mountains worldwide",
    });
    await searchInput.fill("Jackson");

    const jacksonResult = searchDialog.getByRole("option", {
      name: /Jackson Hole/i,
    });
    await expect(jacksonResult).toBeVisible();
    await jacksonResult.click();

    await expect(searchDialog).toBeHidden();
    await expect(
      page.getByRole("heading", { level: 1, name: "Jackson Hole" }),
    ).toBeVisible();
    await expect(page).toHaveURL(/\/forecast\/jackson-hole/);
  });

  test("Compare tab renders sortable TanStack Table without Favorites", async ({
    page,
    isMobile,
  }) => {
    await page.goto("/forecast/alta");
    await page.getByRole("navigation", { name: "Cirque views" }).getByRole("link", { name: "Compare" }).click();
    await expect(page).toHaveURL(/\/compare$/);

    await expect(
      page.getByRole("heading", { level: 1, name: "Powder Chase Comparison" }),
    ).toBeVisible();

    if (isMobile) {
      await expect(page.getByText("Alta Ski Area").first()).toBeVisible();
      const sortBy24h = page.getByRole("button", { name: "24h Snow" });
      await expect(sortBy24h).toHaveAttribute("aria-pressed", "false");
      await sortBy24h.click();
      await expect(sortBy24h).toHaveAttribute("aria-pressed", "true");
    } else {
      const rows = page.locator("tbody tr");
      await expect(rows.first()).toBeVisible();
      expect(await rows.count()).toBeGreaterThan(5);

      const powderScoreHeader = page.locator("thead th", {
        hasText: "Powder Score",
      });
      await expect(powderScoreHeader).toHaveAttribute("aria-sort", "descending");

      const snow24hHeader = page.locator("thead th", { hasText: "24h" });
      await expect(snow24hHeader).toHaveAttribute("aria-sort", "none");

      await snow24hHeader.getByRole("button").click();
      await expect(snow24hHeader).toHaveAttribute("aria-sort", "descending");

      await snow24hHeader.getByRole("button").click();
      await expect(snow24hHeader).toHaveAttribute("aria-sort", "ascending");
    }

    await expect(page.getByRole("tab", { name: /wasatch/i })).toHaveCount(0);
    await expect(page.getByRole("tab", { name: /favorites/i })).toHaveCount(0);
    await expect(page.getByRole("button", { name: /favorite/i })).toHaveCount(0);
    await expect(page.getByText(/favorites/i)).toHaveCount(0);

    const thresholdGroup = page.getByRole("group", { name: "48h snow threshold" });
    await expect(thresholdGroup).toBeVisible();
    const allThresholdBtn = thresholdGroup.getByRole("button", { name: "All" });
    const sixInBtn = thresholdGroup.getByRole("button", { name: '6"+' });
    const twelveInBtn = thresholdGroup.getByRole("button", { name: '12"+' });
    await expect(allThresholdBtn).toHaveAttribute("aria-pressed", "true");
    await sixInBtn.click();
    await expect(sixInBtn).toHaveAttribute("aria-pressed", "true");
    await twelveInBtn.click();
    await expect(twelveInBtn).toHaveAttribute("aria-pressed", "true");
    await allThresholdBtn.click();
    await expect(allThresholdBtn).toHaveAttribute("aria-pressed", "true");
  });

  test("Compare powder threshold filter filters rows in both Imperial and Metric units, and Forecast shows wind-slab advisory", async ({
    page,
  }) => {
    const compareFixtures = getFixtureCompare();
    const customCompare = [
      {
        ...compareFixtures[0],
        slug: "alta",
        name: "Alta Ski Area",
        snow48h: { p10Cm: 32, p50Cm: 42, p90Cm: 54 },
      },
      {
        ...compareFixtures[1],
        slug: "chamonix",
        name: "Chamonix-Mont-Blanc",
        snow48h: { p10Cm: 14, p50Cm: 20, p90Cm: 28 },
      },
      {
        ...compareFixtures[2],
        slug: "st-anton",
        name: "St. Anton am Arlberg",
        snow48h: { p10Cm: 4, p50Cm: 8, p90Cm: 12 },
      },
    ];

    if (!isExternalBaseUrl) {
      await page.route("**/v1/compare", async (route) => {
        await route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify(customCompare),
        });
      });
    }

    await page.goto("/compare");
    await expect(
      page.getByRole("heading", { level: 1, name: "Powder Chase Comparison" }),
    ).toBeVisible();

    const thresholdGroup = page.getByRole("group", { name: "48h snow threshold" });
    const rows = page.locator("tbody tr");
    if (!isExternalBaseUrl) {
      await expect(rows).toHaveCount(3);
      await thresholdGroup.getByRole("button", { name: '6"+' }).click();
      await expect(rows).toHaveCount(2);
      await expect(page.locator("tbody")).not.toContainText("St. Anton am Arlberg");

      await thresholdGroup.getByRole("button", { name: '12"+' }).click();
      await expect(rows).toHaveCount(1);
      await expect(page.locator("tbody")).toContainText("Alta Ski Area");

      const settingsDialog = await openSettings(page);
      await settingsDialog.getByRole("button", { name: "°C / cm" }).click();
      await page.keyboard.press("Escape");
      await expect(settingsDialog).toBeHidden();
      const fifteenCmBtn = thresholdGroup.getByRole("button", { name: "15cm+" });
      const thirtyCmBtn = thresholdGroup.getByRole("button", { name: "30cm+" });
      await expect(fifteenCmBtn).toBeVisible();
      await expect(thirtyCmBtn).toHaveAttribute("aria-pressed", "true");
      await expect(rows).toHaveCount(1);

      await fifteenCmBtn.click();
      await expect(rows).toHaveCount(2);

      await thresholdGroup.getByRole("button", { name: "All" }).click();
      await expect(rows).toHaveCount(3);
    }

    await page.goto("/forecast/whistler-blackcomb");
    await expect(
      page.getByRole("heading", { level: 1, name: "Whistler Blackcomb" }),
    ).toBeVisible();
    const advisory = page.getByTestId("wind-slab-advisory");
    await expect(advisory).toBeVisible();
    await expect(advisory).toContainText("Wind-Slab Advisory");
    await expect(advisory).toContainText("Rapid storm-slab loading");
  });

  test("Map tab renders 3D MapLibre terrain (or WebGL fallback), layer toggles, and global presets", async ({
    page,
  }) => {
    // Software WebGL renders every terrain overlay here, which is slow on a busy machine.
    test.setTimeout(120_000);
    await page.goto("/forecast/alta");
    await page.getByRole("navigation", { name: "Cirque views" }).getByRole("link", { name: "Map" }).click();
    await expect(page).toHaveURL(/\/map$/);

    await expect(page.getByRole("button", { name: /wasatch/i })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "North America" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Europe" })).toBeVisible();

    const toggle3dButton = page.getByRole("button", { name: "3D", exact: true });
    await expect(toggle3dButton).toBeVisible();
    await expect(toggle3dButton).toHaveAttribute("aria-pressed", "true");
    await toggle3dButton.click();
    await expect(toggle3dButton).toHaveAttribute("aria-pressed", "false");
    await toggle3dButton.click();
    await expect(toggle3dButton).toHaveAttribute("aria-pressed", "true");

    const basemapControl = page.getByTestId("map-basemap-control");
    const winterButton = basemapControl.getByRole("button", { name: "Winter 3D" });
    const topoButton = basemapControl.getByRole("button", { name: "Topo" });
    const satelliteButton = basemapControl.getByRole("button", { name: "Satellite 3D" });
    await expect(winterButton).toHaveAttribute("aria-pressed", "true");
    await topoButton.click();
    await expect(topoButton).toHaveAttribute("aria-pressed", "true");
    await satelliteButton.click();
    await expect(satelliteButton).toHaveAttribute("aria-pressed", "true");
    await winterButton.click();
    await expect(winterButton).toHaveAttribute("aria-pressed", "true");

    const layersToggle = page.getByTestId("map-layers-toggle");
    await expect(layersToggle).toBeVisible();
    await expect(layersToggle).toHaveAttribute("aria-expanded", "false");
    await layersToggle.click();
    await expect(layersToggle).toHaveAttribute("aria-expanded", "true");

    const layersDrawer = page.getByTestId("map-layers-drawer");
    await expect(layersDrawer).toBeVisible();

    const snowLineButton = layersDrawer.getByRole("button", { name: /Live Snow Line/i });
    await expect(snowLineButton).toHaveAttribute("aria-pressed", "false");
    await snowLineButton.click();
    await expect(snowLineButton).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByText("Live Snow Line:")).toBeVisible();

    const slopeAngleButton = layersDrawer.getByRole("button", { name: /Slope Angle/i });
    await expect(slopeAngleButton).toHaveAttribute("aria-pressed", "false");
    await slopeAngleButton.click();
    await expect(slopeAngleButton).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByText("30°–34°")).toBeVisible();

    const aspectButton = layersDrawer.getByRole("button", { name: /Aspect \(N\/S\)/i });
    await expect(aspectButton).toHaveAttribute("aria-pressed", "false");
    await aspectButton.click();
    await expect(aspectButton).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByText("North / Powder")).toBeVisible();

    const skiRunsButton = layersDrawer.getByRole("button", { name: /Ski Runs/i });
    await expect(skiRunsButton).toHaveAttribute("aria-pressed", "false");
    await skiRunsButton.click();
    await expect(skiRunsButton).toHaveAttribute("aria-pressed", "true");

    const snotelButton = layersDrawer.getByRole("button", { name: /SNOTEL/i });
    await expect(snotelButton).toHaveAttribute("aria-pressed", "true");
    await snotelButton.click();
    await expect(snotelButton).toHaveAttribute("aria-pressed", "false");
    await snotelButton.click();
    await expect(snotelButton).toHaveAttribute("aria-pressed", "true");

    await layersToggle.click();
    await expect(layersToggle).toHaveAttribute("aria-expanded", "false");
    await expect(layersDrawer).toBeHidden();

    const mapContainer = page.locator(".maplibregl-map");
    const fallbackContainer = page.getByTestId("map-webgl-fallback");
    await expect(mapContainer.or(fallbackContainer)).toBeVisible();

    // Only a browser without WebGL may take the fallback; otherwise the map must render.
    const supportsWebgl = await page.evaluate(() =>
      Boolean(document.createElement("canvas").getContext("webgl2")),
    );
    if (supportsWebgl) {
      await expect(mapContainer).toBeVisible();
      const box = await mapContainer.boundingBox();
      expect(box).not.toBeNull();
      expect(box?.width ?? 0).toBeGreaterThan(200);
      expect(box?.height ?? 0).toBeGreaterThan(200);

      await mapContainer.click({ position: { x: 120, y: 120 } });
      await expect(page.getByText("Custom Mountain Point")).toBeVisible();
      const forecastPeakBtn = page.getByRole("button", { name: "Forecast this peak" });
      await expect(forecastPeakBtn).toBeVisible();
      await forecastPeakBtn.click();

      await expect(page.getByText("Global Point Forecast")).toBeVisible();
      await expect(page).toHaveURL(/\/forecast\/point/);
    }
  });

  test("Saving a mountain in ResortHeader persists across reload and appears under Compare -> Saved", async ({
    page,
  }) => {
    await page.goto("/forecast/chamonix");
    await expect(page).toHaveTitle(/Chamonix-Mont-Blanc Snow Forecast — Cirque/);
    await expect(
      page.getByRole("heading", { level: 1, name: "Chamonix-Mont-Blanc" }),
    ).toBeVisible();

    const saveButton = page.locator('button[title="Saved locally on this device"]');
    await expect(saveButton).toHaveAttribute("aria-pressed", "false");
    await expect(saveButton).toHaveText("Save");

    await saveButton.click();
    await expect(saveButton).toHaveAttribute("aria-pressed", "true");
    await expect(saveButton).toHaveText("Saved");

    await page.reload();

    await expect(
      page.getByRole("heading", { level: 1, name: "Chamonix-Mont-Blanc" }),
    ).toBeVisible();
    const reloadedSaveButton = page.locator('button[title="Saved locally on this device"]');
    await expect(reloadedSaveButton).toHaveAttribute("aria-pressed", "true");
    await expect(reloadedSaveButton).toHaveText("Saved");

    await page.getByRole("button", { name: "Search mountains worldwide" }).click();
    const searchDialog = page.getByRole("dialog", { name: "Mountain Spotlight Search" });
    await expect(searchDialog.getByText("Saved on this device")).toBeVisible();
    await expect(
      searchDialog.getByRole("button", { name: "Chamonix-Mont-Blanc" }),
    ).toBeVisible();
    await page.keyboard.press("Escape");

    await page.getByRole("navigation", { name: "Cirque views" }).getByRole("link", { name: "Compare" }).click();
    const savedTab = page.getByRole("tab", { name: /^Saved \(1\)$/ });
    await expect(savedTab).toBeVisible();
    await savedTab.click();

    await expect(page.getByText(/Saved locally on this device/)).toBeVisible();
    const rows = page.locator("tbody tr");
    await expect(rows).toHaveCount(1);
    await expect(rows.first()).toContainText("Chamonix-Mont-Blanc");
  });

  test("Accuracy tab renders verification scorecard and sortable model table", async ({
    page,
    isMobile,
  }) => {
    await page.goto("/forecast/alta");
    await page
      .getByRole("navigation", { name: "Footer navigation" })
      .getByRole("link", { name: "Accuracy" })
      .click();
    await expect(page).toHaveURL(/\/accuracy$/);

    await expect(
      page.getByRole("heading", { name: "Model Verification Scorecard" }),
    ).toBeVisible();
    await expect(page.getByText("Cirque ML 48h MAE")).toBeVisible();

    if (isMobile) {
      await expect(page.getByText("ML Ensemble").first()).toBeVisible();
    } else {
      const rows = page.locator("tbody tr");
      await expect(rows.first()).toBeVisible();
      expect(await rows.count()).toBeGreaterThanOrEqual(3);

      const maeHeader = page.locator("thead th", { hasText: /^MAE$/ });
      await expect(maeHeader).toHaveAttribute("aria-sort", "ascending");

      const skillHeader = page.locator("thead th", { hasText: "Skill vs Raw" });
      await expect(skillHeader).toHaveAttribute("aria-sort", "none");

      await skillHeader.getByRole("button").click();
      await expect(skillHeader).toHaveAttribute("aria-sort", "descending");

      await skillHeader.getByRole("button").click();
      await expect(skillHeader).toHaveAttribute("aria-sort", "ascending");
    }

    await expect(
      page.getByRole("heading", { name: "Historical Storm Replay" }),
    ).toBeVisible();
    const stormButton = page.locator('button[aria-controls="storm-replay-jan-2023-ar"]');
    await expect(stormButton).toBeVisible();
    await expect(stormButton).toContainText("Jan 2023 Atmospheric River");
    await expect(stormButton).toHaveAttribute("aria-expanded", "false");

    await stormButton.click();
    await expect(stormButton).toHaveAttribute("aria-expanded", "true");

    const stormDetail = page.locator("#storm-replay-jan-2023-ar");
    await expect(stormDetail).toBeVisible();
    await expect(stormDetail.getByText(/Cirque beat Raw GFS by/)).toBeVisible();
    await expect(stormDetail.getByText(/Cirque beat Raw ECMWF by/)).toBeVisible();
    await expect(stormDetail.getByText(/Cirque beat Raw HRRR by/)).toBeVisible();
    await expect(stormDetail.getByText(/Little Cottonwood Canyon/)).toBeVisible();
  });

  test("Settings popover updates units, theme, and Start on Dashboard and persists across reload", async ({
    page,
  }) => {
    await page.goto("/forecast/alta");
    await expect(
      page.getByRole("heading", { level: 1, name: "Alta Ski Area" }),
    ).toBeVisible();

    const html = page.locator("html");
    await expect(html).toHaveClass(/\blight\b/);
    await expect(html).not.toHaveClass(/\bdark\b/);

    const settingsDialog = await openSettings(page);

    const imperialBtn = settingsDialog.getByRole("button", { name: "°F / in" });
    const metricBtn = settingsDialog.getByRole("button", { name: "°C / cm" });
    await expect(imperialBtn).toHaveAttribute("aria-pressed", "true");
    await metricBtn.click();
    await expect(metricBtn).toHaveAttribute("aria-pressed", "true");

    await settingsDialog.getByRole("button", { name: "Dark" }).click();
    await expect(html).toHaveClass(/\bdark\b/);
    await expect(html).not.toHaveClass(/\blight\b/);

    const dashboardSwitch = settingsDialog.getByRole("switch", {
      name: "Start on Dashboard",
    });
    await expect(dashboardSwitch).toHaveAttribute("aria-checked", "false");
    await dashboardSwitch.click();
    await expect(dashboardSwitch).toHaveAttribute("aria-checked", "true");

    await page.keyboard.press("Escape");
    await expect(settingsDialog).toBeHidden();

    await page.reload();

    await expect(
      page.getByRole("heading", { level: 1, name: "Alta Ski Area" }),
    ).toBeVisible();
    await expect(html).toHaveClass(/\bdark\b/);
    await expect(html).not.toHaveClass(/\blight\b/);
    await expect(page.getByText(/2,945 m/).first()).toBeVisible();

    await openSettings(page);
    await expect(
      settingsDialog.getByRole("button", { name: "°C / cm" }),
    ).toHaveAttribute("aria-pressed", "true");
    await expect(
      settingsDialog.getByRole("button", { name: "Dark" }),
    ).toHaveAttribute("aria-pressed", "true");
    await expect(
      settingsDialog.getByRole("switch", { name: "Start on Dashboard" }),
    ).toHaveAttribute("aria-checked", "true");

    await settingsDialog.getByRole("switch", { name: "Start on Dashboard" }).click();
    await settingsDialog.getByRole("button", { name: "Light" }).click();
    await expect(html).toHaveClass(/\blight\b/);
    await expect(html).not.toHaveClass(/\bdark\b/);

    // Outside click dismisses the Settings popover
    await page.getByRole("heading", { level: 1, name: "Alta Ski Area" }).click({ position: { x: 16, y: 16 } });
    await expect(settingsDialog).toBeHidden();
  });

  test("Homepage (/) renders Apple scroll-driven Elevation Ascent stage, storm leaders, and navigates to /forecast/alta", async ({
    page,
  }) => {
    await page.goto("/");

    await expect(
      page.getByRole("heading", {
        level: 1,
        name: "The best mountain snow data, completely free.",
      }),
    ).toBeVisible();

    await expect(
      page.getByRole("link", { name: "Explore 3D Map" }).first(),
    ).toHaveAttribute("href", "/map");

    await expect(
      page.getByRole("heading", { level: 2, name: "Live 48-hour storm leaders" }),
    ).toBeVisible();
    await expect(page.getByText("48h mid").first()).toBeVisible();

    const ascentStage = page.getByRole("region", { name: "Elevation Ascent" });
    await expect(ascentStage).toBeVisible();

    const altitudeReadout = page.getByTestId("ascent-altitude-readout");
    await expect(altitudeReadout).toContainText("8,530 ft");
    await expect(
      ascentStage.getByRole("heading", {
        level: 3,
        name: "Know the Rain–Snow Line Before Lifts Spin",
      }),
    ).toBeVisible();

    const stageGroup = ascentStage.getByRole("group", {
      name: "Elevation ascent stages",
    });
    const baseBtn = stageGroup.getByRole("button", { name: /Base/i });
    const midBtn = stageGroup.getByRole("button", { name: /Mid/i });
    const summitBtn = stageGroup.getByRole("button", { name: /Summit/i });

    await expect(baseBtn).toHaveAttribute("aria-pressed", "true");

    await midBtn.click();
    await expect(midBtn).toHaveAttribute("aria-pressed", "true");
    await expect(altitudeReadout).toContainText(/9,6\d\d ft/);
    await expect(
      ascentStage.getByRole("heading", {
        level: 3,
        name: "Honest Ranges & Real Snow Quality",
      }),
    ).toBeVisible();

    await summitBtn.click();
    await expect(summitBtn).toHaveAttribute("aria-pressed", "true");
    await expect(altitudeReadout).toContainText(/11,06\d ft/);
    await expect(
      ascentStage.getByRole("heading", {
        level: 3,
        name: "Ridge Winds, 3D Terrain & Live Proof",
      }),
    ).toBeVisible();

    await expect(
      page.getByRole("heading", {
        level: 2,
        name: "Open-source forecasts, checked against real snow stakes.",
      }),
    ).toBeVisible();
    await expect(page.getByRole("link", { name: /GitHub \(GPL v3\)/i })).toBeVisible();

    const noHorizontalOverflow = await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth + 1,
    );
    expect(noHorizontalOverflow).toBe(true);

    await page.getByRole("link", { name: "Open Forecast" }).first().click();
    await expect(page).toHaveURL(/\/forecast\/alta$/);
    await expect(
      page.getByRole("heading", { level: 1, name: "Alta Ski Area" }),
    ).toBeVisible();

    await page.getByRole("banner").getByRole("link", { name: "Cirque" }).click();
    await expect(page).toHaveURL(/\/$/);
    await expect(
      page.getByRole("heading", {
        level: 1,
        name: "The best mountain snow data, completely free.",
      }),
    ).toBeVisible();
  });

  test("About page (/about) renders plain-English methodology, open-source summary, navigation to dashboard, and zero overflow", async ({
    page,
  }) => {
    await page.goto("/about");

    await expect(
      page.getByRole("heading", {
        level: 1,
        name: "About Cirque",
      }),
    ).toBeVisible();

    await expect(
      page.getByRole("heading", { level: 2, name: "1. How Forecasts Work" }),
    ).toBeVisible();
    await expect(page.getByText("GPL-3.0-or-later Open Source")).toBeVisible();

    const noHorizontalOverflow = await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth + 1,
    );
    expect(noHorizontalOverflow).toBe(true);

    await page.getByRole("link", { name: "Browse All Resorts" }).click();

    await expect(page).toHaveURL(/\/dashboard$/);
  });

  test("Privacy page (/privacy) renders multi-surface privacy details and footer links from /forecast/alta work", async ({
    page,
  }) => {
    await page.goto("/forecast/alta");
    await expect(
      page.getByRole("heading", { level: 1, name: "Alta Ski Area" }),
    ).toBeVisible();

    await page.getByRole("link", { name: "Privacy" }).click();
    await expect(page).toHaveURL(/\/privacy$/);

    await expect(
      page.getByRole("heading", { level: 1, name: "Cirque Privacy Policy" }),
    ).toBeVisible();
    await expect(page.getByText("Data Not Collected")).toBeVisible();
    await expect(page.getByText("NSPrivacyTracking = false")).toBeVisible();
    await expect(page.getByText("https://api.cirque.ski")).toBeVisible();
    await expect(page.getByText("IDFA/AAID")).toBeVisible();
    await expect(page.getByText("DataStore")).toBeVisible();
    await expect(page.getByText(/Stateless—no user preferences/i)).toBeVisible();
    await expect(page.getByText("https://mcp.cirque.ski/mcp").first()).toBeVisible();
    await expect(page.locator("#main-content")).toHaveAttribute("tabindex", "-1");

    const noHorizontalOverflow = await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth + 1,
    );
    expect(noHorizontalOverflow).toBe(true);

    await page
      .getByRole("navigation", { name: "Footer navigation" })
      .getByRole("link", { name: "About" })
      .click();
    await expect(page).toHaveURL(/\/about$/);
  });

  test("Homepage Elevation Ascent respects Metric/Imperial toggle and reloads cleanly with zero hydration errors", async ({
    page,
  }) => {
    const consoleErrors: string[] = [];
    page.on("console", (msg) => {
      if (msg.type() === "error") {
        consoleErrors.push(msg.text());
      }
    });

    await page.goto("/");
    const ascentStage = page.getByRole("region", { name: "Elevation Ascent" });
    const altitudeReadout = page.getByTestId("ascent-altitude-readout");

    await expect(altitudeReadout).toHaveText("8,530 ft");
    await expect(ascentStage).toContainText("8,530 ft → 11,068 ft");
    await expect(ascentStage).toContainText("Wet-bulb 33.2 °F");
    await expect(ascentStage).toContainText("7,940 ft");

    const settingsDialog = await openSettings(page);
    await settingsDialog.getByRole("button", { name: "°C / cm" }).click();
    await page.keyboard.press("Escape");
    await expect(settingsDialog).toBeHidden();

    await expect(altitudeReadout).toHaveText("2,600 m");
    await expect(ascentStage).toContainText("2,600 m → 3,374 m");
    await expect(ascentStage).toContainText("Wet-bulb 0.7 °C");
    await expect(ascentStage).toContainText("2,420 m");

    const stageGroup = ascentStage.getByRole("group", {
      name: "Elevation ascent stages",
    });
    await stageGroup.getByRole("button", { name: /Summit/i }).click();
    await expect(altitudeReadout).toContainText(/3,37\d m/);

    // Reload with Metric persisted in localStorage and verify zero hydration warnings/errors.
    await page.reload();
    await expect(page.getByTestId("ascent-altitude-readout")).toHaveText(/\d,\d{3} m/);
    await expect(ascentStage).toContainText("2,600 m → 3,374 m");
    await expect(ascentStage).toContainText("Wet-bulb 0.7 °C");

    const hydrationErrors = consoleErrors.filter((text) => /hydrat/i.test(text));
    expect(hydrationErrors).toEqual([]);
  });

  test("SSR renders semantic routes with dynamic <title> and zero errors", async ({
    page,
  }) => {
    const routes: Array<{ path: string; titleFragment: string }> = [
      { path: "/", titleFragment: "Cirque — Mountain Snow Forecasts, Calibrated by Elevation" },
      { path: "/dashboard", titleFragment: "Dashboard — Cirque" },
      { path: "/forecast/alta", titleFragment: "Alta Ski Area Snow Forecast — Cirque" },
      { path: "/compare", titleFragment: "Powder Chase Comparison — Cirque" },
      { path: "/map", titleFragment: "3D Winter Snow Map — Cirque" },
      { path: "/map/jackson-hole", titleFragment: "Jackson Hole 3D Snow Map — Cirque" },
      { path: "/accuracy", titleFragment: "SNOTEL Verification" },
      { path: "/about", titleFragment: "About Cirque" },
      { path: "/privacy", titleFragment: "Privacy Policy — Cirque" },
    ];

    for (const routeCase of routes) {
      const response = await page.request.get(routeCase.path);
      expect(response.status()).toBe(200);
      const html = await response.text();
      // Read the <title> itself: og:title repeats the same text elsewhere in the document.
      const title = html.match(/<title[^>]*>([^<]*)<\/title>/)?.[1];
      expect(title, `SSR <title> on ${routeCase.path}`).toContain(routeCase.titleFragment);
    }

    await page.goto("/map/jackson-hole");
    await expect(page).toHaveTitle(/Jackson Hole 3D Snow Map — Cirque/);
    await expect(page.getByRole("banner").locator("select")).toHaveCount(0);
    // The map controls render only after hydration; an earlier click would abort module loading.
    await expect(page.getByRole("button", { name: "North America" })).toBeVisible();
    await page.getByRole("navigation", { name: "Cirque views" }).getByRole("link", { name: "Forecast" }).click();
    await expect(page).toHaveURL(/\/forecast\/jackson-hole/);
    await expect(
      page.getByRole("heading", { level: 1, name: "Jackson Hole" }),
    ).toBeVisible();
  });

  test("SSR emits OpenGraph/Twitter meta tags on /forecast/alta and serves /sitemap.xml and /robots.txt", async ({
    page,
  }) => {
    const forecastRes = await page.request.get("/forecast/alta");
    expect(forecastRes.status()).toBe(200);
    const forecastHtml = await forecastRes.text();
    expect(forecastHtml).toContain('property="og:title"');
    expect(forecastHtml).toContain("Alta Ski Area Snow Forecast — Cirque");
    expect(forecastHtml).toContain('property="og:description"');
    expect(forecastHtml).toContain('property="og:image"');
    expect(forecastHtml).toContain("https://cirque.ski/og-image.png");
    expect(forecastHtml).toContain('name="twitter:card"');

    const sitemapRes = await page.request.get("/sitemap.xml");
    expect(sitemapRes.status()).toBe(200);
    expect(sitemapRes.headers()["content-type"]).toContain("xml");
    const sitemapXml = await sitemapRes.text();
    expect(sitemapXml).toContain("<urlset");
    expect(sitemapXml).toContain("https://cirque.ski/forecast/alta");
    expect(sitemapXml).toContain("https://cirque.ski/map");
    expect(sitemapXml).toContain("https://cirque.ski/compare");

    const robotsRes = await page.request.get("/robots.txt");
    expect(robotsRes.status()).toBe(200);
    const robotsTxt = await robotsRes.text();
    expect(robotsTxt).toContain("Sitemap: https://cirque.ski/sitemap.xml");
  });

  test("App routes never hit TanStack Start 406 'Only HTML requests are supported here' API error", async ({
    page,
    isMobile,
  }) => {
    const apiUrls: string[] = [];
    const htmlOnlyResponses: string[] = [];

    page.on("request", (req) => {
      const url = req.url();
      if (url.includes("/v1/")) {
        apiUrls.push(url);
      }
    });
    page.on("response", (res) => {
      if (res.url().includes("/v1/") && res.status() === 406) {
        htmlOnlyResponses.push(`${res.status()} ${res.url()}`);
      }
    });

    await page.goto("/forecast/alta");
    await expect(
      page.getByRole("heading", { level: 1, name: "Alta Ski Area" }),
    ).toBeVisible();
    await expect(page.getByText(/Only HTML requests are supported here/i)).toHaveCount(0);

    await page.goto("/compare");
    await expect(
      page.getByRole("heading", { level: 1, name: "Powder Chase Comparison" }),
    ).toBeVisible();
    await expect(
      isMobile ? page.getByText("Alta Ski Area").first() : page.locator("tbody tr").first(),
    ).toBeVisible();
    await expect(page.getByText(/Only HTML requests are supported here/i)).toHaveCount(0);

    await page.goto("/accuracy");
    await expect(
      page.getByRole("heading", { name: "Model Verification Scorecard" }),
    ).toBeVisible();
    await expect(
      isMobile
        ? page.getByText("ML Ensemble").first()
        : page.locator("tbody tr").first(),
    ).toBeVisible();
    await expect(page.getByText(/Only HTML requests are supported here/i)).toHaveCount(0);

    await page.goto("/dashboard");
    await expect(page.getByText("Live Resort Snowfall Rankings")).toBeVisible();
    await expect(page.getByText("Unable to load live snowfall rankings")).toHaveCount(0);
    await expect(
      isMobile ? page.getByText("Alta Ski Area").first() : page.locator("tbody tr").first(),
    ).toBeVisible();
    await expect(page.getByText(/Only HTML requests are supported here/i)).toHaveCount(0);

    expect(htmlOnlyResponses).toEqual([]);
    expect(apiUrls.length).toBeGreaterThan(0);

    if (isExternalBaseUrl) {
      const externalOrigin = new URL(process.env.PLAYWRIGHT_BASE_URL!).origin;
      for (const apiUrl of apiUrls) {
        expect(new URL(apiUrl).origin).not.toBe(externalOrigin);
      }
    }
  });

  test("Header is a single h-14 row that contains all of its controls at desktop (1280x800) and mobile (390x844)", async ({
    page,
  }) => {
    test.setTimeout(60_000);
    const viewports = [
      { name: "desktop", width: 1280, height: 800 },
      { name: "mobile", width: 390, height: 844 },
    ];
    const routes = ["/", "/forecast/alta", "/dashboard", "/map", "/compare", "/accuracy"];

    for (const routePath of routes) {
      await page.goto(routePath);
      const header = page.getByRole("banner");
      await expect(header).toBeVisible();
      await expect(header.locator("select")).toHaveCount(0);

      for (const vp of viewports) {
        const label = `${vp.name} ${routePath}`;
        await page.setViewportSize({ width: vp.width, height: vp.height });

        // clientHeight leaves out the 1px bottom border, so h-14 is exactly 56px.
        expect(await header.evaluate((el) => el.clientHeight), `${label} header height`).toBe(56);

        // A wrapped second row would overflow the fixed height rather than grow it.
        const headerBox = (await header.boundingBox())!;
        const controls = [
          header.getByRole("link", { name: "Cirque", exact: true }),
          ...(await header.getByRole("navigation").getByRole("link").all()),
          header.getByRole("button", { name: "Settings" }),
        ];
        expect(controls).toHaveLength(6);
        for (const control of controls) {
          const box = await control.boundingBox();
          expect(box, `${label} control has a box`).not.toBeNull();
          expect(box!.y, `${label} control top`).toBeGreaterThanOrEqual(headerBox.y);
          expect(box!.y + box!.height, `${label} control bottom`).toBeLessThanOrEqual(
            headerBox.y + headerBox.height,
          );
          expect(box!.x, `${label} control left`).toBeGreaterThanOrEqual(0);
          expect(box!.x + box!.width, `${label} control right`).toBeLessThanOrEqual(vp.width);
        }

        const noHorizontalOverflow = await page.evaluate(
          () => document.documentElement.scrollWidth <= window.innerWidth + 1,
        );
        expect(noHorizontalOverflow, `${label} horizontal overflow`).toBe(true);
      }
    }
  });

  test("PrimaryNavPill x and height do not shift (<= 1px delta) across /, /dashboard, and /forecast/alta at 1280x800", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 800 });

    const measureNavPill = async (routePath: string) => {
      await page.goto(routePath);
      const pill = page
        .getByRole("banner")
        .locator('nav[aria-label="Page navigation"], nav[aria-label="Cirque views"]');
      await expect(pill).toBeVisible();
      const box = await pill.boundingBox();
      expect(box, `PrimaryNavPill boundingBox on ${routePath}`).not.toBeNull();
      return box!;
    };

    const homeBox = await measureNavPill("/");
    const dashboardBox = await measureNavPill("/dashboard");
    const forecastBox = await measureNavPill("/forecast/alta");

    expect(Math.abs(dashboardBox.x - homeBox.x)).toBeLessThanOrEqual(1);
    expect(Math.abs(forecastBox.x - homeBox.x)).toBeLessThanOrEqual(1);
    expect(Math.abs(dashboardBox.height - homeBox.height)).toBeLessThanOrEqual(1);
    expect(Math.abs(forecastBox.height - homeBox.height)).toBeLessThanOrEqual(1);
  });

  test("Dashboard preloads routes on intent and surfaces offline cached indicator when offline", async ({
    page,
    context,
    isMobile,
  }) => {
    await page.goto("/dashboard");
    await expect(
      page.getByRole("heading", { level: 1, name: "Mountain Forecast Dashboard" }),
    ).toBeVisible();

    // Wait for throttled Query cache persistence to flush to localStorage.
    await expect
      .poll(async () => {
        return page.evaluate(() => window.localStorage.getItem("cirque.query-cache.v1") !== null);
      })
      .toBe(true);

    // Hover & focus Compare link to trigger intent preloading, then go offline and navigate.
    const compareChunk = page.waitForResponse((res) =>
      /\/routes\/compare\.tsx\?.*\btsr-split=|\/assets\/compare-[^/]+\.js/.test(res.url()),
    );
    const fullMatrixLink = page.getByRole("link", { name: "Full Matrix" });
    await fullMatrixLink.hover();
    await fullMatrixLink.focus();
    await (await compareChunk).finished();
    await context.setOffline(true);
    await page.evaluate(() => {
      window.dispatchEvent(new Event("offline"));
    });

    await expect(page.getByTestId("offline-status-indicator")).toContainText("Offline · Cached");

    // Navigate to Compare while offline and verify cached data renders.
    await page.getByRole("link", { name: "Full Matrix" }).click();
    await expect(page).toHaveURL(/\/compare/);
    await expect(page.getByTestId("offline-status-indicator")).toContainText("Offline · Cached");
    await expect(
      isMobile ? page.getByText("Alta Ski Area").first() : page.getByRole("table"),
    ).toBeVisible();

    await context.setOffline(false);
  });

  test("Homepage verification section reflects live ledger coverage and canonical benchmark counts without inflated claims", async ({
    page,
  }) => {
    await page.route("**/v1/accuracy/live-summary", async (route) => {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          sampleCount: 1129,
          lastVerifiedAt: "2026-12-16T15:01:29.713Z",
          source: "d1",
          models: [
            {
              modelId: "cirque",
              displayName: "Cirque-3.0",
              sampleCount: 1129,
              maeCm: 4.83,
              crpsCm: 1.939,
              coverage80pct: 0.423,
              coverageSampleCount: 310,
              brier12in: 0.0182,
            },
            {
              modelId: "noaa_nbm",
              displayName: "NOAA NBM",
              sampleCount: 461,
              maeCm: 6.13,
              crpsCm: 6.13,
              coverage80pct: null,
              brier12in: 0.0434,
            },
          ],
        }),
      });
    });

    await page.goto("/");
    const section = page.locator('section[aria-labelledby="verification-ledger-heading"]');
    await expect(section).toBeVisible();
    await expect(section).toContainText("792 mountain sensors");
    await expect(section).toContainText("197,350 storms");
    await expect(section).toContainText("42.3% in range");
    await expect(section).toContainText("310 windows where a station measured new snow");
    await expect(section).toContainText("all 1,129 scored windows");

    const sectionText = await section.innerText();
    expect(sectionText).not.toContain("80% of the time");
    expect(sectionText).not.toContain("8 in 10");
    expect(sectionText).not.toMatch(/2[×x]\s*closer/i);
  });

  test("Research route (/research) renders Cirque-3.0 badges, reading tabs, and zero overflow", async ({
    page,
  }) => {
    await page.goto("/research");

    await expect(
      page.getByRole("heading", { level: 1, name: "Research & Engineering Readings" }),
    ).toBeVisible();
    await expect(page.getByText("Cirque-3.0 · Research Holdout")).toBeVisible();
    await expect(page.getByText("Cirque-1 · 2026-12")).toHaveCount(0);

    const paperTab = page.getByRole("tab", { name: "Technical Paper" });
    const overviewTab = page.getByRole("tab", { name: "Engineering Overview" });
    await expect(paperTab).toHaveAttribute("aria-selected", "true");
    await expect(async () => {
      await overviewTab.click();
      await expect(overviewTab).toHaveAttribute("aria-selected", "true");
    }).toPass();
    await expect(page.getByText("How Cirque Forecasts Mountain Snow")).toBeVisible();

    const noHorizontalOverflow = await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth + 1,
    );
    expect(noHorizontalOverflow).toBe(true);
  });

  test("SpotlightSearch stays within mobile viewports and supports keyboard Enter, ArrowDown, and document Escape", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 360, height: 800 });
    await page.goto("/forecast/alta");
    await expect(
      page.getByRole("heading", { level: 1, name: "Alta Ski Area" }),
    ).toBeVisible();

    await page.getByRole("button", { name: "Search mountains worldwide" }).click();
    const searchDialog = page.getByRole("dialog", { name: "Mountain Spotlight Search" });
    await expect(searchDialog).toBeVisible();

    const box = await searchDialog.boundingBox();
    expect(box).not.toBeNull();
    expect(box!.x).toBeGreaterThanOrEqual(0);
    expect(box!.x + box!.width).toBeLessThanOrEqual(360);

    const combobox = searchDialog.getByRole("combobox", {
      name: "Search mountains worldwide",
    });
    await combobox.fill("Jackson");

    const listbox = searchDialog.getByRole("listbox", { name: "Mountain search results" });
    await expect(listbox).toBeVisible();
    await expect(combobox).toHaveAttribute("aria-expanded", "true");

    // ArrowDown highlights the first option and updates aria-activedescendant + aria-selected.
    const firstOption = searchDialog.getByRole("option").first();
    await expect(firstOption).toBeVisible();
    await combobox.press("ArrowDown");
    await expect(firstOption).toHaveAttribute("aria-selected", "true");
    const firstOptionId = await firstOption.getAttribute("id");
    expect(firstOptionId).toBeTruthy();
    await expect(combobox).toHaveAttribute("aria-activedescendant", firstOptionId!);

    // Focus the clear button and press Escape — document-level listener must close dialog.
    const clearBtn = searchDialog.getByRole("button", { name: "Clear mountain search" });
    await clearBtn.focus();
    await page.keyboard.press("Escape");
    await expect(searchDialog).toBeHidden();

    // Reopen and press Enter with highlightIndex === -1 to select the first match.
    await page.getByRole("button", { name: "Search mountains worldwide" }).click();
    await expect(searchDialog).toBeVisible();
    await combobox.fill("Jackson");
    await expect(
      searchDialog.getByRole("option", { name: /Jackson Hole/i }),
    ).toBeVisible();
    await combobox.press("Enter");

    await expect(searchDialog).toBeHidden();
    await expect(page).toHaveURL(/\/forecast\/jackson-hole/);
    await expect(
      page.getByRole("heading", { level: 1, name: "Jackson Hole" }),
    ).toBeVisible();
  });

  test("Default to Dashboard switch stays synchronized between Dashboard header and Settings popover", async ({
    page,
  }) => {
    await page.goto("/dashboard");
    await expect(
      page.getByRole("heading", { level: 1, name: "Mountain Forecast Dashboard" }),
    ).toBeVisible();
    await expect(page.getByText(/featured resorts · \d+ tracked · \d+ active/)).toBeVisible();

    const headerSwitch = page.getByRole("switch", { name: "Default to Dashboard" });
    await expect(headerSwitch).toHaveAttribute("aria-checked", "false");
    await headerSwitch.click();
    await expect(headerSwitch).toHaveAttribute("aria-checked", "true");

    const settingsDialog = await openSettings(page);
    const settingsSwitch = settingsDialog.getByRole("switch", { name: "Start on Dashboard" });
    await expect(settingsSwitch).toHaveAttribute("aria-checked", "true");

    await settingsSwitch.click();
    await expect(settingsSwitch).toHaveAttribute("aria-checked", "false");
    await expect(headerSwitch).toHaveAttribute("aria-checked", "false");
  });

  test("Unknown /map/:slug renders 404 Resort map not found instead of silently showing Alta", async ({
    page,
  }) => {
    await page.goto("/map/not-a-real-resort");
    await expect(
      page.getByRole("heading", { level: 1, name: "Resort map not found" }),
    ).toBeVisible();
  });

  test("/research, /forecast/point without coords, and 404 pass axe-core accessibility checks", async ({
    page,
  }) => {
    await page.goto("/research");
    await expect(
      page.getByRole("heading", { level: 1, name: /Research & Engineering Readings/i }),
    ).toBeVisible();
    const researchAxe = await new AxeBuilder({ page })
      .disableRules(["color-contrast"])
      .analyze();
    expect(researchAxe.violations).toEqual([]);

    await page.goto("/forecast/point");
    await expect(
      page.getByRole("heading", { level: 1, name: /Coordinates required for point forecast/i }),
    ).toBeVisible();

    await page.goto("/forecast/nonexistent-resort-xyz");
    await expect(page.getByRole("heading", { level: 1, name: /Resort not found/i })).toBeVisible();
    const cta = page.getByRole("link", { name: "Browse All Resorts" });
    await expect(cta).toBeVisible();

    await page.goto("/this-route-does-not-exist");
    await expect(page).toHaveURL(/\/this-route-does-not-exist$/);
    await expect(page.getByRole("heading", { level: 1, name: "Page not found" })).toBeVisible();
    await expect(page.getByRole("link", { name: "Browse All Resorts" })).toBeVisible();
    await expect(page.getByRole("link", { name: "Back to Home" })).toBeVisible();
    const notFoundAxe = await new AxeBuilder({ page })
      .disableRules(["color-contrast"])
      .analyze();
    expect(notFoundAxe.violations).toEqual([]);
  });

  test("Travel Corridor UI renders verified UDOT/Caltrans cards and hides unverified or unmapped corridors", async ({
    page,
  }) => {
    await page.route("**/v1/travel/corridors/**", async (route) => {
      const url = new URL(route.request().url());
      if (url.pathname.endsWith("/little-cottonwood-canyon")) {
        return route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({
            corridor: {
              id: "little-cottonwood-canyon",
              name: "Little Cottonwood Canyon",
              provider: "udot",
              roadway: "SR-210",
            },
            checkedAt: "2026-12-19T14:00:00.000Z",
            road: {
              status: "reported",
              observations: [
                {
                  segment: "Mouth to Alta",
                  condition: "Snow packed",
                  weather: "Snowing",
                  restriction: "Traction law",
                  updatedAt: "2026-12-19T13:55:00.000Z",
                },
              ],
              source: { url: "https://udottraffic.utah.gov", updatedAt: "2026-12-19T13:55:00.000Z" },
            },
            traction: {
              status: "required",
              publishedOrder: { devicesRequired: true, type: "4wd_or_snow_tires", direction: "both" },
              source: { url: "https://udottraffic.utah.gov", updatedAt: "2026-12-19T13:55:00.000Z" },
            },
            closure: {
              status: "directional",
              events: [{ id: 1, scope: "lane", direction: "uphill", updatedAt: "2026-12-19T13:50:00.000Z" }],
              source: { url: "https://udottraffic.utah.gov", updatedAt: "2026-12-19T13:50:00.000Z" },
            },
            alerts: {
              status: "reported",
              items: [
                {
                  id: 101,
                  message: "Intermittent avalanche control delays expected.",
                  updatedAt: "2026-12-19T13:45:00.000Z",
                },
              ],
              source: { url: "https://udottraffic.utah.gov", updatedAt: "2026-12-19T13:45:00.000Z" },
            },
          }),
        });
      }

      if (url.pathname.endsWith("/donner-pass-i80")) {
        return route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({
            corridor: {
              id: "donner-pass-i80",
              name: "Donner Pass",
              provider: "caltrans",
              roadway: "I-80",
            },
            checkedAt: "2026-12-19T14:00:00.000Z",
            road: {
              status: "unknown",
              observations: [],
              source: { url: "https://quickmap.dot.ca.gov", updatedAt: null },
            },
            traction: {
              status: "not_required",
              publishedOrder: null,
              scope: "sampled_checkpoints_only",
              source: { url: "https://quickmap.dot.ca.gov", updatedAt: "2026-12-19T13:58:00.000Z" },
            },
            closure: {
              status: "unknown",
              events: [],
              source: { url: "https://quickmap.dot.ca.gov", updatedAt: null },
            },
            alerts: {
              status: "unknown",
              items: [],
              source: { url: "https://quickmap.dot.ca.gov", updatedAt: null },
            },
          }),
        });
      }

      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          corridor: {
            id: "big-cottonwood-canyon",
            name: "Big Cottonwood Canyon",
            provider: "udot",
            roadway: "SR-190",
          },
          checkedAt: "2026-12-19T14:00:00.000Z",
          road: {
            status: "unknown",
            observations: [],
            source: { url: "https://udottraffic.utah.gov", updatedAt: null },
          },
          traction: {
            status: "unknown",
            publishedOrder: null,
            source: { url: "https://udottraffic.utah.gov", updatedAt: null },
          },
          closure: {
            status: "unknown",
            events: [],
            source: { url: "https://udottraffic.utah.gov", updatedAt: null },
          },
          alerts: {
            status: "unknown",
            items: [],
            source: { url: "https://udottraffic.utah.gov", updatedAt: null },
          },
        }),
      });
    });

    await page.goto("/forecast/alta");
    await expect(
      page.getByText("Ski-Access Road Status — SR-210 Little Cottonwood Canyon"),
    ).toBeVisible();
    await expect(page.getByText("Traction Law Required")).toBeVisible();
    await expect(page.getByText("Directional Hold / Closure")).toBeVisible();
    await expect(page.getByText("Mouth to Alta:")).toBeVisible();
    await expect(
      page.getByText("Intermittent avalanche control delays expected."),
    ).toBeVisible();
    await expect(page.getByRole("link", { name: "Official Agency Feed" })).toHaveAttribute(
      "href",
      "https://udottraffic.utah.gov",
    );

    await page.goto("/forecast/palisades-tahoe");
    await expect(page.getByText("Ski-Access Road Status — I-80 Donner Pass")).toBeVisible();
    await expect(page.getByText("No Active Traction Order")).toBeVisible();
    await expect(page.getByText("Sampled checkpoints only")).toBeVisible();

    // Brighton maps to Big Cottonwood Canyon, which answers all-unknown: wait for that
    // response to settle before asserting the card stays hidden.
    const brightonCorridor = waitForCorridorResponse(page, "big-cottonwood-canyon");
    await page.goto("/forecast/brighton");
    await expect(page.getByText("7-Day Snowfall Outlook")).toBeVisible();
    await expectCorridorCardHiddenAfter(page, brightonCorridor);

    // Jackson Hole has no mapped corridor, so no corridor request may be issued at all.
    const corridorRequests: string[] = [];
    page.on("request", (req) => {
      if (req.url().includes("/v1/travel/corridors/")) {
        corridorRequests.push(req.url());
      }
    });
    await page.goto("/forecast/jackson-hole");
    await expect(page.getByText("7-Day Snowfall Outlook")).toBeVisible();
    await expect(page.getByRole("tab", { name: "Model Spread" })).toBeVisible();
    await expect(page.getByText(/Ski-Access Road Status/)).toHaveCount(0);
    expect(corridorRequests).toEqual([]);
  });

  test("/forecast/point renders forecast with valid coords, toggles units, and rejects invalid coords", async ({
    page,
  }) => {
    await page.goto(
      "/forecast/point?lat=40.588&lon=-111.638&elevationM=3000&name=Mount+Superior&region=Wasatch&country=US&timezone=America%2FDenver",
    );

    await expect(page.getByRole("heading", { level: 1, name: "Mount Superior" })).toBeVisible();
    await expect(page.getByText("Global Point Forecast")).toBeVisible();
    await expect(page.getByText("40.588°, -111.638°")).toBeVisible();
    await expect(page.getByText("7-Day Snowfall Outlook")).toBeVisible();
    await expect(page.getByRole("button", { name: /Return to /i })).toBeVisible();

    const bandGroup = page.locator('fieldset[aria-label="Elevation band"]');
    await expect(bandGroup).toContainText(/ft/);

    const settingsDialog = await openSettings(page);
    await settingsDialog.getByRole("button", { name: "°C / cm" }).click();
    await page.keyboard.press("Escape");
    await expect(settingsDialog).toBeHidden();

    // Mid band of the 3,000 m point: metric elevations, and no leftover imperial labels.
    await expect(bandGroup).toContainText("3,000 m");
    await expect(bandGroup).not.toContainText(/\bft\b/);

    await page.goto("/forecast/point");
    await expect(
      page.getByRole("heading", { level: 1, name: "Coordinates required for point forecast" }),
    ).toBeVisible();

    await page.goto("/forecast/point?lat=abc&lon=def");
    await expect(
      page.getByRole("heading", { level: 1, name: "Coordinates required for point forecast" }),
    ).toBeVisible();

    await page.goto("/forecast/point?lat=999&lon=-111.638");
    await expect(
      page.getByRole("heading", { level: 1, name: "Coordinates required for point forecast" }),
    ).toBeVisible();

    await page.route("**/v1/forecast/point*", async (route) => {
      return route.fulfill({
        status: 400,
        contentType: "application/json",
        body: JSON.stringify({ error: "Latitude must be between -90 and 90" }),
      });
    });
    await page.goto("/forecast/point?lat=40.589&lon=-111.638");
    await expect(page.getByText(/Unable to load forecast/)).toBeVisible();
    await expect(page.getByText("Latitude must be between -90 and 90")).toBeVisible();
  });

  test("API 500 and network failures degrade gracefully and recover on Retry across /forecast, /dashboard, and /compare", async ({
    page,
    isMobile,
  }) => {
    let failForecast = true;
    await page.route("**/v1/resorts/alta/forecast", async (route) => {
      if (failForecast) {
        return route.fulfill({
          status: 500,
          contentType: "application/json",
          body: JSON.stringify({ error: "Upstream NWP unavailable" }),
        });
      }
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify(getFixtureForecast("alta")),
      });
    });

    await page.goto("/forecast/alta");
    await expect(page.getByText("Unable to load forecast for Alta Ski Area")).toBeVisible();
    await expect(page.getByText("Upstream NWP unavailable")).toBeVisible();

    failForecast = false;
    await page.getByRole("button", { name: "Retry" }).click();
    await expect(page.getByText("7-Day Snowfall Outlook")).toBeVisible();

    let failDashboard = true;
    await page.route("**/v1/dashboard*", async (route) => {
      if (failDashboard) {
        return route.fulfill({
          status: 500,
          contentType: "application/json",
          body: JSON.stringify({ message: "Dashboard store offline" }),
        });
      }
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify(getFixtureDashboard()),
      });
    });

    let failCompare = true;
    await page.route("**/v1/compare", async (route) => {
      if (failCompare) {
        return route.fulfill({
          status: 500,
          contentType: "application/json",
          body: JSON.stringify({ error: "Compare store offline" }),
        });
      }
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify(getFixtureCompare()),
      });
    });

    await page.goto("/dashboard");
    await expect(page.getByText("Unable to load live snowfall rankings")).toBeVisible();

    failDashboard = false;
    failCompare = false;
    await page.getByRole("button", { name: "Retry" }).click();
    await expect(page.getByRole("button", { name: /^All \(\d+\)$/ })).toBeVisible();

    failCompare = true;
    await page.route("**/v1/compare", async (route) => {
      if (failCompare) {
        return route.fulfill({
          status: 500,
          contentType: "application/json",
          body: JSON.stringify({ message: "Compare feed down" }),
        });
      }
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify(getFixtureCompare()),
      });
    });

    await page.goto("/compare");
    await expect(page.getByText("Compare feed down")).toBeVisible();

    failCompare = false;
    await page.getByRole("button", { name: "Retry" }).click();
    await expect(
      isMobile ? page.getByText("Alta Ski Area").first() : page.getByRole("table"),
    ).toBeVisible();
  });

  test("TravelCorridorCard renders verified road status and hides when all fields are unknown", async ({
    page,
  }) => {
    await page.route("**/v1/travel/corridors/little-cottonwood-canyon", async (route) => {
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          corridor: {
            id: "little-cottonwood-canyon",
            name: "Little Cottonwood Canyon",
            provider: "UDOT",
            roadway: "SR-210",
          },
          checkedAt: "2026-12-19T14:00:00Z",
          road: {
            status: "reported",
            observations: [
              { segment: "Mouth to Alta", condition: "Snow packed", restriction: "4WD/Chains" },
            ],
            source: { url: "https://udottraffic.utah.gov/", updatedAt: "2026-12-19T13:50:00Z" },
          },
          traction: {
            status: "required",
            publishedOrder: { devicesRequired: true, type: "Traction Law", direction: "Both" },
            scope: "sampled_checkpoints_only",
            source: { url: "https://udottraffic.utah.gov/", updatedAt: "2026-12-19T13:50:00Z" },
          },
          closure: {
            status: "unknown",
            events: [],
            source: { url: "https://udottraffic.utah.gov/", updatedAt: null },
          },
          alerts: {
            status: "reported",
            items: [{ id: 1, message: "Intermittent avalanche control delays", updatedAt: "2026-12-19T13:45:00Z" }],
            source: { url: "https://udottraffic.utah.gov/", updatedAt: "2026-12-19T13:45:00Z" },
          },
        }),
      });
    });

    await page.goto("/forecast/alta");
    await expect(
      page.getByText("Ski-Access Road Status — SR-210 Little Cottonwood Canyon"),
    ).toBeVisible();
    await expect(page.getByText("Traction Law Required")).toBeVisible();
    await expect(page.getByText("Sampled checkpoints only")).toBeVisible();
    await expect(page.getByText(/Mouth to Alta:/)).toBeVisible();
    await expect(page.getByText("Intermittent avalanche control delays")).toBeVisible();

    await page.route("**/v1/travel/corridors/little-cottonwood-canyon", async (route) => {
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          corridor: {
            id: "little-cottonwood-canyon",
            name: "Little Cottonwood Canyon",
            provider: "UDOT",
            roadway: "SR-210",
          },
          checkedAt: "2026-12-19T14:00:00Z",
          road: { status: "unknown", observations: [], source: { url: "https://udottraffic.utah.gov/", updatedAt: null } },
          traction: { status: "unknown", publishedOrder: null, source: { url: "https://udottraffic.utah.gov/", updatedAt: null } },
          closure: { status: "unknown", events: [], source: { url: "https://udottraffic.utah.gov/", updatedAt: null } },
          alerts: { status: "unknown", items: [], source: { url: "https://udottraffic.utah.gov/", updatedAt: null } },
        }),
      });
    });

    // Snowbird shares Little Cottonwood Canyon, now answering all-unknown: wait for the
    // new response to settle before asserting the card is suppressed. Alta's answer may already
    // be persisted, and is still fresh, so drop it or Snowbird would never ask again.
    await page.addInitScript(() => window.localStorage.removeItem("cirque.query-cache.v1"));
    const snowbirdCorridor = waitForCorridorResponse(page, "little-cottonwood-canyon");
    await page.goto("/forecast/snowbird");
    await expect(page.getByRole("heading", { level: 1, name: "Snowbird" })).toBeVisible();
    await expectCorridorCardHiddenAfter(page, snowbirdCorridor);

    // Donner Pass (palisades-tahoe) should deduplicate "I-80" in the heading and render NWS alert-only status cleanly.
    await page.route("**/v1/travel/corridors/donner-pass-i80", async (route) => {
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          corridor: {
            id: "donner-pass-i80",
            name: "I-80 Donner Summit (Kingvale–Donner Lake)",
            provider: "caltrans",
            roadway: "I-80",
          },
          checkedAt: "2026-12-19T14:00:00Z",
          road: { status: "unknown", observations: [], source: { url: "https://quickmap.dot.ca.gov/", updatedAt: null } },
          traction: {
            status: "unknown",
            publishedOrder: null,
            scope: "sampled_checkpoints_only",
            source: { url: "https://cwwp2.dot.ca.gov/data/d3/cc/ccStatusD03.json", updatedAt: null },
          },
          closure: { status: "unknown", events: [], source: { url: "https://quickmap.dot.ca.gov/", updatedAt: null } },
          alerts: {
            status: "reported",
            items: [
              {
                id: 801,
                message: "Winter Storm Warning for Donner Summit",
                updatedAt: "2026-12-19T13:55:00Z",
              },
            ],
            source: {
              url: "https://api.weather.gov/alerts/active?zone=CAZ072,CAZ133",
              updatedAt: "2026-12-19T13:55:00Z",
            },
          },
        }),
      });
    });

    await page.goto("/forecast/palisades-tahoe");
    await expect(
      page.getByText("Ski-Access Road Status — I-80 Donner Summit (Kingvale–Donner Lake)"),
    ).toBeVisible();
    await expect(page.getByText("Active Weather Alert")).toBeVisible();
    await expect(page.getByText("Winter Storm Warning for Donner Summit")).toBeVisible();
    await expect(page.getByText("Sampled checkpoints only")).toBeHidden();
  });

  test("AlertsBanner expands and collapses alert details", async ({ page }) => {
    await page.route("**/v1/resorts/alta/alerts", async (route) => {
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          resort: "alta",
          alerts: [
            {
              id: "nws-winter-storm-1",
              event: "Winter Storm Warning",
              severity: "severe",
              headline: "Heavy mountain snow expected through Sunday evening.",
              description: "Total snow accumulations of 18 to 26 inches above 8,500 feet.",
              source: "NWS Salt Lake City",
              expiresAt: new Date(Date.now() + 6 * 3_600_000).toISOString(),
            },
          ],
        }),
      });
    });

    await page.goto("/forecast/alta");
    const alertsRegion = page.getByRole("region", { name: "Active weather alerts" });
    await expect(alertsRegion).toBeVisible();
    await expect(alertsRegion.getByText("Winter Storm Warning")).toBeVisible();

    const detailsBtn = alertsRegion.getByRole("button", { name: "Details" });
    await expect(detailsBtn).toHaveAttribute("aria-expanded", "false");
    await expect(alertsRegion.getByText(/18 to 26 inches/)).toHaveCount(0);

    await detailsBtn.click();
    const hideBtn = alertsRegion.getByRole("button", { name: "Hide details" });
    await expect(hideBtn).toHaveAttribute("aria-expanded", "true");
    await expect(alertsRegion.getByText(/18 to 26 inches/)).toBeVisible();

    await hideBtn.click();
    await expect(alertsRegion.getByRole("button", { name: "Details" })).toHaveAttribute(
      "aria-expanded",
      "false",
    );
  });

  test("Start on Dashboard preference redirects / to /dashboard", async ({ page }) => {
    await page.addInitScript(() => {
      window.localStorage.setItem("cirque:default-dashboard", "true");
    });

    await page.goto("/");
    await expect(page).toHaveURL(/\/dashboard$/);
    await expect(
      page.getByRole("heading", { level: 1, name: "Mountain Forecast Dashboard" }),
    ).toBeVisible();
  });

  test("Cmd/Ctrl+K opens Spotlight Search and HourlyStrip supports ArrowLeft/ArrowRight navigation", async ({
    page,
  }) => {
    await page.goto("/forecast/alta");
    await expect(page.getByRole("heading", { level: 1, name: "Alta Ski Area" })).toBeVisible();

    const spotlightDialog = page.getByRole("dialog", { name: "Mountain Spotlight Search" });
    // Both modifiers are bound (metaKey || ctrlKey), so exercise each one.
    for (const shortcut of ["Control+k", "Meta+k"]) {
      await page.keyboard.press(shortcut);
      await expect(spotlightDialog).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(spotlightDialog).toHaveCount(0);
    }

    const hourButtons = page.locator("[data-hour-time]");
    const count = await hourButtons.count();
    expect(count).toBeGreaterThan(2);

    const firstTime = await hourButtons.nth(0).getAttribute("data-hour-time");
    const secondTime = await hourButtons.nth(1).getAttribute("data-hour-time");
    await hourButtons.nth(0).focus();
    await page.keyboard.press("ArrowRight");
    const focusedAfterRight = await page.evaluate(() =>
      document.activeElement?.getAttribute("data-hour-time"),
    );
    expect(focusedAfterRight).toBe(secondTime);

    await page.keyboard.press("ArrowLeft");
    const focusedAfterLeft = await page.evaluate(() =>
      document.activeElement?.getAttribute("data-hour-time"),
    );
    expect(focusedAfterLeft).toBe(firstTime);
  });

  test("Persisted query cache preserves forecast data on reload and surfaces non-destructive retry banner on refetch error", async ({
    page,
  }) => {
    await page.goto("/forecast/alta");
    await expect(page.getByRole("heading", { level: 1, name: "Alta Ski Area" })).toBeVisible();
    await expect(page.getByText("7-Day Snowfall Outlook")).toBeVisible();

    await expect
      .poll(async () => {
        return page.evaluate(() => window.localStorage.getItem("cirque.query-cache.v1") !== null);
      })
      .toBe(true);

    // Age persisted queries past the 10m staleTime so reload triggers a background refetch.
    await page.evaluate(() => {
      const raw = window.localStorage.getItem("cirque.query-cache.v1");
      if (!raw) return;
      const parsed = JSON.parse(raw) as {
        clientState?: { queries?: Array<{ state?: { dataUpdatedAt?: number } }> };
      };
      const staleTs = Date.now() - 15 * 60 * 1000;
      for (const q of parsed.clientState?.queries ?? []) {
        if (q.state && typeof q.state.dataUpdatedAt === "number") {
          q.state.dataUpdatedAt = staleTs;
        }
      }
      window.localStorage.setItem("cirque.query-cache.v1", JSON.stringify(parsed));
    });

    let failRefetch = true;
    await page.route("**/v1/resorts/alta/forecast", async (route) => {
      if (failRefetch) {
        return route.fulfill({
          status: 500,
          contentType: "application/json",
          body: JSON.stringify({ error: "Background refresh failed" }),
        });
      }
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify(getFixtureForecast("alta")),
      });
    });

    await page.reload();
    await expect(page.getByRole("heading", { level: 1, name: "Alta Ski Area" })).toBeVisible();
    await expect(page.getByText("7-Day Snowfall Outlook")).toBeVisible();
    await expect(page.getByTestId("stale-cache-retry-banner")).toBeVisible();

    failRefetch = false;
    await page.getByTestId("stale-cache-retry-banner").getByRole("button", { name: "Retry" }).click();
    await expect(page.getByTestId("stale-cache-retry-banner")).toHaveCount(0);
    await expect(page.getByText("7-Day Snowfall Outlook")).toBeVisible();
  });

  test("/llms.txt, /research.md, and /research.json serve valid machine-readable documents", async ({
    request,
  }) => {
    const llmsRes = await request.get("/llms.txt");
    expect(llmsRes.status()).toBe(200);
    expect(llmsRes.headers()["content-type"]).toContain("text/plain");
    const llmsText = await llmsRes.text();
    expect(llmsText).toContain("Cirque");

    const mdRes = await request.get("/research.md");
    expect(mdRes.status()).toBe(200);
    expect(mdRes.headers()["content-type"]).toContain("text/markdown");
    const mdText = await mdRes.text();
    expect(mdText.length).toBeGreaterThan(100);

    const jsonRes = await request.get("/research.json");
    expect(jsonRes.status()).toBe(200);
    expect(jsonRes.headers()["content-type"]).toContain("application/json");
    const jsonBody = await jsonRes.json();
    expect(jsonBody).toBeTruthy();
  });

  test("Multi-route axe-core accessibility sweep has 0 violations and valid skip-link landmarks", async ({
    page,
  }) => {
    const routes = [
      "/",
      "/dashboard",
      "/forecast/alta",
      "/compare",
      "/accuracy",
      "/research",
      "/about",
      "/privacy",
      "/map/nonexistent-resort",
    ];

    for (const routePath of routes) {
      await page.goto(routePath);
      await expect(page.locator("#main-content")).toHaveAttribute("tabindex", "-1");
      await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
      const results = await new AxeBuilder({ page })
        .exclude(".TanStackRouterDevtools")
        .analyze();
      expect(results.violations, `Axe violations on ${routePath}`).toEqual([]);
    }
  });
});
