import {
  type BandForecast,
  type DailySummary,
  type ElevationBand,
  type HourlyHighlights,
  type HourlyPoint,
  type Resort,
  type StormBriefing,
} from "@cirque/contracts";
import {
  calibrateSnowRange,
  clamp,
  classifySnowQuality,
  computePowderScore,
  computeWindHoldRisk,
  roundTo,
} from "./physics";
import { computeModelHourForBandInto } from "./forecast-band";
import {
  type BandHourModelOutput,
  resolveModelWeightForHorizon,
  type RawModelSeries,
  weightedMeanAndStd,
  parseIsoHour,
  isOvernightHour,
  formatDayName,
} from "./forecast-models";

/**
 * Overnight share of a snow total. The ML total replaces the hourly sum, so the overnight hours are
 * scaled to it; otherwise "overnight" could exceed the total it is part of.
 */
export function computeOvernightSnowCm(
  points: HourlyPoint[],
  mlTotalCm: number | undefined,
): number {
  let overnightRaw = 0;
  let totalRaw = 0;
  for (let i = 0; i < points.length; i++) {
    const pt = points[i]!;
    totalRaw += pt.snowfallCm;
    if (isOvernightHour(parseIsoHour(pt.time))) {
      overnightRaw += pt.snowfallCm;
    }
  }
  const overnightCm = roundTo(overnightRaw, 1);
  if (mlTotalCm === undefined) return overnightCm;
  const totalCm = roundTo(totalRaw, 1);
  if (totalCm <= 0) return 0;
  return roundTo(Math.min(mlTotalCm, overnightCm * (mlTotalCm / totalCm)), 1);
}

/**
 * Share of a window's precipitation that falls as snow, from each hour's wet-bulb phase.
 * Never infer this from the snow total: a cautious snow median over heavy precipitation then looks
 * like rain, which marked cold storms as "mixed rain snow".
 */
export function meanSnowFraction(
  points: readonly HourlyPoint[],
  hourlyFractions: readonly number[],
  startIdx = 0,
): number {
  let precipSum = 0;
  let snowSum = 0;
  for (let i = 0; i < points.length; i++) {
    const precipMm = points[i]!.precipMm;
    precipSum += precipMm;
    snowSum += precipMm * (hourlyFractions[startIdx + i] ?? 1);
  }
  return precipSum > 0 ? clamp(snowSum / precipSum, 0, 1) : 1;
}

