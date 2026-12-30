import { describe, expect, test } from "bun:test";
import {
  CompareResortItemSchema,
  ForecastResponseSchema,
  getResortBySlug,
} from "@cirque/contracts";
import {
  AnchoredCalibrationWindow,
  type CalibrationObservationRecord,
  applyCalibratedSnowRange,
  fitOnlineCalibrationProfile,
  preparseCalibrationRecord,
} from "../src/calibration";
import {
  computeVerificationMetrics,
  runWalkForwardCalibrationBacktest,
  summarizeVerificationDataset,
} from "../src/backtest";
import { assembleForecastResponse, forecastToCompareItem } from "../src/forecast";
import {
  buildHorizonWeightMaps,
  findAnchorHourIndex,
  selectModelsForResort,
  type RawModelSeries,
} from "../src/forecast-models";
import { buildBriefing, computeModelAgreementPct } from "../src/forecast-summaries";
import { computeWetBulbTempC, roundTo } from "../src/physics";
import {
  computeWindowDepthDeltaCm,
  despikeSnowDepthSeries,
  fetchSnotelHourlySeries,
  withRecentReadingsOnly,
} from "../src/snotel";

function referenceStullWetBulb(tempC: number, rhPct: number): number {
  const rh = Math.min(100, Math.max(5, Number.isFinite(rhPct) ? rhPct : 70));
  return (
    tempC * Math.atan(0.151977 * Math.sqrt(rh + 8.313659)) +
    Math.atan(tempC + rh) -
    Math.atan(rh - 1.676331) +
    0.00391838 * rh ** 1.5 * Math.atan(0.023101 * rh) -
    4.686035
  );
}

