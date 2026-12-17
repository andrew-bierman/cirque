import { expect, test } from "@playwright/test";

const API_BASE_URL =
  process.env.PLAYWRIGHT_API_URL ||
  (process.env.PLAYWRIGHT_BASE_URL ? "https://api.cirque.ski" : "http://127.0.0.1:8787");

interface ApiResort {
  slug: string;
  name: string;
  country?: string;
  featured?: boolean;
}

interface ApiAlert {
  id: string;
  event: string;
  severity: string;
  headline: string;
  startsAt?: string | null;
  expiresAt: string;
}

async function fetchLiveResorts(request: import("@playwright/test").APIRequestContext): Promise<ApiResort[]> {
  const res = await request.get(`${API_BASE_URL}/v1/resorts`);
  expect(res.status()).toBe(200);
  const data = (await res.json()) as ApiResort[];
  expect(Array.isArray(data)).toBe(true);
  return data;
}

test.describe("QA Walkthrough Flows (#328) — Real Non-Mocked E2E", () => {
  test("H1: Homepage loads with real /v1/resorts, storm leaders, and zero layout/runtime errors", async ({
    page,
    request,
  }) => {
    const pageErrors: string[] = [];
    page.on("pageerror", (err) => pageErrors.push(err.message));

    const resorts = await fetchLiveResorts(request);
    expect(resorts).toHaveLength(40);

    const response = await page.goto("/");
    expect(response?.status()).toBe(200);
    await expect(page).toHaveTitle(/Cirque/);

    await expect(
      page.getByRole("heading", {
        level: 1,
        name: "The best mountain snow data, completely free.",
      }),
    ).toBeVisible();

    const stormSection = page.locator("section", {
      has: page.getByRole("heading", { name: "Live 48-hour storm leaders" }),
    });
    await expect(stormSection).toBeVisible();
    const leaderLinks = stormSection.locator('a[href*="/forecast/"]');
    await expect(leaderLinks.first()).toBeVisible({ timeout: 20_000 });
    expect(await leaderLinks.count()).toBeGreaterThanOrEqual(1);

    const noHorizontalOverflow = await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth + 1,
    );
    expect(noHorizontalOverflow).toBe(true);
    expect(pageErrors).toEqual([]);
  });

  test("H2: Valid resort forecast pages and storm leader navigation match real /v1/resorts", async ({
    page,
    request,
  }) => {
    const resorts = await fetchLiveResorts(request);
    const bySlug = new Map(resorts.map((r) => [r.slug, r]));

    for (const slug of ["alta", "jackson-hole", "mt-baker"]) {
      const expected = bySlug.get(slug);
      expect(expected, `Expected ${slug} in /v1/resorts`).toBeDefined();

      const res = await page.goto(`/forecast/${slug}`);
      expect(res?.status()).toBe(200);
      expect(page.url()).toContain(`/forecast/${slug}`);

      const h1 = page.getByRole("heading", { level: 1 });
      await expect(h1).toHaveText(expected!.name);

      await expect(page.getByText(/7-Day/i).first()).toBeVisible({ timeout: 20_000 });
      await expect(page.getByRole("button", { name: /Base/i }).first()).toBeVisible();
      await expect(page.getByRole("button", { name: /Mid/i }).first()).toBeVisible();
      await expect(page.getByRole("button", { name: /Summit/i }).first()).toBeVisible();
    }

    await page.goto("/");
    const stormSection = page.locator("section", {
      has: page.getByRole("heading", { name: "Live 48-hour storm leaders" }),
    });
    const firstLeader = stormSection.locator('a[href*="/forecast/"]').first();
    await expect(firstLeader).toBeVisible({ timeout: 20_000 });
    const href = await firstLeader.getAttribute("href");
    const matchedSlug = href?.match(/\/forecast\/([a-z0-9-]+)/)?.[1];
    expect(matchedSlug).toBeTruthy();

    await firstLeader.click();
    await expect(page).toHaveURL(new RegExp(`/forecast/${matchedSlug}$`));
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(
      bySlug.get(matchedSlug!)!.name,
    );
  });

  test("H3 & R4 (#309): Dashboard Featured, All (40), and Saved tabs reflect real catalog", async ({
    page,
    request,
    isMobile,
  }) => {
    const resorts = await fetchLiveResorts(request);
    const featuredCount = resorts.filter((r) => r.featured).length;
    expect(resorts).toHaveLength(40);
    expect(featuredCount).toBe(8);

    await page.addInitScript(() => window.localStorage.clear());
    const res = await page.goto("/dashboard");
    expect(res?.status()).toBe(200);
    await expect(page).toHaveTitle(/Dashboard/);

    await expect(
      page.getByRole("heading", { level: 1, name: "Mountain Forecast Dashboard" }),
    ).toBeVisible();

    await expect(
      page.getByText(new RegExp(`${featuredCount} featured resorts · ${resorts.length} tracked`)),
    ).toBeVisible({ timeout: 25_000 });

    const scopeFieldset = page.locator('fieldset[aria-label="Resort ranking scope"]');
    const featuredTab = scopeFieldset.getByRole("button", {
      name: new RegExp(`^Featured \\(${featuredCount}\\)$`),
    });
    const allTab = scopeFieldset.getByRole("button", {
      name: new RegExp(`^All \\(${resorts.length}\\)$`),
    });
    const savedTab = scopeFieldset.getByRole("button", { name: /^Saved \(0\)$/ });

    await expect(featuredTab).toBeVisible();
    await expect(featuredTab).toHaveAttribute("aria-pressed", "true");
    await expect(allTab).toBeVisible();
    await expect(savedTab).toBeVisible();

    const rowLocator = isMobile
      ? page.locator('.sm\\:hidden a[href*="/forecast/"]')
      : page.locator("tbody tr");

    await expect(rowLocator).toHaveCount(featuredCount, { timeout: 25_000 });

    await allTab.click();
    await expect(allTab).toHaveAttribute("aria-pressed", "true");
    await expect(rowLocator).toHaveCount(resorts.length, { timeout: 25_000 });
    await expect(page.getByRole("link", { name: "Jackson Hole" }).first()).toBeVisible();

    await savedTab.click();
    await expect(savedTab).toHaveAttribute("aria-pressed", "true");
    await expect(rowLocator).toHaveCount(0);
    await expect(
      page.getByText(/No curated resorts saved on this device yet/i),
    ).toBeVisible();
  });

  test("H4 & R2 (#307): Alerts API and banner Until time are >= startsAt", async ({
    page,
    request,
  }) => {
    const resorts = await fetchLiveResorts(request);
    const usSlugs = resorts.filter((r) => r.country === "US").map((r) => r.slug);
    const prioritized = ["mt-baker", "alta", "jackson-hole"].filter((s) => usSlugs.includes(s));
    const candidateSlugs = [
      ...prioritized,
      ...usSlugs.filter((s) => !prioritized.includes(s)).slice(0, 6),
    ];

    let activeResortSlug: string | null = null;
    let activeAlerts: ApiAlert[] = [];
    let quietResortSlug: string | null = null;

    for (const slug of candidateSlugs) {
      const res = await request.get(`${API_BASE_URL}/v1/resorts/${slug}/alerts`);
      expect(res.status()).toBe(200);
      const body = (await res.json()) as { resortSlug: string; alerts: ApiAlert[] };
      expect(body.resortSlug).toBe(slug);
      expect(Array.isArray(body.alerts)).toBe(true);

      for (const alert of body.alerts) {
        expect(typeof alert.event).toBe("string");
        expect(typeof alert.expiresAt).toBe("string");
        const expMs = Date.parse(alert.expiresAt);
        expect(Number.isFinite(expMs)).toBe(true);
        if (alert.startsAt) {
          const startMs = Date.parse(alert.startsAt);
          if (Number.isFinite(startMs)) {
            expect(expMs).toBeGreaterThanOrEqual(startMs);
          }
        }
      }

      if (body.alerts.length > 0 && !activeResortSlug) {
        activeResortSlug = slug;
        activeAlerts = body.alerts;
      } else if (body.alerts.length === 0 && !quietResortSlug) {
        quietResortSlug = slug;
      }
    }

    if (quietResortSlug) {
      await page.goto(`/forecast/${quietResortSlug}`);
      await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
      await expect(page.locator('section[aria-label="Active weather alerts"]')).toHaveCount(0);
    }

    if (!activeResortSlug || activeAlerts.length === 0) {
      test.info().annotations.push({
        type: "skip-reason",
        description: "No candidate resort had active NWS alerts at runtime; active banner UI assertions skipped.",
      });
      return;
    }

    await page.goto(`/forecast/${activeResortSlug}`);
    const bannerSection = page.locator('section[aria-label="Active weather alerts"]');
    await expect(bannerSection).toBeVisible({ timeout: 15_000 });
    await expect(bannerSection).toContainText(activeAlerts[0]!.event);
    await expect(bannerSection).toContainText(/Until /);
  });

  test("H5 & R1 (#306): About page differs from homepage, matches /about.md, and footer links work", async ({
    page,
    request,
  }) => {
    await page.goto("/");
    const homeMainText = await page.locator("main").innerText();

    await page
      .getByRole("navigation", { name: "Footer navigation" })
      .getByRole("link", { name: "About" })
      .click();
    await expect(page).toHaveURL(/\/about$/);

    const aboutRes = await page.goto("/about");
    expect(aboutRes?.status()).toBe(200);
    await expect(page.getByRole("heading", { level: 1, name: "About Cirque" })).toBeVisible();
    await expect(page.getByText("Cirque is an open-source")).toBeVisible();
    await expect(
      page.getByText("mountain weather and snowfall verification platform"),
    ).toBeVisible();

    const aboutMainText = await page.locator("main").innerText();
    expect(aboutMainText).not.toBe(homeMainText);
    expect(aboutMainText).not.toContain("The best mountain snow data, completely free.");

    const aboutMdRes = await request.get("/about.md");
    expect(aboutMdRes.status()).toBe(200);
    const aboutMd = await aboutMdRes.text();
    expect(aboutMd).toContain("Cirque is an open-source");
    expect(aboutMd).toContain("mountain weather and snowfall verification platform");

    await page
      .getByRole("navigation", { name: "Footer navigation" })
      .getByRole("link", { name: "Privacy" })
      .click();
    await expect(page).toHaveURL(/\/privacy$/);
    await expect(
      page.getByRole("heading", { level: 1, name: "Cirque Privacy Policy" }),
    ).toBeVisible();

    await page
      .getByRole("navigation", { name: "Footer navigation" })
      .getByRole("link", { name: "About" })
      .click();
    await expect(page).toHaveURL(/\/about$/);
    await page.getByRole("link", { name: "Browse All Resorts" }).click();
    await expect(page).toHaveURL(/\/dashboard$/);
    await expect(
      page.getByRole("heading", { level: 1, name: "Mountain Forecast Dashboard" }),
    ).toBeVisible();
  });

  test("H6: Spotlight Search navigates between resorts and legacy deep links preserve resort", async ({
    page,
  }) => {
    await page.goto("/forecast/alta");
    await expect(page.getByRole("heading", { level: 1, name: "Alta Ski Area" })).toBeVisible();

    const searchBtn = page.getByRole("button", { name: /Search mountains/i });
    await searchBtn.click();

    const searchInput = page.getByPlaceholder(/Search any peak/i);
    await expect(searchInput).toBeVisible();
    await searchInput.fill("Jackson Hole");

    const jhOption = page
      .getByRole("button", { name: /Jackson Hole/i })
      .or(page.getByRole("link", { name: /Jackson Hole/i }))
      .first();
    await expect(jhOption).toBeVisible({ timeout: 10_000 });
    await jhOption.click();

    await expect(page).toHaveURL(/\/forecast\/jackson-hole$/);
    await expect(page.getByRole("heading", { level: 1, name: "Jackson Hole" })).toBeVisible();

    await page.goto("/?resort=jackson-hole&tab=forecast");
    await expect(page).toHaveURL(/\/forecast\/jackson-hole/);
    await expect(page.getByRole("heading", { level: 1, name: "Jackson Hole" })).toBeVisible();
  });

  test("R3 (#308): Unknown /forecast/<slug> returns 404, does not show Alta, and does not persist slug", async ({
    page,
  }) => {
    await page.addInitScript(() => window.localStorage.clear());

    const res = await page.goto("/forecast/does-not-exist-qa");
    expect(res?.status()).toBe(404);

    await expect(page.getByRole("heading", { level: 1 })).not.toHaveText("Alta Ski Area");
    await expect(page.getByText(/not found|doesn't exist|no resort/i).first()).toBeVisible();

    const stored = await page.evaluate(() => JSON.stringify(window.localStorage));
    expect(stored).not.toContain("does-not-exist-qa");
  });
});