export function buildDailySummary(
  date: string,
  points: HourlyPoint[],
  modelAgreementPct: number,
  dayIndex: number,
  mlRange?: { p10Cm: number; p50Cm: number; p90Cm: number },
  snowFraction = 1,
): DailySummary {
  let snowRawSum = 0;
  let snowP10RawSum = 0;
  let snowP90RawSum = 0;
  let overnightRawSum = 0;
  let precipRawSum = 0;
  let tempMin = Number.POSITIVE_INFINITY;
  let tempMax = Number.NEGATIVE_INFINITY;
  let tempSum = 0;
  let windMax = Number.NEGATIVE_INFINITY;
  let gustMax = Number.NEGATIVE_INFINITY;
  let slrSum = 0;
  let slrCount = 0;
  let snowLineMin = Number.POSITIVE_INFINITY;
  let snowLineMax = Number.NEGATIVE_INFINITY;

  for (let i = 0; i < points.length; i++) {
    const pt = points[i]!;
    snowRawSum += pt.snowfallCm;
    snowP10RawSum += pt.snowP10Cm;
    snowP90RawSum += pt.snowP90Cm;
    if (isOvernightHour(parseIsoHour(pt.time))) {
      overnightRawSum += pt.snowfallCm;
    }
    precipRawSum += pt.precipMm;
    if (pt.tempC < tempMin) tempMin = pt.tempC;
    if (pt.tempC > tempMax) tempMax = pt.tempC;
    tempSum += pt.tempC;
    if (pt.windKph > windMax) windMax = pt.windKph;
    if (pt.windGustKph > gustMax) gustMax = pt.windGustKph;
    if (pt.snowfallCm > 0.05) {
      slrSum += pt.slr;
      slrCount += 1;
    }
    if (pt.snowLineM < snowLineMin) snowLineMin = pt.snowLineM;
    if (pt.snowLineM > snowLineMax) snowLineMax = pt.snowLineM;
  }

  const rawSnowTotal = roundTo(snowRawSum, 1);
  const snowP10Sum = roundTo(snowP10RawSum, 1);
  const snowP90Sum = roundTo(snowP90RawSum, 1);
  const calibrated =
    mlRange ??
    calibrateSnowRange(
      rawSnowTotal,
      Math.max(0.5, (snowP90Sum - snowP10Sum) / 2.2),
      (dayIndex + 1) * 24,
    );
  const snowTotal = calibrated.p50Cm;

  const rawOvernightCm = roundTo(overnightRawSum, 1);
  const overnightSnowCm =
    mlRange === undefined
      ? rawOvernightCm
      : rawSnowTotal <= 0
        ? 0
        : roundTo(Math.min(mlRange.p50Cm, rawOvernightCm * (mlRange.p50Cm / rawSnowTotal)), 1);
  const daytimeSnowCm = roundTo(Math.max(0, snowTotal - overnightSnowCm), 1);
  const precipMm = roundTo(precipRawSum, 1);
  const tempMinC = roundTo(tempMin, 1);
  const tempMaxC = roundTo(tempMax, 1);
  const windMaxKph = roundTo(windMax, 1);
  const gustMaxKph = roundTo(gustMax, 1);
  const avgSlr = slrCount > 0 ? roundTo(slrSum / slrCount, 1) : 0;
  const snowLineMinM = Math.round(snowLineMin);
  const snowLineMaxM = Math.round(snowLineMax);
  const avgTempC = tempSum / Math.max(1, points.length);
  const snowQuality = classifySnowQuality({
    tempC: avgTempC,
    windKph: windMaxKph,
    slr: avgSlr || 10,
    snowCm: snowTotal,
    precipMm,
    snowFraction,
  });

  const confidencePct = Math.round(
    clamp(modelAgreementPct - dayIndex * 4, 38, 96),
  );
  const powderScore = computePowderScore({
    snow24hCm: snowTotal,
    snowOvernightCm: overnightSnowCm,
    slr: avgSlr || 10,
    windKph: windMaxKph,
    tempC: avgTempC,
    snowQuality,
  });

  const summary = buildDailySummaryText(
    snowTotal,
    snowQuality,
    windMaxKph,
    avgSlr,
  );

  return {
    date,
    dayName: formatDayName(date),
    snow: calibrated,
    overnightSnowCm,
    daytimeSnowCm,
    precipMm,
    tempMinC,
    tempMaxC,
    windMaxKph,
    gustMaxKph,
    avgSlr,
    snowLineMinM,
    snowLineMaxM,
    snowQuality,
    confidencePct,
    powderScore,
    summary,
  };
}

const EN_US_INTEGER_FORMAT = new Intl.NumberFormat("en-US");

const SNOW_QUALITY_LABELS: Record<HourlyPoint["snowQuality"], string> = {
  blower: "blower",
  dry_powder: "dry powder",
  packed_powder: "packed powder",
  wet_heavy: "wet heavy",
  wind_affected: "wind affected",
  mixed_rain_snow: "mixed rain snow",
  dry: "dry",
};

function formatSnowQualityLabel(quality: HourlyPoint["snowQuality"]): string {
  return SNOW_QUALITY_LABELS[quality] ?? quality.replaceAll("_", " ");
}

export function buildDailySummaryText(
  snowCm: number,
  quality: HourlyPoint["snowQuality"],
  windMaxKph: number,
  avgSlr: number,
): string {
  if (snowCm < 1.0) {
    return windMaxKph >= 45
      ? "Dry alpine skies with brisk ridge gusts."
      : "Dry, settled mountain weather with good visibility.";
  }
  const qualityLabel = formatSnowQualityLabel(quality);
  const slrNote = avgSlr >= 12 ? ` (${avgSlr}:1 SLR)` : "";
  const windNote =
    windMaxKph >= 50
      ? "with strong ridge gusts."
      : windMaxKph >= 30
        ? "with moderate alpine winds."
        : "with light mountain winds.";
  return `${roundTo(snowCm, 1)} cm of ${qualityLabel}${slrNote} ${windNote}`;
}

/**
 * `windowCounts` gives how many leading points fall inside 24h/72h/7d; it only differs from the
 * defaults when upstream hours are missing.
 */
