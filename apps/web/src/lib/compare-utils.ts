import { type ContinentKey, getContinentForResort } from "@/lib/regions";
import type { UnitSystem } from "@/lib/units";
import {
  type CompareResortItem,
  type Resort,
  getResortBySlug,
} from "@cirque/contracts";

export type RegionFilter = "all" | ContinentKey | "saved";
export type PowderThreshold = "all" | "6in" | "12in";
export type WindHoldFilter = "all" | "low-moderate" | "low";

export const MAX_HEAD_TO_HEAD_RESORTS = 3;

export const POWDER_THRESHOLD_OPTIONS: ReadonlyArray<{
  key: PowderThreshold;
  minSnow48hCm: number;
  imperialLabel: string;
  metricLabel: string;
}> = [
  { key: "all", minSnow48hCm: 0, imperialLabel: "All", metricLabel: "All" },
  { key: "6in", minSnow48hCm: 15, imperialLabel: '6"+', metricLabel: "15cm+" },
  {
    key: "12in",
    minSnow48hCm: 30,
    imperialLabel: '12"+',
    metricLabel: "30cm+",
  },
];

const POWDER_THRESHOLD_MIN_CM: Record<PowderThreshold, number> = {
  all: 0,
  "6in": 15,
  "12in": 30,
};

const continentBySlugCache = new Map<string, ContinentKey>();
const searchHaystackCache = new WeakMap<object, string>();

function getCachedContinent(slug: string, country: string): ContinentKey {
  const key = `${slug}\0${country}`;
  let continent = continentBySlugCache.get(key);
  if (continent === undefined) {
    const latitude = getResortBySlug(slug)?.latitude ?? 0;
    continent = getContinentForResort({ country, latitude });
    continentBySlugCache.set(key, continent);
  }
  return continent;
}

function getSearchHaystack(item: {
  slug: string;
  name: string;
  region: string;
  country: string;
}): string {
  let haystack = searchHaystackCache.get(item);
  if (haystack === undefined) {
    haystack =
      `${item.name}\0${item.region}\0${item.country}\0${item.slug}`.toLowerCase();
    searchHaystackCache.set(item, haystack);
  }
  return haystack;
}

export const WIND_HOLD_FILTER_OPTIONS: ReadonlyArray<{
  key: WindHoldFilter;
  label: string;
}> = [
  { key: "all", label: "Any wind" },
  { key: "low-moderate", label: "Low–Mod" },
  { key: "low", label: "Low only" },
];

export function getPowderThresholdLabel(
  option: (typeof POWDER_THRESHOLD_OPTIONS)[number],
  unit: UnitSystem,
): string {
  return unit === "imperial" ? option.imperialLabel : option.metricLabel;
}

export function matchesRegionFilter(
  { slug, country }: { slug: string; country: string },
  regionFilter: RegionFilter,
  savedCuratedSlugs: ReadonlySet<string>,
): boolean {
  if (regionFilter === "all") return true;
  if (regionFilter === "saved") return savedCuratedSlugs.has(slug);
  return getCachedContinent(slug, country) === regionFilter;
}

export function matchesWindHoldFilter(
  windHoldRisk: CompareResortItem["windHoldRisk"],
  windFilter: WindHoldFilter,
): boolean {
  if (windFilter === "all") return true;
  if (windFilter === "low") return windHoldRisk === "low";
  return windHoldRisk !== "high";
}

function matchesNormalizedQuery(
  item: { slug: string; name: string; region: string; country: string },
  needle: string,
): boolean {
  if (!needle) return true;
  return getSearchHaystack(item).includes(needle);
}

export function matchesCompareQuery(
  item: { slug: string; name: string; region: string; country: string },
  rawQuery: string,
): boolean {
  const needle = rawQuery.trim().toLowerCase();
  return matchesNormalizedQuery(item, needle);
}

export interface CompareFilterOptions {
  query?: string;
  windFilter?: WindHoldFilter;
}

export function filterCompareItems(
  items: CompareResortItem[],
  regionFilter: RegionFilter,
  powderThreshold: PowderThreshold,
  savedCuratedSlugs: ReadonlySet<string>,
  options?: CompareFilterOptions,
): CompareResortItem[] {
  const minSnow48hCm = POWDER_THRESHOLD_MIN_CM[powderThreshold] ?? 0;
  const needle = (options?.query ?? "").trim().toLowerCase();
  const windFilter = options?.windFilter ?? "all";

  if (
    minSnow48hCm === 0 &&
    regionFilter === "all" &&
    windFilter === "all" &&
    needle.length === 0
  ) {
    return items;
  }

  const out: CompareResortItem[] = [];
  for (let i = 0; i < items.length; i++) {
    const item = items[i]!;
    if (
      minSnow48hCm > 0 &&
      (!Number.isFinite(item.snow48h.p50Cm) ||
        item.snow48h.p50Cm < minSnow48hCm)
    ) {
      continue;
    }
    if (!matchesWindHoldFilter(item.windHoldRisk, windFilter)) continue;
    if (!matchesRegionFilter(item, regionFilter, savedCuratedSlugs)) continue;
    if (!matchesNormalizedQuery(item, needle)) continue;
    out.push(item);
  }
  return out;
}

