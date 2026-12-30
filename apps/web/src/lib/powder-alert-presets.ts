import {
  type CompareResortItem,
  type PowderAlertRule,
  evaluatePowderAlerts,
} from "@cirque/contracts";

export interface PowderAlertPreset {
  id: "refresh" | "powder-day" | "deep-storm";
  label: string;
  minSnow24hCm: number;
  minPowderScore: number;
}

export const POWDER_ALERT_PRESETS: readonly PowderAlertPreset[] = [
  { id: "refresh", label: "Fresh Refresh", minSnow24hCm: 10, minPowderScore: 7.0 },
  { id: "powder-day", label: "Powder Day", minSnow24hCm: 15, minPowderScore: 8.0 },
  { id: "deep-storm", label: "Deep Storm", minSnow24hCm: 30, minPowderScore: 9.0 },
];

export interface PowderAlertDraft {
  resortSlug: string | null;
  minSnow24hCm: number;
  minPowderScore: number;
}

export interface PowderAlertPreviewSummary {
  count: number;
  sampleNames: string[];
  remainingCount: number;
}

/** Matches draft slider values against a built-in storm alert preset. */
export function findMatchingPowderPreset(
  minSnow24hCm: number,
  minPowderScore: number,
): PowderAlertPreset["id"] | null {
  for (const preset of POWDER_ALERT_PRESETS) {
    if (
      Math.abs(preset.minSnow24hCm - minSnow24hCm) < 1e-6 &&
      Math.abs(preset.minPowderScore - minPowderScore) < 1e-6
    ) {
      return preset.id;
    }
  }
  return null;
}

/** Evaluates a draft powder alert rule against currently loaded forecasts for instant preview. */
export function previewPowderAlertMatches(
  items: readonly CompareResortItem[],
  draft: PowderAlertDraft,
  maxSampleNames = 2,
): PowderAlertPreviewSummary {
  if (items.length === 0) {
    return { count: 0, sampleNames: [], remainingCount: 0 };
  }
  const syntheticRule: PowderAlertRule = {
    id: "__draft__",
    resortSlug: draft.resortSlug,
    minSnow24hCm: draft.minSnow24hCm,
    minPowderScore: draft.minPowderScore,
    isEnabled: true,
  };
  const matched = evaluatePowderAlerts([...items], [syntheticRule]);
  const cap = Math.max(0, Math.trunc(maxSampleNames));
  const sampleNames = matched.slice(0, cap).map((item) => item.name);
  return {
    count: matched.length,
    sampleNames,
    remainingCount: Math.max(0, matched.length - sampleNames.length),
  };
}
