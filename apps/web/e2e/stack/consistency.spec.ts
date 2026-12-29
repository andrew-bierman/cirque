import type { ForecastResponse } from "@cirque/contracts";
import { formatElevation, formatSnow } from "../../src/lib/units";
import { clickUntil, expect, getFromApi, openForecast, setFeeds, test } from "./test";

/** The first group `pattern` captures in `text`. */
function read(text: string | null, pattern: RegExp): string {
  const found = pattern.exec(text ?? "")?.[1];
  if (found === undefined) throw new Error(`${pattern} is not in: ${text}`);
  return found;
}

test("Alta's text and cards give the same 24h snowfall and snow line", async ({ page, request }) => {
  await setFeeds({ "open-meteo": "light-snow" });
  const { bands, briefing } = await getFromApi<ForecastResponse>("/v1/resorts/alta/forecast");
  const p50 = bands.mid.snow24h.p50Cm;
  // A total that whole centimetres would turn into a different number of inches
  expect(p50).toBeGreaterThanOrEqual(2);
  expect(formatSnow(Math.round(p50), "imperial")).not.toBe(formatSnow(p50, "imperial"));

  await openForecast(page, "alta", "Alta Ski Area");
  const main = page.locator("main");

  const card = main.getByText("24h Expected Snow", { exact: true }).locator("xpath=../..");
  const cardInches = await card.locator("p").first().innerText();
  expect(cardInches).toBe(formatSnow(p50, "imperial"));
  const headline = await main.getByText(/over the next 24h\.$/).innerText();
  expect(read(headline, /^(\S+") of /)).toBe(cardInches);

  // The page's description repeats the API's headline, which is written in centimetres
  const description = await page.locator('meta[name="description"]').getAttribute("content");
  const describedCm = Number(read(description, /([\d.]+) cm of /));
  expect(formatSnow(describedCm, "imperial")).toBe(read(description, /: (\S+") 24h /));

  const markdown = await (await request.get("/forecast/alta.md")).text();
  expect(read(markdown, /([\d.]+) cm of /)).toBe(p50.toString());
  expect(markdown).toContain(`${p50.toFixed(1)} cm (`);

  // The web page does not print the briefing note, so convert its metres as the site does
  const noteM = Number(read(briefing.snowQualityNote, /snow line near ([\d,]+) m /).replace(",", ""));
  const noteSnowLine = formatElevation(noteM, "imperial");

  const physics = page.getByRole("tab", { name: "Upper-Air Physics" });
  await clickUntil(
    () => physics.click(),
    () => expect(physics).toHaveAttribute("aria-selected", "true", { timeout: 1_000 }),
  );
  const headerLine = main.getByText(/^Overnight .* Snow line /);
  const panelLine = main
    .getByText("Current Snow Line", { exact: true })
    .locator("xpath=following-sibling::dd[1]");

  for (const band of ["mid", "base", "summit"] as const) {
    if (band !== "mid") {
      await page
        .getByRole("group", { name: "Elevation band" })
        .getByRole("button", { name: new RegExp(band, "i") })
        .click();
      await expect(page).toHaveURL(new RegExp(`band=${band}`));
    }
    await expect(headerLine, `${band} header`).toContainText(`Snow line ${noteSnowLine}`);
    await expect(panelLine, `${band} panel`).toHaveText(noteSnowLine);
  }
});
