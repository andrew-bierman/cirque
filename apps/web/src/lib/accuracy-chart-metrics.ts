import type { ScrubPoint } from "@/components/chart-scrub";
import type { ChartText } from "@/lib/chart-text";
import { type StormReplayBarEntry, type StormReplayMetrics, buildStormComparisonBars } from "@/lib/storm-replay-utils";
import {
  type UnitSystem,
  cmToIn,
  formatErrorCm,
  formatSignedPercent,
  snowUnitLabel,
} from "@/lib/units";
import type { AccuracyScorecard, PowderAlertRule, Resort } from "@cirque/contracts";

export type HorizonAccuracyEntry = AccuracyScorecard["horizons"][number];

export interface HorizonMaeDatum {
  horizon: string;
  horizonHours: number;
  cirque: number;
  nws: number;
  rawNwp: number;
  rawCirqueCm: number;
  rawNwsCm: number;
  rawNwpCm: number;
  improvementPct: number;
}

const NO_HORIZON_DATA = "No horizon accuracy data to show.";

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

/** Single-pass conversion of horizon MAE benchmarks into display-unit chart points. */
export function buildHorizonMaeSeries(
  horizons: readonly HorizonAccuracyEntry[],
  unit: UnitSystem,
): HorizonMaeDatum[] {
  const isImperial = unit === "imperial";
  const result = new Array<HorizonMaeDatum>(horizons.length);
  for (let i = 0; i < horizons.length; i += 1) {
    const h = horizons[i]!;
    result[i] = {
      horizon: `${h.horizonHours}h`,
      horizonHours: h.horizonHours,
      cirque: round2(isImperial ? cmToIn(h.cirqueMaeCm) : h.cirqueMaeCm),
      nws: round2(isImperial ? cmToIn(h.nwsMaeCm) : h.nwsMaeCm),
      rawNwp: round2(isImperial ? cmToIn(h.rawNwpMaeCm) : h.rawNwpMaeCm),
      rawCirqueCm: h.cirqueMaeCm,
      rawNwsCm: h.nwsMaeCm,
      rawNwpCm: h.rawNwpMaeCm,
      improvementPct: h.improvementPct,
    };
  }
  return result;
}

/** Builds screen-reader summary + CSV/table rows for the MAE-by-horizon benchmark chart. */
export function describeHorizonMae(
  series: readonly HorizonMaeDatum[],
  unit: UnitSystem,
): ChartText {
  const unitLbl = snowUnitLabel(unit);
  const columns = [
    "Horizon",
    `Cirque ML (${unitLbl})`,
    `NWS NBM (${unitLbl})`,
    `Raw NWP (${unitLbl})`,
    "Gain vs Raw",
  ];
  if (series.length === 0) {
    return { summary: NO_HORIZON_DATA, columns, rows: [] };
  }
  const rows = new Array<string[]>(series.length);
  let best = series[0]!;
  for (let i = 0; i < series.length; i += 1) {
    const d = series[i]!;
    if (d.improvementPct > best.improvementPct) {
      best = d;
    }
    rows[i] = [
      d.horizon,
      formatErrorCm(d.rawCirqueCm, unit),
      formatErrorCm(d.rawNwsCm, unit),
      formatErrorCm(d.rawNwpCm, unit),
      formatSignedPercent(d.improvementPct),
    ];
  }
  const first = series[0]!;
  const last = series[series.length - 1]!;
  const summary = `Cirque ML MAE from ${first.horizon} to ${last.horizon}: ${formatErrorCm(first.rawCirqueCm, unit)} to ${formatErrorCm(last.rawCirqueCm, unit)} versus ${formatErrorCm(first.rawNwpCm, unit)} to ${formatErrorCm(last.rawNwpCm, unit)} for raw NWP (peak gain ${formatSignedPercent(best.improvementPct)} at ${best.horizon}).`;
  return { summary, columns, rows };
}

/** Builds keyboard-scrub readouts matching the Horizon MAE bar chart's XAxis labels. */
export function buildHorizonMaeScrubPoints(
  series: readonly HorizonMaeDatum[],
  unit: UnitSystem,
): ScrubPoint[] {
  const points = new Array<ScrubPoint>(series.length);
  for (let i = 0; i < series.length; i += 1) {
    const d = series[i]!;
    points[i] = {
      label: d.horizon,
      readout: `${d.horizon}: Cirque ML ${formatErrorCm(d.rawCirqueCm, unit)}, NWS NBM ${formatErrorCm(d.rawNwsCm, unit)}, Raw NWP ${formatErrorCm(d.rawNwpCm, unit)} (${formatSignedPercent(d.improvementPct)})`,
    };
  }
  return points;
}

/** Precomputes comparison bar geometries once per historical storm benchmark. */
export function buildHistoricalStormBarsMap<T extends StormReplayMetrics & { id: string }>(
  storms: readonly T[],
): ReadonlyMap<string, readonly StormReplayBarEntry[]> {
  const map = new Map<string, readonly StormReplayBarEntry[]>();
  for (let i = 0; i < storms.length; i += 1) {
    const storm = storms[i]!;
    map.set(storm.id, buildStormComparisonBars(storm));
  }
  return map;
}

/** Builds an O(1) resort slug -> display name index for rule lists. */
export function buildResortNameBySlug(
  resorts: readonly Pick<Resort, "slug" | "name">[],
): ReadonlyMap<string, string> {
  const map = new Map<string, string>();
  for (let i = 0; i < resorts.length; i += 1) {
    const r = resorts[i]!;
    map.set(r.slug, r.name);
  }
  return map;
}

/**
 * Single-pass O(R + U) lookup returning unavailable resort names affected by at least one enabled
 * powder alert rule.
 */
export function findUncheckedUnavailableNames(
  unavailableResorts: readonly Pick<Resort, "slug" | "name">[],
  rules: readonly Pick<PowderAlertRule, "isEnabled" | "resortSlug">[],
): string[] {
  if (unavailableResorts.length === 0 || rules.length === 0) return [];
  let hasAnyResortRule = false;
  let enabledSlugs: Set<string> | null = null;
  for (let i = 0; i < rules.length; i += 1) {
    const rule = rules[i]!;
    if (!rule.isEnabled) continue;
    if (rule.resortSlug === null) {
      hasAnyResortRule = true;
      break;
    }
    if (!enabledSlugs) enabledSlugs = new Set();
    enabledSlugs.add(rule.resortSlug);
  }
  if (!hasAnyResortRule && !enabledSlugs) return [];
  const names: string[] = [];
  for (let i = 0; i < unavailableResorts.length; i += 1) {
    const resort = unavailableResorts[i]!;
    if (hasAnyResortRule || enabledSlugs?.has(resort.slug)) {
      names.push(resort.name);
    }
  }
  return names;
}
