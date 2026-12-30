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
export const MAX_POWDER_ALERT_ID_LENGTH = 64;
export const MAX_POWDER_ALERT_SNOW_CM = 200;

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
  if (items.length === 0 || rules.length === 0) return [];

  const globalRules: PowderAlertRule[] = [];
  let rulesBySlug: Map<string, PowderAlertRule[]> | undefined;
  let hasEnabled = false;

  for (let i = 0; i < rules.length; i += 1) {
    const rule = rules[i]!;
    if (!rule.isEnabled) continue;
    hasEnabled = true;
    if (rule.resortSlug === null) {
      globalRules.push(rule);
    } else {
      if (!rulesBySlug) rulesBySlug = new Map();
      let list = rulesBySlug.get(rule.resortSlug);
      if (!list) {
        list = [];
        rulesBySlug.set(rule.resortSlug, list);
      }
      list.push(rule);
    }
  }
  if (!hasEnabled) return [];

  const matches: T[] = [];
  for (let i = 0; i < items.length; i += 1) {
    const item = items[i]!;
    const snow = item.snow24h.p50Cm;
    const score = item.powderScore;
    let matched = false;
    for (let j = 0; j < globalRules.length; j += 1) {
      const rule = globalRules[j]!;
      if (snow >= rule.minSnow24hCm && score >= rule.minPowderScore) {
        matched = true;
        break;
      }
    }
    if (!matched && rulesBySlug) {
      const slugRules = rulesBySlug.get(item.slug);
      if (slugRules) {
        for (let j = 0; j < slugRules.length; j += 1) {
          const rule = slugRules[j]!;
          if (snow >= rule.minSnow24hCm && score >= rule.minPowderScore) {
            matched = true;
            break;
          }
        }
      }
    }
    if (matched) matches.push(item);
  }

  matches.sort((a, b) => b.snow24h.p50Cm - a.snow24h.p50Cm || b.powderScore - a.powderScore);
  return matches;
}
