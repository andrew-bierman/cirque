import { describe, expect, it } from "bun:test";
import { ForecastResponseSchema, getResortBySlug } from "@cirque/contracts";
import {
  type CalibrationObservationRecord,
  DEFAULT_CIRQUE_EDGE_MODEL,
  type FetcherLike,
  type QuantileMlpWeights,
  applyCalibratedSnowRange,
  classifyStormIntensityRegime,
  computeLearnedSlr,
  computeOrographicPrecipMm,
  computePinballCrpsCm,
  computeRidgeWindScourFactor,
  computeSnowLineM,
  computeWindowDepthDeltaCm,
  computeWindowSweDeltaMm,
  computeWinklerScore80,
  despikeSnowDepthSeries,
  estimateExceedanceProbability,
  fitOnlineCalibrationProfile,
  formatBacktestMarkdownReport,
  generateResortForecast,
  resolveCalibratedHorizonModelWeights,
  runWalkForwardCalibrationBacktest,
  summarizeVerificationDataset,
} from "../src/index";

const alta = getResortBySlug("alta")!;
const chamonix = getResortBySlug("chamonix")!;
const whistler = getResortBySlug("whistler-blackcomb")!;
const niseko = getResortBySlug("niseko")!;

describe("column-aware SLR & cold-crystal physics", () => {
  it("peaks in the dendritic growth zone and compacts realistically in extreme Arctic cold", () => {
    const base = {
      windKph: 10,
      rhPct: 90,
      elevationM: 2800,
      precipMm: 1.0,
      snowFraction: 1.0,
    };
    const mild = computeLearnedSlr({ ...base, tempC: -3 });
    const dgzPeak = computeLearnedSlr({ ...base, tempC: -14 });
    const arcticCold = computeLearnedSlr({ ...base, tempC: -32 });

    expect(dgzPeak).toBeGreaterThan(mild);
    expect(dgzPeak).toBeGreaterThan(arcticCold);
    expect(arcticCold).toBeGreaterThanOrEqual(8);
    expect(arcticCold).toBeLessThan(15);
  });

  it("boosts SLR when moist 700 hPa aloft sits in the dendritic growth zone and damps under warm noses", () => {
    const common = {
      tempC: -4,
      windKph: 12,
      rhPct: 88,
      elevationM: 2500,
      precipMm: 1.2,
      snowFraction: 1.0,
    };
    const surfaceOnly = computeLearnedSlr(common);
    const aloftDgz = computeLearnedSlr({ ...common, temp700mbC: -14 });
    expect(aloftDgz).toBeGreaterThan(surfaceOnly + 1.5);

    // Warm nose aloft over cold surface suppresses dendritic fluff via riming/melting plates
    const coldSurface = { ...common, tempC: -8 };
    const coldColumn = computeLearnedSlr({ ...coldSurface, temp700mbC: -14 });
    const warmNose = computeLearnedSlr({ ...coldSurface, temp700mbC: -2 });
    expect(warmNose).toBeLessThan(coldColumn - 1.0);

    // Underground 700 hPa (~3010 m) for a 3600 m summit must be ignored
    const highSummitBase = computeLearnedSlr({ ...common, elevationM: 3600 });
    const highSummitWith700 = computeLearnedSlr({
      ...common,
      elevationM: 3600,
      temp700mbC: -14,
    });
    expect(highSummitWith700).toBe(highSummitBase);

    // Non-finite temp700mbC degrades safely
    expect(computeLearnedSlr({ ...common, temp700mbC: Number.NaN })).toBe(
      surfaceOnly,
    );
    expect(
      computeLearnedSlr({ ...common, temp700mbC: Number.POSITIVE_INFINITY }),
    ).toBe(surfaceOnly);
  });
});

