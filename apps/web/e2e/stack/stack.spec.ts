import {
  type ForecastResponse,
  type TrackRecordDay,
  type TrackRecordResponse,
  getResortBySlug,
} from "@cirque/contracts";
import trackRecordFixture from "../../../../packages/contracts/fixtures/track-record-alta.json" with { type: "json" };
import { formatSnow } from "../../src/lib/units";
import {
  ageStoredCopies,
  clickUntil,
  expect,
  getFromApi,
  openForecast,
  readFeedLog,
  saveCheckedForecasts,
  setFeeds,
  test,
} from "./test";

const getForecast = (slug: string) => getFromApi<ForecastResponse>(`/v1/resorts/${slug}/forecast`);

test.describe("without JavaScript", () => {
  test.use({ javaScriptEnabled: false });

  test("the forecast page already holds the snowfall the API worked out", async ({ page }) => {
    const { bands } = await getForecast("alta");
    expect(bands.mid.snow48h.p50Cm).toBeGreaterThan(20);

    await page.goto("/forecast/alta");
    await expect(page.getByRole("heading", { level: 1, name: "Alta Ski Area" })).toBeVisible();
    await expect(page.locator("main")).toContainText(formatSnow(bands.mid.snow48h.p50Cm, "imperial"));
  });
});

