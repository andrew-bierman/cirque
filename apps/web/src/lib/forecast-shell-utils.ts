import type { AlertsSource } from "@/lib/data-source";
import {
  type BandForecast,
  RESORTS_CATALOG,
  type Resort,
  getResortBySlug,
} from "@cirque/contracts";

export interface TelemetryWindowStats {
  totalSwe48hMm: number;
  peakGust48hKph: number;
  minFreezeM: number;
  maxFreezeM: number;
}

/**
 * Single-pass, zero-slice computation of 48h telemetry headline metrics from a band's hourly
 * forecast series.
 */
export function computeTelemetryWindowStats(
  band: Pick<BandForecast, "hourly" | "currentWindKph" | "elevationM">,
): TelemetryWindowStats {
  const limit = Math.min(48, band.hourly.length);
  if (limit === 0) {
    return {
      totalSwe48hMm: 0,
      peakGust48hKph: band.currentWindKph,
      minFreezeM: band.elevationM,
      maxFreezeM: band.elevationM,
    };
  }
  const first = band.hourly[0]!;
  let sweSum = 0;
  let maxGust = band.currentWindKph;
  let minFreeze = first.freezingLevelM;
  let maxFreeze = first.freezingLevelM;
  for (let i = 0; i < limit; i += 1) {
    const h = band.hourly[i]!;
    sweSum += h.precipMm;
    if (h.windGustKph > maxGust) maxGust = h.windGustKph;
    if (h.freezingLevelM < minFreeze) minFreeze = h.freezingLevelM;
    if (h.freezingLevelM > maxFreeze) maxFreeze = h.freezingLevelM;
  }
  return {
    totalSwe48hMm: sweSum,
    peakGust48hKph: maxGust,
    minFreezeM: minFreeze,
    maxFreezeM: maxFreeze,
  };
}

/**
 * Structural equality for `AlertsSource` so unchanged 60-second clock ticks preserve reference
 * identity for memoized alert banners and telemetry glance cards.
 */
export function areAlertsSourcesEqual(a: AlertsSource, b: AlertsSource): boolean {
  if (a === b) return true;
  if (
    a.state !== b.state ||
    a.lastCheckedAt !== b.lastCheckedAt ||
    a.alerts.length !== b.alerts.length
  ) {
    return false;
  }
  for (let i = 0; i < a.alerts.length; i += 1) {
    if (a.alerts[i] !== b.alerts[i]) return false;
  }
  return true;
}

/**
 * Resolves the active resort using the O(1) static catalog map when `resorts` is the bundled
 * catalog, falling back to a live list lookup when API resorts override it.
 */
export function resolveActiveResort(resorts: readonly Resort[], selectedSlug: string): Resort {
  if (resorts === RESORTS_CATALOG) {
    return getResortBySlug(selectedSlug) ?? RESORTS_CATALOG[0]!;
  }
  for (let i = 0; i < resorts.length; i += 1) {
    const r = resorts[i]!;
    if (r.slug === selectedSlug) return r;
  }
  return getResortBySlug(selectedSlug) ?? resorts[0] ?? RESORTS_CATALOG[0]!;
}