describe("diabatic melting-layer snow line, upslope orographics, and continuous wind scour", () => {
  it("models melting-layer depth at saturation and depresses snow line under heavy precipitation", () => {
    // Saturated column (100% RH): snowflakes still fall through ~120 m melting layer below 0 C
    const saturatedLight = computeSnowLineM(2800, 0, 100, 2800, {
      precipMm: 0.4,
      lapseRateCPerKm: -6.0,
    });
    expect(saturatedLight).toBeLessThan(2720);

    // Heavy precip (6 mm/h) adds diabatic latent-heat cooling depression
    const saturatedHeavy = computeSnowLineM(2800, 0, 100, 2800, {
      precipMm: 6.0,
      lapseRateCPerKm: -6.0,
    });
    expect(saturatedHeavy).toBeLessThan(saturatedLight - 75);

    // Unsaturated air depresses snow line further via evaporative cooling
    const dryAir = computeSnowLineM(2800, 0, 45, 2800, {
      precipMm: 0.4,
      lapseRateCPerKm: -6.0,
    });
    expect(dryAir).toBeLessThan(saturatedLight - 100);

    // Inverted (positive) lapse rate safely falls back without sign inversion or NaN
    const inverted = computeSnowLineM(2800, -2, 85, 2800, {
      precipMm: 1.0,
      lapseRateCPerKm: 2.5,
    });
    expect(Number.isFinite(inverted)).toBe(true);
    expect(inverted).toBeGreaterThan(0);
    expect(inverted).toBeLessThan(2800);
  });

  it("modulates sub-grid orographic precip gradient by windward vs leeward flow without double-counting at grid elevation", () => {
    // At grid elevation (deltaKm === 0), factor is strictly 1.0 regardless of wind direction
    expect(
      computeOrographicPrecipMm(2.0, 2800, 2800, {
        windKph: 45,
        windDirDeg: 330,
        aspectDeg: 330,
        slopeDeg: 30,
      }),
    ).toBe(2.0);

    // Above grid elevation: windward upslope > cross-slope > leeward rain shadow
    const windward = computeOrographicPrecipMm(2.0, 2400, 3200, {
      windKph: 45,
      windDirDeg: 330,
      aspectDeg: 330,
      slopeDeg: 30,
    });
    const crossSlope = computeOrographicPrecipMm(2.0, 2400, 3200, {
      windKph: 45,
      windDirDeg: 60,
      aspectDeg: 330,
      slopeDeg: 30,
    });
    const leeward = computeOrographicPrecipMm(2.0, 2400, 3200, {
      windKph: 45,
      windDirDeg: 150,
      aspectDeg: 330,
      slopeDeg: 30,
    });
    expect(windward).toBeGreaterThan(crossSlope);
    expect(crossSlope).toBeGreaterThan(leeward);
    expect(leeward).toBeGreaterThan(2.0);

    // Calm wind matches legacy elevation-only behavior
    expect(
      computeOrographicPrecipMm(2.0, 2400, 3200, {
        windKph: 4,
        windDirDeg: 330,
        aspectDeg: 330,
        slopeDeg: 30,
      }),
    ).toBe(computeOrographicPrecipMm(2.0, 2400, 3200));
  });

  it("ramps ridge wind scour continuously past 55 kph with snow cohesion and aspect modulation", () => {
    // Continuous across 55 kph threshold (no 5% cliff discontinuity)
    const at55 = computeRidgeWindScourFactor("summit", 55);
    const at55_5 = computeRidgeWindScourFactor("summit", 55.5);
    const at80 = computeRidgeWindScourFactor("summit", 80);
    const at105 = computeRidgeWindScourFactor("summit", 105);
    expect(at55).toBe(1.0);
    expect(at55 - at55_5).toBeLessThan(0.01);
    expect(at55_5).toBeLessThan(at55);
    expect(at80).toBeLessThan(at55_5);
    expect(at105).toBe(0.78);

    // Cold dry powder scours more than warm wet cohesive snow at identical ridge gusts
    const coldScour = computeRidgeWindScourFactor("summit", 85, { tempC: -11 });
    const wetScour = computeRidgeWindScourFactor("summit", 85, { tempC: 0.2 });
    expect(coldScour).toBeLessThan(wetScour);

    // Windward ridge scours more than sheltered leeward aspect
    const windwardScour = computeRidgeWindScourFactor("summit", 85, {
      tempC: -7,
      windDirDeg: 340,
      aspectDeg: 340,
    });
    const leewardScour = computeRidgeWindScourFactor("summit", 85, {
      tempC: -7,
      windDirDeg: 160,
      aspectDeg: 340,
    });
    expect(windwardScour).toBeLessThan(leewardScour);
  });
});

