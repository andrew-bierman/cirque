import { type Resort, getResortBySlug } from "@cirque/contracts";
import { generateResortForecast } from "../../src/index";
import type { PowderDayCase } from "./eval";

/**
 * NOAA cooperative and volunteer stations near a US resort where people measure new snow by hand.
 * `observedHour` is the usual local reading time. Stations that do not publish one use the hour that
 * lines up best with day-ahead precipitation, so timing is slightly generous to the forecast.
 */
export const STATIONS = [
  { resort: "alta", sid: "420072", observedHour: 17 },
  { resort: "park-city", sid: "427846", observedHour: 8 },
  { resort: "jackson-hole", sid: "US1WYTT0013", observedHour: 7 },
  { resort: "aspen-snowmass", sid: "050372", observedHour: 11 },
  { resort: "telluride", sid: "058204", observedHour: 8 },
  { resort: "palisades-tahoe", sid: "048758", observedHour: 6 },
  { resort: "jay-peak", sid: "US1VTOL0001", observedHour: 7 },
] as const;

/** Archived with a day of lead time. The rest come from the short-lead archive. */
const DAY_AHEAD_FIELDS = [
  "precipitation",
  "temperature_2m",
  "relative_humidity_2m",
  "wind_speed_10m",
  "wind_gusts_10m",
  "wind_direction_10m",
  "cloud_cover",
];
const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;

type Hourly = Record<string, Array<number | string | null>>;
interface OpenMeteoArchive {
  hourly: Hourly;
  timezone: string;
  utc_offset_seconds: number;
  [key: string]: unknown;
}

async function fetchJson<T>(url: string | URL, init?: RequestInit): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    const response = await fetch(url, init);
    if (response.ok) return (await response.json()) as T;
    if (attempt === 4 || (response.status < 500 && response.status !== 429)) {
      throw new Error(`${new URL(url).hostname} returned ${response.status}`);
    }
    await Bun.sleep(attempt * 20_000);
  }
}

/** Hand-measured snowfall for every station day in the range, parsed once for all callers. */
export async function fetchStationSnowfall(sid: string, startDate: string, endDate: string) {
  const station = await fetchJson<{
    meta?: { name: string; ll: [number, number]; elev: number };
    data?: Array<[string, string]>;
  }>("https://data.rcc-acis.org/StnData", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      sid,
      sdate: startDate,
      edate: endDate,
      elems: [{ name: "snow", interval: "dly", duration: "dly" }],
      meta: "name,ll,elev",
    }),
  });
  if (!station.meta || !station.data) return null;
  const [longitude, latitude] = station.meta.ll;
  const elevationM = Math.round(station.meta.elev * 0.3048);
  const days: Array<{ date: string; observedCm: number }> = [];
  for (const [date, value] of station.data) {
    // "M" is missing, "S"/"A" is part of a multi-day total, "T" is a trace.
    if (value === "" || value === "M" || value === "S" || value === "A") continue;
    const observedIn = value === "T" ? 0 : Number(value);
    if (!Number.isFinite(observedIn)) continue;
    days.push({ date, observedCm: Math.round(observedIn * 25.4) / 10 });
  }
  return { name: station.meta.name, latitude, longitude, elevationM, days };
}

export interface MeasuredStation {
  name: string;
  latitude: number;
  longitude: number;
  elevationM: number;
  days: Array<{ date: string; observedCm: number }>;
}

/**
 * Pairs each measured day with the forecasts issued at least a day before it. The 24 hours measured
 * end at `observedHour` local time, `dayOffset` days after the date the reading is filed under.
 */
export async function collectStationDays(
  resort: Resort,
  station: MeasuredStation,
  observedHour: number,
  startDate: string,
  endDate: string,
  dayOffset = 0,
): Promise<PowderDayCase[]> {
  const cases: PowderDayCase[] = [];
  const { name, latitude, longitude, elevationM } = station;
  // Capture the exact request production makes, then point it at the archives.
  let liveUrl = "";
  await generateResortForecast(
    {
      ...resort,
      latitude,
      longitude,
      bands: { ...resort.bands, mid: { ...resort.bands.mid, elevationM } },
    },
    {},
    {
      fetchFn: async (input) => {
        liveUrl = String(input);
        return new Response("{}", { status: 400 });
      },
    },
  ).catch(() => undefined);
  const firstDay = new Date(Date.parse(startDate) - DAY_MS).toISOString().slice(0, 10);
  const archiveUrl = new URL(liveUrl);
  archiveUrl.hostname = "historical-forecast-api.open-meteo.com";
  archiveUrl.searchParams.delete("forecast_days");
  archiveUrl.searchParams.set("start_date", firstDay);
  archiveUrl.searchParams.set(
    "end_date",
    new Date(Date.parse(endDate) + dayOffset * DAY_MS).toISOString().slice(0, 10),
  );
  const dayAheadUrl = new URL(archiveUrl);
  dayAheadUrl.hostname = "previous-runs-api.open-meteo.com";
  dayAheadUrl.searchParams.set(
    "hourly",
    DAY_AHEAD_FIELDS.map((field) => `${field}_previous_day1`).join(","),
  );
  const archive = await fetchJson<OpenMeteoArchive>(archiveUrl);
  const dayAhead = await fetchJson<OpenMeteoArchive>(dayAheadUrl);
  const times = archive.hourly.time as string[];

  const hourly: Hourly = {};
  for (const [key, values] of Object.entries(archive.hourly)) {
    // Snowfall has no day-ahead archive for every model; production derives it when absent.
    if (key.startsWith("snowfall") || key.startsWith("apparent_temperature")) continue;
    const field = DAY_AHEAD_FIELDS.find((name) => key.startsWith(`${name}_`));
    hourly[key] = field
      ? dayAhead.hourly[key.replace(field, `${field}_previous_day1`)] ?? values
      : values;
  }

  for (const { date, observedCm } of station.days) {
    const endDay = new Date(Date.parse(date) + dayOffset * DAY_MS).toISOString().slice(0, 10);
    const end = times.indexOf(`${endDay}T${String(observedHour).padStart(2, "0")}:00`);
    const start = end - 24;
    if (start < 0) continue;
    const window = Object.fromEntries(
      Object.entries(hourly).map(([key, values]) => [key, values.slice(start, end)]),
    );
    if (!Object.entries(window).some(([key, values]) =>
      key.startsWith("precipitation_") && values.some((entry) => entry !== null))) continue;
    cases.push({
      resort: resort.slug,
      station: name,
      latitude,
      longitude,
      elevationM,
      date,
      observedCm,
      startUtc: new Date(
        Date.parse(`${times[start]}Z`) - archive.utc_offset_seconds * 1000,
      ).toISOString(),
      forecast: { ...archive, hourly: window },
    });
  }
  return cases;
}

/** Hand-measured snowfall for every station day in the range, with its day-ahead forecasts. */
export async function collectPowderDays(
  startDate: string,
  endDate: string,
): Promise<PowderDayCase[]> {
  const cases: PowderDayCase[] = [];
  for (const { resort: slug, sid, observedHour } of STATIONS) {
    const resort = getResortBySlug(slug)!;
    const station = await fetchStationSnowfall(sid, startDate, endDate);
    if (!station) continue;
    cases.push(...(await collectStationDays(resort, station, observedHour, startDate, endDate)));
    await Bun.sleep(3_000);
  }
  return cases;
}
