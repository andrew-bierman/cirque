import {
  type ConsensusTightness,
  type ModelHorizonKey,
  getModelHorizonCm,
  isConsensusModel,
  sortModelBreakdown,
  summarizeModelSpread,
} from "@/lib/model-spread";
import { type UnitSystem, convertSnowNumber, formatSnow } from "@/lib/units";
import {
  type ModelBreakdown,
  RESORTS_CATALOG,
  type SearchLocationResult,
} from "@cirque/contracts";

const TIGHTNESS_LABELS: Record<ConsensusTightness, string> = {
  tight: "Tight agreement",
  moderate: "Moderate spread",
  wide: "Wide spread",
};

function formatSignedDelta(deltaCm: number, unit: UnitSystem): string {
  const converted = convertSnowNumber(deltaCm, unit);
  if (Math.abs(converted) < 0.05) {
    return unit === "imperial" ? '0"' : "0 cm";
  }
  const sign = deltaCm > 0 ? "+" : "-";
  return `${sign}${formatSnow(Math.abs(deltaCm), unit)}`;
}

/**
 * Formats a clipboard-ready plain-text summary of the multi-model snowfall spread
 * for the active forecast horizon (`24h`, `48h`, or `7d`).
 */
export function formatModelSpreadBriefing(
  models: readonly ModelBreakdown[],
  horizon: ModelHorizonKey,
  unit: UnitSystem,
): string {
  if (models.length === 0) {
    return "";
  }
  const spread = summarizeModelSpread(models, horizon);
  const ordered = sortModelBreakdown(models, horizon, "default");
  const consensus = ordered.find(isConsensusModel) ?? ordered[0]!;
  const consensusCm = getModelHorizonCm(consensus, horizon);

  const lines: string[] = [
    `Cirque ${horizon} Model Spread (${models.length} models · ${TIGHTNESS_LABELS[spread.tightness]})`,
    `Range: ${formatSnow(spread.minCm, unit)}–${formatSnow(spread.maxCm, unit)} (spread ${formatSnow(spread.spreadCm, unit)})`,
  ];

  for (let i = 0; i < ordered.length; i += 1) {
    const model = ordered[i]!;
    const valCm = getModelHorizonCm(model, horizon);
    const isConsensus = isConsensusModel(model);
    const detail = isConsensus
      ? "Ensemble baseline"
      : `${Math.round(model.weight * 100)}% wt · ${formatSignedDelta(valCm - consensusCm, unit)}`;
    lines.push(`- ${model.displayName}: ${formatSnow(valCm, unit)} (${detail})`);
  }

  return lines.join("\n");
}

const POPULAR_SLUGS = [
  "alta",
  "jackson-hole",
  "whistler-blackcomb",
  "chamonix",
  "zermatt",
  "niseko",
] as const;

const POPULAR_SPOTLIGHT_LOCATIONS: readonly SearchLocationResult[] = (() => {
  const bySlug = new Map(RESORTS_CATALOG.map((resort) => [resort.slug, resort]));
  const items: SearchLocationResult[] = [];
  for (let i = 0; i < POPULAR_SLUGS.length; i += 1) {
    const resort = bySlug.get(POPULAR_SLUGS[i]!);
    if (!resort) continue;
    items.push({
      slug: resort.slug,
      name: resort.name,
      region: resort.region,
      country: resort.country,
      latitude: resort.latitude,
      longitude: resort.longitude,
      elevationM: resort.bands.mid.elevationM,
      timezone: resort.timezone,
      isCurated: true,
    });
  }
  return items;
})();

/**
 * Returns popular global resort quick-picks for Spotlight Search, excluding any
 * curated slug already present in the user's saved mountains list.
 */
export function getPopularSpotlightLocations(
  excludedSlugs: ReadonlySet<string>,
): SearchLocationResult[] {
  if (excludedSlugs.size === 0) {
    return [...POPULAR_SPOTLIGHT_LOCATIONS];
  }
  return POPULAR_SPOTLIGHT_LOCATIONS.filter(
    (loc) => !loc.slug || !excludedSlugs.has(loc.slug),
  );
}