describe("frontal-passage phase consistency and international horizon weights in forecast pipeline", () => {
  const linearPrecipMlp: QuantileMlpWeights = {
    inputMean: Array.from({ length: 14 }, () => 0),
    inputStd: Array.from({ length: 14 }, () => 1),
    conformalOffsetCm: 0,
    layers: [
      {
        weight: [
          Array.from({ length: 14 }, (_, i) => (i === 1 ? 0.2 : 0)),
          Array.from({ length: 14 }, (_, i) => (i === 4 ? -0.05 : 0)),
        ],
        bias: [0, 1],
      },
      {
        weight: [
          [1.2, 0.2],
          [1.5, 0.3],
          [1.8, 0.4],
        ],
        bias: [0.5, 1.0, 1.5],
      },
    ],
  };
  const testEdgeModels = {
    shortHorizon: {
      ...DEFAULT_CIRQUE_EDGE_MODEL,
      version: "test-frontal",
      mlp: linearPrecipMlp,
    },
    multiHorizon: {
      ...DEFAULT_CIRQUE_EDGE_MODEL,
      version: "test-frontal",
      mlp: linearPrecipMlp,
    },
  };

  function makeFrontalFetch(
    tempAt: (hour: number) => number,
    precipAt: (hour: number) => number,
  ): FetcherLike {
    const startMs = Date.parse("2027-01-10T00:00:00Z");
    const times = Array.from({ length: 48 }, (_, h) =>
      new Date(startMs + h * 3600_000).toISOString().slice(0, 16),
    );
    return async () =>
      new Response(
        JSON.stringify({
          elevation: alta.bands.mid.elevationM,
          utc_offset_seconds: 0,
          hourly: {
            time: times,
            temperature_2m: times.map((_, h) => tempAt(h)),
            relative_humidity_2m: times.map(() => 92),
            precipitation: times.map((_, h) => precipAt(h)),
            wind_speed_10m: times.map(() => 18),
            wind_gusts_10m: times.map(() => 28),
            wind_direction_10m: times.map(() => 290),
            freezing_level_height: times.map((_, h) =>
              Math.max(0, alta.bands.mid.elevationM + tempAt(h) / 0.0065),
            ),
          },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
  }

  it("does not convert warm-sector rain into snow or wipe out cold post-frontal bursts in ML windows", async () => {
    const now = new Date("2027-01-10T00:00:00Z");

    // 1. Pure cold storm: 24h x 1.5 mm/h at -6 C (36 mm all snow)
    const pureSnow = await generateResortForecast(
      alta,
      {},
      {
        now,
        edgeModels: testEdgeModels,
        fetchFn: makeFrontalFetch(
          () => -6,
          (h) => (h < 24 ? 1.5 : 0),
        ),
      },
    );

    // 2. Classic cold-front passage: 12h warm rain (+5 C, 18 mm) + 12h cold snow (-6 C, 18 mm)
    // Mean temp is -0.5 C (wet-bulb ~ -0.9 C -> old bug gave snowFraction=1.0, 2x overforecast!)
    const frontalHalfSnow = await generateResortForecast(
      alta,
      {},
      {
        now,
        edgeModels: testEdgeModels,
        fetchFn: makeFrontalFetch(
          (h) => (h < 12 ? 5 : -6),
          (h) => (h < 24 ? 1.5 : 0),
        ),
      },
    );

    expect(frontalHalfSnow.bands.mid.snow24h.p50Cm).toBeGreaterThan(0);
    expect(frontalHalfSnow.bands.mid.snow24h.p50Cm).toBeLessThan(
      pureSnow.bands.mid.snow24h.p50Cm * 0.65,
    );
    expect(frontalHalfSnow.bands.mid.snow24h.p50Cm).toBeGreaterThan(
      pureSnow.bands.mid.snow24h.p50Cm * 0.35,
    );

    // 3. Atmospheric river warm rain (18h at +6 C, 30 mm) + cold snow burst (6h at -8 C, 10 mm)
    // Mean temp is +2.5 C -> old bug wiped out snowfall to ~0 cm!
    const lateColdBurst = await generateResortForecast(
      alta,
      {},
      {
        now,
        edgeModels: testEdgeModels,
        fetchFn: makeFrontalFetch(
          (h) => (h < 18 ? 6 : -8),
          (h) => (h < 18 ? 30 / 18 : h < 24 ? 10 / 6 : 0),
        ),
      },
    );
    expect(lateColdBurst.bands.mid.snow24h.p50Cm).toBeGreaterThan(
      pureSnow.bands.mid.snow24h.p50Cm * 0.18,
    );
  });

  it("keeps international regional models on the same horizon weight scale as global NWP feeds", async () => {
    const now = new Date("2027-01-10T00:00:00Z");
    const times = Array.from({ length: 48 }, (_, h) =>
      new Date(now.getTime() + h * 3600_000).toISOString().slice(0, 16),
    );
    const makeAllModelsFetch: FetcherLike = async (input) => {
      const url = new URL(String(input));
      const models = (url.searchParams.get("models") ?? "")
        .split(",")
        .filter(Boolean);
      const hourly: Record<string, unknown> = { time: times };
      for (const m of models) {
        hourly[`temperature_2m_${m}`] = times.map(() => -6);
        hourly[`relative_humidity_2m_${m}`] = times.map(() => 85);
        hourly[`precipitation_${m}`] = times.map(() => 0.8);
        hourly[`wind_speed_10m_${m}`] = times.map(() => 15);
      }
      return Response.json({ elevation: 2000, utc_offset_seconds: 0, hourly });
    };

    for (const [resort, regionalId] of [
      [chamonix, "meteofrance_arome"],
      [whistler, "msc_gem"],
      [niseko, "jma_msm"],
    ] as const) {
      const forecast = await generateResortForecast(
        resort,
        {},
        { now, fetchFn: makeAllModelsFetch },
      );
      const weightSum = forecast.models.reduce((sum, m) => sum + m.weight, 0);
      expect(weightSum).toBeCloseTo(1.0, 2);
      const regional = forecast.models.find((m) => m.modelId === regionalId);
      const ecmwf = forecast.models.find((m) => m.modelId === "ecmwf_ifs");
      expect(regional).toBeDefined();
      expect(ecmwf).toBeDefined();
      // Regional model leads moderately (~0.30), never distorted to ~0.39 over ECMWF
      expect(regional!.weight).toBeGreaterThan(ecmwf!.weight);
      expect(regional!.weight).toBeLessThan(0.33);
      expect(ecmwf!.weight).toBeGreaterThan(0.24);
    }
  });
});

describe("SNOTEL ultrasonic snow-depth despiking and SWE delta", () => {
  const hourMs = 3600_000;
  const t0 = Date.parse("2026-12-10T00:00:00Z");

  it("filters isolated interior ultrasonic spikes and zero dropouts without distorting real storms", () => {
    const spiked = [
      { timestampMs: t0, value: 140 },
      { timestampMs: t0 + hourMs, value: 141 },
      { timestampMs: t0 + 2 * hourMs, value: 218 }, // +77 cm single-hour ultrasonic spike
      { timestampMs: t0 + 3 * hourMs, value: 142 },
      { timestampMs: t0 + 4 * hourMs, value: 0 }, // single-hour transducer dropout to 0
      { timestampMs: t0 + 5 * hourMs, value: 144 },
    ];
    const cleaned = despikeSnowDepthSeries(spiked);
    expect(cleaned.map((p) => p.value)).toEqual([140, 141, 142, 144]);

    // When a spike sits right on windowEndMs, computeWindowDepthDeltaCm rejects it and uses neighbor
    const endSpiked = [
      { timestampMs: t0, value: 100 },
      { timestampMs: t0 + 23 * hourMs, value: 112 },
      { timestampMs: t0 + 24 * hourMs, value: 195 }, // spike right at boundary
      { timestampMs: t0 + 25 * hourMs, value: 113 },
    ];
    expect(computeWindowDepthDeltaCm(endSpiked, t0, t0 + 24 * hourMs)).toBe(12);

    // Trailing boundary glitch (> 35 cm jump in 1 hour) is rejected
    const trailingGlitch = [
      { timestampMs: t0, value: 100 },
      { timestampMs: t0 + 22 * hourMs, value: 110 },
      { timestampMs: t0 + 23 * hourMs, value: 111 },
      { timestampMs: t0 + 24 * hourMs, value: 170 },
    ];
    expect(
      computeWindowDepthDeltaCm(trailingGlitch, t0, t0 + 24 * hourMs),
    ).toBe(11);

    // Genuine steady heavy storm (+4 cm/h) is preserved intact
    const realStorm = Array.from({ length: 25 }, (_, h) => ({
      timestampMs: t0 + h * hourMs,
      value: 100 + h * 4,
    }));
    expect(despikeSnowDepthSeries(realStorm)).toHaveLength(25);
    expect(computeWindowDepthDeltaCm(realStorm, t0, t0 + 24 * hourMs)).toBe(96);

    // Minimal 2-point series is preserved intact
    const twoPoint = [
      { timestampMs: t0, value: 100 },
      { timestampMs: t0 + 24 * hourMs, value: 145 },
    ];
    expect(computeWindowDepthDeltaCm(twoPoint, t0, t0 + 24 * hourMs)).toBe(45);
  });

  it("computes window SWE deltas accurately and returns null on missing boundaries", () => {
    const swe = [
      { timestampMs: t0, value: 210 },
      { timestampMs: t0 + 24 * hourMs, value: 232.5 },
    ];
    expect(computeWindowSweDeltaMm(swe, t0, t0 + 24 * hourMs)).toBe(22.5);
    expect(computeWindowSweDeltaMm(swe, t0, t0 + 72 * hourMs)).toBeNull();
  });
});

describe("online empirical-Bayes calibration and walk-forward hindcast backtester", () => {
  function buildSyntheticHistory(
    count: number,
    options?: {
      resortSlug?: string;
      biasFactor?: number;
      halfWidthFrac?: number;
      truthSource?: "station" | "model_analysis";
      horizonHours?: number;
    },
  ): CalibrationObservationRecord[] {
    const startMs = Date.parse("2026-12-01T06:00:00.000Z");
    const biasFactor = options?.biasFactor ?? 0.8; // under-forecast by 20%
    const halfWidthFrac = options?.halfWidthFrac ?? 0.12; // under-dispersed intervals
    const horizonHours = options?.horizonHours ?? 24;
    const obsCycle = [12, 22, 8, 30, 16, 4, 25, 18, 10, 34, 14, 6];
    const records: CalibrationObservationRecord[] = [];

    for (let i = 0; i < count; i++) {
      const obs = obsCycle[i % obsCycle.length]!;
      const issuedAt = new Date(startMs + i * 24 * 3600_000).toISOString();
      const targetWindowEnd = new Date(
        startMs + i * 24 * 3600_000 + horizonHours * 3600_000,
      ).toISOString();
      const p50 = Math.round(obs * biasFactor * 10) / 10;
      const p10 = Math.max(0, Math.round(p50 * (1 - halfWidthFrac) * 10) / 10);
      const p90 = Math.round(p50 * (1 + halfWidthFrac) * 10) / 10;
      // Deterministic sign-alternating errors so high-skill models truly beat noisy ones
      const sign = i % 2 === 0 ? 1 : -1;
      records.push({
        resortSlug: options?.resortSlug ?? "alta",
        horizonHours,
        issuedAt,
        targetWindowStart: issuedAt,
        targetWindowEnd,
        scoredAt: new Date(
          Date.parse(targetWindowEnd) + 3 * 3600_000,
        ).toISOString(),
        observedSnowCm: obs,
        cirqueP10Cm: p10,
        cirqueP50Cm: p50,
        cirqueP90Cm: p90,
        withinP10P90: obs >= p10 && obs <= p90,
        rawModelErrors: {
          noaa_hrrr: Math.round(sign * 0.06 * obs * 10) / 10,
          noaa_nbm: Math.round(sign * 0.14 * obs * 10) / 10,
          ecmwf_ifs: Math.round(sign * 0.28 * obs * 10) / 10,
          noaa_gfs: Math.round(sign * 0.55 * obs * 10) / 10,
        },
        truthSource: options?.truthSource ?? "station",
        edgeModelVersion: "cirque-3.0-conus",
      });
    }
    return records;
  }

  it("never raises resorts read by the Brighton station, but still cuts them", () => {
    const fit = (resortSlug: string, biasFactor: number) =>
      fitOnlineCalibrationProfile(
        buildSyntheticHistory(18, { resortSlug, biasFactor }),
        {
          asOf: "2026-12-22T06:00:00.000Z",
          resortSlug,
        },
      ).horizons;

    expect(fit("alta", 0.6).short.biasMultiplier).toBeGreaterThan(1.08);
    for (const slug of ["brighton", "solitude"]) {
      const low = fit(slug, 0.6);
      expect(low.short.biasMultiplier).toBe(1);
      expect(low.mid.biasMultiplier).toBe(1);
      expect(low.short.modelSkillMultipliers).toEqual(
        fit("alta", 0.6).short.modelSkillMultipliers,
      );
      expect(fit(slug, 1.5).short.biasMultiplier).toBeLessThan(0.95);
    }
  });

  it("enforces causal cutoffs, station-only guardrail, shrinkage bounds, and dry-day invariance", () => {
    const records = buildSyntheticHistory(18, {
      biasFactor: 0.78,
      halfWidthFrac: 0.1,
    });

    // 1. Causal cutoff before enough windows closed -> inactive neutral prior
    const earlyProfile = fitOnlineCalibrationProfile(records, {
      asOf: "2026-12-04T06:00:00.000Z",
      resortSlug: "alta",
    });
    expect(earlyProfile.horizons.short.active).toBe(false);
    expect(earlyProfile.horizons.short.biasMultiplier).toBe(1);
    expect(earlyProfile.horizons.short.spreadScale).toBe(1);

    // 2. After 18 station-verified storms -> upward bias correction, interval widening, HRRR promoted over GFS
    const matureProfile = fitOnlineCalibrationProfile(records, {
      asOf: "2026-12-22T06:00:00.000Z",
      resortSlug: "alta",
    });
    expect(matureProfile.horizons.short.active).toBe(true);
    expect(matureProfile.horizons.short.biasMultiplier).toBeGreaterThan(1.08);
    expect(matureProfile.horizons.short.biasMultiplier).toBeLessThanOrEqual(
      1.3,
    );
    expect(matureProfile.horizons.short.spreadScale).toBeGreaterThan(1.1);
    expect(matureProfile.horizons.short.spreadScale).toBeLessThanOrEqual(1.45);
    expect(
      matureProfile.horizons.short.modelSkillMultipliers.noaa_hrrr,
    ).toBeGreaterThan(
      matureProfile.horizons.short.modelSkillMultipliers.noaa_gfs!,
    );

    // 3. Dry forecasts stay strictly 0 even when biasMultiplier > 1
    expect(
      applyCalibratedSnowRange(
        { p10Cm: 0, p50Cm: 0, p90Cm: 0 },
        matureProfile,
        24,
      ),
    ).toEqual({ p10Cm: 0, p50Cm: 0, p90Cm: 0 });

    // 4. Calibrated quantiles stay ordered and monotone
    const calRange = applyCalibratedSnowRange(
      { p10Cm: 8, p50Cm: 10, p90Cm: 12 },
      matureProfile,
      24,
    );
    expect(calRange.p50Cm).toBeGreaterThan(10);
    expect(calRange.p10Cm).toBeLessThanOrEqual(calRange.p50Cm);
    expect(calRange.p50Cm).toBeLessThanOrEqual(calRange.p90Cm);

    // 5. Station-only guardrail ignores model_analysis rows by default
    const modelAnalysisOnly = buildSyntheticHistory(18, {
      resortSlug: "chamonix",
      truthSource: "model_analysis",
    });
    const guarded = fitOnlineCalibrationProfile(modelAnalysisOnly, {
      asOf: "2026-12-22T06:00:00.000Z",
      resortSlug: "chamonix",
    });
    expect(guarded.horizons.short.sampleCount).toBe(0);
    expect(guarded.horizons.short.active).toBe(false);

    // 6. Resolved weights normalize to 1.0 and respect minimum floor
    const weights = resolveCalibratedHorizonModelWeights(
      [
        { modelId: "noaa_hrrr", baseWeight: 0.25 },
        { modelId: "noaa_nbm", baseWeight: 0.25 },
        { modelId: "ecmwf_ifs", baseWeight: 0.25 },
        { modelId: "noaa_gfs", baseWeight: 0.25 },
      ],
      24,
      matureProfile,
    );
    const totalW = [...weights.values()].reduce((s, w) => s + w, 0);
    expect(totalW).toBeCloseTo(1.0, 6);
    expect(weights.get("noaa_hrrr")!).toBeGreaterThan(weights.get("noaa_gfs")!);
    expect(weights.get("noaa_gfs")!).toBeGreaterThanOrEqual(0.05);
  });

  it("integrates online calibration into generateResortForecast while preserving monotonic horizons", async () => {
    const records = buildSyntheticHistory(16, {
      biasFactor: 0.8,
      halfWidthFrac: 0.1,
    });
    const profile = fitOnlineCalibrationProfile(records, {
      asOf: "2026-12-22T06:00:00.000Z",
      resortSlug: "alta",
    });
    const now = new Date("2026-12-22T06:00:00.000Z");
    const times = Array.from({ length: 168 }, (_, h) =>
      new Date(now.getTime() + h * 3600_000).toISOString().slice(0, 16),
    );
    const makeFetch: FetcherLike = async () =>
      Response.json({
        elevation: alta.bands.mid.elevationM,
        utc_offset_seconds: 0,
        hourly: {
          time: times,
          temperature_2m_ecmwf_ifs025: times.map(() => -7),
          relative_humidity_2m_ecmwf_ifs025: times.map(() => 86),
          precipitation_ecmwf_ifs025: times.map(() => 0.8),
          wind_speed_10m_ecmwf_ifs025: times.map(() => 18),
          temperature_2m_ncep_hrrr_conus: times.map((_, h) =>
            h < 48 ? -7 : null,
          ),
          relative_humidity_2m_ncep_hrrr_conus: times.map((_, h) =>
            h < 48 ? 86 : null,
          ),
          precipitation_ncep_hrrr_conus: times.map((_, h) =>
            h < 48 ? 1.2 : null,
          ),
          wind_speed_10m_ncep_hrrr_conus: times.map((_, h) =>
            h < 48 ? 18 : null,
          ),
          temperature_2m_ncep_nbm_conus: times.map(() => -7),
          relative_humidity_2m_ncep_nbm_conus: times.map(() => 86),
          precipitation_ncep_nbm_conus: times.map(() => 0.9),
          wind_speed_10m_ncep_nbm_conus: times.map(() => 18),
          temperature_2m_gfs_seamless: times.map(() => -7),
          relative_humidity_2m_gfs_seamless: times.map(() => 86),
          precipitation_gfs_seamless: times.map(() => 0.4),
          wind_speed_10m_gfs_seamless: times.map(() => 18),
        },
      });

    const uncalibrated = await generateResortForecast(
      alta,
      {},
      { now, fetchFn: makeFetch },
    );
    const calibrated = await generateResortForecast(
      alta,
      {},
      { now, fetchFn: makeFetch, calibration: profile },
    );

    expect(ForecastResponseSchema.safeParse(calibrated).success).toBe(true);
    expect(calibrated.bands.mid.snow24h.p50Cm).toBeGreaterThan(
      uncalibrated.bands.mid.snow24h.p50Cm,
    );
    const calHrrrWeight = calibrated.models.find(
      (m) => m.modelId === "noaa_hrrr",
    )!.weight;
    const baseHrrrWeight = uncalibrated.models.find(
      (m) => m.modelId === "noaa_hrrr",
    )!.weight;
    expect(calHrrrWeight).toBeGreaterThan(baseHrrrWeight);

    for (const band of [
      calibrated.bands.base,
      calibrated.bands.mid,
      calibrated.bands.summit,
    ]) {
      expect(band.snow24h.p10Cm).toBeLessThanOrEqual(band.snow24h.p50Cm);
      expect(band.snow24h.p50Cm).toBeLessThanOrEqual(band.snow24h.p90Cm);
      expect(band.snow48h.p50Cm).toBeGreaterThanOrEqual(band.snow24h.p50Cm);
      expect(band.snow7d.p50Cm).toBeGreaterThanOrEqual(band.snow48h.p50Cm);
      expect(band.snowOvernightCm).toBeLessThanOrEqual(band.snow24h.p50Cm);
    }
  });

  it("evaluates continuous exceedance probabilities, proper Winkler scores, stratified metrics, and causal walk-forward improvements", () => {
    // Continuous quantile anchors for estimateExceedanceProbability
    expect(estimateExceedanceProbability(10, 10, 20, 30)).toBe(0.9);
    expect(estimateExceedanceProbability(20, 10, 20, 30)).toBe(0.5);
    expect(estimateExceedanceProbability(30, 10, 20, 30)).toBe(0.1);
    expect(estimateExceedanceProbability(9.99, 10, 20, 30)).toBeGreaterThan(
      0.9,
    );
    expect(estimateExceedanceProbability(9.99, 10, 20, 30)).toBeLessThan(0.91);
    expect(estimateExceedanceProbability(40, 10, 20, 30)).toBeLessThan(0.1);
    expect(estimateExceedanceProbability(15, 0, 0, 0)).toBe(0);

    // Winkler 80% score rewards sharper covered ranges and penalizes misses by 10x
    expect(computeWinklerScore80(10, 20, 15)).toBe(10);
    expect(computeWinklerScore80(10, 20, 25)).toBe(60); // 10 width + 10 * 5 shortfall
    expect(computePinballCrpsCm(10, 15, 20, 15)).toBe(0.333);
    expect(classifyStormIntensityRegime(0)).toBe("dry");
    expect(classifyStormIntensityRegime(5)).toBe("light");
    expect(classifyStormIntensityRegime(18)).toBe("moderate");
    expect(classifyStormIntensityRegime(35)).toBe("heavy");

    // Walk-forward backtest on biased + under-dispersed storm history improves every metric causally
    const dataset = buildSyntheticHistory(24, {
      biasFactor: 0.78,
      halfWidthFrac: 0.1,
    });
    const result = runWalkForwardCalibrationBacktest(dataset, {
      halfLifeDays: 14,
    });
    expect(result.evaluatedCount).toBe(24);
    expect(result.calibratedWindowCount).toBeGreaterThan(10);
    expect(result.comparison).not.toBeNull();
    expect(result.comparison!.deltaMaeCm).toBeLessThan(0);
    expect(result.comparison!.deltaRmseCm).toBeLessThan(0);
    expect(result.comparison!.deltaCrpsCm).toBeLessThan(0);
    expect(result.comparison!.deltaWinkler80Cm).toBeLessThan(0);
    expect(result.comparison!.deltaAbsBiasCm).toBeLessThan(0);
    expect(result.comparison!.coverageAfter).toBeGreaterThan(
      result.comparison!.coverageBefore,
    );
    expect(result.comparison!.pairedCrpsZScore).toBeGreaterThan(2.0);
    expect(result.ensembleWeighting).not.toBeNull();
    expect(result.ensembleWeighting!.deltaMaeCm).toBeLessThan(0);

    // Markdown report renders cleanly
    const md = formatBacktestMarkdownReport(result);
    expect(md).toContain("# Cirque Walk-Forward Hindcast Calibration Report");
    expect(md).toContain("noaa_hrrr");

    // Integrity audit detects backdating leakage & duration mismatches
    const badSummary = summarizeVerificationDataset([
      {
        ...dataset[0]!,
        issuedAt: "2026-12-05T06:00:00.000Z",
        targetWindowStart: "2026-12-01T06:00:00.000Z",
        targetWindowEnd: "2026-12-03T06:00:00.000Z",
        horizonHours: 24,
        cirqueP10Cm: 15,
        cirqueP50Cm: 10,
      },
    ]);
    expect(badSummary.integrityIssues.length).toBe(3);
  });
});

describe("live correction during storms", () => {
  const cutting = () => {
    const profile = fitOnlineCalibrationProfile([], {
      asOf: "2026-12-31T00:00:00.000Z",
    });
    for (const bucket of Object.values(profile.horizons)) {
      bucket.active = true;
      bucket.biasMultiplier = 0.8;
      bucket.spreadScale = 0.8;
    }
    return profile;
  };
  const apply = (p50Cm: number, horizonHours = 24, profile = cutting()) =>
    applyCalibratedSnowRange(
      { p10Cm: p50Cm / 2, p50Cm, p90Cm: p50Cm * 2 },
      profile,
      horizonHours,
    );

  it("still cuts and narrows small snowfalls", () => {
    expect(apply(4)).toEqual({ p10Cm: 1.9, p50Cm: 3.2, p90Cm: 5.8 });
  });

  it("fades the cut out as the storm grows", () => {
    expect(apply(10).p50Cm).toBe(9);
    for (const cm of [15, 40]) {
      expect(apply(cm)).toEqual({ p10Cm: cm / 2, p50Cm: cm, p90Cm: cm * 2 });
    }
  });

  it("judges a long window by its daily rate", () => {
    expect(apply(30, 168).p50Cm).toBe(24);
  });

  it("judges one forecast day by that day's snow, however far ahead it is", () => {
    const day = { p10Cm: 15, p50Cm: 30, p90Cm: 60 };
    expect(applyCalibratedSnowRange(day, cutting(), 48, 24)).toEqual(day);
    expect(applyCalibratedSnowRange(day, cutting(), 120, 24)).toEqual(day);
    expect(
      applyCalibratedSnowRange(
        { p10Cm: 2, p50Cm: 4, p90Cm: 8 },
        cutting(),
        48,
        24,
      ).p50Cm,
    ).toBe(3.2);
  });

  it("still raises a storm forecast", () => {
    const profile = cutting();
    profile.horizons.short.biasMultiplier = 1.2;
    expect(apply(30, 24, profile).p50Cm).toBe(36);
  });
});
