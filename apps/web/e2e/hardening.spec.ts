import AxeBuilder from "@axe-core/playwright";
import { type Page, expect, test } from "@playwright/test";
import {
  getFixtureAccuracy,
  getFixtureCompare,
  getFixtureDashboard,
  getFixturePointForecast,
} from "../src/lib/fixtures";
import { ALL_UNKNOWN_CORRIDOR, installCirqueApiMocks } from "./api-mocks";

const isExternalBaseUrl = Boolean(process.env.PLAYWRIGHT_BASE_URL);

async function waitForPersistedCacheTokens(page: Page, tokens: readonly string[]) {
  await expect
    .poll(() =>
      page.evaluate((requiredTokens) => {
        const raw = window.localStorage.getItem("cirque.query-cache.v1");
        if (!raw) return false;
        return requiredTokens.every((token) => raw.includes(token));
      }, [...tokens]),
    )
    .toBe(true);
}

async function agePersistedQueries(page: Page, queryKeyPrefix: readonly string[], ageMs = 35 * 60 * 1000) {
  await page.evaluate(
    ({ prefix, deltaMs }) => {
      const raw = window.localStorage.getItem("cirque.query-cache.v1");
      if (!raw) return;
      const parsed = JSON.parse(raw) as {
        clientState?: {
          queries?: Array<{ queryKey?: unknown[]; state?: { dataUpdatedAt?: number } }>;
        };
      };
      const staleTs = Date.now() - deltaMs;
      for (const query of parsed.clientState?.queries ?? []) {
        const matches =
          Array.isArray(query.queryKey) &&
          prefix.every((part, idx) => query.queryKey?.[idx] === part);
        if (matches && query.state) {
          query.state.dataUpdatedAt = staleTs;
        }
      }
      window.localStorage.setItem("cirque.query-cache.v1", JSON.stringify(parsed));
    },
    { prefix: [...queryKeyPrefix], deltaMs: ageMs },
  );
}

