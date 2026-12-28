import { describe, expect, it } from "bun:test";
import {
  type HourlyPoint,
  type ObservationsResponse,
  type SnotelObservation,
  getResortBySlug,
} from "@cirque/contracts";
import {
  type CalibrationObservationRecord,
  type FetcherLike,
  HORIZON_MODEL_WEIGHTS,
  TRACK_RECORD_START,
  buildTrackRecord,
  classifyStormIntensityRegime,
  computeHourlyHighlights,
  computeSnowFraction,
  computeSummerMetrics,
  computeVerificationMetrics,
  computeWindowDepthDeltaCm,
  computeWindowSweDeltaMm,
  computeWinklerScore80,
  crpsFromMeanPinballCm,
  estimateExceedanceProbability,
  fetchResortObservations,
  fetchSnotelHourlySeries,
  findNearestSeriesValue,
  getPriorHorizonModelWeight,
  resolveHorizonBucket,
  summarizeVerificationDataset,
  withRecentReadingsOnly,
} from "../src/index";

const alta = getResortBySlug("alta")!;
const snowStation = alta.stations.find((station) => station.network === "SNOTEL")!;
const HOUR_MS = 3_600_000;

function hourlyPoint(overrides: Partial<HourlyPoint> = {}): HourlyPoint {
  return {
    time: "2026-07-01T12:00",
    tempC: 15,
    snowLineM: 1500,
    slr: 10,
    snowfallCm: 0,
    precipMm: 0,
    precipProbPct: 0,
    windKph: 5,
    windGustKph: 10,
    cloudCoverPct: 0,
    ...overrides,
  } as HourlyPoint;
}

function jsonFetch(payload: unknown): FetcherLike {
  return (async () => Response.json(payload)) as unknown as FetcherLike;
}

function awdbPayload(
  stationTriplet: string,
  elements: Array<{ code: string; unit: string; values: Array<{ date: string; value: number }> }>,
) {
  return [
    {
      stationTriplet,
      data: elements.map((element) => ({
        stationElement: { elementCode: element.code, storedUnitCode: element.unit },
        values: element.values,
      })),
    },
  ];
}

