import { isSevereAlertSeverity } from "@/lib/alert-severity";
import type { AlertsSource } from "@/lib/data-source";
import type { DailySummary, ForecastResponse } from "@cirque/contracts";

export interface ExtendedOutlookSummary {
  extendedSnowCm: number;
  bestExtendedDay: DailySummary | undefined;
}

/**
 * Summarizes Days 3–7 (indices 2..6) total snowfall and peak day in a single pass
 * without allocating an intermediate `daily.slice(2, 7)` array.
 */
export function summarizeExtendedOutlook(
  daily: readonly DailySummary[],
): ExtendedOutlookSummary {
  const end = Math.min(7, daily.length);
  let extendedSnowCm = 0;
  let bestExtendedDay: DailySummary | undefined;
  let bestSnowCm = -1;

  for (let i = 2; i < end; i += 1) {
    const day = daily[i];
    if (!day) continue;
    const p50 = day.snow.p50Cm;
    extendedSnowCm += p50;
    if (p50 > bestSnowCm) {
      bestSnowCm = p50;
      bestExtendedDay = day;
    }
  }

  return { extendedSnowCm, bestExtendedDay };
}

/** Describes how the current snow line sits relative to the resort's elevation bands. */
export function describeSnowLineRelation(
  snowLineM: number,
  bands: Pick<ForecastResponse["bands"], "base" | "mid" | "summit">,
): string {
  if (snowLineM <= bands.base.elevationM) {
    return "All-mountain snow down to base";
  }
  if (snowLineM <= bands.mid.elevationM) {
    return "Rain/snow mix near base; snow above mid";
  }
  if (snowLineM <= bands.summit.elevationM) {
    return "Snow confined to upper mountain";
  }
  return "Snow line above summit elevation";
}

/** Counts severe NWS advisories in a single pass. */
export function countSevereAlerts(alerts: AlertsSource["alerts"]): {
  severeCount: number;
  hasSevere: boolean;
} {
  let severeCount = 0;
  for (let i = 0; i < alerts.length; i += 1) {
    const alert = alerts[i];
    if (alert && isSevereAlertSeverity(alert.severity)) {
      severeCount += 1;
    }
  }
  return { severeCount, hasSevere: severeCount > 0 };
}