test("a skier can search, change band and units, save, and compare", async ({ page }) => {
  await openForecast(page, "alta", "Alta Ski Area");

  const dialog = page.getByRole("dialog", { name: "Mountain Spotlight Search" });
  await clickUntil(
    () => page.getByRole("button", { name: "Search mountains worldwide" }).click({ timeout: 2_000 }),
    () => expect(dialog).toBeVisible({ timeout: 1_000 }),
  );
  await dialog.getByRole("combobox").fill("Jackson");
  await dialog.getByRole("option", { name: /Jackson Hole/ }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Jackson Hole" })).toBeVisible();

  const { bands } = await getForecast("jackson-hole");
  const main = page.locator("main");
  await page
    .getByRole("group", { name: "Elevation band" })
    .getByRole("button", { name: /summit/i })
    .click();
  await expect(page).toHaveURL(/band=summit/);
  await expect(main).toContainText(formatSnow(bands.summit.snow48h.p50Cm, "imperial"));

  await page.getByRole("button", { name: "Settings" }).click();
  await page
    .getByRole("dialog", { name: "Settings" })
    .getByRole("group", { name: "Units" })
    .getByRole("button", { name: /metric|cm/i })
    .click();
  await page.keyboard.press("Escape");
  await expect(main).toContainText(formatSnow(bands.summit.snow48h.p50Cm, "metric"));

  await page.getByRole("button", { name: "Save", exact: true }).click();
  await page.reload();
  await expect(page.getByRole("button", { name: "Saved", exact: true })).toBeVisible();
  await expect(main).toContainText(formatSnow(bands.summit.snow48h.p50Cm, "metric"));

  await page.goto("/compare");
  const savedTab = page.getByRole("tab", { name: "Saved (1)" });
  await clickUntil(
    () => savedTab.click(),
    () => expect(savedTab).toHaveAttribute("aria-selected", "true", { timeout: 1_000 }),
  );
  await expect(main.getByText("Jackson Hole").filter({ visible: true }).first()).toBeVisible();
  await expect(main.getByText("Alta Ski Area").filter({ visible: true })).toHaveCount(0);
});

for (const mode of ["down", "slow", "malformed"] as const) {
  test(`with weather models ${mode} and nothing saved, there is no forecast, then Retry recovers`, async ({
    page,
  }) => {
    await setFeeds({ "open-meteo": mode });
    await page.goto("/forecast/alta");
    await expect(page.getByText("Unable to load forecast for Alta Ski Area")).toBeVisible({
      timeout: 45_000,
    });
    await expect(page.getByText(/Snowfall Outlook/)).toHaveCount(0);

    await setFeeds({ "open-meteo": "ok" });
    await ageStoredCopies(0);
    await page.getByRole("button", { name: "Retry" }).click();
    await expect(page.getByText("7-Day Snowfall Outlook")).toBeVisible();
    await expect(page.getByText("Unable to load forecast for Alta Ski Area")).toHaveCount(0);
  });
}

test("an old forecast says so, then gives way to none, then recovers", async ({ page }) => {
  await openForecast(page, "alta", "Alta Ski Area");
  await expect(page.getByTestId("forecast-made")).toHaveText(/^Made .* \(1 min ago\)$/);

  await setFeeds({ "open-meteo": "down" });
  await ageStoredCopies(5);
  await page.reload();
  const banner = page.getByTestId("stale-cache-retry-banner");
  await expect(banner).toContainText(
    /Weather models could not be reached\. Made \d{1,2}:\d{2} [AP]M M[SD]T \(5 h ago\)/,
  );
  await expect(page.getByText("7-Day Snowfall Outlook")).toBeVisible();

  await ageStoredCopies(8);
  // A new visitor, with nothing saved in the browser
  await page.evaluate(() => window.localStorage.clear());
  await page.goto("about:blank");
  await page.goto("/forecast/alta");
  await expect(page.getByText("Unable to load forecast for Alta Ski Area")).toBeVisible();
  await expect(page.getByText(/Snowfall Outlook/)).toHaveCount(0);

  await setFeeds({ "open-meteo": "ok" });
  await ageStoredCopies(0);
  await page.getByRole("button", { name: "Retry" }).click();
  await expect(page.getByTestId("forecast-made")).toHaveText(/^Made .* \(1 min ago\)$/);
  await expect(banner).toHaveCount(0);
});

test("alerts say whether they are current, could not be checked, or are not covered", async ({
  page,
}) => {
  const allClear = "No active NWS winter weather advisories for this forecast zone.";
  const panel = page.getByRole("tabpanel");
  const openAlerts = async (slug: string, name: string) => {
    await openForecast(page, slug, name);
    const tab = page.getByRole("tab", { name: "Wind & Advisories" });
    await clickUntil(
      () => tab.click(),
      () => expect(tab).toHaveAttribute("aria-selected", "true", { timeout: 1_000 }),
    );
  };

  await openAlerts("alta", "Alta Ski Area");
  await expect(panel.getByText(allClear)).toBeVisible();

  await setFeeds({ nws: "down" });
  await openAlerts("jackson-hole", "Jackson Hole");
  await expect(panel.getByText("Alerts unavailable")).toBeVisible();
  await expect(page.getByText(allClear)).toHaveCount(0);

  await openAlerts("niseko", "Niseko United");
  await expect(panel).toContainText("The US National Weather Service does not cover this mountain.");
  await expect(page.getByText(allClear)).toHaveCount(0);
});

test("a known alert stays up while the alert service is down", async ({ page }) => {
  await setFeeds({ nws: "storm" });
  await getFromApi("/v1/resorts/alta/alerts");
  await setFeeds({ nws: "down" });
  await ageStoredCopies(2);
  await openForecast(page, "alta", "Alta Ski Area");
  const alerts = page.getByRole("region", { name: "Active weather alerts" });
  await expect(alerts.getByText("Winter Storm Warning", { exact: true })).toBeVisible();
  await expect(alerts).toContainText(/Last checked .* \(2 h ago\)/);
});

test("a silent station is named, and a working one keeps its reading", async ({ page }) => {
  const { stations } = getResortBySlug("alta")!;
  expect(stations.length).toBeGreaterThan(1);
  await setFeeds({ snotel: `silent:${stations[0]!.stationId}` });
  await openForecast(page, "alta", "Alta Ski Area");
  const tab = page.getByRole("tab", { name: "Snowpack & SNOTEL" });
  await clickUntil(
    () => tab.click(),
    () => expect(tab).toHaveAttribute("aria-selected", "true", { timeout: 1_000 }),
  );
  const panel = page.getByRole("tabpanel");
  await expect(panel).toContainText(
    `No snow depth reading in the last 24 hours from ${stations[0]!.name}.`,
  );
  await expect(panel.getByText(stations[1]!.name, { exact: true })).toBeVisible();
  await expect(panel.getByText(/^Read .* ago\)$/)).toHaveCount(stations.length - 1);
});

