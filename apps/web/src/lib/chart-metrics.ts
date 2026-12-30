import { type ForecastHorizon, formatResortTime, getHorizonHours } from "@/lib/hourly";
import {
  type UnitSystem,
  cToF,
  cmToIn,
  formatElevation,
  kphToMph,
  mToFt,
  mmToIn,
} from "@/lib/units";
import type {
  DailySummary,
  ElevationBandKey,
  ForecastResponse,
  HourlyPoint,
} from "@cirque/contracts";

export const BAND_ORDER: readonly ElevationBandKey[] = ["base", "mid", "summit"];

export const BAND_LABELS: Record<ElevationBandKey, string> = {
  base: "Base",
  mid: "Mid",
  summit: "Summit",
};

const WIND_HOLD_THRESHOLD_KPH = 56;
const WEEKDAY_HOUR_AXIS_OPTIONS: Intl.DateTimeFormatOptions = {
  weekday: "short",
  hour: "numeric",
};

export function roundMetric(n: number, decimals = 1): number {
  const factor = 10 ** decimals;
  return Math.round(n * factor) / factor;
}

export function formatHourAxisLabel(isoTime: string, timezone: string, index: number): string {
  try {
    return formatResortTime(isoTime, timezone, WEEKDAY_HOUR_AXIS_OPTIONS);
  } catch {
    return `${index}h`;
  }
}

export interface AtmosphericDatum {
  label: string;
  temp: number;
  apparentTemp: number;
  wind: number;
  windGust: number;
  rawTempC: number;
  rawApparentTempC: number;
  rawWindKph: number;
  rawWindGustKph: number;
  freezingLevelM: number;
  snowLineM: number;
}

export interface AtmosphericStats {
  minTempC: number;
  maxTempC: number;
  minApparentTempC: number;
  coldestLabel: string | null;
  peakGustKph: number;
  peakGustLabel: string | null;
  minFreezeM: number;
  maxFreezeM: number;
  minSnowLineM: number;
  maxSnowLineM: number;
  freezingHours: number;
  windHoldHours: number;
  snowLineCrossesBand: boolean;
}

export interface AtmosphericSeriesResult {
  data: AtmosphericDatum[];
  stats: AtmosphericStats;
  tempDomain: [number, number];
  windDomain: [number, number];
}

/**
 * Single-pass builder for the 48h atmospheric chart, precomputing summary statistics,
 * Y-axis domains, wind-hold exposure hours, sub-freezing persistence, and snow-line crossings.
 */
