import {
  type ForecastHorizon,
  formatHourShort,
  formatHourWithDay,
  getLocalDateKey,
} from "@/lib/hourly";
import type {
  ElevationBandKey,
  ForecastResponse,
  HourlyPoint,
  Resort,
  SnowQuality,
  SnowRange,
} from "@cirque/contracts";

const BAND_ORDER: readonly ElevationBandKey[] = ["base", "mid", "summit"];

/** Minimum hourly snowfall (cm/hr) considered active snow for storm-wave clustering. */
const ACTIVE_SNOW_THRESHOLD_CM_HR = 0.4;
/** Maximum consecutive quiet hours bridged inside a single storm wave. */
const MAX_BRIDGE_GAP_HOURS = 2;
/** Minimum total wave accumulation (cm) required to surface a storm wave pill. */
const MIN_WAVE_TOTAL_CM = 2.0;

export type BandPhaseStatus = "snow" | "snow-line" | "mix-risk";

export interface ElevationBandBreakdownItem {
  bandKey: ElevationBandKey;
  label: string;
  elevationM: number;
  elevationFt: number;
  snow24h: SnowRange;
  snow7d: SnowRange;
  currentTempC: number;
  currentWindKph: number;
  avgSlr24h: number;
  snowQuality: SnowQuality;
  /** Width percentage (0–100) scaled against the highest 24h p50 across the three bands. */
  relativeSnow24hPct: number;
  phaseStatus: BandPhaseStatus;
  /** Positive when the band sits above the snow line, negative when below. */
  snowLineDeltaM: number;
}

export interface StormWave {
  id: string;
  /** 1-based display index among upcoming waves. */
  index: number;
  startIndex: number;
  endIndex: number;
  peakIndex: number;
  startTime: string;
  endTime: string;
  peakTime: string;
  durationHours: number;
  totalSnowCm: number;
  totalP10Cm: number;
  totalP90Cm: number;
  peakRateCmHr: number;
  avgSlr: number;
  maxGustKph: number;
  minSnowLineM: number;
  maxSnowLineM: number;
  requiredHorizon: ForecastHorizon;
  windowLabel: string;
}

function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

function resolveRequiredHorizon(endIndex: number): ForecastHorizon {
  if (endIndex < 24) return "24h";
  if (endIndex < 48) return "48h";
  if (endIndex < 72) return "72h";
  return "7d";
}

const TOP_OF_HOUR_RE = /:00\b/;

function formatWaveWindowLabel(
  startTime: string,
  endTime: string,
  timezone: string,
  firstDateKey: string | null,
): string {
  const startDate = getLocalDateKey(startTime, timezone);
  const endDate = getLocalDateKey(endTime, timezone);

  const startLabel =
    firstDateKey && startDate === firstDateKey
      ? `Today ${formatHourShort(startTime, timezone)}`
      : formatHourWithDay(startTime, timezone).replace(TOP_OF_HOUR_RE, "");

  if (startTime === endTime) {
    return startLabel;
  }

  const endLabel =
    endDate === startDate
      ? formatHourShort(endTime, timezone)
      : formatHourWithDay(endTime, timezone).replace(TOP_OF_HOUR_RE, "");

  return `${startLabel} – ${endLabel}`;
}

/**
 * Extracts discrete snowfall waves from an hourly forecast sequence, bridging brief
 * <=2-hour lulls and filtering out trace flurries under 2 cm total.
 */
