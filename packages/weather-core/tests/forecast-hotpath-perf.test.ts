import { describe, expect, it } from "bun:test";
import { ForecastResponseSchema, getResortBySlug, type HourlyPoint } from "@cirque/contracts";
import { DEFAULT_CIRQUE_EDGE_MODEL } from "../src/edge-ml";
import { assembleForecastResponse } from "../src/forecast";
import { buildBandForecast } from "../src/forecast-band";
import {
  buildHorizonWeightMaps,
  findAnchorHourIndex,
  formatDayName,
  getNumericSeries,
  parseIsoHour,
  selectModelsForResort,
  type RawModelSeries,
} from "../src/forecast-models";
import { buildDailySummary, computeModelAgreementPct } from "../src/forecast-summaries";
import {
  computeEffectiveLapseRateCPerKm,
  computeLearnedSlr,
  computePowderScore,
  computeSnowLineM,
  computeSummerMetrics,
  computeWetBulbTempC,
} from "../src/physics";

function makeSeries(
  hours: number,
  seed: number,
  opts?: { nullTempAt?: number[]; nullPrecipAt?: number[] },
): Omit<RawModelSeries, "spec"> {
  const nullTempSet = new Set(opts?.nullTempAt ?? []);
  const nullPrecipSet = new Set(opts?.nullPrecipAt ?? []);
  const tempC: Array<number | null> = [];
  const rhPct: Array<number | null> = [];
  const precipMm: Array<number | null> = [];
  const precipProbPct: Array<number | null> = [];
  const cloudCoverPct: Array<number | null> = [];
  const visibilityM: Array<number | null> = [];
  const windKph: Array<number | null> = [];
  const windGustKph: Array<number | null> = [];
  const windDirDeg: Array<number | null> = [];
  const freezingLevelM: Array<number | null> = [];
  const temp850mbC: Array<number | null> = [];
  const temp700mbC: Array<number | null> = [];

  for (let i = 0; i < hours; i++) {
    const wave = Math.sin((i + seed * 3) * 0.27);
    const storm = i % 19 < 8 ? 1.8 + ((i + seed) % 5) * 0.7 : 0;
    tempC.push(nullTempSet.has(i) ? null : -7 + wave * 4 + seed * 0.4);
    rhPct.push(72 + ((i * 7 + seed * 11) % 26));
    precipMm.push(nullPrecipSet.has(i) ? null : storm);
    precipProbPct.push(storm > 0 ? 75 : 20);
    cloudCoverPct.push(storm > 0 ? 92 : 35);
    visibilityM.push(storm > 0 ? 900 : 18000);
    windKph.push(18 + ((i * 5 + seed * 3) % 34));
    windGustKph.push(32 + ((i * 7 + seed * 5) % 42));
    windDirDeg.push((240 + i * 11 + seed * 29) % 360);
    freezingLevelM.push(2100 + wave * 350);
    temp850mbC.push(-2 + wave * 3);
    temp700mbC.push(i % 24 === 5 ? -3 : -13 + wave * 2);
  }

  return {
    tempC,
    rhPct,
    precipMm,
    precipProbPct,
    cloudCoverPct,
    visibilityM,
    windKph,
    windGustKph,
    windDirDeg,
    freezingLevelM,
    temp850mbC,
    temp700mbC,
  };
}