test.describe("Cirque Web Hardening E2E (#407)", () => {
  let pageErrors: Error[] = [];

  test.beforeEach(async ({ page }) => {
    pageErrors = [];
    page.on("pageerror", (error) => {
      pageErrors.push(error);
    });

    if (!isExternalBaseUrl) {
      await installCirqueApiMocks(page);
    }
  });

  test.afterEach(async () => {
    expect(pageErrors).toEqual([]);
  });

  test("/research hydrates cleanly without <figure> inside <p>, exposes unique table landmarks, and passes axe-core", async ({
    page,
  }) => {
    const consoleErrors: string[] = [];
    page.on("console", (msg) => {
      if (msg.type() === "error") {
        consoleErrors.push(msg.text());
      }
    });

    await page.goto("/research");
    await expect(
      page.getByRole("heading", { level: 1, name: "Research & Engineering Readings" }),
    ).toBeVisible();

    await expect(page.locator("article figure").first()).toBeVisible();
    await expect(page.locator("article p figure")).toHaveCount(0);

    const tableRegions = page.locator('article [role="region"]');
    const regionCount = await tableRegions.count();
    expect(regionCount).toBeGreaterThanOrEqual(2);
    const regionLabels = await tableRegions.evaluateAll((els) =>
      els.map((el) => el.getAttribute("aria-label") ?? ""),
    );
    expect(regionLabels.every((label) => label.startsWith("Research data table"))).toBe(true);
    expect(new Set(regionLabels).size).toBe(regionLabels.length);

    const axeResults = await new AxeBuilder({ page })
      .exclude(".TanStackRouterDevtools")
      .exclude(".tsqd-parent-container")
      .disableRules(["color-contrast"])
      .analyze();
    expect(axeResults.violations).toEqual([]);

    const hydrationErrors = consoleErrors.filter((text) => /hydrat/i.test(text));
    expect(hydrationErrors).toEqual([]);
  });

  test("TravelCorridorCard suppresses card after all-unknown response settles", async ({
    page,
  }) => {
    test.skip(isExternalBaseUrl, "Requires deterministic mocked travel corridor response");

    await page.route("**/v1/travel/corridors/little-cottonwood-canyon", (route) =>
      route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify(ALL_UNKNOWN_CORRIDOR),
      }),
    );

    const corridorResponsePromise = page.waitForResponse((res) =>
      res.url().includes("/v1/travel/corridors/little-cottonwood-canyon"),
    );

    await page.goto("/forecast/alta");
    await expect(
      page.getByRole("heading", { level: 1, name: "Alta Ski Area" }),
    ).toBeVisible();

    const corridorRes = await corridorResponsePromise;
    expect(corridorRes.status()).toBe(200);
    await page.evaluate(
      () =>
        new Promise<void>((resolve) => {
          requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
        }),
    );

    await expect(page.getByText(/Ski-Access Road Status/)).toHaveCount(0);
  });

  test("/forecast/point sends only supported API query parameters (no region/country 400 mismatch)", async ({
    page,
  }) => {
    test.skip(isExternalBaseUrl, "Requires deterministic mocked point forecast request inspection");

    const requestedUrls: string[] = [];
    await page.route("**/v1/forecast/point*", (route) => {
      const reqUrl = route.request().url();
      requestedUrls.push(reqUrl);
      const parsed = new URL(reqUrl);
      if (parsed.searchParams.has("region") || parsed.searchParams.has("country")) {
        return route.fulfill({
          status: 400,
          contentType: "application/json",
          body: JSON.stringify({ error: "Invalid request parameters", path: "/v1/forecast/point" }),
        });
      }
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify(
          getFixturePointForecast({
            name: parsed.searchParams.get("name") ?? "Mount Superior",
            region: "Custom Point",
            country: "US",
            latitude: Number(parsed.searchParams.get("lat") ?? "40.588"),
            longitude: Number(parsed.searchParams.get("lon") ?? "-111.638"),
            elevationM: Number(parsed.searchParams.get("elevationM") ?? "3000"),
            timezone: parsed.searchParams.get("timezone") ?? "America/Denver",
            isCurated: false,
          }),
        ),
      });
    });

    await page.goto(
      "/forecast/point?lat=40.588&lon=-111.638&elevationM=3000&name=Mount+Superior&region=Wasatch&country=US&timezone=America%2FDenver",
    );

    await expect(page.getByRole("heading", { level: 1, name: "Mount Superior" })).toBeVisible();
    await expect(page.getByText("Global Point Forecast")).toBeVisible();
    expect(requestedUrls.length).toBeGreaterThan(0);
    const pointUrl = new URL(requestedUrls[0]!);
    expect(pointUrl.searchParams.has("region")).toBe(false);
    expect(pointUrl.searchParams.has("country")).toBe(false);
    expect(pointUrl.searchParams.get("name")).toBe("Mount Superior");
  });

  test("Reload with route-specific persisted cirque.query-cache.v1 hydrates cleanly on /forecast/alta, /dashboard, and /compare", async ({
    page,
  }) => {
    const consoleErrors: string[] = [];
    page.on("console", (msg) => {
      if (msg.type() === "error") {
        consoleErrors.push(msg.text());
      }
    });

    const routeChecks: ReadonlyArray<{
      path: string;
      heading: string;
      cacheTokens: readonly string[];
    }> = [
      {
        path: "/forecast/alta",
        heading: "Alta Ski Area",
        cacheTokens: ['"forecast"', '"alta"'],
      },
      {
        path: "/dashboard",
        heading: "Mountain Forecast Dashboard",
        cacheTokens: ['"dashboard"'],
      },
      {
        path: "/compare",
        heading: "Powder Chase Comparison",
        cacheTokens: ['"compare"'],
      },
    ];

    for (const check of routeChecks) {
      await page.goto(check.path);
      await expect(
        page.getByRole("heading", { level: 1, name: check.heading }),
      ).toBeVisible();

      await waitForPersistedCacheTokens(page, check.cacheTokens);

      await page.reload();
      await expect(
        page.getByRole("heading", { level: 1, name: check.heading }),
      ).toBeVisible();
    }

    const hydrationErrors = consoleErrors.filter((text) => /hydrat/i.test(text));
    expect(hydrationErrors).toEqual([]);
  });

  test("Stale cache + single-query 503 refetch on /dashboard preserves rankings and recovers via inline retry banner", async ({
    page,
  }) => {
    test.skip(isExternalBaseUrl, "Requires deterministic mocked 503 dashboard response");

    await page.goto("/dashboard");
    await expect(
      page.getByRole("heading", { level: 1, name: "Mountain Forecast Dashboard" }),
    ).toBeVisible();
    await expect(page.getByText("Alta Ski Area").first()).toBeVisible();

    await waitForPersistedCacheTokens(page, ['"dashboard"', '"compare"']);
    await agePersistedQueries(page, ["dashboard"]);

    // Only /v1/dashboard fails with 503 while /v1/compare still succeeds.
    let failDashboard = true;
    await page.route("**/v1/dashboard*", (route) => {
      if (failDashboard) {
        return route.fulfill({
          status: 503,
          contentType: "application/json",
          body: JSON.stringify({ error: "Dashboard refresh temporarily unavailable" }),
        });
      }
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify(getFixtureDashboard()),
      });
    });

    await page.reload();
    await expect(page.getByText("Alta Ski Area").first()).toBeVisible();
    await expect(page.getByText("Unable to load live snowfall rankings")).toHaveCount(0);

    const banner = page.getByTestId("stale-cache-retry-banner");
    await expect(banner).toBeVisible();
    await expect(banner).toContainText("Showing cached rankings");

    failDashboard = false;
    await banner.getByRole("button", { name: "Retry" }).click();
    await expect(banner).toHaveCount(0);
    await expect(page.getByText("Alta Ski Area").first()).toBeVisible();
  });

  test("Stale cache + 503 refetch on /compare preserves comparison view and recovers via inline retry banner", async ({
    page,
    isMobile,
  }) => {
    test.skip(isExternalBaseUrl, "Requires deterministic mocked 503 refetch responses");

    await page.goto("/compare");
    await expect(
      page.getByRole("heading", { level: 1, name: "Powder Chase Comparison" }),
    ).toBeVisible();
    await expect(
      isMobile ? page.getByText("Alta Ski Area").first() : page.locator("tbody tr").first(),
    ).toBeVisible();
    await waitForPersistedCacheTokens(page, ['"compare"']);
    await agePersistedQueries(page, ["compare"]);

    let failCompare = true;
    await page.route("**/v1/compare", (route) => {
      if (failCompare) {
        return route.fulfill({
          status: 503,
          contentType: "application/json",
          body: JSON.stringify({ error: "Compare upstream 503" }),
        });
      }
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify(getFixtureCompare()),
      });
    });

    await page.reload();
    await expect(
      isMobile ? page.getByText("Alta Ski Area").first() : page.locator("tbody tr").first(),
    ).toBeVisible();
    const compareBanner = page.getByTestId("stale-cache-retry-banner");
    await expect(compareBanner).toBeVisible();
    await expect(compareBanner).toContainText("Showing cached comparison");

    failCompare = false;
    await compareBanner.getByRole("button", { name: "Retry" }).click();
    await expect(compareBanner).toHaveCount(0);
  });

  test("Stale cache + 503 refetch on /map preserves map view and recovers via inline retry banner", async ({
    page,
  }) => {
    test.skip(isExternalBaseUrl, "Requires deterministic mocked 503 refetch responses");
    test.setTimeout(60_000);

    await page.goto("/map");
    const mapOrFallback = page
      .locator(".maplibregl-map")
      .or(page.getByTestId("map-webgl-fallback"));
    await expect(mapOrFallback).toBeVisible();
    await waitForPersistedCacheTokens(page, ['"compare"']);
    await agePersistedQueries(page, ["compare"]);

    let failCompare = true;
    await page.route("**/v1/compare", (route) => {
      if (failCompare) {
        return route.fulfill({
          status: 503,
          contentType: "application/json",
          body: JSON.stringify({ error: "Map compare upstream 503" }),
        });
      }
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify(getFixtureCompare()),
      });
    });

    await page.reload();
    await expect(mapOrFallback).toBeVisible();
    const mapBanner = page.getByTestId("stale-cache-retry-banner");
    await expect(mapBanner).toBeVisible();
    await expect(mapBanner).toContainText("Showing cached map data");

    failCompare = false;
    await mapBanner.getByRole("button", { name: "Retry" }).click();
    await expect(mapBanner).toHaveCount(0);
  });

  test("Stale cache + 503 refetch on /accuracy preserves scorecard and recovers via inline retry banner", async ({
    page,
  }) => {
    test.skip(isExternalBaseUrl, "Requires deterministic mocked 503 refetch responses");

    await page.goto("/accuracy");
    await expect(
      page.getByRole("heading", { name: "Model Verification Scorecard" }),
    ).toBeVisible();
    await waitForPersistedCacheTokens(page, ['"accuracy"']);
    await agePersistedQueries(page, ["accuracy"]);

    let failAccuracy = true;
    await page.route("**/v1/accuracy", (route) => {
      if (failAccuracy) {
        return route.fulfill({
          status: 503,
          contentType: "application/json",
          body: JSON.stringify({ error: "Accuracy ledger 503" }),
        });
      }
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify(getFixtureAccuracy()),
      });
    });

    await page.reload();
    await expect(
      page.getByRole("heading", { name: "Model Verification Scorecard" }),
    ).toBeVisible();
    const accuracyBanner = page.getByTestId("stale-cache-retry-banner");
    await expect(accuracyBanner).toBeVisible();
    await expect(accuracyBanner).toContainText("Showing cached accuracy scorecard");

    failAccuracy = false;
    await accuracyBanner.getByRole("button", { name: "Retry" }).click();
    await expect(accuracyBanner).toHaveCount(0);
  });

  test("Machine-readable /forecast/alta.md serves Markdown forecast", async ({ request }) => {
    const forecastMdRes = await request.get("/forecast/alta.md");
    expect(forecastMdRes.status()).toBe(200);
    expect(forecastMdRes.headers()["content-type"]).toContain("text/markdown");
    const forecastMd = await forecastMdRes.text();
    expect(forecastMd).toContain("Alta Ski Area");
  });
});
