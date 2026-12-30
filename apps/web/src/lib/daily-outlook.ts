import type { DailySummary } from "@cirque/contracts";

/** Daily snowfall p50 threshold (cm) considered an active storm day (~2 in). */
export const STORM_DAY_THRESHOLD_CM = 5.0;
/** Peak gust threshold (kph) where upper-mountain lift holds become likely (~34 mph). */
export const HIGH_GUST_THRESHOLD_KPH = 55;
/** Severe gust threshold (kph) (~50 mph). */
export const SEVERE_GUST_THRESHOLD_KPH = 80;

export type DailyWindSeverity = "normal" | "elevated" | "severe";

export interface DailyOutlookSummary {
  totalSnowCm: number;
  totalOvernightSnowCm: number;
  stormDayCount: number;
  peakDayDate: string | null;
  peakDayName: string | null;
  peakDaySnowCm: number;
  maxGustKph: number;
  maxGustDayDate: string | null;
  maxGustDayName: string | null;
  windyDayCount: number;
  minTempC: number;
  maxTempC: number;
  maxSnowP90Cm: number;
}

function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

export function classifyDailyWindSeverity(gustMaxKph: number): DailyWindSeverity {
  if (!Number.isFinite(gustMaxKph) || gustMaxKph < HIGH_GUST_THRESHOLD_KPH) {
    return "normal";
  }
  return gustMaxKph >= SEVERE_GUST_THRESHOLD_KPH ? "severe" : "elevated";
}

/**
 * Computes single-pass storm-decision metrics across the visible daily outlook window.
 */
export function summarizeDailyOutlook(days: readonly DailySummary[]): DailyOutlookSummary {
  if (days.length === 0) {
    return {
      totalSnowCm: 0,
      totalOvernightSnowCm: 0,
      stormDayCount: 0,
      peakDayDate: null,
      peakDayName: null,
      peakDaySnowCm: 0,
      maxGustKph: 0,
      maxGustDayDate: null,
      maxGustDayName: null,
      windyDayCount: 0,
      minTempC: 0,
      maxTempC: 1,
      maxSnowP90Cm: 1,
    };
  }

  let totalSnowCm = 0;
  let totalOvernightSnowCm = 0;
  let stormDayCount = 0;
  let peakDayDate: string | null = null;
  let peakDayName: string | null = null;
  let peakDaySnowCm = 0;
  let maxGustKph = 0;
  let maxGustDayDate: string | null = null;
  let maxGustDayName: string | null = null;
  let windyDayCount = 0;
  let minTempC = Number.POSITIVE_INFINITY;
  let maxTempC = Number.NEGATIVE_INFINITY;
  let maxSnowP90Cm = 1;

  for (const day of days) {
    const p50 = day.snow.p50Cm;
    const p90 = Math.max(day.snow.p90Cm, p50);
    totalSnowCm += p50;
    totalOvernightSnowCm += day.overnightSnowCm;
    if (p50 >= STORM_DAY_THRESHOLD_CM) {
      stormDayCount += 1;
    }
    if (p50 >= STORM_DAY_THRESHOLD_CM && p50 > peakDaySnowCm) {
      peakDaySnowCm = p50;
      peakDayDate = day.date;
      peakDayName = day.dayName;
    }
    if (day.gustMaxKph > maxGustKph) {
      maxGustKph = day.gustMaxKph;
      maxGustDayDate = day.date;
      maxGustDayName = day.dayName;
    }
    if (day.gustMaxKph >= HIGH_GUST_THRESHOLD_KPH) {
      windyDayCount += 1;
    }
    if (day.tempMinC < minTempC) minTempC = day.tempMinC;
    if (day.tempMaxC > maxTempC) maxTempC = day.tempMaxC;
    if (p90 > maxSnowP90Cm) maxSnowP90Cm = p90;
  }

  return {
    totalSnowCm: round1(totalSnowCm),
    totalOvernightSnowCm: round1(totalOvernightSnowCm),
    stormDayCount,
    peakDayDate,
    peakDayName,
    peakDaySnowCm: round1(peakDaySnowCm),
    maxGustKph: round1(maxGustKph),
    maxGustDayDate,
    maxGustDayName,
    windyDayCount,
    minTempC: Number.isFinite(minTempC) ? minTempC : 0,
    maxTempC: Number.isFinite(maxTempC) ? maxTempC : 1,
    maxSnowP90Cm,
  };
}