export function computeHourlyHighlights(
  hourly: HourlyPoint[],
  windowCounts: { h24: number; h72: number; h168: number } = {
    h24: 24,
    h72: 72,
    h168: 168,
  },
): HourlyHighlights {
  const windowLen = Math.min(hourly.length, windowCounts.h168);
  if (windowLen === 0) {
    return {
      peakSnowHour: null,
      peakGustHour: null,
      minTempC: 0,
      maxTempC: 0,
      minSnowLineM: null,
      maxSnowLineM: null,
      total24hSnowCm: 0,
      total72hSnowCm: 0,
      total7dSnowCm: 0,
    };
  }

  let peakSnow: HourlyPoint | null = null;
  let peakGust: HourlyPoint | null = null;
  const firstPt = hourly[0]!;
  let minTempC = firstPt.tempC;
  let maxTempC = firstPt.tempC;
  let minSnowLineM = firstPt.snowLineM;
  let maxSnowLineM = firstPt.snowLineM;
  let total24hSnowCm = 0;
  let total72hSnowCm = 0;
  let total7dSnowCm = 0;

  for (let i = 0; i < windowLen; i++) {
    const pt = hourly[i]!;
    if (
      pt.snowfallCm > 0 &&
      (!peakSnow || pt.snowfallCm > peakSnow.snowfallCm)
    ) {
      peakSnow = pt;
    }
    if (
      pt.windGustKph > 0 &&
      (!peakGust || pt.windGustKph > peakGust.windGustKph)
    ) {
      peakGust = pt;
    }
    if (pt.tempC < minTempC) minTempC = pt.tempC;
    if (pt.tempC > maxTempC) maxTempC = pt.tempC;
    if (pt.snowLineM < minSnowLineM) minSnowLineM = pt.snowLineM;
    if (pt.snowLineM > maxSnowLineM) maxSnowLineM = pt.snowLineM;

    if (i < windowCounts.h24) total24hSnowCm += pt.snowfallCm;
    if (i < windowCounts.h72) total72hSnowCm += pt.snowfallCm;
    total7dSnowCm += pt.snowfallCm;
  }

  return {
    peakSnowHour: peakSnow
      ? {
          time: peakSnow.time,
          snowfallCm: peakSnow.snowfallCm,
          slr: peakSnow.slr,
        }
      : null,
    peakGustHour: peakGust
      ? {
          time: peakGust.time,
          windGustKph: peakGust.windGustKph,
          windKph: peakGust.windKph,
        }
      : null,
    minTempC: roundTo(minTempC, 1),
    maxTempC: roundTo(maxTempC, 1),
    minSnowLineM: Math.round(minSnowLineM),
    maxSnowLineM: Math.round(maxSnowLineM),
    total24hSnowCm: roundTo(total24hSnowCm, 1),
    total72hSnowCm: roundTo(total72hSnowCm, 1),
    total7dSnowCm: roundTo(total7dSnowCm, 1),
  };
}

export function computeModelAgreementPctFromTotals(
  totals: Array<{ value: number; weight: number }>,
): number {
  const { mean, std } = weightedMeanAndStd(totals);
  if (mean < 1.0) {
    return Math.round(clamp(92 - std * 8, 70, 96));
  }
  const cv = std / Math.max(mean, 1.0);
  return Math.round(clamp(96 - cv * 48, 48, 96));
}

export function computeModelAgreementPct(
  models: RawModelSeries[],
  weightsByBucket: Record<"short" | "mid" | "extended", Map<string, number>>,
  midBand: ElevationBand,
  gridElevM: number,
  horizonHours: number,
): number {
  const totals: Array<{ value: number; weight: number }> = [];
  const scratch: BandHourModelOutput = {
    snowfallCm: 0,
    precipMm: 0,
    tempC: 0,
    rhPct: 0,
    apparentTempC: 0,
    slr: 0,
    windKph: 0,
    windGustKph: 0,
    windDirDeg: 0,
    freezingLevelM: 0,
    snowLineM: 0,
    precipProbPct: 0,
    cloudCoverPct: 0,
    visibilityM: 0,
    snowFraction: 0,
    isInversion: false,
    scourFactor: 1,
    hasPrecip: false,
    temp700mbC: null,
  };
  for (let mIdx = 0; mIdx < models.length; mIdx++) {
    const m = models[mIdx]!;
    let sum = 0;
    let validHours = 0;
    const count = Math.min(horizonHours, m.tempC.length);
    for (let i = 0; i < count; i++) {
      if (!computeModelHourForBandInto(m, i, gridElevM, midBand, scratch) || !scratch.hasPrecip) {
        continue;
      }
      sum += scratch.snowfallCm;
      validHours += 1;
    }
    if (validHours > 0) {
      totals.push({
        value: sum,
        weight: resolveModelWeightForHorizon(
          weightsByBucket,
          m.spec.modelId,
          m.spec.baseWeight,
          horizonHours,
        ),
      });
    }
  }
  return computeModelAgreementPctFromTotals(totals);
}

