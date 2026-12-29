import {
  type BandForecast,
  type DailySummary,
  type ElevationBand,
  type ElevationBandKey,
  type HourlyPoint,
} from "@cirque/contracts";
import {
  type OnlineCalibrationProfile,
  applyCalibratedSnowRange,
} from "./calibration";
import {
  type CirqueEdgeModelWeights,
  type RegionalEdgeModels,
  evaluateCirqueEdgeModel,
} from "./edge-ml";
import {
  calibrateSnowRange,
  clamp,
  classifySnowQuality,
  computeApparentTempC,
  computeBandWindKph,
  computeEffectiveLapseRateCPerKm,
  computeLapseAdjustedTempC,
  computeLearnedSlr,
  computeOrographicPrecipMm,
  computePowderScore,
  computeRidgeWindScourFactor,
  computeSnowFraction,
  computeSnowLineM,
  computeSummerMetrics,
  computeWetBulbTempC,
  roundTo,
} from "./physics";
import {
  resolveModelWeightForHorizon,
  type RawModelSeries,
  type BandHourModelOutput,
  weightedMeanAndStd,
  weightedCircularMeanDeg,
} from "./forecast-models";
import {
  computeOvernightSnowCm,
  buildDailySummary,
  buildDailySummaryText,
  computeHourlyHighlights,
} from "./forecast-summaries";

export function computeModelHourForBand(
  series: RawModelSeries,
  hourIdx: number,
  gridElevM: number,
  band: ElevationBand,
): BandHourModelOutput | null {
  const rawTemp = series.tempC[hourIdx];
  const rawPrecip = series.precipMm[hourIdx];
  if (rawTemp === null || !Number.isFinite(rawTemp)) return null;

  const rhPct = clamp(series.rhPct[hourIdx] ?? 78, 10, 100);
  const gridPrecip = Math.max(0, rawPrecip ?? 0);
  const gridWind = Math.max(0, series.windKph[hourIdx] ?? 15);
  const gridGust = Math.max(
    gridWind,
    series.windGustKph[hourIdx] ?? gridWind * 1.45,
  );
  const windDirDeg = clamp(series.windDirDeg[hourIdx] ?? 290, 0, 360);
  const freezingLevelM =
    series.freezingLevelM[hourIdx] ?? Math.max(0, gridElevM + rawTemp / 0.0065);

  const temp850mbC = series.temp850mbC?.[hourIdx];
  const temp700mbC = series.temp700mbC?.[hourIdx];
  const { lapseRateCPerKm, isInversion } = computeEffectiveLapseRateCPerKm({
    gridTempC: rawTemp,
    rhPct,
    precipMm: gridPrecip,
    windKph: gridWind,
    temp850mbC,
    temp700mbC,
    gridElevM,
  });
  const tempC = computeLapseAdjustedTempC(
    rawTemp,
    gridElevM,
    band.elevationM,
    rhPct,
    gridPrecip,
    {
      windKph: gridWind,
      temp850mbC,
      temp700mbC,
      gridElevM,
    },
  );
  const windKph = computeBandWindKph(
    gridWind,
    gridElevM,
    band.elevationM,
    band.aspectDeg,
    windDirDeg,
  );
  const gustRatio = gridWind > 0 ? gridGust / gridWind : 1.45;
  const windGustKph = roundTo(
    Math.max(windKph, windKph * clamp(gustRatio, 1.15, 2.1)),
    1,
  );
  const apparentTempC = computeApparentTempC(tempC, windKph, rhPct);
  const precipMm = computeOrographicPrecipMm(
    gridPrecip,
    gridElevM,
    band.elevationM,
    {
      windKph: gridWind,
      windDirDeg,
      aspectDeg: band.aspectDeg,
      slopeDeg: band.slopeDeg,
    },
  );
  const wetBulbC = computeWetBulbTempC(tempC, rhPct);
  const snowFraction = computeSnowFraction(wetBulbC);
  const snowLineM = computeSnowLineM(
    freezingLevelM,
    tempC,
    rhPct,
    band.elevationM,
    {
      precipMm,
      lapseRateCPerKm,
    },
  );
  const slr = computeLearnedSlr({
    tempC,
    windKph,
    rhPct,
    elevationM: band.elevationM,
    precipMm,
    snowFraction,
    temp700mbC,
  });
  // 1 mm SWE = 0.1 cm liquid depth * SLR -> snowfall cm, attenuated for ridge wind-scour
  const scourFactor = computeRidgeWindScourFactor(band.key, windGustKph, {
    tempC,
    windDirDeg,
    aspectDeg: band.aspectDeg,
  });
  const snowfallCm =
    precipMm > 0 && snowFraction > 0.05
      ? roundTo(precipMm * 0.1 * snowFraction * slr * scourFactor, 2)
      : 0;

  return {
    snowfallCm,
    precipMm,
    tempC,
    rhPct,
    apparentTempC,
    slr,
    windKph,
    windGustKph,
    windDirDeg: Math.round(windDirDeg),
    freezingLevelM: Math.round(freezingLevelM),
    snowLineM,
    precipProbPct: Math.round(
      clamp(
        series.precipProbPct[hourIdx] ?? (precipMm > 0.1 ? 80 : 15),
        0,
        100,
      ),
    ),
    cloudCoverPct: Math.round(
      clamp(
        series.cloudCoverPct[hourIdx] ?? (precipMm > 0.1 ? 90 : 35),
        0,
        100,
      ),
    ),
    visibilityM: Math.round(
      Math.max(
        150,
        series.visibilityM[hourIdx] ?? (snowfallCm > 1.0 ? 800 : 16000),
      ),
    ),
    snowFraction,
    isInversion,
    scourFactor,
    hasPrecip: typeof rawPrecip === "number" && Number.isFinite(rawPrecip),
    temp700mbC:
      typeof temp700mbC === "number" && Number.isFinite(temp700mbC)
        ? temp700mbC
        : null,
  };
}

