import AxeBuilder from "@axe-core/playwright";
import type { Page, Route } from "@playwright/test";
import {
  getFixtureAccuracy,
  getFixtureAlerts,
  getFixtureCompare,
  getFixtureDashboard,
  getFixtureForecast,
  getFixtureObservations,
  getFixtureSearchLocations,
} from "../src/lib/fixtures";
import { installCirqueApiMocks } from "./api-mocks";
import { expect, isExternalBaseUrl, test } from "./test";

const ALL_CLEAR_ALERTS_COPY = "No active NWS winter weather advisories for this forecast zone.";
const NO_STATIONS_COPY = /No USDA NRCS SNOTEL stations are linked to this mountain/;
const DASHBOARD_EMPTY_COPY = "No resorts match this filter.";
const POINT_FORECAST_URL =
  "/forecast/point?lat=40.588&lon=-111.638&elevationM=3000&name=Mount+Superior&region=Wasatch&country=US&timezone=America%2FDenver";

/**
 * A manually released gate for holding a mocked response open. Error UI on the dev server is
 * only reachable through HTTP error statuses (an aborted /v1 request silently falls back to
 * fixtures), and pending UI is only reachable by not answering yet.
 */
function createGate() {
  let open: () => void = () => {};
  const opened = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { opened, open };
}

async function fulfillJson(route: Route, body: unknown, status = 200) {
  // The request can already be gone (navigation, query cancellation) by the time a held
  // response is released; that is not a test failure.
  await route
    .fulfill({ status, contentType: "application/json", body: JSON.stringify(body) })
    .catch(() => {});
}

/** Lets React commit whatever the last network response caused before asserting absence. */
async function settleFrames(page: Page) {
  await page.evaluate(
    () =>
      new Promise<void>((resolve) => {
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
      }),
  );
}

async function openSpotlight(page: Page) {
  await page.getByRole("button", { name: "Search mountains worldwide" }).click();
  const dialog = page.getByRole("dialog", { name: "Mountain Spotlight Search" });
  await expect(dialog).toBeVisible();
  const input = dialog.getByRole("combobox", { name: "Search mountains worldwide" });
  return { dialog, input };
}

