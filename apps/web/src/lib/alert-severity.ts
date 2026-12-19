import type { AlertSeverity } from "@cirque/contracts";

export type AlertSeverityTone = "rose" | "amber";

/** Matches AlertsBanner severity emphasis: extreme and severe render in rose; moderate/minor/unknown in amber. */
export function isSevereAlertSeverity(severity: AlertSeverity): boolean {
  return severity === "extreme" || severity === "severe";
}

export function getAlertSeverityTone(severity: AlertSeverity): AlertSeverityTone {
  return isSevereAlertSeverity(severity) ? "rose" : "amber";
}
