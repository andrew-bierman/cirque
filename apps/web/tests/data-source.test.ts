import { describe, expect, test } from "bun:test";
import { type AlertsResponse, RESORTS_CATALOG } from "@cirque/contracts";
import {
  describeAlerts,
  describeForecast,
  formatRankingAge,
  formatReading,
  formatTimeWithAge,
  getOldRankingLabel,
  getUnavailableResorts,
  isTooOldToShow,
  keepRecentReadings,
} from "../src/lib/data-source";
import {
  getFixtureCompare,
  getFixtureForecast,
  getFixtureObservations,
} from "../src/lib/fixtures";

const NOW = Date.parse("2026-12-26T14:00:00Z");
const hoursAgo = (hours: number) => new Date(NOW - hours * 3_600_000).toISOString();

function forecastMade(hours: number, cacheStatus: "live" | "hit" | "stale" | "fallback") {
  const forecast = getFixtureForecast("alta");
  forecast.provenance = { ...forecast.provenance, generatedAt: hoursAgo(hours), cacheStatus };
  return forecast;
}

describe("forecast age", () => {
  test("uses resort time and the zone's short name", () => {
    expect(formatTimeWithAge(hoursAgo(5), "America/Denver", NOW)).toBe("2:00 AM MST (5 h ago)");
    expect(formatTimeWithAge(hoursAgo(0.2), "America/Denver", NOW)).toBe("6:48 AM MST (12 min ago)");
  });

  test("adds the date once a time is over a day old", () => {
    expect(formatTimeWithAge(hoursAgo(30), "America/Denver", NOW)).toBe(
      "Dec 25, 1:00 AM MST (30 h ago)",
    );
  });

  test("leaves the age out until the page knows the time, and never prints an invalid date", () => {
    expect(formatTimeWithAge(hoursAgo(5), "America/Denver", null)).toBe("2:00 AM MST");
    expect(formatTimeWithAge("soon", "America/Denver", NOW)).toBe("at an unknown time");
    expect(formatTimeWithAge(hoursAgo(5), "auto", NOW)).toBe("9:00 AM UTC (5 h ago)");
  });

  test("a forecast the API marks old says the models could not be reached", () => {
    expect(describeForecast(forecastMade(5, "stale"), NOW)).toEqual({
      state: "old",
      madeLabel: "Made 2:00 AM MST (5 h ago)",
      warning: "Weather models could not be reached. Made 2:00 AM MST (5 h ago)",
    });
    expect(describeForecast(forecastMade(5, "stale"), null).state).toBe("old");
  });

  test("a page left open long enough turns old without a new answer", () => {
    expect(describeForecast(forecastMade(2.9, "hit"), NOW).warning).toBeNull();
    expect(describeForecast(forecastMade(3.1, "hit"), NOW).state).toBe("old");
  });

  test("bundled numbers are called sample data", () => {
    const source = describeForecast(forecastMade(1, "fallback"), NOW);
    expect(source.state).toBe("sample");
    expect(source.madeLabel).toContain("Sample data");
  });

  test("a saved forecast stops standing in for a failed one after 12 hours", () => {
    expect(isTooOldToShow(forecastMade(11.9, "hit"), NOW)).toBe(false);
    expect(isTooOldToShow(forecastMade(12.1, "hit"), NOW)).toBe(true);
  });
});

describe("rankings", () => {
  const [first, second] = getFixtureCompare();

  test("say how old the forecasts are, and mark only the old rows", () => {
    const fresh = { ...first!, generatedAt: hoursAgo(0.2) };
    const old = { ...second!, generatedAt: hoursAgo(5), stale: true };
    expect(formatRankingAge([fresh, old], NOW)).toBe("Forecasts made 12 min to 5 h ago");
    expect(formatRankingAge([fresh], NOW)).toBe("Forecasts made 12 min ago");
    expect(getOldRankingLabel(fresh, NOW)).toBeNull();
    expect(getOldRankingLabel(old, NOW)).toBe("5 h old");
  });

  test("say nothing about age when the API does not", () => {
    const unknown = { ...first!, generatedAt: undefined };
    expect(formatRankingAge([unknown], NOW)).toBeNull();
    expect(getOldRankingLabel(unknown, NOW)).toBeNull();
  });

  test("a resort counts as unavailable only while no answer has a forecast for it", () => {
    const slugs = [first!.slug, second!.slug, "not-a-resort"];
    const resorts = getUnavailableResorts(RESORTS_CATALOG, slugs, [first!]);
    expect(resorts.map(({ slug }) => slug)).toEqual([second!.slug]);
  });
});