/** At or below this window precipitation, the headline uses the hourly physics total. */
export const SNOWFALL_PHYSICS_BLEND_START_MM = 2;

/** At or above this window precipitation, the headline uses the ML median unchanged. */
export const SNOWFALL_PHYSICS_BLEND_END_MM = 10;

/**
 * Weight of the ML median against the hourly physics total for a forecast window.
 * Dry and trace windows (< 2 mm) stay on hourly physics so the model cannot invent
 * snowfall when none is forecast; windows >= 10 mm keep the ML median unchanged.
 */
export function snowfallMlBlendWeight(precipMm: number): number {
  if (!Number.isFinite(precipMm) || precipMm <= SNOWFALL_PHYSICS_BLEND_START_MM)
    return 0;
  if (precipMm >= SNOWFALL_PHYSICS_BLEND_END_MM) return 1;
  return (
    (precipMm - SNOWFALL_PHYSICS_BLEND_START_MM) /
    (SNOWFALL_PHYSICS_BLEND_END_MM - SNOWFALL_PHYSICS_BLEND_START_MM)
  );
}

function evaluateMlWindow(params: {
  hourly: HourlyPoint[];
  hourlyRhPct: number[];
  hourlyTemp700mbC: Array<number | null>;
  /** Index into the raw model series for each `hourly` entry. */
  sourceHours: number[];
  models: RawModelSeries[];
  weightsByBucket: Record<"short" | "mid" | "extended", Map<string, number>>;
  gridElevM: number;
  band: ElevationBand;
  startIdx: number;
  endIdx: number;
  horizonHours: number;
  weights: CirqueEdgeModelWeights;
}): { p10Cm: number; p50Cm: number; p90Cm: number; slrP50: number } {
  const {
    hourly,
    hourlyRhPct,
    hourlyTemp700mbC,
    sourceHours,
    models,
    weightsByBucket,
    gridElevM,
    band,
    startIdx,
    endIdx,
    horizonHours,
    weights,
  } = params;
  const slice = hourly.slice(startIdx, endIdx);
  if (slice.length === 0) {
    return { p10Cm: 0, p50Cm: 0, p90Cm: 0, slrP50: 0 };
  }

  let precipMm = 0;
  for (const pt of slice) {
    precipMm += pt.precipMm;
  }

  const windowHours = Math.max(1, endIdx - startIdx);
  const minCoverageHours = Math.ceil(windowHours * 0.85);
  const windowSourceHours = sourceHours.slice(startIdx, endIdx);
  const precipEntries: Array<{
    value: number;
    weight: number;
    validHours: number;
  }> = [];
  for (const m of models) {
    let sum = 0;
    let validHours = 0;
    for (const h of windowSourceHours) {
      const raw = m.precipMm[h];
      if (raw === null || raw === undefined || !Number.isFinite(raw)) continue;
      validHours += 1;
      const p = Math.max(0, raw);
      const gridWind = Math.max(0, m.windKph[h] ?? 15);
      const windDirDeg = clamp(m.windDirDeg[h] ?? 290, 0, 360);
      sum += computeOrographicPrecipMm(p, gridElevM, band.elevationM, {
        windKph: gridWind,
        windDirDeg,
        aspectDeg: band.aspectDeg,
        slopeDeg: band.slopeDeg,
      });
    }
    if (validHours > 0) {
      precipEntries.push({
        value: sum,
        weight: resolveModelWeightForHorizon(
          weightsByBucket,
          m.spec.modelId,
          m.spec.baseWeight,
          horizonHours,
        ),
        validHours,
      });
    }
  }
  const fullCoveragePrecips = precipEntries.filter(
    (e) => e.validHours >= minCoverageHours,
  );
  const modelPrecips =
    fullCoveragePrecips.length > 0 ? fullCoveragePrecips : precipEntries;
  const precipSpreadMm = weightedMeanAndStd(modelPrecips).std;

  // Compute phase partitioning hour-by-hour before aggregating so frontal rain-to-snow transitions
  // do not suffer Jensen's-inequality distortion from averaging warm rain and cold snow hours.
  let snowPrecipSum = 0;
  let snowFracMeanSum = 0;
  const hourlySnowFracs = new Array<number>(slice.length);
  for (let idx = 0; idx < slice.length; idx++) {
    const pt = slice[idx]!;
    const rh = clamp(hourlyRhPct[startIdx + idx] ?? 78, 10, 100);
    const sf = computeSnowFraction(computeWetBulbTempC(pt.tempC, rh));
    hourlySnowFracs[idx] = sf;
    snowPrecipSum += pt.precipMm * sf;
    snowFracMeanSum += sf;
  }

  const useSnowPrecipWeight = snowPrecipSum > 0;
  const usePrecipWeight = !useSnowPrecipWeight && precipMm > 0;
  let weightSum = 0;
  let tempSum = 0;
  let rhSum = 0;
  let windSum = 0;
  let temp700Sum = 0;
  let temp700WeightSum = 0;
  const windDirItems: Array<{ value: number; weight: number }> = [];

  for (let idx = 0; idx < slice.length; idx++) {
    const pt = slice[idx]!;
    const w = useSnowPrecipWeight
      ? pt.precipMm * hourlySnowFracs[idx]!
      : usePrecipWeight
        ? pt.precipMm
        : 1;
    weightSum += w;
    tempSum += pt.tempC * w;
    rhSum += (hourlyRhPct[startIdx + idx] ?? 78) * w;
    windSum += pt.windKph * w;
    const t700 = hourlyTemp700mbC[startIdx + idx];
    if (t700 !== null && t700 !== undefined && Number.isFinite(t700)) {
      temp700Sum += t700 * w;
      temp700WeightSum += w;
    }
    windDirItems.push({ value: pt.windDirDeg, weight: w });
  }

  const denom = weightSum > 0 ? weightSum : slice.length;
  const tempC = tempSum / denom;
  const temp700mbC =
    temp700WeightSum > 0 ? temp700Sum / temp700WeightSum : undefined;
  const rhPct = clamp(rhSum / denom, 10, 100);
  const windKph = Math.max(0, windSum / denom);
  const windDirDeg = weightedCircularMeanDeg(windDirItems);
  const snowFraction =
    precipMm > 0
      ? clamp(snowPrecipSum / precipMm, 0, 1)
      : clamp(snowFracMeanSum / slice.length, 0, 1);

  const mlOut = evaluateCirqueEdgeModel(
    {
      precipMm,
      precipSpreadMm,
      tempC,
      temp700mbC,
      rhPct,
      windKph,
      windDirDeg,
      aspectDeg: band.aspectDeg,
      slopeDeg: band.slopeDeg,
      elevationM: band.elevationM,
      horizonHours,
      snowFraction,
    },
    weights,
  );

  let physicsP10Cm = 0;
  let physicsP50Cm = 0;
  let physicsP90Cm = 0;
  for (const pt of slice) {
    physicsP10Cm += pt.snowP10Cm;
    physicsP50Cm += pt.snowfallCm;
    physicsP90Cm += pt.snowP90Cm;
  }

  const mlWeight = snowfallMlBlendWeight(precipMm);
  if (mlWeight <= 0) {
    return {
      p10Cm: roundTo(physicsP10Cm, 1),
      p50Cm: roundTo(physicsP50Cm, 1),
      p90Cm: roundTo(physicsP90Cm, 1),
      slrP50: mlOut.slrP50,
    };
  }
  if (mlWeight >= 1) {
    return {
      p10Cm: roundTo(mlOut.snowP10Cm, 1),
      p50Cm: roundTo(mlOut.snowP50Cm, 1),
      p90Cm: roundTo(mlOut.snowP90Cm, 1),
      slrP50: mlOut.slrP50,
    };
  }

  const lerpSnow = (physicsCm: number, mlCm: number) =>
    roundTo(physicsCm + (mlCm - physicsCm) * mlWeight, 1);
  const p50Cm = lerpSnow(physicsP50Cm, mlOut.snowP50Cm);
  return {
    p10Cm: roundTo(Math.min(p50Cm, lerpSnow(physicsP10Cm, mlOut.snowP10Cm)), 1),
    p50Cm,
    p90Cm: roundTo(Math.max(p50Cm, lerpSnow(physicsP90Cm, mlOut.snowP90Cm)), 1),
    slrP50: mlOut.slrP50,
  };
}

