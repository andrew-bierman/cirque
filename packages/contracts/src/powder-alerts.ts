import { z } from "zod";
import type { CompareResortItem } from "./forecast";

export const DEFAULT_POWDER_ALERT_SNOW_CM = 15;
export const DEFAULT_POWDER_ALERT_SCORE = 7.5;
/** Inclusive bounds shared by every client; out-of-range stored rules are dropped. */
export const MAX_POWDER_ALERT_RULES = 20;
export const MAX_POWDER_ALERT_ID_LENGTH = 64;
export const MAX_POWDER_ALERT_SNOW_CM = 200;

/** A user-defined powder threshold, evaluated against mid-mountain forecasts. */
export const PowderAlertRuleSchema = z.object({
  id: z.string().min(1).max(MAX_POWDER_ALERT_ID_LENGTH),
  /** `null` watches every tracked resort. */
  resortSlug: z.string().min(1).nullable(),
  minSnow24hCm: z.number().finite().min(0).max(MAX_POWDER_ALERT_SNOW_CM),
  minPowderScore: z.number().finite().min(0).max(10),
  isEnabled: z.boolean(),
});
export type PowderAlertRule = z.infer<typeof PowderAlertRuleSchema>;

/**
 * Returns resorts whose mid-mountain 24h p50 snowfall and powder score both meet
 * at least one enabled rule. Each resort appears once, snowiest first.
 */
export function evaluatePowderAlerts(
  items: readonly CompareResortItem[],
  rules: readonly PowderAlertRule[],
): CompareResortItem[] {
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

  const matches: CompareResortItem[] = [];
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