describe("alerts", () => {
  const alert = {
    id: "1",
    event: "Winter Storm Warning",
    severity: "severe" as const,
    headline: "",
    description: "",
    startsAt: hoursAgo(3),
    expiresAt: hoursAgo(-3),
    source: "NWS",
  };
  const answer = (fields: Partial<AlertsResponse>): AlertsResponse => ({
    resortSlug: "alta",
    resortName: "Alta",
    alerts: [],
    updatedAt: hoursAgo(0.1),
    status: "current",
    ...fields,
  });
  const request = { isError: false, receivedAt: NOW };

  test("only a recent complete answer may mean no alerts", () => {
    expect(describeAlerts(answer({}), request, NOW).state).toBe("current");
    expect(describeAlerts(answer({ status: undefined }), request, NOW).state).toBe("unavailable");
    expect(describeAlerts(answer({ updatedAt: hoursAgo(2) }), request, NOW).state).toBe(
      "unavailable",
    );
    expect(describeAlerts(answer({}), { ...request, isError: true }, NOW).state).toBe(
      "unavailable",
    );
    expect(describeAlerts(undefined, request, NOW).state).toBe("loading");
    expect(describeAlerts(undefined, { ...request, isError: true }, NOW).state).toBe("unavailable");
    expect(describeAlerts(answer({ status: "not_covered" }), request, NOW).state).toBe(
      "not_covered",
    );
  });

  test("asking again after an hour away is loading, not an outage", () => {
    const old = answer({ updatedAt: hoursAgo(2) });
    const refetching = { ...request, isFetching: true };
    expect(describeAlerts(old, refetching, NOW).state).toBe("loading");
    expect(describeAlerts({ ...old, alerts: [alert] }, refetching, NOW).alerts).toEqual([alert]);
    expect(describeAlerts(old, { ...refetching, isError: true }, NOW).state).toBe("unavailable");
  });

  test("a saved alert stays up in an outage with the time it was last checked", () => {
    const saved = answer({ status: "unavailable", alerts: [alert], updatedAt: hoursAgo(2) });
    expect(describeAlerts(saved, request, NOW)).toEqual({
      state: "unavailable",
      alerts: [alert],
      lastCheckedAt: hoursAgo(2),
    });
  });

  test("an expired alert is never shown", () => {
    const expired = { ...alert, expiresAt: hoursAgo(0.01) };
    expect(describeAlerts(answer({ alerts: [expired, alert] }), request, NOW).alerts).toEqual([
      alert,
    ]);
  });

  test("a feed that was never reached has no last check to report", () => {
    const never = answer({ status: "unavailable", updatedAt: hoursAgo(0) });
    expect(describeAlerts(never, request, NOW).lastCheckedAt).toBeNull();
  });
});

describe("stations", () => {
  const observations = getFixtureObservations("alta");
  const station = { ...observations.stations[0]!, observedAt: hoursAgo(1) };

  test("a reading over a day old becomes a silent station", () => {
    const recent = keepRecentReadings({ ...observations, stations: [station] }, NOW);
    expect(recent?.stations).toHaveLength(1);

    const old = { ...station, observedAt: hoursAgo(25) };
    const result = keepRecentReadings({ ...observations, stations: [old] }, NOW);
    expect(result?.stations).toEqual([]);
    expect(result?.unavailableStations).toEqual([
      { stationId: station.stationId, stationName: station.stationName },
    ]);
  });

  test("a value the station did not report is a dash, and a real zero is not", () => {
    const format = (value: number) => `${value} cm`;
    const gap = { ...station, snow24hCm: 0, missing: ["snow24hCm" as const] };
    expect(formatReading(gap, "snow24hCm", format)).toBe("—");
    expect(formatReading({ ...station, snow24hCm: 0 }, "snow24hCm", format)).toBe("0 cm");
  });
});
