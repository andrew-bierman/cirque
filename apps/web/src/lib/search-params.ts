import type { ElevationBandKey } from "@cirque/contracts";

export type AppTab = "forecast" | "compare" | "map" | "accuracy";

export interface CirqueSearchParams {
  resort?: string;
  tab?: AppTab;
  band?: ElevationBandKey;
}

const VALID_TABS = new Set<AppTab>(["forecast", "compare", "map", "accuracy"]);
const VALID_BANDS = new Set<ElevationBandKey>(["base", "mid", "summit"]);

export function validateCirqueSearch(
  search: Record<string, unknown>,
): CirqueSearchParams {
  const rawResort = typeof search.resort === "string" ? search.resort.trim() : "";
  const rawTab = typeof search.tab === "string" ? search.tab.trim() : "";
  const rawBand = typeof search.band === "string" ? search.band.trim() : "";

  const result: CirqueSearchParams = {};
  if (rawResort.length > 0) {
    result.resort = rawResort;
  }
  if (VALID_TABS.has(rawTab as AppTab)) {
    result.tab = rawTab as AppTab;
  }
  if (VALID_BANDS.has(rawBand as ElevationBandKey)) {
    result.band = rawBand as ElevationBandKey;
  }
  return result;
}
