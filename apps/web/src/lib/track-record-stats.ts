import type { TrackRecordDay } from "@cirque/contracts";

export type TrackRecordIntervalStatus = "in-range" | "above-p90" | "below-p10";

export interface TrackRecordDayEvaluation {
  date: string;
  status: TrackRecordIntervalStatus;
  deltaCm: number;
  absErrorCm: number;
}

export interface TrackRecordStats {
  totalDays: number;
  inRangeDays: number;
  aboveRangeDays: number;
  belowRangeDays: number;
  coveragePct: number;
  maeCm: number;
  biasCm: number;
  totalObservedCm: number;
  totalExpectedCm: number;
  byDate: Map<string, TrackRecordDayEvaluation>;
}

function round1(value: number): number {
  const scaled = Math.round(Math.abs(value) * 10) / 10;
  return value < 0 && scaled > 0 ? -scaled : scaled;
}

export function classifyTrackRecordDay(day: TrackRecordDay): TrackRecordIntervalStatus {
  if (day.isInRange) {
    return "in-range";
  }
  return day.observedCm > day.p90Cm ? "above-p90" : "below-p10";
}

/**
 * Computes single-pass interval coverage, MAE, bias, and per-day status for a resort's track record.
 */
export function summarizeTrackRecord(days: readonly TrackRecordDay[]): TrackRecordStats {
  const byDate = new Map<string, TrackRecordDayEvaluation>();
  if (days.length === 0) {
    return {
      totalDays: 0,
      inRangeDays: 0,
      aboveRangeDays: 0,
      belowRangeDays: 0,
      coveragePct: 0,
      maeCm: 0,
      biasCm: 0,
      totalObservedCm: 0,
      totalExpectedCm: 0,
      byDate,
    };
  }

  let inRangeDays = 0;
  let aboveRangeDays = 0;
  let belowRangeDays = 0;
  let sumAbsErr = 0;
  let sumSignedErr = 0;
  let totalObservedCm = 0;
  let totalExpectedCm = 0;

  for (const day of days) {
    const status = classifyTrackRecordDay(day);
    if (status === "in-range") inRangeDays += 1;
    else if (status === "above-p90") aboveRangeDays += 1;
    else belowRangeDays += 1;

    const deltaCm = day.observedCm - day.p50Cm;
    const absErrorCm = Math.abs(deltaCm);
    sumAbsErr += absErrorCm;
    sumSignedErr += deltaCm;
    totalObservedCm += day.observedCm;
    totalExpectedCm += day.p50Cm;

    byDate.set(day.date, {
      date: day.date,
      status,
      deltaCm: round1(deltaCm),
      absErrorCm: round1(absErrorCm),
    });
  }

  const count = days.length;
  return {
    totalDays: count,
    inRangeDays,
    aboveRangeDays,
    belowRangeDays,
    coveragePct: Math.round((inRangeDays / count) * 100),
    maeCm: round1(sumAbsErr / count),
    biasCm: round1(sumSignedErr / count),
    totalObservedCm: round1(totalObservedCm),
    totalExpectedCm: round1(totalExpectedCm),
    byDate,
  };
}