export function buildAtmosphericSeries(
  hourly: readonly HourlyPoint[],
  bandElevationM: number,
  timezone: string,
  unit: UnitSystem,
): AtmosphericSeriesResult {
  const count = Math.min(48, hourly.length);
  const freezingThreshold = unit === "imperial" ? 32 : 0;
  const windHoldThreshold = unit === "imperial" ? 35 : WIND_HOLD_THRESHOLD_KPH;
  const isImperial = unit === "imperial";

  if (count === 0) {
    return {
      data: [],
      stats: {
        minTempC: 0,
        maxTempC: 0,
        minApparentTempC: 0,
        coldestLabel: null,
        peakGustKph: 0,
        peakGustLabel: null,
        minFreezeM: bandElevationM,
        maxFreezeM: bandElevationM,
        minSnowLineM: bandElevationM,
        maxSnowLineM: bandElevationM,
        freezingHours: 0,
        windHoldHours: 0,
        snowLineCrossesBand: false,
      },
      tempDomain: [freezingThreshold - 4, freezingThreshold + 4],
      windDomain: [0, windHoldThreshold + 6],
    };
  }

  const data = new Array<AtmosphericDatum>(count);
  let minTempC = Number.POSITIVE_INFINITY;
  let maxTempC = Number.NEGATIVE_INFINITY;
  let minApparentTempC = Number.POSITIVE_INFINITY;
  let coldestLabel: string | null = null;
  let peakGustKph = Number.NEGATIVE_INFINITY;
  let peakGustLabel: string | null = null;
  let minFreezeM = Number.POSITIVE_INFINITY;
  let maxFreezeM = Number.NEGATIVE_INFINITY;
  let minSnowLineM = Number.POSITIVE_INFINITY;
  let maxSnowLineM = Number.NEGATIVE_INFINITY;
  let minPlotTemp = freezingThreshold;
  let maxPlotTemp = freezingThreshold;
  let maxPlotGust = 0;
  let freezingHours = 0;
  let windHoldHours = 0;

  for (let idx = 0; idx < count; idx++) {
    const h = hourly[idx]!;
    const label = formatHourAxisLabel(h.time, timezone, idx);
    const temp = roundMetric(isImperial ? cToF(h.tempC) : h.tempC, 1);
    const apparentTemp = roundMetric(isImperial ? cToF(h.apparentTempC) : h.apparentTempC, 1);
    const wind = roundMetric(isImperial ? kphToMph(h.windKph) : h.windKph, 1);
    const windGust = roundMetric(isImperial ? kphToMph(h.windGustKph) : h.windGustKph, 1);

    data[idx] = {
      label,
      temp,
      apparentTemp,
      wind,
      windGust,
      rawTempC: h.tempC,
      rawApparentTempC: h.apparentTempC,
      rawWindKph: h.windKph,
      rawWindGustKph: h.windGustKph,
      freezingLevelM: h.freezingLevelM,
      snowLineM: h.snowLineM,
    };

    if (h.tempC < minTempC) minTempC = h.tempC;
    if (h.tempC > maxTempC) maxTempC = h.tempC;
    if (h.apparentTempC < minApparentTempC) {
      minApparentTempC = h.apparentTempC;
      coldestLabel = label;
    }
    if (h.windGustKph > peakGustKph) {
      peakGustKph = h.windGustKph;
      peakGustLabel = label;
    }
    if (h.freezingLevelM < minFreezeM) minFreezeM = h.freezingLevelM;
    if (h.freezingLevelM > maxFreezeM) maxFreezeM = h.freezingLevelM;
    if (h.snowLineM < minSnowLineM) minSnowLineM = h.snowLineM;
    if (h.snowLineM > maxSnowLineM) maxSnowLineM = h.snowLineM;
    if (h.tempC <= 0) freezingHours += 1;
    if (h.windGustKph >= WIND_HOLD_THRESHOLD_KPH) windHoldHours += 1;

    const lowerPlot = temp < apparentTemp ? temp : apparentTemp;
    const upperPlot = temp > apparentTemp ? temp : apparentTemp;
    if (lowerPlot < minPlotTemp) minPlotTemp = lowerPlot;
    if (upperPlot > maxPlotTemp) maxPlotTemp = upperPlot;
    if (windGust > maxPlotGust) maxPlotGust = windGust;
  }

  return {
    data,
    stats: {
      minTempC,
      maxTempC,
      minApparentTempC,
      coldestLabel,
      peakGustKph,
      peakGustLabel,
      minFreezeM,
      maxFreezeM,
      minSnowLineM,
      maxSnowLineM,
      freezingHours,
      windHoldHours,
      snowLineCrossesBand: minSnowLineM <= bandElevationM && maxSnowLineM > bandElevationM,
    },
    tempDomain: [Math.floor(minPlotTemp - 4), Math.ceil(maxPlotTemp + 4)],
    windDomain: [0, Math.max(Math.ceil(maxPlotGust + 5), windHoldThreshold + 6)],
  };
}

export type SnowfallChartWindow = ForecastHorizon | "daily";

export interface SnowfallChartDatum {
  label: string;
  p10: number;
  p50: number;
  p90: number;
  spread: number;
  cumulative: number;
  snowLine: number;
}

export type SnowLineBandStatus = "below" | "crosses" | "above" | "none";

export interface SnowfallSeriesResult {
  data: SnowfallChartDatum[];
  totalCumulative: number;
  peakPoint: SnowfallChartDatum | null;
  measurablePeriods: number;
  minSnowLine: number | null;
  maxSnowLine: number | null;
}

/** Classifies how the forecast snow-line span relates to the selected elevation band. */
export function describeSnowLineStatus(
  minSnowLine: number | null,
  maxSnowLine: number | null,
  bandElevation: number,
): SnowLineBandStatus {
  if (minSnowLine === null || maxSnowLine === null) return "none";
  if (maxSnowLine <= bandElevation) return "below";
  if (minSnowLine > bandElevation) return "above";
  return "crosses";
}

/**
 * Single-pass builder for the snowfall & snow-line trajectory chart across hourly horizons
 * or multi-day daily summaries, tracking cumulative snowfall, peak period, and snow-line bounds.
 */