export function extractStormWaves(
  hourly: readonly HourlyPoint[],
  timezone: string,
  maxWaves = 3,
): StormWave[] {
  if (hourly.length === 0 || maxWaves <= 0) {
    return [];
  }

  const firstDateKey = hourly[0] ? getLocalDateKey(hourly[0].time, timezone) : null;
  const waves: StormWave[] = [];

  const finalizeSegment = (start: number, end: number): void => {
    let totalSnowCm = 0;
    let totalP10Cm = 0;
    let totalP90Cm = 0;
    let peakIndex = start;
    let peakRateCmHr = -1;
    let weightedSlrSum = 0;
    let maxGustKph = 0;
    let minSnowLineM = Number.POSITIVE_INFINITY;
    let maxSnowLineM = Number.NEGATIVE_INFINITY;

    for (let i = start; i <= end; i++) {
      const pt = hourly[i];
      if (!pt) continue;
      totalSnowCm += pt.snowfallCm;
      totalP10Cm += pt.snowP10Cm;
      totalP90Cm += pt.snowP90Cm;
      if (pt.snowfallCm > peakRateCmHr) {
        peakRateCmHr = pt.snowfallCm;
        peakIndex = i;
      }
      if (pt.snowfallCm > 0 && Number.isFinite(pt.slr) && pt.slr > 0) {
        weightedSlrSum += pt.snowfallCm * pt.slr;
      }
      if (pt.windGustKph > maxGustKph) {
        maxGustKph = pt.windGustKph;
      }
      if (Number.isFinite(pt.snowLineM)) {
        if (pt.snowLineM < minSnowLineM) minSnowLineM = pt.snowLineM;
        if (pt.snowLineM > maxSnowLineM) maxSnowLineM = pt.snowLineM;
      }
    }

    if (totalSnowCm < MIN_WAVE_TOTAL_CM) {
      return;
    }

    const startPt = hourly[start]!;
    const endPt = hourly[end]!;
    const peakPt = hourly[peakIndex] ?? startPt;
    const avgSlr = totalSnowCm > 0 && weightedSlrSum > 0 ? weightedSlrSum / totalSnowCm : peakPt.slr;

    waves.push({
      id: `${startPt.time}_${endPt.time}`,
      index: waves.length + 1,
      startIndex: start,
      endIndex: end,
      peakIndex,
      startTime: startPt.time,
      endTime: endPt.time,
      peakTime: peakPt.time,
      durationHours: end - start + 1,
      totalSnowCm: round1(totalSnowCm),
      totalP10Cm: round1(totalP10Cm),
      totalP90Cm: round1(totalP90Cm),
      peakRateCmHr: round1(peakRateCmHr),
      avgSlr: round1(avgSlr),
      maxGustKph: round1(maxGustKph),
      minSnowLineM: Number.isFinite(minSnowLineM) ? Math.round(minSnowLineM) : 0,
      maxSnowLineM: Number.isFinite(maxSnowLineM) ? Math.round(maxSnowLineM) : 0,
      requiredHorizon: resolveRequiredHorizon(Math.max(peakIndex, end)),
      windowLabel: formatWaveWindowLabel(startPt.time, endPt.time, timezone, firstDateKey),
    });
  };

  let segStart = -1;
  let lastSnowIdx = -1;

  for (let i = 0; i < hourly.length; i++) {
    const pt = hourly[i];
    if (!pt) continue;
    const isSnowing = pt.snowfallCm >= ACTIVE_SNOW_THRESHOLD_CM_HR;

    if (isSnowing) {
      if (segStart === -1) {
        segStart = i;
      }
      lastSnowIdx = i;
    } else if (segStart !== -1 && i - lastSnowIdx > MAX_BRIDGE_GAP_HOURS) {
      finalizeSegment(segStart, lastSnowIdx);
      segStart = -1;
      lastSnowIdx = -1;
      if (waves.length >= maxWaves) {
        return waves;
      }
    }
  }

  if (segStart !== -1 && lastSnowIdx !== -1 && waves.length < maxWaves) {
    finalizeSegment(segStart, lastSnowIdx);
  }

  return waves;
}

/**
 * Classifies how an elevation band sits relative to the active snow line and ambient temperature.
 */
export function classifyBandPhase(
  elevationM: number,
  snowLineM: number,
  currentTempC: number,
): BandPhaseStatus {
  const deltaM = elevationM - snowLineM;
  if (deltaM >= 150 || currentTempC <= -1.5) {
    return "snow";
  }
  if (deltaM >= -150 || currentTempC <= 1.0) {
    return "snow-line";
  }
  return "mix-risk";
}

/**
 * Builds the side-by-side Base / Mid / Summit snowfall and snow-line breakdown for a forecast.
 */
export function deriveElevationBandBreakdown(
  resort: Resort,
  forecast: ForecastResponse,
  snowLineM: number,
): ElevationBandBreakdownItem[] {
  const maxSnow24hCm = Math.max(
    0,
    forecast.bands.base.snow24h.p50Cm,
    forecast.bands.mid.snow24h.p50Cm,
    forecast.bands.summit.snow24h.p50Cm,
  );

  return BAND_ORDER.map((bandKey) => {
    const bandMeta = resort.bands[bandKey];
    const bandForecast = forecast.bands[bandKey];
    const snowLineDeltaM = Math.round(bandMeta.elevationM - snowLineM);
    const relativeSnow24hPct =
      maxSnow24hCm > 0.1
        ? Math.min(100, Math.max(6, Math.round((bandForecast.snow24h.p50Cm / maxSnow24hCm) * 100)))
        : 0;

    return {
      bandKey,
      label: bandKey === "base" ? "Base" : bandKey === "mid" ? "Mid" : "Summit",
      elevationM: bandMeta.elevationM,
      elevationFt: bandMeta.elevationFt,
      snow24h: bandForecast.snow24h,
      snow7d: bandForecast.snow7d,
      currentTempC: bandForecast.currentTempC,
      currentWindKph: bandForecast.currentWindKph,
      avgSlr24h: bandForecast.avgSlr24h,
      snowQuality: bandForecast.snowQuality,
      relativeSnow24hPct,
      phaseStatus: classifyBandPhase(bandMeta.elevationM, snowLineM, bandForecast.currentTempC),
      snowLineDeltaM,
    };
  });
}