/**
 * Filters unavailable resorts (which lack live snowfall or wind telemetry) by region and query.
 */
export function filterUnavailableResorts(
  unavailableResorts: readonly Resort[],
  regionFilter: RegionFilter,
  powderThreshold: PowderThreshold,
  windFilter: WindHoldFilter,
  savedCuratedSlugs: ReadonlySet<string>,
  rawQuery: string,
): Resort[] {
  if (
    powderThreshold !== "all" ||
    windFilter !== "all" ||
    unavailableResorts.length === 0
  ) {
    return [];
  }
  const needle = rawQuery.trim().toLowerCase();
  if (regionFilter === "all" && needle.length === 0) {
    return [...unavailableResorts];
  }
  const out: Resort[] = [];
  for (let i = 0; i < unavailableResorts.length; i++) {
    const resort = unavailableResorts[i]!;
    if (!matchesRegionFilter(resort, regionFilter, savedCuratedSlugs)) continue;
    if (!matchesNormalizedQuery(resort, needle)) continue;
    out.push(resort);
  }
  return out;
}

/**
 * Toggles a resort slug in the side-by-side comparison tray (capped at 3 resorts).
 * Adding a 4th resort replaces the oldest pinned slug so selection stays frictionless.
 */
export function togglePinnedCompareSlug(
  current: readonly string[],
  slug: string,
  maxItems = MAX_HEAD_TO_HEAD_RESORTS,
): string[] {
  if (current.includes(slug)) {
    return current.filter((item) => item !== slug);
  }
  if (current.length >= maxItems) {
    return [...current.slice(current.length - maxItems + 1), slug];
  }
  return [...current, slug];
}

export interface HeadToHeadMetricBar {
  snow24hPct: number;
  snow48hPct: number;
  snow7dPct: number;
  leads24h: boolean;
  leads48h: boolean;
  leads7d: boolean;
  leadsScore: boolean;
}

export interface HeadToHeadSummary {
  maxSnow24hCm: number;
  maxSnow48hCm: number;
  maxSnow7dCm: number;
  maxPowderScore: number;
  metricsBySlug: Map<string, HeadToHeadMetricBar>;
}

function barPct(value: number, max: number): number {
  if (
    !Number.isFinite(value) ||
    !Number.isFinite(max) ||
    max <= 0.1 ||
    value <= 0
  )
    return 0;
  return Math.min(100, Math.max(8, Math.round((value / max) * 100)));
}

function isDistinctLeader(value: number, max: number, min: number): boolean {
  return max > 0 && value >= max && max - min > 0.05;
}

/**
 * Computes proportional snowfall bar widths and metric leaders across 2–3 pinned resorts.
 */
export function deriveHeadToHeadSummary(
  items: readonly CompareResortItem[],
): HeadToHeadSummary {
  if (items.length === 0) {
    return {
      maxSnow24hCm: 0,
      maxSnow48hCm: 0,
      maxSnow7dCm: 0,
      maxPowderScore: 0,
      metricsBySlug: new Map(),
    };
  }

  let max24 = 0;
  let min24 = Number.POSITIVE_INFINITY;
  let max48 = 0;
  let min48 = Number.POSITIVE_INFINITY;
  let max7d = 0;
  let min7d = Number.POSITIVE_INFINITY;
  let maxScore = 0;
  let minScore = Number.POSITIVE_INFINITY;

  for (const item of items) {
    const s24 = item.snow24h.p50Cm;
    const s48 = item.snow48h.p50Cm;
    const s7d = item.snow7d.p50Cm;
    const score = item.powderScore;

    if (s24 > max24) max24 = s24;
    if (s24 < min24) min24 = s24;
    if (s48 > max48) max48 = s48;
    if (s48 < min48) min48 = s48;
    if (s7d > max7d) max7d = s7d;
    if (s7d < min7d) min7d = s7d;
    if (score > maxScore) maxScore = score;
    if (score < minScore) minScore = score;
  }

  const metricsBySlug = new Map<string, HeadToHeadMetricBar>();
  for (const item of items) {
    metricsBySlug.set(item.slug, {
      snow24hPct: barPct(item.snow24h.p50Cm, max24),
      snow48hPct: barPct(item.snow48h.p50Cm, max48),
      snow7dPct: barPct(item.snow7d.p50Cm, max7d),
      leads24h: isDistinctLeader(item.snow24h.p50Cm, max24, min24),
      leads48h: isDistinctLeader(item.snow48h.p50Cm, max48, min48),
      leads7d: isDistinctLeader(item.snow7d.p50Cm, max7d, min7d),
      leadsScore: isDistinctLeader(item.powderScore, maxScore, minScore),
    });
  }

  return {
    maxSnow24hCm: max24,
    maxSnow48hCm: max48,
    maxSnow7dCm: max7d,
    maxPowderScore: maxScore,
    metricsBySlug,
  };
}