export function buildSnowfallSeries(
  hourly: readonly HourlyPoint[],
  daily: readonly DailySummary[],
  windowMode: SnowfallChartWindow,
  timezone: string,
  unit: UnitSystem,
): SnowfallSeriesResult {
  const isImperial = unit === "imperial";
  const snowDecimals = isImperial ? 2 : 1;
  const convertSnow = (cm: number) => roundMetric(isImperial ? cmToIn(cm) : cm, snowDecimals);
  const convertElev = (m: number) => Math.round(isImperial ? mToFt(m) : m);

  if (windowMode !== "daily") {
    const count = Math.min(getHorizonHours(windowMode), hourly.length);
    const data = new Array<SnowfallChartDatum>(count);
    let runningCm = 0;
    let peakPoint: SnowfallChartDatum | null = null;
    let measurablePeriods = 0;
    let minSnowLine = Number.POSITIVE_INFINITY;
    let maxSnowLine = Number.NEGATIVE_INFINITY;

    for (let idx = 0; idx < count; idx++) {
      const h = hourly[idx]!;
      const p10 = convertSnow(h.snowP10Cm);
      const p50 = convertSnow(h.snowfallCm);
      const p90 = convertSnow(h.snowP90Cm);
      const snowLine = convertElev(h.snowLineM);
      runningCm += h.snowfallCm;
      const datum: SnowfallChartDatum = {
        label: formatHourAxisLabel(h.time, timezone, idx),
        p10,
        p50,
        p90,
        spread: roundMetric(Math.max(0, p90 - p10), 2),
        cumulative: convertSnow(runningCm),
        snowLine,
      };
      data[idx] = datum;
      if (p50 > 0) {
        measurablePeriods += 1;
        if (!peakPoint || p50 > peakPoint.p50) {
          peakPoint = datum;
        }
      }
      if (snowLine < minSnowLine) minSnowLine = snowLine;
      if (snowLine > maxSnowLine) maxSnowLine = snowLine;
    }

    return {
      data,
      totalCumulative: count > 0 ? data[count - 1]!.cumulative : 0,
      peakPoint,
      measurablePeriods,
      minSnowLine: count > 0 ? minSnowLine : null,
      maxSnowLine: count > 0 ? maxSnowLine : null,
    };
  }

  const count = daily.length;
  const data = new Array<SnowfallChartDatum>(count);
  let runningDailyCm = 0;
  let peakPoint: SnowfallChartDatum | null = null;
  let measurablePeriods = 0;
  let minSnowLine = Number.POSITIVE_INFINITY;
  let maxSnowLine = Number.NEGATIVE_INFINITY;

  for (let idx = 0; idx < count; idx++) {
    const d = daily[idx]!;
    const p10 = convertSnow(d.snow.p10Cm);
    const p50 = convertSnow(d.snow.p50Cm);
    const p90 = convertSnow(d.snow.p90Cm);
    const snowLine = convertElev((d.snowLineMinM + d.snowLineMaxM) / 2);
    const minLine = convertElev(d.snowLineMinM);
    const maxLine = convertElev(d.snowLineMaxM);
    runningDailyCm += d.snow.p50Cm;
    const datum: SnowfallChartDatum = {
      label: d.dayName,
      p10,
      p50,
      p90,
      spread: roundMetric(Math.max(0, p90 - p10), 2),
      cumulative: convertSnow(runningDailyCm),
      snowLine,
    };
    data[idx] = datum;
    if (p50 > 0) {
      measurablePeriods += 1;
      if (!peakPoint || p50 > peakPoint.p50) {
        peakPoint = datum;
      }
    }
    if (minLine < minSnowLine) minSnowLine = minLine;
    if (maxLine > maxSnowLine) maxSnowLine = maxLine;
  }

  return {
    data,
    totalCumulative: count > 0 ? data[count - 1]!.cumulative : 0,
    peakPoint,
    measurablePeriods,
    minSnowLine: count > 0 ? minSnowLine : null,
    maxSnowLine: count > 0 ? maxSnowLine : null,
  };
}

export interface BandBarDatum {
  bandKey: ElevationBandKey;
  bandLabel: string;
  elevationLabel: string;
  snow24h: number;
  snow48h: number;
  snow7d: number;
  raw24hCm: number;
  raw48hCm: number;
  raw7dCm: number;
}