export function buildBandForecast(params: {
  band: ElevationBand;
  times: string[];
  models: RawModelSeries[];
  weightsByBucket: Record<"short" | "mid" | "extended", Map<string, number>>;
  gridElevM: number;
  modelAgreementPct: number;
  edgeModels?: RegionalEdgeModels;
  calibration?: OnlineCalibrationProfile;
  /** Snow line by source hour, taken from the mid band. */
  mountainSnowLineM?: ReadonlyMap<number, number>;
}): {
  forecast: BandForecast;
  snowLineBySourceHour: Map<number, number>;
  hours24: number;
  hours48: number;
  perModelTotals: Map<
    string,
    { snow24hCm: number; snow48hCm: number; snow7dCm: number }
  >;
} {
  const {
    band,
    times,
    models,
    weightsByBucket,
    gridElevM,
    modelAgreementPct,
    edgeModels,
    calibration,
    mountainSnowLineM,
  } = params;
  const snowLineBySourceHour = new Map<number, number>();
  const hourly: HourlyPoint[] = [];
  const hourlyRhPct: number[] = [];
  const hourlyTemp700mbC: Array<number | null> = [];
  const sourceHours: number[] = [];
  const perModelTotals = new Map<
    string,
    {
      snow24hCm: number;
      snow48hCm: number;
      snow7dCm: number;
      hours24: number;
      hours48: number;
      hours7d: number;
    }
  >();

  for (const m of models) {
    perModelTotals.set(m.spec.modelId, {
      snow24hCm: 0,
      snow48hCm: 0,
      snow7dCm: 0,
      hours24: 0,
      hours48: 0,
      hours7d: 0,
    });
  }

  let hasScour24h = false;
  let hasInversion24h = false;

  for (let i = 0; i < times.length; i++) {
    const time = times[i];
    const outputs: Array<{
      modelId: string;
      weight: number;
      out: BandHourModelOutput;
    }> = [];

    for (const model of models) {
      const out = computeModelHourForBand(model, i, gridElevM, band);
      if (!out) continue;
      if (i < 24) {
        if (out.scourFactor < 1 && out.snowfallCm > 0) hasScour24h = true;
        if (out.isInversion) hasInversion24h = true;
      }
      const weight = resolveModelWeightForHorizon(
        weightsByBucket,
        model.spec.modelId,
        model.spec.baseWeight,
        i + 1,
      );
      outputs.push({ modelId: model.spec.modelId, weight, out });

      const totals = perModelTotals.get(model.spec.modelId);
      if (totals && out.hasPrecip) {
        if (i < 24) {
          totals.snow24hCm += out.snowfallCm;
          totals.hours24 += 1;
        }
        if (i < 48) {
          totals.snow48hCm += out.snowfallCm;
          totals.hours48 += 1;
        }
        if (i < 168) {
          totals.snow7dCm += out.snowfallCm;
          totals.hours7d += 1;
        }
      }
    }

    if (outputs.length === 0) continue;

    // A model with no precipitation value has no vote on precipitation or snowfall
    const precipOutputs = outputs.filter((o) => o.out.hasPrecip);
    const snowStats = weightedMeanAndStd(
      precipOutputs.map((o) => ({ value: o.out.snowfallCm, weight: o.weight })),
    );
    const tempStats = weightedMeanAndStd(
      outputs.map((o) => ({ value: o.out.tempC, weight: o.weight })),
    );
    const apparentStats = weightedMeanAndStd(
      outputs.map((o) => ({ value: o.out.apparentTempC, weight: o.weight })),
    );
    const precipStats = weightedMeanAndStd(
      precipOutputs.map((o) => ({ value: o.out.precipMm, weight: o.weight })),
    );
    const windStats = weightedMeanAndStd(
      outputs.map((o) => ({ value: o.out.windKph, weight: o.weight })),
    );
    const gustStats = weightedMeanAndStd(
      outputs.map((o) => ({ value: o.out.windGustKph, weight: o.weight })),
    );
    const windDirMeanDeg = weightedCircularMeanDeg(
      outputs.map((o) => ({ value: o.out.windDirDeg, weight: o.weight })),
    );
    const freezingStats = weightedMeanAndStd(
      outputs.map((o) => ({ value: o.out.freezingLevelM, weight: o.weight })),
    );
    const snowLineStats = weightedMeanAndStd(
      outputs.map((o) => ({ value: o.out.snowLineM, weight: o.weight })),
    );
    const probStats = weightedMeanAndStd(
      outputs.map((o) => ({ value: o.out.precipProbPct, weight: o.weight })),
    );
    const cloudStats = weightedMeanAndStd(
      outputs.map((o) => ({ value: o.out.cloudCoverPct, weight: o.weight })),
    );
    const visStats = weightedMeanAndStd(
      outputs.map((o) => ({ value: o.out.visibilityM, weight: o.weight })),
    );
    const fracStats = weightedMeanAndStd(
      outputs.map((o) => ({ value: o.out.snowFraction, weight: o.weight })),
    );
    const rhStats = weightedMeanAndStd(
      outputs.map((o) => ({ value: o.out.rhPct, weight: o.weight })),
    );
    const temp700Items = outputs.flatMap((o) =>
      o.out.temp700mbC !== null
        ? [{ value: o.out.temp700mbC, weight: o.weight }]
        : [],
    );
    const temp700Mean =
      temp700Items.length > 0 ? weightedMeanAndStd(temp700Items).mean : null;

    const snowSlrItems = outputs
      .filter((o) => o.out.slr > 0)
      .map((o) => ({ value: o.out.slr, weight: o.weight }));
    const slr =
      snowSlrItems.length > 0
        ? roundTo(weightedMeanAndStd(snowSlrItems).mean, 1)
        : 0;

    const snowfallCm = roundTo(Math.max(0, snowStats.mean), 2);
    const hourRange = calibrateSnowRange(snowfallCm, snowStats.std, i + 1);
    const precipMm = roundTo(Math.max(0, precipStats.mean), 2);
    const tempC = roundTo(tempStats.mean, 1);
    const windKph = roundTo(Math.max(0, windStats.mean), 1);

    const snowQuality = classifySnowQuality({
      tempC,
      windKph,
      slr: slr || 10,
      snowCm: snowfallCm,
      precipMm,
      snowFraction: fracStats.mean,
    });

    // A snow line is one height for the whole mountain, so every band reports the mid band's
    const snowLineM =
      mountainSnowLineM?.get(i) ?? Math.round(Math.max(0, snowLineStats.mean));
    snowLineBySourceHour.set(i, snowLineM);

    hourly.push({
      time,
      tempC,
      apparentTempC: roundTo(apparentStats.mean, 1),
      precipMm,
      snowfallCm,
      snowP10Cm: hourRange.p10Cm,
      snowP90Cm: hourRange.p90Cm,
      slr,
      windKph,
      windGustKph: roundTo(Math.max(windKph, gustStats.mean), 1),
      windDirDeg: Math.round(windDirMeanDeg) % 360,
      freezingLevelM: Math.round(freezingStats.mean),
      snowLineM,
      precipProbPct: Math.round(clamp(probStats.mean, 0, 100)),
      cloudCoverPct: Math.round(clamp(cloudStats.mean, 0, 100)),
      visibilityM: Math.round(Math.max(100, visStats.mean)),
      snowQuality,
    });
    hourlyRhPct.push(clamp(rhStats.mean, 10, 100));
    hourlyTemp700mbC.push(temp700Mean);
    sourceHours.push(i);
  }

  // Hours missing from every model are absent from `hourly`, so count by source hour, not position
  const countWithin = (hours: number) =>
    sourceHours.filter((h) => h < hours).length;
  const hours24 = countWithin(24);
  const hours48 = countWithin(48);
  const hours168 = countWithin(168);
  const slice24 = hourly.slice(0, hours24);
  const slice48 = hourly.slice(0, hours48);
  const slice7d = hourly.slice(0, hours168);

  const getModelSpreadItems = (horizonHours: number, windowLength: number) => {
    const minCoverageHours = Math.ceil(Math.max(1, windowLength) * 0.85);
    const entries = models.flatMap((m) => {
      const totals = perModelTotals.get(m.spec.modelId);
      if (!totals) return [];
      const value =
        horizonHours <= 24
          ? totals.snow24hCm
          : horizonHours <= 48
            ? totals.snow48hCm
            : totals.snow7dCm;
      const validHours =
        horizonHours <= 24
          ? totals.hours24
          : horizonHours <= 48
            ? totals.hours48
            : totals.hours7d;
      return validHours > 0
        ? [
            {
              value,
              weight: resolveModelWeightForHorizon(
                weightsByBucket,
                m.spec.modelId,
                m.spec.baseWeight,
                horizonHours,
              ),
              validHours,
            },
          ]
        : [];
    });
    const fullCoverage = entries.filter(
      (entry) => entry.validHours >= minCoverageHours,
    );
    return fullCoverage.length > 0 ? fullCoverage : entries;
  };

  const computeHorizonRange = (hours: HourlyPoint[], horizonHours: number) => {
    const p50 = hours.reduce((s, p) => s + p.snowfallCm, 0);
    const spread = weightedMeanAndStd(
      getModelSpreadItems(horizonHours, hours.length),
    ).std;
    return calibrateSnowRange(p50, spread, horizonHours);
  };

  const activeMlShort = edgeModels?.shortHorizon.mlp
    ? edgeModels.shortHorizon
    : undefined;
  const activeMlMh = edgeModels?.multiHorizon.mlp
    ? edgeModels.multiHorizon
    : activeMlShort;

  const ml24 = activeMlShort
    ? evaluateMlWindow({
        hourly,
        hourlyRhPct,
        hourlyTemp700mbC,
        sourceHours,
        models,
        weightsByBucket,
        gridElevM,
        band,
        startIdx: 0,
        endIdx: hours24,
        horizonHours: 24,
        weights: activeMlShort,
      })
    : null;

  const rawSnow24h = ml24
    ? { p10Cm: ml24.p10Cm, p50Cm: ml24.p50Cm, p90Cm: ml24.p90Cm }
    : computeHorizonRange(slice24, 24);
  const snow24h = applyCalibratedSnowRange(rawSnow24h, calibration, 24);

  const rawMl48 = activeMlMh
    ? evaluateMlWindow({
        hourly,
        hourlyRhPct,
        hourlyTemp700mbC,
        sourceHours,
        models,
        weightsByBucket,
        gridElevM,
        band,
        startIdx: 0,
        endIdx: hours48,
        horizonHours: 48,
        weights: activeMlMh,
      })
    : null;

  const uncalibratedSnow48h = rawMl48
    ? { p10Cm: rawMl48.p10Cm, p50Cm: rawMl48.p50Cm, p90Cm: rawMl48.p90Cm }
    : computeHorizonRange(slice48, 48);
  const calSnow48h = applyCalibratedSnowRange(
    uncalibratedSnow48h,
    calibration,
    48,
  );
  const snow48h = (() => {
    const p50Cm = roundTo(Math.max(snow24h.p50Cm, calSnow48h.p50Cm), 1);
    const p10Cm = roundTo(
      Math.min(p50Cm, Math.max(snow24h.p10Cm, calSnow48h.p10Cm)),
      1,
    );
    const p90Cm = roundTo(Math.max(p50Cm, snow24h.p90Cm, calSnow48h.p90Cm), 1);
    return { p10Cm, p50Cm, p90Cm };
  })();

  const hasShortOverride =
    ml24 !== null || Boolean(calibration?.horizons.short.active);
  const snowOvernightCm = computeOvernightSnowCm(
    slice24,
    hasShortOverride ? snow24h.p50Cm : undefined,
  );

  const snow24Hours = slice24.filter((p) => p.snowfallCm > 0.05);
  const avgSlr24h =
    snow24Hours.length > 0
      ? roundTo(
          snow24Hours.reduce((s, p) => s + p.slr, 0) / snow24Hours.length,
          1,
        )
      : snow24h.p50Cm > 0 && ml24 && ml24.slrP50 > 0
        ? roundTo(ml24.slrP50, 1)
        : 0;

  const first = hourly[0];
  const currentTempC = first ? first.tempC : -5.0;
  const currentWindKph = first ? first.windKph : 15.0;
  const maxWind24h =
    slice24.length > 0
      ? Math.max(...slice24.map((p) => p.windKph))
      : currentWindKph;
  const precip24h = slice24.reduce((s, p) => s + p.precipMm, 0);
  const avgTemp24h =
    slice24.length > 0
      ? slice24.reduce((s, p) => s + p.tempC, 0) / slice24.length
      : currentTempC;
  const snowQuality = classifySnowQuality({
    tempC: avgTemp24h,
    windKph: maxWind24h,
    slr: avgSlr24h || 10,
    snowCm: snow24h.p50Cm,
    precipMm: precip24h,
    snowFraction:
      precip24h > 0
        ? clamp(snow24h.p50Cm / Math.max(0.5, precip24h * 0.9), 0, 1)
        : 1,
  });

  const powderScore = computePowderScore({
    snow24hCm: snow24h.p50Cm,
    snowOvernightCm,
    slr: avgSlr24h || 10,
    windKph: maxWind24h,
    tempC: avgTemp24h,
    snowQuality,
  });

  // Group hourly points by calendar date for up to 15-day extended summary
  const byDate = new Map<string, { startIdx: number; pts: HourlyPoint[] }>();
  for (let idx = 0; idx < hourly.length; idx++) {
    const pt = hourly[idx]!;
    const dateKey = pt.time.slice(0, 10);
    const entry = byDate.get(dateKey);
    if (entry) entry.pts.push(pt);
    else byDate.set(dateKey, { startIdx: idx, pts: [pt] });
  }
  const daily: DailySummary[] = [];
  let mlSnow7dCm = 0;
  let dayIdx = 0;
  for (const [date, entry] of byDate.entries()) {
    if (daily.length >= 15) break;
    const dayWeights = dayIdx === 0 ? activeMlShort : activeMlMh;
    const dayHorizonHours = (dayIdx + 1) * 24;
    const evaluateDayUntil = (endIdx: number) =>
      dayWeights
        ? evaluateMlWindow({
            hourly,
            hourlyRhPct,
            hourlyTemp700mbC,
            sourceHours,
            models,
            weightsByBucket,
            gridElevM,
            band,
            startIdx: entry.startIdx,
            endIdx,
            horizonHours: dayHorizonHours,
            weights: dayWeights,
          })
        : undefined;
    const dayEndIdx = entry.startIdx + entry.pts.length;
    const mlDay = evaluateDayUntil(dayEndIdx);
    const calibratedMlDay = mlDay
      ? applyCalibratedSnowRange(mlDay, calibration, dayHorizonHours)
      : undefined;
    // Day one starts now, not at midnight, so 168 hours end partway through an eighth date
    if (dayEndIdx <= hours168) {
      mlSnow7dCm += calibratedMlDay?.p50Cm ?? 0;
    } else if (entry.startIdx < hours168) {
      const partialDay = evaluateDayUntil(hours168);
      mlSnow7dCm += partialDay
        ? applyCalibratedSnowRange(partialDay, calibration, dayHorizonHours)
            .p50Cm
        : 0;
    }
    const daySummary = buildDailySummary(
      date,
      entry.pts,
      modelAgreementPct,
      dayIdx,
      calibratedMlDay,
    );
    if (!calibratedMlDay && calibration) {
      const calDaySnow = applyCalibratedSnowRange(
        daySummary.snow,
        calibration,
        dayHorizonHours,
      );
      const overnightSnowCm = computeOvernightSnowCm(
        entry.pts,
        calDaySnow.p50Cm,
      );
      daily.push({
        ...daySummary,
        snow: calDaySnow,
        overnightSnowCm,
        daytimeSnowCm: roundTo(
          Math.max(0, calDaySnow.p50Cm - overnightSnowCm),
          1,
        ),
        summary: buildDailySummaryText(
          calDaySnow.p50Cm,
          daySummary.snowQuality,
          daySummary.windMaxKph,
          daySummary.avgSlr,
        ),
      });
    } else {
      daily.push(daySummary);
    }
    dayIdx++;
  }

  const snow7d = (() => {
    const raw7d = activeMlShort
      ? (() => {
          const p50Cm = roundTo(Math.max(snow48h.p50Cm, mlSnow7dCm), 1);
          const spread7d = weightedMeanAndStd(
            getModelSpreadItems(168, slice7d.length),
          ).std;
          return calibrateSnowRange(p50Cm, spread7d, 168);
        })()
      : applyCalibratedSnowRange(
          computeHorizonRange(slice7d, 168),
          calibration,
          168,
        );
    const p50Cm = roundTo(Math.max(snow48h.p50Cm, raw7d.p50Cm), 1);
    return {
      p10Cm: roundTo(Math.min(p50Cm, Math.max(snow48h.p10Cm, raw7d.p10Cm)), 1),
      p50Cm,
      p90Cm: roundTo(Math.max(p50Cm, snow48h.p90Cm, raw7d.p90Cm), 1),
    };
  })();

  const microclimateNotes: string[] = [];
  if (band.key === "summit" && hasScour24h) {
    microclimateNotes.push(
      "Ridge wind-scour & leeward loading active (summit gusts > 55 kph).",
    );
  }
  if (hasInversion24h && (band.key === "base" || band.key === "summit")) {
    microclimateNotes.push("Cold-pool valley inversion lapse damping active.");
  }

  return {
    forecast: {
      band: band.key as ElevationBandKey,
      elevationM: band.elevationM,
      elevationFt: band.elevationFt,
      snowOvernightCm,
      snow24h,
      snow48h,
      snow7d,
      currentTempC,
      currentWindKph,
      avgSlr24h,
      snowQuality,
      powderScore,
      hourly,
      daily,
      hourlyHighlights: computeHourlyHighlights(hourly, {
        h24: hours24,
        h72: countWithin(72),
        h168: hours168,
      }),
      summerMetrics: computeSummerMetrics(slice24),
      ...(microclimateNotes.length > 0
        ? { microclimateNote: microclimateNotes.join(" ") }
        : {}),
    },
    hours24,
    hours48,
    perModelTotals,
    snowLineBySourceHour,
  };
}