test.describe("Cirque Web loading, error, and empty states", () => {
  test.skip(isExternalBaseUrl, "Requires deterministic mocked /v1 responses");

  test.beforeEach(async ({ page }) => {
    await installCirqueApiMocks(page);
  });

  test.describe("alerts and observations never read as all-clear when unknown", () => {
    test("alerts 500 shows an unavailable row instead of all-clear, and Retry recovers the real alerts", async ({
      page,
    }) => {
      let failAlerts = true;
      await page.route("**/v1/resorts/alta/alerts", async (route) => {
        if (failAlerts) {
          return fulfillJson(route, { error: "NWS feed timeout" }, 500);
        }
        return fulfillJson(route, getFixtureAlerts("alta"));
      });

      await page.goto("/forecast/alta");
      await expect(page.getByRole("heading", { level: 1, name: "Alta Ski Area" })).toBeVisible();

      await page.getByRole("tab", { name: "Wind & Advisories" }).click();
      const windPanel = page.getByRole("tabpanel");

      await expect(windPanel.getByText("Alerts unavailable")).toBeVisible();
      await expect(page.getByText(ALL_CLEAR_ALERTS_COPY)).toHaveCount(0);
      await expect(page.getByRole("region", { name: "Active weather alerts" })).toHaveCount(0);

      failAlerts = false;
      await windPanel.getByRole("button", { name: "Retry loading alerts" }).click();

      await expect(windPanel.getByText("Winter Storm Warning", { exact: true })).toBeVisible();
      await expect(windPanel.getByText("Alerts unavailable")).toHaveCount(0);
      await expect(page.getByText(ALL_CLEAR_ALERTS_COPY)).toHaveCount(0);
      await expect(
        page
          .getByRole("region", { name: "Active weather alerts" })
          .getByText("Winter Storm Warning", { exact: true }),
      ).toBeVisible();
    });

    test("pending alerts show a loading line, and only a genuinely empty response shows all-clear", async ({
      page,
    }) => {
      const gate = createGate();
      await page.route("**/v1/resorts/alta/alerts", async (route) => {
        await gate.opened;
        await fulfillJson(route, { ...getFixtureAlerts("alta"), alerts: [] });
      });

      await page.goto("/forecast/alta");
      await expect(page.getByRole("heading", { level: 1, name: "Alta Ski Area" })).toBeVisible();

      await page.getByRole("tab", { name: "Wind & Advisories" }).click();
      const windPanel = page.getByRole("tabpanel");
      const loadingLine = windPanel.getByRole("status", { name: "Loading weather advisories" });

      await expect(loadingLine).toBeVisible();
      await expect(loadingLine).toHaveAttribute("aria-busy", "true");
      await expect(page.getByText(ALL_CLEAR_ALERTS_COPY)).toHaveCount(0);
      await expect(windPanel.getByText("Alerts unavailable")).toHaveCount(0);

      gate.open();

      await expect(windPanel.getByText(ALL_CLEAR_ALERTS_COPY)).toBeVisible();
      await expect(loadingLine).toHaveCount(0);
    });

    test("point forecasts say advisories are not available instead of all-clear", async ({
      page,
    }) => {
      await page.goto(POINT_FORECAST_URL);
      await expect(page.getByRole("heading", { level: 1, name: "Mount Superior" })).toBeVisible();

      await page.getByRole("tab", { name: "Wind & Advisories" }).click();
      const windPanel = page.getByRole("tabpanel");

      await expect(
        windPanel.getByText("NWS advisories are not available for this location."),
      ).toBeVisible();
      await expect(page.getByText(ALL_CLEAR_ALERTS_COPY)).toHaveCount(0);
    });

    test("observations 500 shows an error row instead of no-stations copy, and Retry recovers", async ({
      page,
    }) => {
      let failObservations = true;
      await page.route("**/v1/resorts/alta/observations", async (route) => {
        if (failObservations) {
          return fulfillJson(route, { error: "SNOTEL gateway down" }, 500);
        }
        return fulfillJson(route, getFixtureObservations("alta"));
      });

      await page.goto("/forecast/alta");
      await expect(page.getByRole("heading", { level: 1, name: "Alta Ski Area" })).toBeVisible();

      await page.getByRole("tab", { name: "Snowpack & SNOTEL" }).click();
      const snowpackPanel = page.getByRole("tabpanel");

      await expect(snowpackPanel.getByText("SNOTEL observations unavailable")).toBeVisible();
      await expect(page.getByText(NO_STATIONS_COPY)).toHaveCount(0);

      failObservations = false;
      await snowpackPanel
        .getByRole("button", { name: "Retry loading SNOTEL observations" })
        .click();

      await expect(snowpackPanel.getByText("24h depth gain").first()).toBeVisible();
      await expect(snowpackPanel.getByText("SNOTEL observations unavailable")).toHaveCount(0);
      await expect(page.getByText(NO_STATIONS_COPY)).toHaveCount(0);
    });

    test("stations that did not report are called unavailable, not unlinked", async ({ page }) => {
      const { stations, ...observations } = getFixtureObservations("alta");
      await page.route("**/v1/resorts/alta/observations", (route) =>
        fulfillJson(route, {
          ...observations,
          stations: [],
          unavailableStations: stations.map(({ stationId, stationName }) => ({
            stationId,
            stationName,
          })),
        }),
      );

      await page.goto("/forecast/alta");
      await page.getByRole("tab", { name: "Snowpack & SNOTEL" }).click();
      await expect(
        page.getByRole("tabpanel").getByText("SNOTEL observations unavailable"),
      ).toBeVisible();
      await expect(page.getByText(NO_STATIONS_COPY)).toHaveCount(0);
    });
  });

  test.describe("age and gaps", () => {
    const hoursAgo = (hours: number) => new Date(Date.now() - hours * 3_600_000).toISOString();

    async function serveForecast(page: Page, hours: number, cacheStatus: "hit" | "stale") {
      const forecast = getFixtureForecast("alta");
      forecast.provenance = { ...forecast.provenance, generatedAt: hoursAgo(hours), cacheStatus };
      await page.route("**/v1/resorts/alta/forecast", (route) => fulfillJson(route, forecast));
    }

    test("the forecast says when it was made, and its age moves on without a reload", async ({
      page,
    }) => {
      await page.clock.install();
      await serveForecast(page, 0.5, "hit");
      await page.goto("/forecast/alta");
      const made = page.getByTestId("forecast-made");
      await expect(made).toHaveText(/^Made \d{1,2}:\d{2} [AP]M M[SD]T \(\d+ min ago\)$/);
      await expect(page.getByTestId("stale-cache-retry-banner")).toHaveCount(0);

      await page.clock.fastForward("04:00:00");
      await expect(made).toHaveText(/\(4 h ago\)$/);
      await expect(page.getByTestId("stale-cache-retry-banner")).toContainText(
        "This forecast is out of date.",
      );
    });

    test("an old forecast has a worded banner with Retry", async ({ page }) => {
      await serveForecast(page, 5, "stale");
      await page.goto("/forecast/alta");
      const banner = page.getByTestId("stale-cache-retry-banner");
      await expect(banner).toContainText(
        /Weather models could not be reached\. Made \d{1,2}:\d{2} [AP]M M[SD]T \(5 h ago\)/,
      );
      await serveForecast(page, 0.1, "hit");
      await banner.getByRole("button", { name: "Retry" }).click();
      await expect(banner).toHaveCount(0);
      expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
    });

    for (const cause of ["the API fails", "the connection is lost"]) {
      test(`a page left open past 12 hours drops its forecast when ${cause}`, async ({
        page,
        context,
      }) => {
        await page.clock.install();
        await serveForecast(page, 0.5, "hit");
        await page.goto("/forecast/alta");
        await expect(page.getByText("7-Day Snowfall Outlook")).toBeVisible();
        await page.waitForLoadState("networkidle");

        const isOffline = cause === "the connection is lost";
        if (isOffline) await context.setOffline(true);
        await page.route("**/v1/resorts/alta/forecast", (route) =>
          fulfillJson(route, { error: "forecast_unavailable" }, 503),
        );
        await page.clock.fastForward("13:00:00");
        const error = page.getByText("Unable to load forecast for Alta Ski Area");
        await expect(error).toBeVisible();
        await expect(page.getByText(/Snowfall Outlook/)).toHaveCount(0);
        const retry = page.getByRole("button", { name: "Retry" });
        await retry.click();
        // Once the API's own message shows, no automatic attempt is left
        if (!isOffline) await expect(page.getByText("forecast_unavailable")).toBeVisible();
        await expect(page.getByText(/Snowfall Outlook/)).toHaveCount(0);

        // Made just now, by the page's own clock
        await serveForecast(page, -13, "hit");
        if (isOffline) {
          // The waiting request goes out by itself
          await context.setOffline(false);
        } else {
          await retry.click();
        }
        await expect(page.getByText("7-Day Snowfall Outlook")).toBeVisible();
      });
    }

    test("day-old and bundled station readings are never shown as current", async ({ page }) => {
      const observations = getFixtureObservations("alta");
      const [first] = observations.stations;
      await page.route("**/v1/resorts/alta/observations", (route) =>
        fulfillJson(route, {
          ...observations,
          stations: [{ ...first, stationName: "Quiet Ridge", observedAt: hoursAgo(25) }],
        }),
      );
      await page.goto("/forecast/alta");
      await page.getByRole("tab", { name: "Snowpack & SNOTEL" }).click();
      await expect(page.getByRole("tabpanel")).toContainText(
        "No snow depth reading in the last 24 hours from Quiet Ridge.",
      );
      await expect(page.getByTestId("hero-observed-snotel")).toHaveCount(0);

      // On the dev server an aborted request falls back to the bundled readings
      await page.route("**/v1/resorts/jackson-hole/observations", (route) => route.abort());
      await page.goto("/forecast/jackson-hole");
      await page.getByRole("tab", { name: "Snowpack & SNOTEL" }).click();
      await expect(page.getByText("SNOTEL observations unavailable")).toBeVisible();
      await expect(page.getByTestId("hero-observed-snotel")).toHaveCount(0);
    });

    test("Compare names a gap that the saved dashboard does not have", async ({ page }) => {
      await page.route("**/v1/compare", (route) =>
        route.fulfill({
          json: getFixtureCompare().filter(({ slug }) => slug !== "alta"),
          headers: { "X-Cirque-Unavailable-Slugs": "alta" },
        }),
      );
      await page.goto("/dashboard");
      await expect(page.getByTestId("forecast-made")).toBeVisible();
      await page
        .getByRole("navigation", { name: "Cirque views" })
        .getByRole("link", { name: "Compare" })
        .click();
      await expect(
        page
          .getByRole("list", { name: "Resorts with no current forecast" })
          .getByRole("link", { name: "Alta Ski Area" }),
      ).toBeVisible();
    });

    test("the map invents no snow line, names its gaps, and keeps a station popup open", async ({
      page,
    }) => {
      const observations = getFixtureObservations("alta");
      await page.clock.install();
      await page.route("**/v1/compare", (route) =>
        route.fulfill({
          json: getFixtureCompare().filter(({ slug }) => slug !== "alta"),
          headers: { "X-Cirque-Unavailable-Slugs": "alta" },
        }),
      );
      await page.route("**/v1/resorts/alta/forecast", (route) =>
        fulfillJson(route, { error: "forecast_unavailable" }, 503),
      );
      await page.route("**/v1/resorts/alta/observations", (route) =>
        fulfillJson(route, {
          ...observations,
          stations: observations.stations.map((station, index) =>
            index === 0 ? { ...station, observedAt: hoursAgo(25) } : station,
          ),
        }),
      );
      await page.goto("/map/alta");
      await expect(page.getByText("No current forecast: Alta Ski Area")).toBeVisible();
      await page.getByTestId("map-layers-toggle").click();
      const snowLine = page
        .getByTestId("map-layers-drawer")
        .getByRole("button", { name: /Live Snow Line/ });
      await expect(snowLine).toBeDisabled();
      await expect(snowLine).toContainText("No current forecast");
      await expect(page.getByText("Live Snow Line:")).toHaveCount(0);
      await page.getByTestId("map-layers-toggle").click();

      // Only a browser without WebGL has no markers to open
      const supportsWebgl = await page.evaluate(() =>
        Boolean(document.createElement("canvas").getContext("webgl2")),
      );
      if (!supportsWebgl) return;
      const pin = page.locator(".cirque-snotel-pin-wrapper").first();
      await pin.dispatchEvent("click");
      const popup = page.locator(".cirque-map-popup", { hasText: "Snow Depth" });
      await expect(popup).toContainText(/Read .* \(1 h ago\)/);
      await page.clock.fastForward("00:03:00");
      await settleFrames(page);
      await expect(popup).toBeVisible();
    });

    test("a track record that cannot be loaded says so, and Retry recovers", async ({ page }) => {
      await page.route("**/v1/resorts/alta/track-record", (route) =>
        fulfillJson(route, { error: "track_record_unavailable" }, 503),
      );
      await page.goto("/forecast/alta");
      const card = page.getByRole("region", { name: "Forecast track record", exact: true });
      await expect(card).toContainText("The track record could not be loaded.");
      await expect(card).not.toContainText(/snow days?|checked/);
      await page.unroute("**/v1/resorts/alta/track-record");
      await card.getByRole("button", { name: "Retry loading the track record" }).click();
      await expect(card).toContainText("3 of 4 snow days landed in the forecast range.");
    });

    test("a station value that was not reported is a dash, and a silent station is named", async ({
      page,
    }) => {
      const observations = getFixtureObservations("alta");
      const [first] = observations.stations;
      await page.route("**/v1/resorts/alta/observations", (route) =>
        fulfillJson(route, {
          ...observations,
          stations: [{ ...first, snow24hCm: 0, missing: ["snow24hCm"] }],
          unavailableStations: [{ stationId: "1:UT:SNTL", stationName: "Quiet Ridge" }],
        }),
      );
      await page.goto("/forecast/alta");
      await expect(page.getByTestId("hero-observed-snotel")).toContainText(
        "Past 24h snow not reported",
      );
      await expect(page.getByText("No station depth gain in past 24h")).toHaveCount(0);

      await page.getByRole("tab", { name: "Snowpack & SNOTEL" }).click();
      const panel = page.getByRole("tabpanel");
      await expect(panel.getByText("24h depth gain").locator("xpath=following-sibling::p")).toHaveText("—");
      await expect(panel.getByText(/^Read \d{1,2}:\d{2} [AP]M M[SD]T \(1 h ago\)$/)).toBeVisible();
      await expect(panel).toContainText(
        "No snow depth reading in the last 24 hours from Quiet Ridge.",
      );
    });

    test("alerts from an outage say when they were last checked", async ({ page }) => {
      await page.route("**/v1/resorts/alta/alerts", (route) =>
        fulfillJson(route, {
          ...getFixtureAlerts("alta"),
          status: "unavailable",
          updatedAt: hoursAgo(2),
        }),
      );
      await page.goto("/forecast/alta");
      const alerts = page.getByRole("region", { name: "Active weather alerts" });
      await expect(alerts.getByText("Winter Storm Warning", { exact: true })).toBeVisible();
      await expect(alerts).toContainText(/Alerts could not be updated\. Last checked .* \(2 h ago\)/);
    });

    test("an answer without a status, and a mountain with no service, are never all-clear", async ({
      page,
    }) => {
      const { status: _status, ...unknown } = { ...getFixtureAlerts("alta"), alerts: [] };
      await page.route("**/v1/resorts/alta/alerts", (route) => fulfillJson(route, unknown));
      await page.goto("/forecast/alta");
      await page.getByRole("tab", { name: "Wind & Advisories" }).click();
      await expect(page.getByRole("tabpanel").getByText("Alerts unavailable")).toBeVisible();
      await expect(page.getByText(ALL_CLEAR_ALERTS_COPY)).toHaveCount(0);

      await page.route("**/v1/resorts/niseko/alerts", (route) =>
        fulfillJson(route, { ...getFixtureAlerts("niseko"), alerts: [], status: "not_covered" }),
      );
      await page.goto("/forecast/niseko");
      await page.getByRole("tab", { name: "Wind & Advisories" }).click();
      await expect(page.getByRole("tabpanel")).toContainText(
        "The US National Weather Service does not cover this mountain.",
      );
      await expect(page.getByText(ALL_CLEAR_ALERTS_COPY)).toHaveCount(0);
    });

    test("rankings end with the resorts that have no current forecast", async ({ page }) => {
      const without = <T extends { slug: string }>(items: T[]) =>
        items.filter(({ slug }) => slug !== "alta");
      const dashboard = getFixtureDashboard();
      await page.route("**/v1/dashboard*", (route) =>
        fulfillJson(route, {
          ...dashboard,
          leaders: without(dashboard.leaders),
          unavailableSlugs: ["alta"],
        }),
      );
      await page.route("**/v1/compare", (route) =>
        route.fulfill({
          status: 200,
          contentType: "application/json",
          headers: { "X-Cirque-Unavailable-Slugs": "alta" },
          body: JSON.stringify(without(getFixtureCompare())),
        }),
      );
      await page.addInitScript(() => {
        const key = "cirque.user-state";
        const state = JSON.parse(window.localStorage.getItem(key) ?? "{}");
        state.powderAlertRules = [
          { id: "a", resortSlug: "alta", minSnow24hCm: 5, minPowderScore: 5, isEnabled: true },
        ];
        window.localStorage.setItem(key, JSON.stringify(state));
      });

      for (const path of ["/dashboard", "/compare"]) {
        await page.goto(path);
        const unavailable = page.getByRole("list", { name: "Resorts with no current forecast" });
        await expect(unavailable.getByRole("link", { name: "Alta Ski Area" })).toBeVisible();
        await expect(unavailable).toContainText("No current forecast");
        await expect(page.getByTestId("forecast-made")).toHaveText(/^Forecasts made \d+ min ago$/);
      }

      await page.goto("/dashboard");
      const powderAlerts = page.getByTestId("powder-alerts-card");
      await expect(powderAlerts).toContainText("Not checked, no current forecast: Alta Ski Area");
      await expect(powderAlerts.getByRole("list", { name: "Triggered powder alerts" })).toHaveCount(0);
    });
  });

  test.describe("dashboard", () => {
    test("one failed and one in-flight request shows loading, not the empty message, then content", async ({
      page,
    }) => {
      await page.route("**/v1/dashboard*", (route) =>
        fulfillJson(route, { message: "Dashboard store offline" }, 500),
      );

      const compareGate = createGate();
      await page.route("**/v1/compare", async (route) => {
        await compareGate.opened;
        await fulfillJson(route, getFixtureCompare());
      });

      // The query client retries once, so the dashboard query only reaches its error state
      // after the second 500. Wait for that response to finish before asserting absence.
      let dashboardFailures = 0;
      const dashboardFailedPromise = page.waitForResponse((res) => {
        if (new URL(res.url()).pathname !== "/v1/dashboard" || res.status() !== 500) {
          return false;
        }
        dashboardFailures += 1;
        return dashboardFailures >= 2;
      });

      await page.goto("/dashboard");
      await expect(
        page.getByRole("heading", { level: 1, name: "Mountain Forecast Dashboard" }),
      ).toBeVisible();

      const dashboardFailed = await dashboardFailedPromise;
      await dashboardFailed.finished();
      await settleFrames(page);

      await expect(page.getByRole("status", { name: "Loading snowfall rankings" })).toBeVisible();
      await expect(page.getByText(DASHBOARD_EMPTY_COPY)).toHaveCount(0);
      await expect(page.getByText("Unable to load live snowfall rankings")).toHaveCount(0);

      compareGate.open();

      await expect(page.getByRole("button", { name: /^All \([1-9]\d*\)$/ })).toBeVisible();
      await expect(page.getByRole("status", { name: "Loading snowfall rankings" })).toHaveCount(0);
      await expect(page.getByText(DASHBOARD_EMPTY_COPY)).toHaveCount(0);
      // The failed half is still surfaced, non-destructively, next to the rows that loaded.
      await expect(page.getByTestId("stale-cache-retry-banner")).toBeVisible();
    });

    test("held dashboard and compare responses show the rankings skeleton, then content", async ({
      page,
    }) => {
      const gate = createGate();
      await page.route("**/v1/dashboard*", async (route) => {
        await gate.opened;
        await fulfillJson(route, getFixtureDashboard());
      });
      await page.route("**/v1/compare", async (route) => {
        await gate.opened;
        await fulfillJson(route, getFixtureCompare());
      });

      await page.goto("/dashboard");
      await expect(
        page.getByRole("heading", { level: 1, name: "Mountain Forecast Dashboard" }),
      ).toBeVisible();

      const loading = page.getByRole("status", { name: "Loading snowfall rankings" });
      await expect(loading).toBeVisible();
      await expect(loading).toHaveAttribute("aria-busy", "true");
      await expect(page.getByText(DASHBOARD_EMPTY_COPY)).toHaveCount(0);
      await expect(page.getByText("Unable to load live snowfall rankings")).toHaveCount(0);

      gate.open();

      await expect(page.getByRole("button", { name: /^All \([1-9]\d*\)$/ })).toBeVisible();
      await expect(loading).toHaveCount(0);
      await expect(page.getByTestId("stale-cache-retry-banner")).toHaveCount(0);
    });
  });

  test.describe("loading states", () => {
    test("held forecast response shows the forecast skeleton, then the forecast", async ({
      page,
    }) => {
      const gate = createGate();
      await page.route("**/v1/resorts/alta/forecast", async (route) => {
        await gate.opened;
        await fulfillJson(route, getFixtureForecast("alta"));
      });

      await page.goto("/forecast/alta");

      const loading = page.getByRole("status", { name: "Loading forecast" });
      await expect(loading).toBeVisible();
      await expect(loading).toHaveAttribute("aria-busy", "true");
      await expect(page.getByText(/Unable to load forecast/)).toHaveCount(0);
      await expect(page.getByText(/Snowfall Outlook/)).toHaveCount(0);

      gate.open();

      await expect(page.getByRole("heading", { level: 1, name: "Alta Ski Area" })).toBeVisible();
      await expect(page.getByText("7-Day Snowfall Outlook")).toBeVisible();
      await expect(loading).toHaveCount(0);
    });

    test("held compare response shows the comparison skeleton, then the comparison", async ({
      page,
      isMobile,
    }) => {
      const gate = createGate();
      await page.route("**/v1/compare", async (route) => {
        await gate.opened;
        await fulfillJson(route, getFixtureCompare());
      });

      await page.goto("/compare");

      const loading = page.getByRole("status", { name: "Loading resort comparison" });
      await expect(loading).toBeVisible();
      await expect(loading).toHaveAttribute("aria-busy", "true");
      await expect(page.getByText(/No resorts match|No mountains/)).toHaveCount(0);
      await expect(page.getByRole("button", { name: "Retry" })).toHaveCount(0);

      gate.open();

      await expect(
        page.getByRole("heading", { level: 1, name: "Powder Chase Comparison" }),
      ).toBeVisible();
      await expect(
        isMobile ? page.getByText("Alta Ski Area").first() : page.getByRole("table"),
      ).toBeVisible();
      await expect(loading).toHaveCount(0);
    });

    test("held accuracy response shows the scorecard skeleton, then the scorecard", async ({
      page,
    }) => {
      const gate = createGate();
      await page.route("**/v1/accuracy*", async (route) => {
        await gate.opened;
        await fulfillJson(route, getFixtureAccuracy());
      });

      await page.goto("/accuracy");

      const loading = page.getByRole("status", { name: "Loading accuracy scorecard" });
      await expect(loading).toBeVisible();
      await expect(loading).toHaveAttribute("aria-busy", "true");
      await expect(page.getByRole("button", { name: "Retry" })).toHaveCount(0);
      await expect(page.getByRole("heading", { name: "Model Verification Scorecard" })).toHaveCount(
        0,
      );

      gate.open();

      await expect(
        page.getByRole("heading", { name: "Model Verification Scorecard" }),
      ).toBeVisible();
      await expect(page.getByText("Cirque ML 48h MAE")).toBeVisible();
      await expect(loading).toHaveCount(0);
    });
  });

  test.describe("first-load errors", () => {
    test("/map shows the compare error with Retry and recovers to the map", async ({ page }) => {
      test.setTimeout(60_000);

      let failCompare = true;
      await page.route("**/v1/compare", async (route) => {
        if (failCompare) {
          return fulfillJson(route, { error: "Map snow feed down" }, 500);
        }
        return fulfillJson(route, getFixtureCompare());
      });

      await page.goto("/map");
      await expect(page.getByText("Map snow feed down")).toBeVisible();
      await expect(page.getByRole("button", { name: "North America" })).toHaveCount(0);

      failCompare = false;
      await page.getByRole("button", { name: "Retry" }).click();

      await expect(page.getByRole("button", { name: "North America" })).toBeVisible({
        timeout: 30_000,
      });
      await expect(page.getByText("Map snow feed down")).toHaveCount(0);
    });

    test("/accuracy shows the scorecard error with Retry and recovers to the scorecard", async ({
      page,
    }) => {
      let failAccuracy = true;
      await page.route("**/v1/accuracy*", async (route) => {
        if (failAccuracy) {
          return fulfillJson(route, { error: "Verification store offline" }, 500);
        }
        return fulfillJson(route, getFixtureAccuracy());
      });

      await page.goto("/accuracy");
      await expect(page.getByText("Verification store offline")).toBeVisible();
      await expect(page.getByRole("heading", { name: "Model Verification Scorecard" })).toHaveCount(
        0,
      );

      failAccuracy = false;
      await page.getByRole("button", { name: "Retry" }).click();

      await expect(
        page.getByRole("heading", { name: "Model Verification Scorecard" }),
      ).toBeVisible();
      await expect(page.getByText("Verification store offline")).toHaveCount(0);
    });
  });

  test.describe("empty states", () => {
    test("/v1/compare returning [] renders the empty comparison message, not an error or skeleton", async ({
      page,
    }) => {
      await page.route("**/v1/compare", (route) => fulfillJson(route, []));

      await page.goto("/compare");
      await expect(
        page.getByRole("heading", { level: 1, name: "Powder Chase Comparison" }),
      ).toBeVisible();

      // The message is rendered in both the mobile list and the desktop table; exactly one
      // of them is displayed at any viewport.
      await expect(
        page.getByText("No resorts match the selected region filter.").filter({ visible: true }),
      ).toHaveCount(1);
      await expect(page.getByRole("tab", { name: "All (0)" })).toBeVisible();
      await expect(page.getByRole("status", { name: "Loading resort comparison" })).toHaveCount(0);
      await expect(page.getByRole("button", { name: "Retry" })).toHaveCount(0);
    });

    test("Compare -> Saved with nothing saved explains how to save a mountain", async ({
      page,
    }) => {
      await page.goto("/compare");
      await expect(
        page.getByRole("heading", { level: 1, name: "Powder Chase Comparison" }),
      ).toBeVisible();

      const savedTab = page.getByRole("tab", { name: "Saved (0)" });
      await expect(savedTab).toBeVisible();
      await savedTab.click();
      await expect(savedTab).toHaveAttribute("aria-selected", "true");

      await expect(
        page
          .getByText(/No mountains saved on this device yet\./)
          .filter({ visible: true }),
      ).toHaveCount(1);
    });

    test("Spotlight shows the under-two-characters hint and a no-results message", async ({
      page,
    }) => {
      let searchRequests = 0;
      await page.route(/\/v1\/resorts\/search/, async (route) => {
        searchRequests += 1;
        const q = new URL(route.request().url()).searchParams.get("q") ?? "";
        await fulfillJson(route, getFixtureSearchLocations(q));
      });

      await page.goto("/forecast/alta");
      await expect(page.getByRole("heading", { level: 1, name: "Alta Ski Area" })).toBeVisible();

      const { dialog, input } = await openSpotlight(page);
      const hint = dialog.getByText(
        "Type at least 2 characters to search curated resorts and global peaks.",
      );
      await expect(hint).toBeVisible();

      await input.fill("j");
      await expect(hint).toBeVisible();
      await expect(input).toHaveAttribute("aria-expanded", "false");
      expect(searchRequests).toBe(0);

      await input.fill("zzqqxx");
      await expect(dialog.getByText("No peaks found for “zzqqxx”")).toBeVisible();
      await expect(dialog.getByRole("status")).toHaveText('No peaks found for "zzqqxx"');
      await expect(dialog.getByRole("listbox")).toHaveCount(0);
      await expect(input).toHaveAttribute("aria-expanded", "false");
      expect(searchRequests).toBeGreaterThan(0);
    });
  });

  test("Spotlight search 500 shows the error with Retry, and Retry issues a new request", async ({
    page,
  }) => {
    let failSearch = true;
    let searchRequests = 0;
    await page.route(/\/v1\/resorts\/search/, async (route) => {
      searchRequests += 1;
      if (failSearch) {
        return fulfillJson(route, { error: "Search index offline" }, 500);
      }
      const q = new URL(route.request().url()).searchParams.get("q") ?? "";
      return fulfillJson(route, getFixtureSearchLocations(q));
    });

    await page.goto("/forecast/alta");
    await expect(page.getByRole("heading", { level: 1, name: "Alta Ski Area" })).toBeVisible();

    const { dialog, input } = await openSpotlight(page);
    await input.fill("Jackson");

    const retryButton = dialog.getByRole("button", { name: "Retry search" });
    await expect(retryButton).toBeVisible();
    // The message is announced through the dialog's live region as well as shown inline.
    // Curated resorts still resolve instantly from the bundled catalog; the failure is shown inline.
    await expect(dialog.getByText(/Live search unavailable: Search index offline/)).toBeVisible();
    await expect(dialog.getByRole("option", { name: /Jackson Hole/i })).toBeVisible();

    const requestsBeforeRetry = searchRequests;
    expect(requestsBeforeRetry).toBeGreaterThan(0);

    failSearch = false;
    await retryButton.click();

    await expect(dialog.getByRole("option", { name: /Jackson Hole/i })).toBeVisible();
    expect(searchRequests).toBeGreaterThan(requestsBeforeRetry);
    await expect(retryButton).toHaveCount(0);
    await expect(input).toHaveAttribute("aria-expanded", "true");
    await expect(input).toBeFocused();
  });

  test.describe("forecast view state", () => {
    test("band toggles replace history, so Back leaves the forecast for the previous page", async ({
      page,
    }) => {
      await page.goto("/dashboard");
      await expect(
        page.getByRole("heading", { level: 1, name: "Mountain Forecast Dashboard" }),
      ).toBeVisible();

      await page
        .getByRole("navigation", { name: "Cirque views" })
        .getByRole("link", { name: "Forecast" })
        .click();
      await expect(page).toHaveURL(/\/forecast\/alta/);
      await expect(page.getByRole("heading", { level: 1, name: "Alta Ski Area" })).toBeVisible();

      const bandGroup = page.getByRole("group", { name: "Elevation band" });
      const baseBtn = bandGroup.getByRole("button", { name: /base/i });
      const summitBtn = bandGroup.getByRole("button", { name: /summit/i });

      await baseBtn.click();
      await expect(page).toHaveURL(/band=base/);
      await expect(baseBtn).toHaveAttribute("aria-pressed", "true");

      await summitBtn.click();
      await expect(page).toHaveURL(/band=summit/);
      await expect(summitBtn).toHaveAttribute("aria-pressed", "true");

      await page.goBack();
      await expect(page).toHaveURL(/\/dashboard/);
      await expect(
        page.getByRole("heading", { level: 1, name: "Mountain Forecast Dashboard" }),
      ).toBeVisible();
    });

    test("switching resort resets the selected day and hourly horizon", async ({ page }) => {
      await page.goto("/forecast/alta");
      await expect(page.getByRole("heading", { level: 1, name: "Alta Ski Area" })).toBeVisible();

      const hourlyCard = page.getByTestId("hourly-strip");
      const horizonGroup = hourlyCard.getByRole("group", { name: "Hourly horizon" });
      const hourCards = hourlyCard.locator("[data-hour-time]");
      const dayRows = page.locator("[data-daily-date]");
      const selectedDayRows = page.locator('[data-daily-date][aria-pressed="true"]');

      await horizonGroup.getByRole("button", { name: "72h" }).click();
      await expect(hourCards).toHaveCount(72);

      await dayRows.nth(2).click();
      await expect(dayRows.nth(2)).toHaveAttribute("aria-pressed", "true");
      await expect(selectedDayRows).toHaveCount(1);

      // Client-side switch to another resort: the same route component stays mounted.
      const { dialog, input } = await openSpotlight(page);
      await input.fill("Jackson");
      await dialog.getByRole("option", { name: /Jackson Hole/i }).click();

      await expect(page).toHaveURL(/\/forecast\/jackson-hole/);
      await expect(page.getByRole("heading", { level: 1, name: "Jackson Hole" })).toBeVisible();
      await expect(dayRows.first()).toBeVisible();

      await expect(selectedDayRows).toHaveCount(0);
      await expect(hourlyCard.getByRole("button", { name: /Clear .* filter/ })).toHaveCount(0);
      await expect(horizonGroup.getByRole("button", { name: "24h" })).toHaveAttribute(
        "aria-pressed",
        "true",
      );
      await expect(hourCards).toHaveCount(24);
    });

    test("Share announces the copied state, and a blocked clipboard shows a failure state", async ({
      page,
    }) => {
      await page.goto("/forecast/alta");
      await expect(page.getByRole("heading", { level: 1, name: "Alta Ski Area" })).toBeVisible();

      const copyAnnouncement = page.locator('span[aria-live="polite"]').filter({
        hasText: /forecast link/i,
      });

      await page.getByRole("button", { name: "Share" }).click();
      await expect(page.getByRole("button", { name: "Copied" })).toBeVisible();
      await expect(copyAnnouncement).toHaveText("Forecast link copied to clipboard");

      // Block both the async Clipboard API and the execCommand fallback, then reload.
      await page.addInitScript(() => {
        Object.defineProperty(navigator, "clipboard", {
          configurable: true,
          value: { writeText: () => Promise.reject(new Error("Clipboard blocked")) },
        });
        document.execCommand = () => false;
      });
      await page.reload();
      await expect(page.getByRole("heading", { level: 1, name: "Alta Ski Area" })).toBeVisible();

      await page.getByRole("button", { name: "Share" }).click();
      await expect(page.getByRole("button", { name: "Copy failed" })).toBeVisible();
      await expect(copyAnnouncement).toHaveText("Could not copy the forecast link");
      await expect(page.getByRole("button", { name: "Copied" })).toHaveCount(0);
    });
  });

  test("header data-source dot distinguishes fixture fallback from a browser that is offline", async ({
    page,
    context,
  }) => {
    // On the dev server an aborted /v1 request with a fixture fallback resolves to fixtures.
    await page.route("**/v1/compare", (route) => route.abort());

    await page.goto("/dashboard");
    await expect(
      page.getByRole("heading", { level: 1, name: "Mountain Forecast Dashboard" }),
    ).toBeVisible();

    const banner = page.getByRole("banner");
    await expect(banner.getByRole("img", { name: /^Preview data/ })).toBeVisible();
    await expect(banner.getByRole("img", { name: /^Offline/ })).toHaveCount(0);

    // A module still loading when the network goes would make the page reload itself
    await page.waitForLoadState("networkidle");
    await context.setOffline(true);
    await page.evaluate(() => {
      window.dispatchEvent(new Event("offline"));
    });

    await expect(
      banner.getByRole("img", { name: "Offline — showing cached data" }),
    ).toBeVisible();
    await expect(banner.getByRole("img", { name: /^Preview data/ })).toHaveCount(0);

    await context.setOffline(false);
  });

  test("stale-chunk recovery reloads exactly once per guard window on vite:preloadError", async ({
    page,
  }) => {
    const CHUNK_RELOAD_KEY = "cirque:chunk-reload";
    const readReloadStamp = () =>
      page.evaluate((key) => window.sessionStorage.getItem(key), CHUNK_RELOAD_KEY);

    let loads = 0;
    page.on("load", () => {
      loads += 1;
    });

    await page.goto("/forecast/alta");
    // The heading only renders after hydration, so both listeners (the inline head script
    // from __root.tsx and the one registered in router.tsx) are attached by now.
    await expect(page.getByRole("heading", { level: 1, name: "Alta Ski Area" })).toBeVisible();
    const loadsBeforeFailure = loads;
    expect(loadsBeforeFailure).toBeGreaterThanOrEqual(1);
    expect(await readReloadStamp()).toBeNull();

    // Dispatch from a timer so evaluate() returns before the reload tears the context down.
    const reloaded = page.waitForEvent("load");
    await page.evaluate(() => {
      window.setTimeout(() => {
        window.dispatchEvent(new Event("vite:preloadError", { cancelable: true }));
      }, 0);
    });
    await reloaded;

    await expect(page.getByRole("heading", { level: 1, name: "Alta Ski Area" })).toBeVisible();
    // Two listeners saw the event, but the shared sessionStorage guard allows one reload.
    expect(loads).toBe(loadsBeforeFailure + 1);
    const firstStamp = await readReloadStamp();
    expect(firstStamp).not.toBeNull();
    expect(Number(firstStamp)).toBeGreaterThan(0);

    // A second failure inside the 15s guard window is swallowed: still handled
    // (preventDefault), but the stamp is not rewritten and the document is not reloaded.
    const second = await page.evaluate(() => {
      (window as unknown as { __cirqueNoReloadMarker?: boolean }).__cirqueNoReloadMarker = true;
      const event = new Event("vite:preloadError", { cancelable: true });
      window.dispatchEvent(event);
      return { defaultPrevented: event.defaultPrevented };
    });
    expect(second.defaultPrevented).toBe(true);
    expect(await readReloadStamp()).toBe(firstStamp);

    await settleFrames(page);
    expect(
      await page.evaluate(
        () =>
          (window as unknown as { __cirqueNoReloadMarker?: boolean }).__cirqueNoReloadMarker ===
          true,
      ),
    ).toBe(true);
    expect(loads).toBe(loadsBeforeFailure + 1);
    await expect(page.getByRole("heading", { level: 1, name: "Alta Ski Area" })).toBeVisible();
  });

  test.describe("theme by system preference", () => {
    test("prefers-color-scheme: dark with empty storage yields html.dark", async ({ page }) => {
      await page.emulateMedia({ colorScheme: "dark" });
      await page.goto("/forecast/alta");

      const html = page.locator("html");
      await expect(html).toHaveClass(/\bdark\b/);
      await expect(html).not.toHaveClass(/\blight\b/);
      await expect(html).toHaveAttribute("data-theme", "dark");

      // Still dark once the app has hydrated and applied the preference from the store.
      await expect(page.getByRole("heading", { level: 1, name: "Alta Ski Area" })).toBeVisible();
      await page.getByRole("button", { name: "Settings" }).click();
      const settingsDialog = page.getByRole("dialog", { name: "Settings" });
      await expect(settingsDialog).toBeVisible();
      await expect(settingsDialog.getByRole("button", { name: "Dark" })).toHaveAttribute(
        "aria-pressed",
        "true",
      );
      await expect(html).toHaveClass(/\bdark\b/);
      await expect(html).not.toHaveClass(/\blight\b/);
    });

    test("a stored light preference overrides prefers-color-scheme: dark", async ({ page }) => {
      await page.emulateMedia({ colorScheme: "dark" });
      // "cirque.theme" is the legacy key read by both the inline theme init script and the
      // user-state migration, so it holds before and after hydration.
      await page.addInitScript(() => {
        window.localStorage.setItem("cirque.theme", "light");
      });
      await page.goto("/forecast/alta");

      const html = page.locator("html");
      await expect(html).toHaveClass(/\blight\b/);
      await expect(html).not.toHaveClass(/\bdark\b/);
      await expect(html).toHaveAttribute("data-theme", "light");

      await expect(page.getByRole("heading", { level: 1, name: "Alta Ski Area" })).toBeVisible();
      await page.getByRole("button", { name: "Settings" }).click();
      const settingsDialog = page.getByRole("dialog", { name: "Settings" });
      await expect(settingsDialog).toBeVisible();
      await expect(settingsDialog.getByRole("button", { name: "Light" })).toHaveAttribute(
        "aria-pressed",
        "true",
      );
      await expect(html).toHaveClass(/\blight\b/);
      await expect(html).not.toHaveClass(/\bdark\b/);
    });
  });
});