describe("weather-core boundary contracts", () => {
  it("falls back to noon for malformed timestamps and keeps 11:00–18:00 convective boundaries inclusive", () => {
    for (const time of ["", "2026-07-01", "2026-07-01T99:00", "not-a-timestamp"]) {
      const metrics = computeSummerMetrics([
        hourlyPoint({ time, precipMm: 3, precipProbPct: 70 }),
      ]);
      expect(metrics.lightningRisk, time).toBe("high");
      expect(metrics.convectiveWindow, time).toBe("12:00–13:00");
    }

    const metrics = computeSummerMetrics([
      hourlyPoint({ time: "2026-07-01T10:00", precipMm: 0.6, precipProbPct: 45 }),
      hourlyPoint({ time: "2026-07-01T11:00", precipMm: 0.6, precipProbPct: 45 }),
      hourlyPoint({ time: "2026-07-01T18:00", precipMm: 0, precipProbPct: 45 }),
      hourlyPoint({ time: "2026-07-01T19:00", precipMm: 0.6, precipProbPct: 45 }),
    ]);
    expect(metrics.lightningRisk).toBe("moderate");
    expect(metrics.convectiveWindow).toBe("11:00–19:00");
  });

  it("clamps snow fraction transitions and non-finite inputs", () => {
    expect(computeSnowFraction(-0.8)).toBe(1);
    expect(computeSnowFraction(-0.800001)).toBe(1);
    expect(computeSnowFraction(0.8)).toBeCloseTo(0.5, 6);
    expect(computeSnowFraction(2.8)).toBe(0);
    expect(computeSnowFraction(2.800001)).toBe(0);
    expect(computeSnowFraction(Number.NaN)).toBe(0);
  });

  it("returns hourly highlight defaults for empty windows and respects inclusive h24/h72/h168 counts", () => {
    expect(computeHourlyHighlights([], { h24: 0, h72: 0, h168: 0 })).toEqual({
      peakSnowHour: null,
      peakGustHour: null,
      minTempC: 0,
      maxTempC: 0,
      minSnowLineM: null,
      maxSnowLineM: null,
      total24hSnowCm: 0,
      total72hSnowCm: 0,
      total7dSnowCm: 0,
    });

    const points = [
      hourlyPoint({
        time: "2026-12-14T00:00",
        snowfallCm: 1,
        slr: 10,
        windKph: 5,
        windGustKph: 10,
        tempC: -2,
        snowLineM: 1000,
      }),
      hourlyPoint({
        time: "2026-12-14T01:00",
        snowfallCm: 2,
        slr: 12,
        windKph: 10,
        windGustKph: 30,
        tempC: -5,
        snowLineM: 800,
      }),
      hourlyPoint({
        time: "2026-12-14T02:00",
        snowfallCm: 3,
        slr: 15,
        windKph: 15,
        windGustKph: 20,
        tempC: 0,
        snowLineM: 1200,
      }),
      hourlyPoint({
        time: "2026-12-14T03:00",
        snowfallCm: 4,
        slr: 8,
        windKph: 20,
        windGustKph: 25,
        tempC: 5,
        snowLineM: 900,
      }),
    ];
    const highlights = computeHourlyHighlights(points, { h24: 1, h72: 2, h168: 3 });
    expect(highlights.peakSnowHour).toEqual(
      expect.objectContaining({ time: points[2]!.time, snowfallCm: 3, slr: 15 }),
    );
    expect(highlights.peakGustHour).toEqual(
      expect.objectContaining({ time: points[1]!.time, windGustKph: 30, windKph: 10 }),
    );
    expect(highlights.minTempC).toBe(-5);
    expect(highlights.maxTempC).toBe(0);
    expect(highlights.minSnowLineM).toBe(800);
    expect(highlights.maxSnowLineM).toBe(1200);
    expect(highlights.total24hSnowCm).toBe(1);
    expect(highlights.total72hSnowCm).toBe(3);
    expect(highlights.total7dSnowCm).toBe(6);

    const calm = computeHourlyHighlights(
      points.map((point) => ({ ...point, snowfallCm: 0, windGustKph: 0 })),
      { h24: 4, h72: 4, h168: 4 },
    );
    expect(calm.peakSnowHour).toBeNull();
    expect(calm.peakGustHour).toBeNull();
  });

  it("bounds verification metrics and handles quantile edge cases", () => {
    expect(crpsFromMeanPinballCm(0.333)).toBeCloseTo(0.666, 3);
    expect(computeWinklerScore80(20, 10, 15)).toBe(10);
    expect(computeWinklerScore80(10, 20, 25, 0)).toBe(1010);
    expect(computeWinklerScore80(10, 20, 25, 2)).toBeCloseTo(20.101, 3);
    expect(computeVerificationMetrics([])).toBeNull();

    expect(estimateExceedanceProbability(Number.NaN, 10, 20, 30)).toBe(0);
    expect(estimateExceedanceProbability(10, 10, Number.NaN, 30)).toBe(0);
    expect(estimateExceedanceProbability(-1, 10, 20, 30)).toBe(1);
    expect(estimateExceedanceProbability(0, 10, 20, 30)).toBe(1);
    for (const threshold of [0, 5, 10, 15, 20, 25, 30, 40]) {
      const probability = estimateExceedanceProbability(threshold, 50, 20, -5);
      expect(probability).toBeGreaterThanOrEqual(0);
      expect(probability).toBeLessThanOrEqual(1);
    }
  });

  it("classifies storm regimes at exact thresholds and rejects non-finite snow totals", () => {
    expect(classifyStormIntensityRegime(2.499)).toBe("dry");
    expect(classifyStormIntensityRegime(2.5)).toBe("light");
    expect(classifyStormIntensityRegime(9.999)).toBe("light");
    expect(classifyStormIntensityRegime(10)).toBe("moderate");
    expect(classifyStormIntensityRegime(24.999)).toBe("moderate");
    expect(classifyStormIntensityRegime(25)).toBe("heavy");
    for (const invalid of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      expect(classifyStormIntensityRegime(invalid)).toBe("dry");
    }
  });

  it("resolves horizon buckets and model priors at boundaries with safe fallbacks", () => {
    expect(resolveHorizonBucket(0)).toBe("short");
    expect(resolveHorizonBucket(24)).toBe("short");
    expect(resolveHorizonBucket(24.01)).toBe("mid");
    expect(resolveHorizonBucket(48)).toBe("mid");
    expect(resolveHorizonBucket(48.01)).toBe("extended");
    expect(resolveHorizonBucket(Number.NaN)).toBe("short");

    expect(getPriorHorizonModelWeight("noaa_hrrr", 0.2, 24)).toBe(
      HORIZON_MODEL_WEIGHTS.short.noaa_hrrr,
    );
    expect(getPriorHorizonModelWeight("noaa_hrrr", 0.2, 48)).toBe(
      HORIZON_MODEL_WEIGHTS.mid.noaa_hrrr,
    );
    expect(getPriorHorizonModelWeight("noaa_hrrr", 0.2, 49)).toBe(
      HORIZON_MODEL_WEIGHTS.extended.noaa_hrrr,
    );
    expect(getPriorHorizonModelWeight("unknown_model", 0.123, 24)).toBe(0.123);
    expect(getPriorHorizonModelWeight("unknown_model", 0, 24)).toBe(0.15);
    expect(getPriorHorizonModelWeight("unknown_model", Number.NaN, 24)).toBe(0.15);
  });

  it("summarizes empty and non-finite verification samples without poisoning aggregates", () => {
    const empty = summarizeVerificationDataset([]);
    expect(empty).toEqual({
      sampleCount: 0,
      overall: null,
      byHorizon: {},
      byRegime: { dry: null, light: null, moderate: null, heavy: null },
      byTruthSource: { station: null, model_analysis: null },
      modelLeaderboard: [],
      cirqueMaeSkillVsEnsemble: null,
      cirqueCrpsSkillVsEnsemble: null,
      integrityIssues: [],
    });

    const valid: CalibrationObservationRecord = {
      resortSlug: "alta",
      horizonHours: 24,
      issuedAt: "2026-12-01T06:00:00.000Z",
      targetWindowStart: "2026-12-01T06:00:00.000Z",
      targetWindowEnd: "2026-12-02T06:00:00.000Z",
      observedSnowCm: 10,
      cirqueP10Cm: 5,
      cirqueP50Cm: 10,
      cirqueP90Cm: 15,
      withinP10P90: true,
      rawModelErrors: { noaa_hrrr: 2, bad_nan: Number.NaN, bad_inf: Number.POSITIVE_INFINITY },
      truthSource: "station",
    };
    const withBadRecord = summarizeVerificationDataset([
      valid,
      {
        ...valid,
        observedSnowCm: Number.NaN,
        rawModelErrors: {},
      },
    ]);
    expect(withBadRecord.sampleCount).toBe(1);
    expect(withBadRecord.overall).not.toBeNull();
    expect(withBadRecord.modelLeaderboard.map((entry) => entry.modelId)).toContain("noaa_hrrr");
    expect(withBadRecord.modelLeaderboard.map((entry) => entry.modelId)).toContain(
      "raw_ensemble_mean",
    );
    expect(withBadRecord.modelLeaderboard.map((entry) => entry.modelId)).not.toContain("bad_nan");
    expect(withBadRecord.modelLeaderboard.map((entry) => entry.modelId)).not.toContain("bad_inf");

    const invalidWindow = summarizeVerificationDataset([
      {
        ...valid,
        targetWindowEnd: "not-a-date",
        rawModelErrors: {},
      },
    ]);
    expect(invalidWindow.sampleCount).toBe(1);
    expect(
      invalidWindow.integrityIssues.some((issue) => issue.includes("invalid targetWindowEnd")),
    ).toBe(true);

    const onlyNonFinite = summarizeVerificationDataset([
      { ...valid, observedSnowCm: Number.NaN, rawModelErrors: {} },
    ]);
    expect(onlyNonFinite.sampleCount).toBe(0);
    expect(onlyNonFinite.overall).toBeNull();
    expect(onlyNonFinite.modelLeaderboard).toEqual([]);
  });

  it("finds nearest SNOTEL values only within tolerance and clamps negative snow deltas", () => {
    const series = [
      { timestampMs: 0, value: 1 },
      { timestampMs: 1000, value: 2 },
    ];
    expect(findNearestSeriesValue([], 0)).toBeNull();
    expect(findNearestSeriesValue(series, Number.NaN)).toBeNull();
    expect(findNearestSeriesValue(series, 500, 500)).toEqual(series[0]);
    expect(findNearestSeriesValue(series, -500, 500)).toEqual(series[0]);
    expect(findNearestSeriesValue(series, -501, 500)).toBeNull();
    expect(findNearestSeriesValue(series, 1000, 0)).toEqual(series[1]);
    expect(findNearestSeriesValue(series, 500, -1)).toBeNull();
    expect(findNearestSeriesValue(series, 1000 + 7 * HOUR_MS)).toBeNull();

    const endMs = Date.parse("2026-12-14T12:00:00Z");
    const startMs = endMs - 24 * HOUR_MS;
    const depth = [
      { timestampMs: startMs, value: 50 },
      { timestampMs: endMs, value: 62.346 },
    ];
    expect(computeWindowDepthDeltaCm(depth, startMs, endMs)).toBe(12.35);
    expect(computeWindowDepthDeltaCm(depth, startMs, startMs)).toBeNull();
    expect(computeWindowDepthDeltaCm(depth, Number.NaN, endMs)).toBeNull();
    expect(computeWindowDepthDeltaCm(depth, startMs, Number.POSITIVE_INFINITY)).toBeNull();
    expect(computeWindowDepthDeltaCm(depth, endMs, startMs)).toBeNull();
    expect(computeWindowDepthDeltaCm(depth, startMs, endMs + 7 * HOUR_MS)).toBeNull();

    const swe = [
      { timestampMs: startMs, value: 100 },
      { timestampMs: endMs, value: 77.555 },
    ];
    expect(computeWindowSweDeltaMm(swe, startMs, endMs)).toBe(0);
    expect(computeWindowSweDeltaMm(swe, endMs, startMs)).toBeNull();
    expect(computeWindowSweDeltaMm(swe, Number.NaN, endMs)).toBeNull();
  });

  it("drops stale and invalid observation timestamps using a strict 24-hour cutoff", () => {
    const nowMs = Date.parse("2026-12-14T12:00:00Z");
    const makeStation = (stationId: string, observedAt: string): SnotelObservation =>
      ({
        stationId,
        stationName: `${stationId} station`,
        network: "SNOTEL",
        elevationM: 3000,
        observedAt,
        snowDepthCm: 50,
        sweMm: 200,
        snow24hCm: 10,
        snow72hCm: 15,
        tempC: -5,
      }) as SnotelObservation;
    const input: ObservationsResponse = {
      resortSlug: "alta",
      resortName: "Alta Ski Area",
      updatedAt: "2026-12-14T12:00:00.000Z",
      stations: [
        makeStation("recent", "2026-12-14T09:00:00.000Z"),
        makeStation("exact-boundary", "2026-12-13T12:00:00.000Z"),
        makeStation("older", "2026-12-13T11:59:59.999Z"),
        makeStation("invalid", "not-a-date"),
      ],
    };
    const pruned = withRecentReadingsOnly(input, nowMs);
    expect(pruned.stations.map((station) => station.stationId)).toEqual([
      "recent",
      "exact-boundary",
    ]);
    expect(pruned.unavailableStations).toEqual(
      expect.arrayContaining([
        { stationId: "older", stationName: "older station" },
        { stationId: "invalid", stationName: "invalid station" },
      ]),
    );
    expect(pruned).not.toBe(input);

    const fresh: ObservationsResponse = {
      ...input,
      stations: [makeStation("recent", "2026-12-14T11:00:00.000Z")],
    };
    expect(withRecentReadingsOnly(fresh, nowMs)).toBe(fresh);
  });

  it("converts all supported SNOTEL units, local offsets, and sorts hourly series", async () => {
    const cases: Array<{
      label: string;
      snwdUnit: string;
      snwdValue: number;
      snwdCm: number;
      wteqUnit: string;
      wteqValue: number;
      wteqMm: number;
      tempUnit: string;
      tempValue: number;
      tempC: number;
    }> = [
      {
        label: "inches and Fahrenheit",
        snwdUnit: "in",
        snwdValue: 40,
        snwdCm: 101.6,
        wteqUnit: "in",
        wteqValue: 10,
        wteqMm: 254,
        tempUnit: "degF",
        tempValue: 14,
        tempC: -10,
      },
      {
        label: "centimetres, millimetres, Celsius",
        snwdUnit: "cm",
        snwdValue: 100,
        snwdCm: 100,
        wteqUnit: "mm",
        wteqValue: 250,
        wteqMm: 250,
        tempUnit: "degC",
        tempValue: -4,
        tempC: -4,
      },
      {
        label: "metres, centimetres, lowercase celsius",
        snwdUnit: "m",
        snwdValue: 1.5,
        snwdCm: 150,
        wteqUnit: "cm",
        wteqValue: 20,
        wteqMm: 200,
        tempUnit: "celsius",
        tempValue: -8,
        tempC: -8,
      },
      {
        label: "millimetres, metres, uppercase fahrenheit",
        snwdUnit: "mm",
        snwdValue: 500,
        snwdCm: 50,
        wteqUnit: "m",
        wteqValue: 0.1,
        wteqMm: 100,
        tempUnit: "FAHRENHEIT",
        tempValue: 32,
        tempC: 0,
      },
    ];

    for (const item of cases) {
      const payload = awdbPayload(snowStation.stationId.toLowerCase(), [
        {
          code: "SNWD",
          unit: item.snwdUnit,
          values: [{ date: "2026-12-14 00:00", value: item.snwdValue }],
        },
        {
          code: "WTEQ",
          unit: item.wteqUnit,
          values: [{ date: "2026-12-14 00:00", value: item.wteqValue }],
        },
        {
          code: "TOBS",
          unit: item.tempUnit,
          values: [{ date: "2026-12-14 00:00", value: item.tempValue }],
        },
      ]);
      const series = await fetchSnotelHourlySeries(alta, {
        beginDate: new Date("2026-12-13T00:00:00Z"),
        endDate: new Date("2026-12-15T00:00:00Z"),
        fetchFn: jsonFetch(payload),
      });
      expect(series, item.label).not.toBeNull();
      const expectedTimestamp = Date.parse("2026-12-14T08:00:00Z");
      expect(series![0]!.snwdCm, item.label).toEqual([
        { timestampMs: expectedTimestamp, value: item.snwdCm },
      ]);
      expect(series![0]!.wteqMm, item.label).toEqual([
        { timestampMs: expectedTimestamp, value: item.wteqMm },
      ]);
      expect(series![0]!.tobsC, item.label).toEqual([
        { timestampMs: expectedTimestamp, value: item.tempC },
      ]);
    }

    const unsorted = awdbPayload(snowStation.stationId, [
      {
        code: "SNWD",
        unit: "m",
        values: [
          { date: "2026-12-14 02:00", value: 1 },
          { date: "2026-12-14 00:00", value: 0.5 },
        ],
      },
    ]);
    const sorted = await fetchSnotelHourlySeries(alta, {
      beginDate: new Date("2026-12-13T00:00:00Z"),
      endDate: new Date("2026-12-15T00:00:00Z"),
      fetchFn: jsonFetch(unsorted),
    });
    expect(sorted![0]!.snwdCm.map((point) => point.value)).toEqual([50, 100]);

    const alaska = {
      ...alta,
      stations: [{ ...snowStation, stationId: "123:AK:SNTL", network: "SNOTEL" as const }],
    };
    const alaskaPayload = awdbPayload("123:AK:SNTL", [
      { code: "SNWD", unit: "cm", values: [{ date: "2026-12-14 00:00", value: 25 }] },
    ]);
    const alaskaSeries = await fetchSnotelHourlySeries(alaska, {
      beginDate: new Date("2026-12-13T00:00:00Z"),
      endDate: new Date("2026-12-15T00:00:00Z"),
      fetchFn: jsonFetch(alaskaPayload),
    });
    expect(alaskaSeries![0]!.snwdCm).toEqual([
      { timestampMs: Date.parse("2026-12-14T09:00:00Z"), value: 25 },
    ]);
  });

  it("returns null for broken SNOTEL hourly upstreams and computes observation depth gains and density", async () => {
    const noSnotel = {
      ...alta,
      stations: alta.stations.filter((station) => station.network !== "SNOTEL"),
    };
    expect(
      await fetchSnotelHourlySeries(noSnotel, {
        beginDate: new Date("2026-12-13T00:00:00Z"),
        endDate: new Date("2026-12-15T00:00:00Z"),
        fetchFn: (async () => {
          throw new Error("must not be called");
        }) as unknown as FetcherLike,
      }),
    ).toEqual([]);

    const failingFetchers: FetcherLike[] = [
      (async () => new Response("down", { status: 503 })) as unknown as FetcherLike,
      (async () => new Response("{not-json", { status: 200 })) as unknown as FetcherLike,
      jsonFetch({ stations: [] }),
      (async () => {
        throw new Error("network down");
      }) as unknown as FetcherLike,
    ];
    for (const fetchFn of failingFetchers) {
      expect(
        await fetchSnotelHourlySeries(alta, {
          beginDate: new Date("2026-12-13T00:00:00Z"),
          endDate: new Date("2026-12-15T00:00:00Z"),
          fetchFn,
        }),
      ).toBeNull();
    }

    const payload = awdbPayload(snowStation.stationId, [
      {
        code: "SNWD",
        unit: "cm",
        values: [
          { date: "2026-12-11 00:00", value: 70 },
          { date: "2026-12-13 00:00", value: 80 },
          { date: "2026-12-14 00:00", value: 100 },
        ],
      },
      {
        code: "WTEQ",
        unit: "mm",
        values: [{ date: "2026-12-14 00:00", value: 800 }],
      },
      {
        code: "TOBS",
        unit: "degC",
        values: [{ date: "2026-12-14 00:00", value: -5 }],
      },
    ]);
    const result = await fetchResortObservations(alta, {
      now: new Date("2026-12-14T09:00:00Z"),
      fetchFn: jsonFetch(payload),
    });
    expect(result.live).toBe(true);
    expect(result.observations.stations).toHaveLength(1);
    expect(result.observations.stations[0]).toMatchObject({
      stationId: snowStation.stationId,
      observedAt: "2026-12-14T08:00:00.000Z",
      snowDepthCm: 100,
      sweMm: 800,
      snow24hCm: 20,
      snow72hCm: 30,
      tempC: -5,
      densityPct: 80,
    });
    expect(result.observations.stations[0]).not.toHaveProperty("missing");
  });

  it("filters track-record rows to valid issue times, unique days, and a 14-day cap with inclusive thresholds", () => {
    const firstRun = Date.UTC(2026, 11, 27, 12);
    const rowFor = (
      day: number,
      observedCm: number | null,
      overrides: Partial<{
        issuedAt: string;
        p10Cm: number;
        p50Cm: number;
        p90Cm: number;
      }> = {},
    ) => ({
      issuedAt: new Date(firstRun + day * 24 * HOUR_MS).toISOString(),
      p10Cm: 5,
      p50Cm: 10,
      p90Cm: 15,
      observedCm,
      ...overrides,
    });

    const edgeDays = buildTrackRecord(alta, [
      { ...rowFor(0, 12), issuedAt: "not-a-date" },
      { ...rowFor(0, 12), issuedAt: "2026-12-25T12:00:00.000Z" },
      rowFor(0, null),
      rowFor(1, 5, { issuedAt: new Date(firstRun + 24 * HOUR_MS + 4 * HOUR_MS).toISOString() }),
      rowFor(2, 15),
      rowFor(3, 16),
      rowFor(4, 2.499, { p10Cm: 2, p50Cm: 2.4, p90Cm: 3 }),
      rowFor(5, 0, { p10Cm: 2, p50Cm: 2.5, p90Cm: 3 }),
      rowFor(6, 12, { issuedAt: new Date(firstRun + 6 * 24 * HOUR_MS + 5 * HOUR_MS).toISOString() }),
    ]);
    expect(edgeDays.days.map((day) => day.date)).toEqual([
      "2027-01-01",
      "2026-12-31",
      "2026-12-30",
      "2026-12-29",
      "2026-12-28",
    ]);
    expect(edgeDays.days.find((day) => day.date === "2026-12-31")?.isSnowDay).toBe(false);
    expect(edgeDays.days.find((day) => day.date === "2027-01-01")?.isSnowDay).toBe(true);
    expect(edgeDays.score).toEqual({ snowDays: 4, inRange: 2 });
    expect(edgeDays.headline).toBe("2 of 4 snow days landed in the forecast range.");

    const capped = buildTrackRecord(
      alta,
      Array.from({ length: 16 }, (_, day) => rowFor(day, 12)),
    );
    expect(capped.days).toHaveLength(14);
    expect(capped.days[0]!.date).toBe("2027-01-11");
    expect(capped.days.at(-1)!.date).toBe("2026-12-29");
  });

});
