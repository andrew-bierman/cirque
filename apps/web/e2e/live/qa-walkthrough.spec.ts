import { expect, test } from "@playwright/test";

/** The live suite tests a local or preview build. It must never add traffic to production. */
function assertNotProduction(name: string, url: string): string {
  const { hostname } = new URL(url);
  if (hostname === "cirque.ski" || hostname.endsWith(".cirque.ski")) {
    throw new Error(`${name} must not point at production (${hostname})`);
  }
  return url.replace(/\/+$/, "");
}

function getApiBaseUrl(): string {
  const configured = process.env.VITE_API_URL?.trim();
  if (!configured) {
    throw new Error("Set VITE_API_URL to the API under test, such as http://127.0.0.1:8787");
  }
  return assertNotProduction("VITE_API_URL", configured);
}

async function fetchApiJson<T>(path: string): Promise<{ status: number; data: T }> {
  const url = `${getApiBaseUrl()}${path}`;
  const res = await fetch(url, {
    signal: AbortSignal.timeout(30_000),
    headers: { Accept: "application/json" },
  });
  const data = (await res.json()) as T;
  return { status: res.status, data };
}

interface ResortCatalogItem {
  slug: string;
  name: string;
}

interface AlertItem {
  startsAt?: string | null;
  expiresAt?: string | null;
  headline?: string;
}

interface AlertsResponsePayload {
  alerts: AlertItem[];
}