test("the Markdown page holds the same numbers as the API", async ({ request }) => {
  const { bands } = await getForecast("alta");
  const response = await request.get("/forecast/alta.md");
  expect(response.status()).toBe(200);
  expect(response.headers()["content-type"]).toContain("text/markdown");
  const text = await response.text();
  expect(text).toContain(bands.mid.snow24h.p50Cm.toFixed(1));
  expect(text).toContain("Forecast Made");
});

test("a page file removed by a new release reloads the page once, not forever", async ({ page }) => {
  let documentLoads = 0;
  page.on("load", () => {
    documentLoads += 1;
  });
  await openForecast(page, "alta", "Alta Ski Area");
  await page.route("**/assets/map-view-*.js", (route) =>
    route.fulfill({ status: 404, body: "gone" }),
  );
  await page
    .getByRole("navigation", { name: "Cirque views" })
    .getByRole("link", { name: "Map" })
    .click();
  await expect.poll(() => documentLoads).toBe(2);
  // The file is still missing after the reload, which must now show an error instead of looping
  await expect(page.getByRole("button", { name: /reload|retry|try again/i }).first()).toBeVisible();
  expect(documentLoads).toBe(2);
});

test("the site and the API reach each kind of feed through the stub", async ({ page }) => {
  await openForecast(page, "alta", "Alta Ski Area");
  const { road } = await getFromApi<{ road: { status: string } }>(
    "/v1/travel/corridors/little-cottonwood-canyon",
  );
  expect(road.status).toBe("reported");
  await getFromApi("/v1/travel/corridors/donner-pass-i80");
  await expect
    .poll(async () => (await readFeedLog()).feedsUsed)
    .toEqual(expect.arrayContaining(["open-meteo", "snotel", "nws", "udot", "caltrans"]));
});

test("the track record shows checked forecasts, their score and what they were compared with", async ({
  page,
}) => {
  const card = page.getByRole("region", { name: "Forecast track record", exact: true });
  await openForecast(page, "alta", "Alta Ski Area");
  await expect(card).toContainText("Not enough checked forecasts yet.");
  await expect(card.getByRole("img")).toHaveCount(0);

  await saveCheckedForecasts("alta", trackRecordFixture.days as TrackRecordDay[]);
  // The browser keeps an earlier answer for a while
  await page.evaluate(() => window.localStorage.clear());
  await page.goto("about:blank");
  await openForecast(page, "alta", "Alta Ski Area");
  const headline = "3 of 4 snow days landed in the forecast range.";
  await expect(card).toContainText(headline);
  await expect(card).toContainText("New snow measured at a nearby SNOTEL station");
  await expect(card).toContainText("stations often read zero while snow falls");
  await expect(card.getByRole("img", { name: new RegExp(`^${headline} 14 graded days`) })).toBeVisible();

  await card.getByRole("button", { name: "Show data table: Forecast track record" }).click();
  const rows = card.getByRole("table").locator("tbody tr");
  const record = await getFromApi<TrackRecordResponse>("/v1/resorts/alta/track-record");
  expect(record).toEqual(trackRecordFixture);
  await expect(rows).toHaveCount(14);
  for (const [index, day] of record.days.entries()) {
    await expect(rows.nth(index).getByRole("cell")).toHaveText([
      ...[day.p10Cm, day.p50Cm, day.p90Cm, day.observedCm].map((cm) => formatSnow(cm, "imperial")),
      "Station depth",
      day.isInRange ? "Yes" : "No",
    ]);
  }
});

test("a mountain with no snow station never calls its estimate measured", async ({ page }) => {
  const [dry] = trackRecordFixture.days;
  await saveCheckedForecasts(
    "niseko",
    [1, 2, 3].map((day) => ({ ...(dry as TrackRecordDay), issuedAt: `2027-01-0${day}T21:00:00.000Z` })),
  );
  await openForecast(page, "niseko", "Niseko United");
  const card = page.getByRole("region", { name: "Forecast track record", exact: true });
  await expect(card).toContainText("Not scored: there is no snowfall measurement here.");
  await expect(card).toContainText("not a measurement");
  await expect(card.getByText(/Model estimate /).first()).toBeVisible();
  await expect(card.getByText("Measured", { exact: true })).toHaveCount(0);
});
