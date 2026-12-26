import { describe, expect, it } from "bun:test";
import { getResortBySlug } from "@cirque/contracts";
import { fetchResortObservations, generateResortForecast } from "../src/index";

const alta = getResortBySlug("alta")!;

describe("SNOTEL time handling", () => {
  it("asks AWDB for the whole current day and reads timestamps as station standard time", async () => {
    let requested = new URL("http://unset");
    const station = alta.stations.find((s) => s.network === "SNOTEL")!;
    const { observations } = await fetchResortObservations(alta, {
      now: new Date("2026-12-20T18:00:00Z"),
      fetchFn: async (input) => {
        requested = new URL(String(input));
        return new Response(
          JSON.stringify([
            {
              stationTriplet: station.stationId,
              data: [
                {
                  stationElement: { elementCode: "SNWD", storedUnitCode: "in" },
                  values: [{ date: "2026-12-20 09:00", value: 40 }],
                },
              ],
            },
          ]),
        );
      },
    });
    expect(requested.searchParams.get("endDate")).toBe("2026-12-21");
    const observed = observations.stations.find((s) => s.stationId === station.stationId);
    expect(observed?.observedAt).toBe("2026-12-20T17:00:00.000Z");
  });
});

describe('point forecasts requested with timezone "auto"', () => {
  async function timezoneFor(upstream: string | undefined): Promise<string> {
    const times = Array.from({ length: 48 }, (_, h) =>
      new Date(Date.parse("2026-12-20T00:00:00Z") + h * 3600_000).toISOString().slice(0, 16),
    );
    const forecast = await generateResortForecast(
      { ...alta, timezone: "auto" },
      {},
      {
        now: new Date("2026-12-20T00:00:00Z"),
        fetchFn: async () =>
          new Response(
            JSON.stringify({
              ...(upstream ? { timezone: upstream } : {}),
              hourly: {
                time: times,
                temperature_2m: times.map(() => -5),
                precipitation: times.map(() => 0),
              },
            }),
          ),
      },
    );
    expect(forecast.provenance.cacheStatus).toBe("live");
    return forecast.timezone;
  }

  it("reports the zone Open-Meteo resolved", async () => {
    expect(await timezoneFor("America/Denver")).toBe("America/Denver");
    expect(await timezoneFor(undefined)).toBe("UTC");
  });
});
