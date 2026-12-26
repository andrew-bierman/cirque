import {
  type LiveVerificationSummary,
  RESORTS_CATALOG,
  type SearchLocationResult,
} from "@cirque/contracts";
import type { Page } from "@playwright/test";
import {
  getFixtureAccuracy,
  getFixtureAlerts,
  getFixtureCompare,
  getFixtureDashboard,
  getFixtureForecast,
  getFixtureObservations,
  getFixturePointForecast,
  getFixtureSearchLocations,
} from "../src/lib/fixtures";
import trackRecordFixture from "../../../packages/contracts/fixtures/track-record-alta.json" with { type: "json" };

export const TRANSPARENT_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=",
  "base64",
);

export const ALL_UNKNOWN_CORRIDOR = {
  corridor: {
    id: "little-cottonwood-canyon",
    name: "Little Cottonwood Canyon",
    provider: "UDOT",
    roadway: "SR-210",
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
} as const;

const EMPTY_LIVE_SUMMARY: LiveVerificationSummary = {
  sampleCount: 0,
  lastVerifiedAt: null,
  source: "empty",
  models: [],
};

export async function installCirqueApiMocks(page: Page) {
  await page.route("**/v1/**", async (route) => {
    const url = new URL(route.request().url());
    const pathname = url.pathname;

    if (pathname === "/v1/resorts") {
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify(RESORTS_CATALOG),
      });
    }

    if (pathname === "/v1/resorts/search") {
      const q = url.searchParams.get("q") ?? "";
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify(getFixtureSearchLocations(q)),
      });
    }

    const forecastMatch = pathname.match(/^\/v1\/resorts\/([^/]+)\/forecast$/);
    if (forecastMatch) {
      const slug = decodeURIComponent(forecastMatch[1] ?? "alta");
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify(getFixtureForecast(slug)),
      });
    }

    const observationsMatch = pathname.match(/^\/v1\/resorts\/([^/]+)\/observations$/);
    if (observationsMatch) {
      const slug = decodeURIComponent(observationsMatch[1] ?? "alta");
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify(getFixtureObservations(slug)),
      });
    }

    const alertsMatch = pathname.match(/^\/v1\/resorts\/([^/]+)\/alerts$/);
    if (alertsMatch) {
      const slug = decodeURIComponent(alertsMatch[1] ?? "alta");
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify(getFixtureAlerts(slug)),
      });
    }

    const trackRecordMatch = pathname.match(/^\/v1\/resorts\/([^/]+)\/track-record$/);
    if (trackRecordMatch) {
      return route.fulfill({ json: { ...trackRecordFixture, resortSlug: trackRecordMatch[1] } });
    }

    if (pathname === "/v1/compare") {
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify(getFixtureCompare()),
      });
    }

    if (pathname === "/v1/dashboard") {
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify(getFixtureDashboard()),
      });
    }

    if (pathname === "/v1/accuracy") {
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify(getFixtureAccuracy()),
      });
    }

    if (pathname === "/v1/accuracy/live-summary") {
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify(EMPTY_LIVE_SUMMARY),
      });
    }

    const corridorMatch = pathname.match(/^\/v1\/travel\/corridors\/([^/]+)$/);
    if (corridorMatch) {
      const id = decodeURIComponent(corridorMatch[1] ?? "");
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          ...ALL_UNKNOWN_CORRIDOR,
          corridor: { ...ALL_UNKNOWN_CORRIDOR.corridor, id },
        }),
      });
    }

    if (pathname === "/v1/forecast/point") {
      const loc: SearchLocationResult = {
        name: url.searchParams.get("name") ?? "Custom Peak",
        region: url.searchParams.get("region") ?? "Alpine",
        country: url.searchParams.get("country") ?? "US",
        latitude: Number(url.searchParams.get("lat") ?? "40.588"),
        longitude: Number(url.searchParams.get("lon") ?? "-111.638"),
        elevationM: Number(url.searchParams.get("elevationM") ?? "3000"),
        timezone: url.searchParams.get("timezone") ?? "America/Denver",
        isCurated: false,
      };
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify(getFixturePointForecast(loc)),
      });
    }

    // Hand unknown endpoints to the guard in test.ts, which reports them.
    return route.fallback();
  });

  await page.route("https://api.rainviewer.com/**", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: "{}",
    }),
  );

  await page.route("https://s3.amazonaws.com/**", (route) =>
    route.fulfill({
      status: 200,
      contentType: "image/png",
      body: TRANSPARENT_PNG,
    }),
  );

  await page.route("https://server.arcgisonline.com/**", (route) =>
    route.fulfill({
      status: 200,
      contentType: "image/png",
      body: TRANSPARENT_PNG,
    }),
  );

  await page.route("https://a.basemaps.cartocdn.com/**", (route) =>
    route.fulfill({
      status: 200,
      contentType: "image/png",
      body: TRANSPARENT_PNG,
    }),
  );

  await page.route("https://a.tile.opentopomap.org/**", (route) =>
    route.fulfill({
      status: 200,
      contentType: "image/png",
      body: TRANSPARENT_PNG,
    }),
  );

  await page.route("https://tiles.opensnowmap.org/**", (route) =>
    route.fulfill({
      status: 200,
      contentType: "image/png",
      body: TRANSPARENT_PNG,
    }),
  );
}