test.describe("Live QA Walkthrough (non-mocked)", () => {
  test.beforeAll(({ baseURL }) => {
    getApiBaseUrl();
    assertNotProduction("PLAYWRIGHT_BASE_URL", baseURL ?? "");
  });

  // The dev server fills in bundled sample data when the API is unreachable
  test.afterEach(async ({ page }) => {
    await expect(page.getByRole("img", { name: /^Preview data/ })).toHaveCount(0);
  });

  test("H1: Homepage loads with 40 real resorts, storm leaders, zero pageerrors, and zero overflow", async ({
    page,
  }) => {
    const pageErrors: Error[] = [];
    page.on("pageerror", (err) => {
      pageErrors.push(err);
    });

    const { status: apiStatus, data: resorts } =
      await fetchApiJson<ResortCatalogItem[]>("/v1/resorts");
    expect(apiStatus).toBe(200);
    expect(Array.isArray(resorts)).toBe(true);
    expect(resorts).toHaveLength(40);

    const response = await page.goto("/");
    expect(response?.status()).toBe(200);
    await expect(page).toHaveTitle(/Cirque/);

    const heroHeading = page.getByRole("heading", {
      level: 1,
      name: "The best mountain snow data, completely free.",
    });
    await expect(heroHeading).toBeVisible();

    const stormLeadersSection = page.locator(
      'section[aria-labelledby="storm-leaders-heading"]',
    );
    await expect(stormLeadersSection).toBeVisible();
    await expect(
      stormLeadersSection.getByRole("heading", {
        name: "Live 48-hour storm leaders",
      }),
    ).toBeVisible();

    const forecastLinks = stormLeadersSection.locator('a[href^="/forecast/"]');
    await expect(forecastLinks.first()).toBeVisible();
    expect(await forecastLinks.count()).toBeGreaterThanOrEqual(1);

    const hasOverflow = await page.evaluate(
      () => document.documentElement.scrollWidth > window.innerWidth + 1,
    );
    expect(hasOverflow).toBe(false);
    expect(pageErrors).toEqual([]);
  });

  test("H2: Resort forecast pages load real data and storm leader navigation works", async ({
    page,
  }) => {
    const { status: apiStatus, data: resorts } =
      await fetchApiJson<ResortCatalogItem[]>("/v1/resorts");
    expect(apiStatus).toBe(200);
    const nameBySlug = new Map(resorts.map((r) => [r.slug, r.name]));

    for (const slug of ["alta", "jackson-hole", "mt-baker"] as const) {
      const expectedName = nameBySlug.get(slug);
      expect(expectedName).toBeTruthy();

      const res = await page.goto(`/forecast/${slug}`);
      expect(res?.status()).toBe(200);
      await expect(page).toHaveURL(new RegExp(`/forecast/${slug}(?:\\?|$)`));

      const h1 = page.getByRole("heading", { level: 1 });
      await expect(h1).toHaveText(expectedName!);

      await expect(page.getByText("7-Day Snowfall Outlook")).toBeVisible();

      const bandGroup = page.locator('fieldset[aria-label="Elevation band"]');
      await expect(bandGroup).toBeVisible();
      await expect(bandGroup.getByRole("button", { name: /base/i })).toBeVisible();
      await expect(bandGroup.getByRole("button", { name: /mid/i })).toBeVisible();
      await expect(bandGroup.getByRole("button", { name: /summit/i })).toBeVisible();
    }

    await page.goto("/");
    const stormLeadersSection = page.locator(
      'section[aria-labelledby="storm-leaders-heading"]',
    );
    const firstLeaderLink = stormLeadersSection
      .locator('a[href^="/forecast/"]')
      .first();
    await expect(firstLeaderLink).toBeVisible();
    const leaderHref = await firstLeaderLink.getAttribute("href");
    expect(leaderHref).toMatch(/^\/forecast\/[a-z0-9-]+/);
    const leaderSlug = leaderHref!.replace(/^\/forecast\//, "").split("?")[0];
    const expectedLeaderName = nameBySlug.get(leaderSlug);
    expect(expectedLeaderName).toBeTruthy();

    await firstLeaderLink.click();
    await expect(page).toHaveURL(new RegExp(`/forecast/${leaderSlug}(?:\\?|$)`));
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(
      expectedLeaderName!,
    );
  });

  test("R1 (#306): /about renders AboutPage distinct from homepage", async ({
    page,
  }) => {
    const res = await page.goto("/about");
    expect(res?.status()).toBe(200);

    await expect(
      page.getByRole("heading", { level: 1, name: "About Cirque" }),
    ).toBeVisible();
    await expect(
      page.getByText("Cirque is an open-source", { exact: false }),
    ).toBeVisible();
    await expect(
      page.getByText("The best mountain snow data, completely free."),
    ).toHaveCount(0);
  });

  test("R2 (#307): /v1/resorts/mt-baker/alerts returns expiresAt >= startsAt", async () => {
    const { status, data } = await fetchApiJson<AlertsResponsePayload>(
      "/v1/resorts/mt-baker/alerts",
    );
    expect(status).toBe(200);
    const alerts = data.alerts;
    expect(Array.isArray(alerts)).toBe(true);

    for (const alert of alerts) {
      if (alert.startsAt && alert.expiresAt) {
        expect(new Date(alert.expiresAt).getTime()).toBeGreaterThanOrEqual(
          new Date(alert.startsAt).getTime(),
        );
      }
    }
  });

  test("R2 (#307): /forecast/mt-baker alert banner shows Until time when active alerts exist", async ({
    page,
  }) => {
    const { status, data } = await fetchApiJson<AlertsResponsePayload>(
      "/v1/resorts/mt-baker/alerts",
    );
    expect(status).toBe(200);
    const alerts = data.alerts;
    test.skip(
      alerts.length === 0,
      "No active NWS alerts for mt-baker at runtime",
    );

    await page.goto("/forecast/mt-baker");
    await expect(page.getByText(/• Until /)).toBeVisible();
  });

  test("R3 (#308): Unknown /forecast/<slug> shows Resort not found and does not persist slug", async ({
    page,
  }) => {
    await page.goto("/");
    await page.evaluate(() => {
      window.localStorage.removeItem("cirque.user-state");
    });

    await page.goto("/forecast/does-not-exist-qa");

    const h1 = page.getByRole("heading", { level: 1 });
    await expect(h1).toHaveText("Resort not found");
    await expect(h1).not.toHaveText("Alta Ski Area");

    const storedState = await page.evaluate(() =>
      window.localStorage.getItem("cirque.user-state"),
    );
    expect(storedState ?? "").not.toContain("does-not-exist-qa");
  });

  test("R4 (#309): /dashboard All tab shows All (40) and lists all 40 resorts including jackson-hole", async ({
    page,
  }) => {
    const res = await page.goto("/dashboard");
    expect(res?.status()).toBe(200);

    const allTab = page.getByRole("button", { name: /^All \(\d+\)$/ });
    await expect(allTab).toHaveText("All (40)");
    await expect(async () => {
      await allTab.click();
      await expect(allTab).toHaveAttribute("aria-pressed", "true", {
        timeout: 1_000,
      });
    }).toPass({ timeout: 10_000 });

    const rankingsCard = page.locator(".cirque-liquid-card").filter({ has: allTab });
    const visibleResortLinks = rankingsCard.locator('a[href^="/forecast/"]:visible');
    await expect(visibleResortLinks).toHaveCount(40);
    await expect(
      rankingsCard.locator('a[href="/forecast/jackson-hole"]:visible'),
    ).toBeVisible();
  });

  test("H3: /forecast/alta renders live Travel Corridor UI when UDOT data is verified", async ({
    page,
  }) => {
    const { status, data } = await fetchApiJson<{
      corridor: { name: string; roadway: string };
      road: { status: string; observations: unknown[] };
      traction: { status: string };
      closure: { status: string };
      alerts: { status: string; items: unknown[] };
    }>("/v1/travel/corridors/little-cottonwood-canyon");
    expect(status).toBe(200);

    const hasVerified =
      (data.road.status === "reported" && data.road.observations.length > 0) ||
      data.traction.status !== "unknown" ||
      data.closure.status !== "unknown" ||
      (data.alerts.status === "reported" && data.alerts.items.length > 0);
    test.skip(!hasVerified, "No verified live UDOT travel data at runtime");

    await page.goto("/forecast/alta");
    await expect(
      page.getByText(
        `Ski-Access Road Status — ${data.corridor.roadway} ${data.corridor.name}`,
      ),
    ).toBeVisible();
    await expect(page.getByRole("link", { name: "Official Agency Feed" })).toBeVisible();
  });

  test("H4: /forecast/point with real coordinates renders live point forecast", async ({
    page,
  }) => {
    const pageErrors: Error[] = [];
    page.on("pageerror", (err) => {
      pageErrors.push(err);
    });

    const res = await page.goto(
      "/forecast/point?lat=40.588&lon=-111.638&elevationM=3000&name=Mount+Superior&region=Wasatch&country=US&timezone=America%2FDenver",
    );
    expect(res?.status()).toBe(200);

    await expect(page.getByRole("heading", { level: 1, name: "Mount Superior" })).toBeVisible();
    await expect(page.getByText("Global Point Forecast")).toBeVisible();
    await expect(page.getByText("40.588°, -111.638°")).toBeVisible();
    await expect(page.getByText("7-Day Snowfall Outlook")).toBeVisible();
    expect(pageErrors).toEqual([]);
  });
});