describe("Wave 35 weather-core physics, snotel, forecast, and backtest optimizations", () => {
  test("computeWetBulbTempC LUT matches reference Stull formula across integer & fractional RH, and roundTo handles all decimals", () => {
    for (let rh = 5; rh <= 100; rh++) {
      for (const tempC of [-30, -14.5, -2.3, 0, 1.8, 18.7]) {
        const fast = computeWetBulbTempC(tempC, rh);
        const ref = referenceStullWetBulb(tempC, rh);
        expect(Math.abs(fast - ref)).toBeLessThan(1e-12);
      }
    }
    for (const rh of [5.5, 42.25, 73.7, 99.9, -10, 120, Number.NaN]) {
      const fast = computeWetBulbTempC(-6.4, rh);
      const ref = referenceStullWetBulb(-6.4, rh);
      expect(Math.abs(fast - ref)).toBeLessThan(1e-12);
    }
    expect(Number.isNaN(computeWetBulbTempC(Number.NaN, 80))).toBe(true);

    expect(roundTo(12.3456789, 0)).toBe(12);
    expect(roundTo(12.3456789, 1)).toBe(12.3);
    expect(roundTo(12.3456789, 2)).toBe(12.35);
    expect(roundTo(12.3456789, 3)).toBe(12.346);
    expect(roundTo(12.3456789, 4)).toBe(12.3457);
    expect(roundTo(12.3456789, 6)).toBe(12.345679);
    expect(roundTo(12.3456789, 7)).toBe(12.3456789);
    expect(roundTo(1e308, 2)).toBe(1e308);
  });

  test("fast-path forecast and compare validation matches Zod on valid payloads and throws ZodError on anomalies", () => {
    const alta = getResortBySlug("alta")!;
    const specs = selectModelsForResort(alta);
    const hours = 72;
    const startMs = Date.parse("2026-12-20T00:00:00Z");
    const times = Array.from({ length: hours }, (_, i) =>
      new Date(startMs + i * 3600_000).toISOString().slice(0, 16),
    );
    const models: RawModelSeries[] = specs.map((spec, idx) => ({
      spec,
      tempC: Array.from({ length: hours }, (_, h) => -8 + Math.sin(h * 0.2 + idx)),
      rhPct: Array.from({ length: hours }, () => 85),
      precipMm: Array.from({ length: hours }, (_, h) => (h >= 10 && h < 18 ? 1.5 : 0)),
      precipProbPct: Array.from({ length: hours }, () => 75),
      cloudCoverPct: Array.from({ length: hours }, () => 90),
      visibilityM: Array.from({ length: hours }, () => 1200),
      windKph: Array.from({ length: hours }, () => 22),
      windGustKph: Array.from({ length: hours }, () => 38),
      windDirDeg: Array.from({ length: hours }, () => 285),
      freezingLevelM: Array.from({ length: hours }, () => 1800),
    }));

    const forecast = assembleForecastResponse({
      resort: alta,
      env: { ENGINE_VERSION: "wave35-test" },
      times,
      models,
      gridElevM: alta.bands.mid.elevationM,
      now: new Date(startMs),
      cacheStatus: "live",
      dataSources: ["Open-Meteo"],
    });

    expect(ForecastResponseSchema.safeParse(forecast).success).toBe(true);
    const compareItem = forecastToCompareItem(forecast, alta);
    expect(CompareResortItemSchema.safeParse(compareItem).success).toBe(true);

    // Corrupted non-finite value must fall back to Zod and throw ZodError
    const brokenForecast = structuredClone(forecast);
    brokenForecast.bands.mid.powderScore = Number.NaN;
    expect(() => forecastToCompareItem(brokenForecast, alta)).toThrow();

    // Standalone computeModelAgreementPct with scratch reuse matches assembled agreement
    const weightsByBucket = buildHorizonWeightMaps(models);
    expect(
      computeModelAgreementPct(models, weightsByBucket, alta.bands.mid, alta.bands.mid.elevationM, 48),
    ).toBe(forecast.briefing.modelAgreementPct);

    // O(N) sliding window in buildBriefing preserves exact first-max tie breaking
    const tiedMid = structuredClone(forecast.bands.mid);
    tiedMid.hourly = tiedMid.hourly.map((pt, idx) => ({
      ...pt,
      snowfallCm: idx >= 6 && idx < 12 ? 2.0 : idx >= 20 && idx < 26 ? 2.0 : 0,
    }));
    const tiedBriefing = buildBriefing({
      resort: alta,
      mid: tiedMid,
      summit: forecast.bands.summit,
      hours24: 24,
      hours48: 48,
      modelAgreementPct: 85,
    });
    expect(tiedBriefing.bestWindow).toContain("06:00 – 11:00");

    // findAnchorHourIndex handles edge cases without closure overhead
    expect(findAnchorHourIndex(times, new Date(startMs + 5 * 3600_000), 0)).toBe(5);
    expect(findAnchorHourIndex(times, new Date(startMs + 60 * 3600_000), 0)).toBe(0);
  });

  test("snotel calendar validation, zero-alloc window depth delta, and single-parse freshness filter", async () => {
    const alta = getResortBySlug("alta")!;
    const stationId = alta.stations.find((s) => s.network === "SNOTEL")!.stationId;

    // Validate leap-year and invalid calendar dates in AWDB parser without Date allocations
    const mockFetch = async () =>
      new Response(
        JSON.stringify([
          {
            stationTriplet: stationId,
            data: [
              {
                stationElement: { elementCode: "SNWD", storedUnitCode: "cm" },
                values: [
                  { date: "2024-02-29 12:00", value: 120 }, // valid leap day
                  { date: "2025-02-29 12:00", value: 130 }, // invalid non-leap day -> dropped
                  { date: "2025-04-31 12:00", value: 135 }, // invalid April 31 -> dropped
                  { date: "2024-03-01 12:00", value: 140 }, // valid
                ],
              },
            ],
          },
        ]),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );

    const seriesList = await fetchSnotelHourlySeries(alta, {
      beginDate: new Date("2024-02-28T00:00:00Z"),
      endDate: new Date("2024-03-02T00:00:00Z"),
      fetchFn: mockFetch,
    });
    expect(seriesList).not.toBeNull();
    expect(seriesList![0]!.snwdCm).toHaveLength(2);
    expect(seriesList![0]!.snwdCm[0]!.timestampMs).toBe(Date.parse("2024-02-29T12:00:00-08:00"));
    expect(seriesList![0]!.snwdCm[1]!.timestampMs).toBe(Date.parse("2024-03-01T12:00:00-08:00"));

    // Clean series (no spikes) and spiked series both produce exact deltas
    const baseMs = Date.parse("2026-12-20T00:00:00Z");
    const cleanSeries = [
      { timestampMs: baseMs, value: 100 },
      { timestampMs: baseMs + 3600_000, value: 105 },
      { timestampMs: baseMs + 2 * 3600_000, value: 112 },
      { timestampMs: baseMs + 3 * 3600_000, value: 118 },
    ];
    expect(computeWindowDepthDeltaCm(cleanSeries, baseMs, baseMs + 3 * 3600_000)).toBe(18);

    const spikedSeries = [
      { timestampMs: baseMs, value: 100 },
      { timestampMs: baseMs + 3600_000, value: 105 },
      { timestampMs: baseMs + 2 * 3600_000, value: 210 }, // +105 cm glitch
      { timestampMs: baseMs + 3 * 3600_000, value: 110 },
      { timestampMs: baseMs + 4 * 3600_000, value: 116 },
    ];
    expect(despikeSnowDepthSeries(spikedSeries)).toHaveLength(4);
    expect(computeWindowDepthDeltaCm(spikedSeries, baseMs, baseMs + 4 * 3600_000)).toBe(16);

    // withRecentReadingsOnly preserves ordering across multiple recent + silent stations
    const nowMs = Date.parse("2026-12-29T18:00:00Z");
    const obs = {
      resortSlug: "alta",
      resortName: "Alta",
      updatedAt: "2026-12-29T18:00:00Z",
      stations: [
        {
          stationId: "A:UT:SNTL",
          stationName: "Fresh 1",
          network: "SNOTEL" as const,
          elevationM: 2900,
          observedAt: "2026-12-29T17:00:00Z",
          snowDepthCm: 120,
          sweMm: 300,
          snow24hCm: 10,
          snow72hCm: 20,
          tempC: -5,
        },
        {
          stationId: "B:UT:SNTL",
          stationName: "Silent 1",
          network: "SNOTEL" as const,
          elevationM: 2800,
          observedAt: "2026-12-27T00:00:00Z",
          snowDepthCm: 110,
          sweMm: 280,
          snow24hCm: 0,
          snow72hCm: 0,
          tempC: -4,
        },
        {
          stationId: "C:UT:SNTL",
          stationName: "Fresh 2",
          network: "SNOTEL" as const,
          elevationM: 3000,
          observedAt: "2026-12-29T16:00:00Z",
          snowDepthCm: 130,
          sweMm: 320,
          snow24hCm: 12,
          snow72hCm: 25,
          tempC: -6,
        },
      ],
    };
    const filtered = withRecentReadingsOnly(obs, nowMs);
    expect(filtered.stations.map((s) => s.stationId)).toEqual(["A:UT:SNTL", "C:UT:SNTL"]);
    expect(filtered.unavailableStations).toEqual([
      { stationId: "B:UT:SNTL", stationName: "Silent 1" },
    ]);
  });

  test("AnchoredCalibrationWindow and O(N) walk-forward backtest match brute-force fitOnlineCalibrationProfile across re-anchors, expirations, and delayed scoredAt", () => {
    const startMs = Date.parse("2026-10-01T00:00:00Z");
    const resorts = ["alta", "snowbird", "brighton"];
    const records: CalibrationObservationRecord[] = [];

    // 140 days with maxAgeDays=30 and halfLifeDays=10 forces multiple re-anchors + >200 expirations
    for (let day = 0; day < 140; day++) {
      const issuedMs = startMs + day * 24 * 3600_000;
      const issuedAt = new Date(issuedMs).toISOString();
      for (let rIdx = 0; rIdx < resorts.length; rIdx++) {
        const resortSlug = resorts[rIdx]!;
        for (const horizonHours of [24, 48]) {
          const endMs = issuedMs + horizonHours * 3600_000;
          // Mix normal 3h scoring delay, longer 36h delay, and occasional dry days
          const scoreDelayHours = (day + rIdx) % 7 === 0 ? 36 : 3;
          const isDry = (day + rIdx) % 5 === 0;
          const obs = isDry ? 0.3 : 10 + ((day * 7 + rIdx * 5) % 18);
          const p50 = isDry ? 0.4 : Math.max(1, obs * 0.78 + (rIdx - 1) * 1.5);
          const p10 = Math.max(0, p50 - 4);
          const p90 = p50 + 5;
          records.push({
            resortSlug,
            horizonHours,
            issuedAt,
            targetWindowStart: issuedAt,
            targetWindowEnd: new Date(endMs).toISOString(),
            scoredAt: new Date(endMs + scoreDelayHours * 3600_000).toISOString(),
            observedSnowCm: obs,
            cirqueP10Cm: p10,
            cirqueP50Cm: p50,
            cirqueP90Cm: p90,
            withinP10P90: obs >= p10 && obs <= p90,
            rawModelErrors: {
              noaa_nbm: (day % 3) - 1.5,
              noaa_gfs: (day % 5) * 2.5 - 6.0,
              ecmwf_ifs: (day % 4) - 2.0,
            },
            truthSource: "station",
          });
        }
      }
    }

    const opts = {
      halfLifeDays: 10,
      maxAgeDays: 30,
      minEffectiveSamples: 5,
      minSpreadEffectiveSamples: 8,
      allowPooledFallback: true,
    };

    // Direct unit check on AnchoredCalibrationWindow vs fitOnlineCalibrationProfile at final timestamp
    const finalAsOfMs = startMs + 142 * 24 * 3600_000;
    const minEndMs = finalAsOfMs - opts.maxAgeDays * 24 * 3600_000;
    const window = new AnchoredCalibrationWindow({
      halfLifeDays: opts.halfLifeDays,
      minEffectiveSamples: opts.minEffectiveSamples,
      minSpreadEffectiveSamples: opts.minSpreadEffectiveSamples,
      targetCoverage: 0.8,
      stationOnly: true,
    });
    const preparsed = records.map((r) => preparseCalibrationRecord(r)!);
    for (const p of preparsed) {
      if (p.availableMs <= finalAsOfMs) window.add(p);
    }
    for (const p of preparsed) {
      if (p.endMs < minEndMs) window.remove(p);
    }
    const anchoredProfile = window.snapshot(finalAsOfMs);
    const referenceProfile = fitOnlineCalibrationProfile(records, {
      ...opts,
      asOf: finalAsOfMs,
    });
    expect(anchoredProfile).toEqual(referenceProfile);

    // Full end-to-end oracle comparison for runWalkForwardCalibrationBacktest on a 75-day slice
    const slice = records.slice(0, 75 * resorts.length * 2);
    const fastResult = runWalkForwardCalibrationBacktest(slice, opts);

    // Brute-force causal oracle calling fitOnlineCalibrationProfile on every step
    const sortedSlice = [...slice].sort(
      (a, b) =>
        Date.parse(a.issuedAt!) - Date.parse(b.issuedAt!) ||
        Date.parse(a.targetWindowEnd) - Date.parse(b.targetWindowEnd),
    );
    const oracleCalibrated: CalibrationObservationRecord[] = [];
    let oracleCalCount = 0;
    for (const rec of sortedSlice) {
      const issueMs = Date.parse(rec.issuedAt!);
      let profile = fitOnlineCalibrationProfile(sortedSlice, {
        ...opts,
        asOf: issueMs,
        resortSlug: rec.resortSlug,
      });
      const bucket = rec.horizonHours <= 24 ? "short" : rec.horizonHours <= 48 ? "mid" : "extended";
      if (!profile.horizons[bucket].active) {
        profile = fitOnlineCalibrationProfile(sortedSlice, {
          ...opts,
          asOf: issueMs,
          resortSlug: undefined,
        });
      }
      if (profile.horizons[bucket].active) oracleCalCount++;
      const adj = applyCalibratedSnowRange(
        { p10Cm: rec.cirqueP10Cm, p50Cm: rec.cirqueP50Cm, p90Cm: rec.cirqueP90Cm },
        profile,
        rec.horizonHours,
      );
      oracleCalibrated.push({
        ...rec,
        cirqueP10Cm: adj.p10Cm,
        cirqueP50Cm: adj.p50Cm,
        cirqueP90Cm: adj.p90Cm,
        withinP10P90: rec.observedSnowCm >= adj.p10Cm && rec.observedSnowCm <= adj.p90Cm,
      });
    }

    const oracleSummary = summarizeVerificationDataset(oracleCalibrated);
    expect(fastResult.evaluatedCount).toBe(sortedSlice.length);
    expect(fastResult.calibratedWindowCount).toBe(oracleCalCount);
    expect(fastResult.calibrated.overall).toEqual(oracleSummary.overall);
    expect(fastResult.calibrated.byHorizon).toEqual(oracleSummary.byHorizon);
    expect(fastResult.calibrated.byRegime).toEqual(oracleSummary.byRegime);
    expect(fastResult.calibrated.byTruthSource).toEqual(oracleSummary.byTruthSource);
    expect(fastResult.calibrated.modelLeaderboard).toEqual(oracleSummary.modelLeaderboard);

    // Single-pass summarizeVerificationDataset matches direct computeVerificationMetrics
    const directOverall = computeVerificationMetrics(
      oracleCalibrated.map((r) => ({
        observedSnowCm: r.observedSnowCm,
        p10Cm: r.cirqueP10Cm,
        p50Cm: r.cirqueP50Cm,
        p90Cm: r.cirqueP90Cm,
      })),
    );
    expect(fastResult.calibrated.overall).toEqual(directOverall);
  });
});
