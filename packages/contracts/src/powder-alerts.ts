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
