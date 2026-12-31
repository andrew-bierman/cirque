import { describe, expect, it } from "bun:test";
import { getResortBySlug } from "@cirque/contracts";
import {
  type PowderDayCase,
  type PowderDayResult,
  readServedWeights,
  runPowderDayCase,
} from "../evals/powder-days/eval";
import { selectModelsForResort } from "../src/index";

const alta = getResortBySlug("alta")!;
const weights = await readServedWeights();
const START_UTC = "2026-12-31T00:00:00Z";
const MID_ELEVATION_M = 3000;
const HOURS = 24;

function syntheticDay(options: {
  precip24hMm: number;
  tempC: number;
  windKph?: number;
  observedCm?: number;
}): PowderDayCase {
  const times = Array.from({ length: HOURS }, (_, h) =>
    new Date(Date.parse(START_UTC) + h * 3_600_000).toISOString().slice(0, 16),
  );
  const hourly: Record<string, Array<number | string | null>> = { time: times };
  const windKph = options.windKph ?? 8;
  const series = (value: number) => times.map(() => value);

  for (const spec of selectModelsForResort(alta)) {
    const id = spec.openMeteoId;
    hourly[`temperature_2m_${id}`] = series(options.tempC);
    hourly[`relative_humidity_2m_${id}`] = series(95);
    hourly[`precipitation_${id}`] = series(options.precip24hMm / HOURS);
    hourly[`precipitation_probability_${id}`] = series(options.precip24hMm > 0 ? 100 : 0);
    hourly[`cloud_cover_${id}`] = series(options.precip24hMm > 0 ? 100 : 20);
    hourly[`visibility_${id}`] = series(options.precip24hMm > 0 ? 1000 : 20_000);
    hourly[`wind_speed_10m_${id}`] = series(windKph);
    hourly[`wind_gusts_10m_${id}`] = series(windKph * 1.5);
    hourly[`wind_direction_10m_${id}`] = series(270);
    hourly[`freezing_level_height_${id}`] = series(
      MID_ELEVATION_M + options.tempC * 160,
    );
    hourly[`temperature_850hPa_${id}`] = series(options.tempC + 10);
    hourly[`temperature_700hPa_${id}`] = series(options.tempC);
  }

  return {
    resort: "alta",
    station: "synthetic",
    latitude: alta.latitude,
    longitude: alta.longitude,
    elevationM: MID_ELEVATION_M,
    date: "2026-12-31",
    observedCm: options.observedCm ?? 0,
    startUtc: START_UTC,
    forecast: {
      latitude: alta.latitude,
      longitude: alta.longitude,
      elevation: MID_ELEVATION_M,
      timezone: "UTC",
      utc_offset_seconds: 0,
      hourly,
    },
  };
}

const run = (options: Parameters<typeof syntheticDay>[0]) =>
  runPowderDayCase(syntheticDay(options), weights);

const dry = await run({ precip24hMm: 0, tempC: -7 });
const moderate = await run({ precip24hMm: 15, tempC: -7 });
const big = await run({ precip24hMm: 40, tempC: -7, windKph: 10 });
const dense = await run({ precip24hMm: 31, tempC: -2.6 });
const warm = await run({ precip24hMm: 31, tempC: 5 });
const ramp = await Promise.all(
  [0, 5, 10, 20, 30, 45].map((precip24hMm) =>
    run({ precip24hMm, tempC: -7 }),
  ),
);
const all: PowderDayResult[] = [dry, moderate, big, dense, warm, ...ramp];

describe("powder score end-to-end from a raw Open-Meteo payload", () => {
  it("keeps a cold dry day dry and low-scoring", () => {
    expect(dry.forecastCm).toBeLessThan(1);
    expect(dry.score).toBeLessThan(4);
  });

  it("lifts a moderate cold storm clearly above dry", () => {
    expect(moderate.forecastCm).toBeGreaterThan(dry.forecastCm + 5);
    expect(moderate.score).toBeGreaterThan(dry.score + 1);
  });

  it("forecasts and scores a cold big storm as powder", () => {
    expect(big.forecastCm).toBeGreaterThanOrEqual(30);
    expect(big.score).toBeGreaterThanOrEqual(7.5);
  });

  it("handles the 2026-12-31 Alta cold dense storm", () => {
    expect(dense.forecastCm).toBeGreaterThanOrEqual(15);
    expect(dense.score).toBeGreaterThanOrEqual(5);
  });

  it("does not turn warm rain into snow or a powder day", () => {
    expect(warm.forecastCm).toBeLessThan(3);
    expect(warm.score).toBeLessThan(4);
  });

  it("rises monotonically with storm water at -7 C", () => {
    for (let i = 1; i < ramp.length; i++) {
      expect(ramp[i]!.forecastCm).toBeGreaterThanOrEqual(ramp[i - 1]!.forecastCm);
      expect(ramp[i]!.score).toBeGreaterThanOrEqual(ramp[i - 1]!.score);
    }
  });

  it("keeps the p90 high end at or above the forecast everywhere", () => {
    for (const result of all) {
      expect(result.p90Cm).toBeGreaterThanOrEqual(result.forecastCm);
    }
  });
});
