import { isReadingMissing } from "@/lib/data-source";
import type { SnotelObservation } from "@cirque/contracts";

export type SnowpackDensityClass = "light" | "settled" | "dense";

export interface StationSnowpackInsights {
  /** Bulk snowpack water density percentage (SWE / Depth), or null when unreported/out of bounds. */
  densityPct: number | null;
  densityClass: SnowpackDensityClass | null;
  densityLabel: string | null;
  /** Fraction of 72h snowfall that fell in the most recent 24h (0–100), or null when unavailable. */
  recent24hSharePct: number | null;
}

const MIN_VALID_DENSITY_PCT = 3;
const MAX_VALID_DENSITY_PCT = 65;

export function classifySnowpackDensity(densityPct: number): {
  densityClass: SnowpackDensityClass;
  densityLabel: string;
} {
  if (densityPct < 22) {
    return { densityClass: "light", densityLabel: "Low-density winter pack" };
  }
  if (densityPct <= 34) {
    return { densityClass: "settled", densityLabel: "Settled winter pack" };
  }
  return { densityClass: "dense", densityLabel: "Dense spring / maritime pack" };
}

/**
 * Derives bulk snowpack density and 24h/72h storm trend strictly from reported SNOTEL readings.
 * Never fabricates a value when a station reading is missing or non-positive.
 */
export function deriveStationSnowpackInsights(
  station: SnotelObservation,
): StationSnowpackInsights {
  let densityPct: number | null = null;
  let densityClass: SnowpackDensityClass | null = null;
  let densityLabel: string | null = null;

  const hasSwe = !isReadingMissing(station, "sweMm") && Number.isFinite(station.sweMm) && station.sweMm > 0;
  const hasDepth = Number.isFinite(station.snowDepthCm) && station.snowDepthCm >= 10;

  if (hasSwe && hasDepth) {
    // 1 cm of snow depth = 10 mm of depth; density (%) = (SWE_mm / (depth_cm * 10)) * 100 = (SWE_mm / depth_cm) * 10
    const rawDensity = (station.sweMm / station.snowDepthCm) * 10;
    if (rawDensity >= MIN_VALID_DENSITY_PCT && rawDensity <= MAX_VALID_DENSITY_PCT) {
      densityPct = Math.round(rawDensity);
      const classified = classifySnowpackDensity(densityPct);
      densityClass = classified.densityClass;
      densityLabel = classified.densityLabel;
    }
  }

  let recent24hSharePct: number | null = null;
  const has24h = !isReadingMissing(station, "snow24hCm") && Number.isFinite(station.snow24hCm) && station.snow24hCm > 0;
  const has72h = !isReadingMissing(station, "snow72hCm") && Number.isFinite(station.snow72hCm) && station.snow72hCm >= station.snow24hCm && station.snow72hCm >= 2.5;
  if (has24h && has72h) {
    recent24hSharePct = Math.min(100, Math.round((station.snow24hCm / station.snow72hCm) * 100));
  }

  return {
    densityPct,
    densityClass,
    densityLabel,
    recent24hSharePct,
  };
}