function findBestWindow(hourly: HourlyPoint[], maxLength: number): string {
  const windowHours = Math.min(hourly.length, maxLength);
  if (windowHours < 4) return "Next 24h";
  const span = Math.min(6, windowHours);
  let windowSum = 0;
  for (let j = 0; j < span; j++) {
    windowSum += hourly[j]!.snowfallCm;
  }
  let bestSum = windowSum;
  let bestStart = 0;
  const lastStart = windowHours - span;
  for (let i = 1; i <= lastStart; i++) {
    windowSum += hourly[i + span - 1]!.snowfallCm - hourly[i - 1]!.snowfallCm;
    if (windowSum > bestSum + 1e-12) {
      // Re-sum the 6-element window on candidate improvement to keep tie-breaking exact
      let exactSum = 0;
      for (let j = 0; j < span; j++) {
        exactSum += hourly[i + j]!.snowfallCm;
      }
      windowSum = exactSum;
      if (exactSum > bestSum) {
        bestSum = exactSum;
        bestStart = i;
      }
    }
  }
  if (bestSum < 1.0) {
    return "Clear groomer window through tomorrow morning";
  }
  const startPt = hourly[bestStart];
  const endPt = hourly[Math.min(windowHours - 1, bestStart + span - 1)];
  if (!startPt || !endPt) return "Next 24h";
  const day = formatDayName(startPt.time.slice(0, 10));
  const startHr = startPt.time.slice(11, 16);
  const endHr = endPt.time.slice(11, 16);
  return `${day} ${startHr} – ${endHr}`;
}

export function buildBriefing(params: {
  resort: Resort;
  mid: BandForecast;
  summit: BandForecast;
  hours24: number;
  hours48: number;
  modelAgreementPct: number;
}): StormBriefing {
  const { resort, mid, summit, hours24, hours48, modelAgreementPct } = params;
  const summitCount = Math.min(hours24, summit.hourly.length);
  let maxSummitWind = summitCount > 0 ? Number.NEGATIVE_INFINITY : summit.currentWindKph;
  let maxSummitGust = summitCount > 0 ? Number.NEGATIVE_INFINITY : summit.currentWindKph * 1.4;
  for (let i = 0; i < summitCount; i++) {
    const pt = summit.hourly[i]!;
    if (pt.windKph > maxSummitWind) maxSummitWind = pt.windKph;
    if (pt.windGustKph > maxSummitGust) maxSummitGust = pt.windGustKph;
  }
  const windHoldRisk = computeWindHoldRisk(maxSummitWind, maxSummitGust);
  const snow24 = roundTo(mid.snow24h.p50Cm, 0);
  const powderDayAlert = mid.snow24h.p50Cm >= 12 || mid.powderScore >= 7.5;
  const bestWindow = findBestWindow(mid.hourly, hours48);

  const qualityLabel = formatSnowQualityLabel(mid.snowQuality);
  const headline =
    snow24 >= 2
      ? `${roundTo(mid.snow24h.p50Cm, 1)} cm of ${qualityLabel} targeting ${resort.bands.mid.label} over the next 24h.`
      : `Dry alpine conditions at ${resort.bands.mid.label} with ${roundTo(mid.snow7d.p50Cm, 1)} cm in the 7-day outlook.`;

  const slrNote =
    mid.avgSlr24h >= 8
      ? `${mid.avgSlr24h}:1 SLR ${qualityLabel}`
      : "Settled pack with dry surface snow";
  // The same hour the snow line cards show
  const snowLineM =
    mid.hourly[0]?.snowLineM ??
    (mid.daily[0] !== undefined
      ? Math.round((mid.daily[0].snowLineMinM + mid.daily[0].snowLineMaxM) / 2)
      : resort.bands.base.elevationM);
  const windScourNote =
    maxSummitGust > 55
      ? " Ridge wind-scour/leeward loading expected above treeline."
      : "";
  const snowQualityNote = `${slrNote}; snow line near ${EN_US_INTEGER_FORMAT.format(snowLineM)} m with ${windHoldRisk} ridge wind hold risk.${windScourNote}`;

  return {
    headline,
    powderDayAlert,
    bestWindow,
    snowQualityNote,
    windHoldRisk,
    modelAgreementPct,
  };
}