describe("weather-core forecast hot-path optimizations", () => {
  it("keeps precomputed wet-bulb results bit-identical in computeSnowLineM and computeLearnedSlr", () => {
    const cases = [
      { tempC: -14, rhPct: 92, windKph: 15, elevM: 3100, precipMm: 2.4, flM: 1800, t700: -15 },
      { tempC: 0.4, rhPct: 68, windKph: 38, elevM: 2500, precipMm: 3.1, flM: 2700, t700: -4 },
      { tempC: -22, rhPct: 55, windKph: 50, elevM: 3400, precipMm: 0.5, flM: 1200, t700: null },
      { tempC: Number.NaN, rhPct: 80, windKph: 20, elevM: 2600, precipMm: 1.0, flM: 2400, t700: -10 },
    ];

    for (const c of cases) {
      const wetBulbC = computeWetBulbTempC(c.tempC, c.rhPct);
      const slBase = computeSnowLineM(c.flM, c.tempC, c.rhPct, c.elevM, {
        precipMm: c.precipMm,
        lapseRateCPerKm: -6.1,
      });
      const slPre = computeSnowLineM(c.flM, c.tempC, c.rhPct, c.elevM, {
        precipMm: c.precipMm,
        lapseRateCPerKm: -6.1,
        wetBulbC,
      });
      expect(slPre).toBe(slBase);

      const slrBase = computeLearnedSlr({
        tempC: c.tempC,
        windKph: c.windKph,
        rhPct: c.rhPct,
        elevationM: c.elevM,
        precipMm: c.precipMm,
        snowFraction: 0.9,
        temp700mbC: c.t700,
      });
      const slrPre = computeLearnedSlr({
        tempC: c.tempC,
        windKph: c.windKph,
        rhPct: c.rhPct,
        elevationM: c.elevM,
        precipMm: c.precipMm,
        snowFraction: 0.9,
        temp700mbC: c.t700,
        wetBulbC,
      });
      expect(slrPre).toBe(slrBase);
    }
  });

  it("preserves lapse-rate inversion filtering and powder score invariants without allocations", () => {
    // 850 hPa (~1460 m) is below 2600 m terrain and must not trigger a false inversion
    const noFalseInv = computeEffectiveLapseRateCPerKm({
      gridTempC: -8,
      rhPct: 70,
      precipMm: 0,
      windKph: 25,
      temp850mbC: 4,
      temp700mbC: -12,
      gridElevM: 2600,
    });
    expect(noFalseInv).toEqual({ lapseRateCPerKm: -6.8, isInversion: false });

    // 700 hPa (~3010 m) warmer than surface above 2600 m triggers an upper-air inversion
    const upperInv = computeEffectiveLapseRateCPerKm({
      gridTempC: -8,
      rhPct: 70,
      precipMm: 0,
      windKph: 25,
      temp850mbC: 4,
      temp700mbC: -3,
      gridElevM: 2600,
    });
    expect(upperInv.isInversion).toBe(true);
    expect(upperInv.lapseRateCPerKm).toBeGreaterThan(-6.8);

    expect(
      computePowderScore({
        snow24hCm: 20,
        snowOvernightCm: 12,
        slr: 15,
        windKph: 20,
        tempC: -9,
        snowQuality: "blower",
      }),
    ).toBeGreaterThan(8);
  });

  it("computes identical single-pass summer metrics including non-finite values and convective hours", () => {
    expect(computeSummerMetrics([])).toEqual({
      trailScore: 10,
      lightningRisk: "low",
      convectiveWindow: "Clear / Low afternoon risk",
      trailCondition: "Dry Alpine",
      precip24hMm: 0,
      peakGust24hKph: 0,
    });

    const basePoint: HourlyPoint = {
      time: "2026-07-15T09:00",
      tempC: 15,
      apparentTempC: 15,
      precipMm: 0,
      snowfallCm: 0,
      snowP10Cm: 0,
      snowP90Cm: 0,
      slr: 0,
      windKph: 12,
      windGustKph: 22,
      windDirDeg: 270,
      freezingLevelM: 4200,
      snowLineM: 4000,
      precipProbPct: 10,
      cloudCoverPct: 20,
      visibilityM: 20000,
      snowQuality: "dry",
    };

    const points: HourlyPoint[] = [
      { ...basePoint, time: "2026-07-15T9:00", precipMm: Number.NaN, windGustKph: -5 },
      { ...basePoint, time: "2026-07-15T13:00", precipMm: 1.2, precipProbPct: 55, windGustKph: 38 },
      { ...basePoint, time: "2026-07-15T16:00", precipMm: 3.0, precipProbPct: 75, windGustKph: 48 },
    ];
    const metrics = computeSummerMetrics(points);
    expect(metrics.lightningRisk).toBe("high");
    expect(metrics.convectiveWindow).toBe("13:00–17:00");
    expect(metrics.precip24hMm).toBe(4.2);
    expect(metrics.peakGust24hKph).toBe(48);
    expect(metrics.trailCondition).toBe("Stormy");
    expect(Number.isFinite(metrics.trailScore)).toBe(true);
  });

  it("matches slice semantics in getNumericSeries, formatDayName, and parseIsoHour", () => {
    const hourly = {
      temperature_2m_ecmwf_ifs025: [-5, 1e308, Number.NaN, -3, -2, -1],
    };
    const full = getNumericSeries(hourly, "temperature_2m", "ecmwf_ifs025", 6);
    const windowed = getNumericSeries(hourly, "temperature_2m", "ecmwf_ifs025", 6, 1, 4);
    expect(windowed).toEqual(full.slice(1, 5));
    expect(windowed).toEqual([null, null, -3, -2]);

    const missing = getNumericSeries(hourly, "wind_speed_10m", "ecmwf_ifs025", 10, 3, 4);
    expect(missing).toEqual([null, null, null, null]);

    const dates = [
      "2000-01-01",
      "2024-02-28",
      "2024-02-29",
      "2024-03-01",
      "2025-02-28",
      "2025-03-01",
      "2026-12-27",
      "2026-12-28",
      "2026-12-29",
      "2026-12-30",
      "2026-12-31",
      "2027-01-01",
      "2027-01-02",
    ];
    for (const d of dates) {
      const expected = new Date(`${d}T12:00:00Z`).toLocaleDateString("en-US", {
        weekday: "short",
        timeZone: "UTC",
      });
      expect(formatDayName(d)).toBe(expected);
    }
    expect(formatDayName("not-a-date")).toBe("Day");

    // Precomputed regional model selection returns normalized weights and isolated copies
    const alta = getResortBySlug("alta")!;
    const specsA = selectModelsForResort(alta);
    const specsB = selectModelsForResort(alta);
    expect(specsA).not.toBe(specsB);
    expect(specsA.reduce((sum, m) => sum + m.baseWeight, 0)).toBeCloseTo(1, 10);

    // ASCII wall-clock fast path in findAnchorHourIndex matches UTC offset semantics
    const wallTimes = Array.from({ length: 48 }, (_, h) => {
      const d = new Date(Date.UTC(2026, 11, 29, 0, 0) + h * 3600_000);
      return d.toISOString().slice(0, 16);
    });
    // Mountain Standard Time (-25200s): wall clock "2026-12-29T05:00" == 2026-12-29T12:00Z
    expect(findAnchorHourIndex(wallTimes, new Date("2026-12-29T12:00:00Z"), -25200)).toBe(5);
    expect(findAnchorHourIndex(wallTimes, new Date("2026-12-29T03:00:00Z"), 0)).toBe(3);

    expect(parseIsoHour("2026-12-29T07:00")).toBe(7);
    expect(parseIsoHour("2026-12-29T23:30")).toBe(23);
    expect(parseIsoHour("bad-time")).toBe(12);
  });

  it("matches standalone computeModelAgreementPct and handles ML + null-temp precip fallbacks", () => {
    const alta = getResortBySlug("alta")!;
    const specs = selectModelsForResort(alta);
    const hours = 192;
    const startMs = Date.parse("2026-12-29T00:00:00Z");
    const times = Array.from({ length: hours }, (_, i) =>
      new Date(startMs + i * 3600_000).toISOString().slice(0, 16),
    );
    const models: RawModelSeries[] = specs.map((spec, idx) => ({
      spec,
      ...makeSeries(hours, idx + 1, {
        nullTempAt: idx === 0 ? [3, 40] : [],
        nullPrecipAt: idx === 1 ? [5, 12] : [],
      }),
    }));
    const weightsByBucket = buildHorizonWeightMaps(models);
    const gridElevM = 2850;

    const standaloneAgreement = computeModelAgreementPct(
      models,
      weightsByBucket,
      alta.bands.mid,
      gridElevM,
      48,
    );

    const edgeModels = {
      shortHorizon: DEFAULT_CIRQUE_EDGE_MODEL,
      multiHorizon: DEFAULT_CIRQUE_EDGE_MODEL,
    };

    const response = assembleForecastResponse({
      resort: alta,
      env: { ENGINE_VERSION: "perf-test" },
      times,
      models,
      gridElevM,
      now: new Date(startMs),
      cacheStatus: "live",
      dataSources: ["Open-Meteo"],
      edgeModels,
    });

    expect(ForecastResponseSchema.safeParse(response).success).toBe(true);
    expect(response.briefing.modelAgreementPct).toBe(standaloneAgreement);

    // Direct buildBandForecast with explicit vs omitted modelAgreementPct agrees exactly
    const midExplicit = buildBandForecast({
      band: alta.bands.mid,
      times,
      models,
      weightsByBucket,
      gridElevM,
      modelAgreementPct: standaloneAgreement,
      edgeModels,
    });
    const midDerived = buildBandForecast({
      band: alta.bands.mid,
      times,
      models,
      weightsByBucket,
      gridElevM,
      edgeModels,
    });
    expect(midDerived.modelAgreementPct).toBe(standaloneAgreement);
    expect(midDerived.forecast).toEqual(midExplicit.forecast);

    // Daily summary single-pass matches overnight <= total invariant
    const day0 = buildDailySummary(
      "2026-12-29",
      response.bands.mid.hourly.slice(0, 24),
      standaloneAgreement,
      0,
    );
    expect(day0.overnightSnowCm).toBeLessThanOrEqual(day0.snow.p50Cm);
    expect(day0.daytimeSnowCm).toBeGreaterThanOrEqual(0);
    expect(day0.tempMinC).toBeLessThanOrEqual(day0.tempMaxC);
  });
});
