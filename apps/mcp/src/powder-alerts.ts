/**
 * Powder alert evaluator. Mirrors `evaluatePowderAlerts` in
 * `packages/contracts/src/powder-alerts.ts` (same semantics and test vectors).
 * It is a dependency-free copy because apps/mcp installs and deploys on its own,
 * without the monorepo workspace that provides `@cirque/contracts`.
 */
export const DEFAULT_POWDER_ALERT_SNOW_CM = 15;
export const DEFAULT_POWDER_ALERT_SCORE = 7.5;

// Input bounds for the MCP tool. Re-sync with packages/contracts/src/powder-alerts.ts
// when the contract's bounds change.
export const MAX_POWDER_ALERT_RULES = 20;
export const MAX_POWDER_ALERT_ID_LENGTH = 100;
export const MAX_POWDER_ALERT_SNOW_CM = 500;

export interface PowderAlertRule {
  id: string;
  /** `null` watches every resort in the compared set. */
  resortSlug: string | null;
  minSnow24hCm: number;
  minPowderScore: number;
  isEnabled: boolean;
}

export interface PowderAlertCandidate {
  slug: string;
  snow24h: { p50Cm: number };
  powderScore: number;
}

/**
 * Returns candidates whose mid-mountain 24h p50 snowfall and powder score both
 * meet at least one enabled rule. Each appears once, snowiest first.
 */
export function evaluatePowderAlerts<T extends PowderAlertCandidate>(
  items: readonly T[],
  rules: readonly PowderAlertRule[],
): T[] {
  return items
    .filter((item) =>
      rules.some(
        (rule) =>
          rule.isEnabled &&
          (rule.resortSlug === null || rule.resortSlug === item.slug) &&
          item.snow24h.p50Cm >= rule.minSnow24hCm &&
          item.powderScore >= rule.minPowderScore,
      ),
    )
    .sort((a, b) => b.snow24h.p50Cm - a.snow24h.p50Cm || b.powderScore - a.powderScore);
}