export function buildElevationBandSeries(
  bands: ForecastResponse["bands"],
  unit: UnitSystem,
): {
  bandData: BandBarDatum[];
  summit24hBonusCm: number;
  summit7dBonusCm: number;
  orographicRatio7d: number | null;
} {
  const isImperial = unit === "imperial";
  const convertSnow = (cm: number) => roundMetric(isImperial ? cmToIn(cm) : cm, isImperial ? 1 : 0);

  const bandData = BAND_ORDER.map((bandKey) => {
    const b = bands[bandKey];
    return {
      bandKey,
      bandLabel: BAND_LABELS[bandKey],
      elevationLabel: formatElevation(b.elevationM, unit, b.elevationFt),
      snow24h: convertSnow(b.snow24h.p50Cm),
      snow48h: convertSnow(b.snow48h.p50Cm),
      snow7d: convertSnow(b.snow7d.p50Cm),
      raw24hCm: b.snow24h.p50Cm,
      raw48hCm: b.snow48h.p50Cm,
      raw7dCm: b.snow7d.p50Cm,
    };
  });

  const summit24hBonusCm = Math.max(0, bands.summit.snow24h.p50Cm - bands.base.snow24h.p50Cm);
  const summit7dBonusCm = Math.max(0, bands.summit.snow7d.p50Cm - bands.base.snow7d.p50Cm);
  const orographicRatio7d =
    bands.base.snow7d.p50Cm >= 2 && bands.summit.snow7d.p50Cm > bands.base.snow7d.p50Cm
      ? roundMetric(bands.summit.snow7d.p50Cm / bands.base.snow7d.p50Cm, 1)
      : null;
  return { bandData, summit24hBonusCm, summit7dBonusCm, orographicRatio7d };
}

export type DensityQualityTier = "Blower" | "Dry Powder" | "Balanced" | "Dense";

export interface DensityDatum {
  label: string;
  precip: number;
  slr: number | null;
  rawPrecipMm: number;
  rawSlr: number;
  rawSnowCm: number;
}

export function buildDensitySeries(
  hourly: readonly HourlyPoint[],
  timezone: string,
  unit: UnitSystem,
): {
  densityData: DensityDatum[];
  totalSweMm: number;
  slrDomainMax: number;
  peakSlr: number | null;
  peakSlrLabel: string | null;
  wettestHourMm: number;
  wettestHourLabel: string | null;
  densityTier: DensityQualityTier | null;
} {
  const count = Math.min(48, hourly.length);
  const isImperial = unit === "imperial";
  const densityData = new Array<DensityDatum>(count);
  let totalSweMm = 0;
  let maxSlr = 0;
  let peakSlr: number | null = null;
  let peakSlrLabel: string | null = null;
  let wettestHourMm = 0;
  let wettestHourLabel: string | null = null;
  let slrWeightedSum = 0;
  let slrWeightTotal = 0;

  for (let idx = 0; idx < count; idx++) {
    const h = hourly[idx]!;
    const label = formatHourAxisLabel(h.time, timezone, idx);
    const slr = h.slr > 0 ? roundMetric(h.slr, 1) : null;
    if (slr !== null) {
      if (slr > maxSlr) maxSlr = slr;
      if (peakSlr === null || slr > peakSlr) {
        peakSlr = slr;
        peakSlrLabel = label;
      }
      const weight = h.snowfallCm > 0 ? h.snowfallCm : 1;
      slrWeightedSum += h.slr * weight;
      slrWeightTotal += weight;
    }
    if (h.precipMm > wettestHourMm) {
      wettestHourMm = h.precipMm;
      wettestHourLabel = label;
    }
    totalSweMm += h.precipMm;
    densityData[idx] = {
      label,
      precip: roundMetric(isImperial ? mmToIn(h.precipMm) : h.precipMm, isImperial ? 2 : 1),
      slr,
      rawPrecipMm: h.precipMm,
      rawSlr: h.slr,
      rawSnowCm: h.snowfallCm,
    };
  }

  let densityTier: DensityQualityTier | null = null;
  if (slrWeightTotal > 0) {
    const avgSlr = slrWeightedSum / slrWeightTotal;
    if (avgSlr >= 15) densityTier = "Blower";
    else if (avgSlr >= 12) densityTier = "Dry Powder";
    else if (avgSlr >= 9) densityTier = "Balanced";
    else densityTier = "Dense";
  }

  return {
    densityData,
    totalSweMm,
    slrDomainMax: Math.max(20, Math.ceil(maxSlr + 2)),
    peakSlr,
    peakSlrLabel,
    wettestHourMm,
    wettestHourLabel,
    densityTier,
  };
}
