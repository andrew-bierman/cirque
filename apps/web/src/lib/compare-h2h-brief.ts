import type { StormWave } from "@/lib/storm-intelligence";
import {
  type UnitSystem,
  formatSlr,
  formatSnow,
  formatSnowInterval,
  getSnowQualityMeta,
} from "@/lib/units";
import type { CompareResortItem } from "@cirque/contracts";

const WIND_RISK_RANK: Record<CompareResortItem["windHoldRisk"], number> = {
  low: 0,
  moderate: 1,
  high: 2,
};

/**
 * Produces a concise 1-line decision summary across 2+ pinned comparison resorts,
 * highlighting the 48h snowfall leader, lead margin, and any calmer-wind alternative.
 */
export function deriveHeadToHeadVerdict(
  items: readonly CompareResortItem[],
  unit: UnitSystem,
): string | null {
  if (items.length < 2) {
    return null;
  }

  let snowLeader = items[0]!;
  let snowRunnerUp = items[1]!;
  if (
    snowRunnerUp.snow48h.p50Cm > snowLeader.snow48h.p50Cm ||
    (snowRunnerUp.snow48h.p50Cm === snowLeader.snow48h.p50Cm &&
      snowRunnerUp.powderScore > snowLeader.powderScore)
  ) {
    const tmp = snowLeader;
    snowLeader = snowRunnerUp;
    snowRunnerUp = tmp;
  }

  let scoreLeader = items[0]!;
  for (let i = 1; i < items.length; i += 1) {
    const item = items[i]!;
    if (item.powderScore > scoreLeader.powderScore) {
      scoreLeader = item;
    }
    if (i >= 2) {
      if (
        item.snow48h.p50Cm > snowLeader.snow48h.p50Cm ||
        (item.snow48h.p50Cm === snowLeader.snow48h.p50Cm &&
          item.powderScore > snowLeader.powderScore)
      ) {
        snowRunnerUp = snowLeader;
        snowLeader = item;
      } else if (
        item.snow48h.p50Cm > snowRunnerUp.snow48h.p50Cm ||
        (item.snow48h.p50Cm === snowRunnerUp.snow48h.p50Cm &&
          item.powderScore > snowRunnerUp.powderScore)
      ) {
        snowRunnerUp = item;
      }
    }
  }

  const leaderWindRank = WIND_RISK_RANK[snowLeader.windHoldRisk];
  let calmerAlt: CompareResortItem | null = null;
  if (leaderWindRank > 0) {
    for (let i = 0; i < items.length; i += 1) {
      const candidate = items[i]!;
      if (candidate.slug === snowLeader.slug) continue;
      const rank = WIND_RISK_RANK[candidate.windHoldRisk];
      if (rank >= leaderWindRank) continue;
      if (
        calmerAlt === null ||
        rank < WIND_RISK_RANK[calmerAlt.windHoldRisk] ||
        (rank === WIND_RISK_RANK[calmerAlt.windHoldRisk] &&
          candidate.snow48h.p50Cm > calmerAlt.snow48h.p50Cm)
      ) {
        calmerAlt = candidate;
      }
    }
  }

  const calmerSuffix = calmerAlt ? ` · Lower wind risk at ${calmerAlt.name}` : "";
  if (snowLeader.snow48h.p50Cm < 0.5) {
    return `Best powder score: ${scoreLeader.name} (${scoreLeader.powderScore.toFixed(1)})${calmerSuffix}`;
  }

  const leadMarginCm = snowLeader.snow48h.p50Cm - snowRunnerUp.snow48h.p50Cm;
  if (leadMarginCm >= 1) {
    return `${snowLeader.name} leads 48h snow by +${formatSnow(leadMarginCm, unit)} (${formatSnow(snowLeader.snow48h.p50Cm, unit)})${calmerSuffix}`;
  }

  return `48h snow tied (${formatSnow(snowLeader.snow48h.p50Cm, unit)}) · ${scoreLeader.name} leads score (${scoreLeader.powderScore.toFixed(1)})${calmerSuffix}`;
}

/**
 * Formats a clean plain-text head-to-head storm comparison ready for clipboard sharing.
 */
export function formatHeadToHeadBriefing(
  items: readonly CompareResortItem[],
  unit: UnitSystem,
): string {
  if (items.length === 0) {
    return "";
  }
  const lines: string[] = [`Cirque Head-to-Head (${items.length} resorts)`];
  const verdict = deriveHeadToHeadVerdict(items, unit);
  if (verdict) {
    lines.push(verdict);
  }
  for (let i = 0; i < items.length; i += 1) {
    const item = items[i]!;
    const quality = getSnowQualityMeta(item.snowQuality).shortLabel;
    lines.push(
      `- ${item.name} (${item.region}): 24h ${formatSnow(item.snow24h.p50Cm, unit)} | 48h ${formatSnow(item.snow48h.p50Cm, unit)} (${formatSnowInterval(item.snow48h, unit)}) | 7d ${formatSnow(item.snow7d.p50Cm, unit)} | Score ${item.powderScore.toFixed(1)} | ${quality} (${formatSlr(item.avgSlr24h)}) | Wind ${item.windHoldRisk} | ${Math.round(item.confidencePct)}% conf`,
    );
  }
  return lines.join("\n");
}

export interface StormWavesSummary {
  count: number;
  totalSnowCm: number;
  heaviestWaveId: string | null;
}

/**
 * Aggregates total snowfall across detected storm waves and identifies the heaviest wave
 * when multiple waves are present.
 */
export function summarizeStormWaves(waves: readonly StormWave[]): StormWavesSummary {
  if (waves.length === 0) {
    return { count: 0, totalSnowCm: 0, heaviestWaveId: null };
  }
  let totalSnowCm = 0;
  let heaviestWave = waves[0]!;
  for (let i = 0; i < waves.length; i += 1) {
    const wave = waves[i]!;
    totalSnowCm += wave.totalSnowCm;
    if (wave.totalSnowCm > heaviestWave.totalSnowCm) {
      heaviestWave = wave;
    }
  }
  return {
    count: waves.length,
    totalSnowCm: Math.round(totalSnowCm * 10) / 10,
    heaviestWaveId: waves.length > 1 ? heaviestWave.id : null,
  };
}
