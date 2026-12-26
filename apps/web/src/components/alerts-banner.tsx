import { Badge } from "@/components/ui/badge";
import { getAlertSeverityTone, isSevereAlertSeverity } from "@/lib/alert-severity";
import { type AlertsSource, formatTimeWithAge } from "@/lib/data-source";
import { cn } from "@/lib/utils";
import { AlertTriangle, ChevronDown, ChevronUp } from "lucide-react";
import { useState } from "react";

export interface AlertsBannerProps {
  source: AlertsSource;
  timezone: string;
  now: number | null;
}

function formatAlertExpiry(expiresAt: string, timezone?: string): string | null {
  if (!expiresAt) return null;
  const date = new Date(expiresAt);
  if (Number.isNaN(date.getTime())) return null;
  try {
    return new Intl.DateTimeFormat("en-US", {
      weekday: "short",
      hour: "numeric",
      minute: "2-digit",
      timeZone: timezone || "UTC",
    }).format(date);
  } catch {
    return date.toISOString().slice(0, 16).replace("T", " ");
  }
}

export function AlertsBanner({ source, timezone, now }: AlertsBannerProps) {
  const [expandedIds, setExpandedIds] = useState<Record<string, boolean>>({});

  const { alerts, lastCheckedAt } = source;
  if (alerts.length === 0) {
    return null;
  }

  const toggleAlert = (id: string) => {
    setExpandedIds((prev) => ({ ...prev, [id]: !prev[id] }));
  };

  return (
    <section aria-label="Active weather alerts" className="space-y-2.5">
      {lastCheckedAt && (
        <p className="text-xs text-ink-secondary tabular-nums">
          Alerts could not be updated. Last checked {formatTimeWithAge(lastCheckedAt, timezone, now)}
        </p>
      )}
      {alerts.map((alert) => {
        const severe = isSevereAlertSeverity(alert.severity);
        const isExpanded = Boolean(expandedIds[alert.id]);
        const expiresLabel = formatAlertExpiry(alert.expiresAt, timezone);

        return (
          <article
            key={alert.id}
            className={cn(
              "rounded-2xl border px-4 py-3.5 shadow-2xs backdrop-blur-sm transition-colors",
              severe ? "border-rose/30 bg-rose/10" : "border-amber/30 bg-amber/10",
            )}
          >
            <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
              <div className="flex items-start gap-3">
                <div
                  className={cn(
                    "mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-xl",
                    severe ? "bg-rose/15 text-rose" : "bg-amber/15 text-amber",
                  )}
                >
                  <AlertTriangle className="h-4 w-4" aria-hidden="true" />
                </div>

                <div className="min-w-0 space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-sm font-semibold tracking-tight text-ink">
                      {alert.event}
                    </span>
                    <Badge
                      variant={getAlertSeverityTone(alert.severity)}
                      className="bg-surface/85 capitalize"
                    >
                      {alert.severity}
                    </Badge>
                    <span className="text-xs text-ink-muted">{alert.source}</span>
                    {expiresLabel && (
                      <span className="text-xs text-ink-muted tabular-nums">
                        • Until {expiresLabel}
                      </span>
                    )}
                  </div>
                  <p className="text-xs leading-relaxed text-ink-secondary">{alert.headline}</p>
                </div>
              </div>

              {alert.description && (
                <button
                  type="button"
                  onClick={() => toggleAlert(alert.id)}
                  aria-expanded={isExpanded}
                  className={cn(
                    "inline-flex shrink-0 items-center gap-1 self-start rounded-lg border px-2.5 py-1 text-xs font-medium transition-colors cursor-pointer",
                    severe
                      ? "border-rose/25 bg-surface/65 text-rose-ink hover:bg-surface"
                      : "border-amber/25 bg-surface/65 text-amber-ink hover:bg-surface",
                  )}
                >
                  {isExpanded ? "Hide details" : "Details"}
                  {isExpanded ? (
                    <ChevronUp className="h-3.5 w-3.5" aria-hidden="true" />
                  ) : (
                    <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />
                  )}
                </button>
              )}
            </div>

            {isExpanded && alert.description && (
              <div
                className={cn(
                  "mt-3 border-t pt-2.5 text-xs leading-relaxed text-ink-secondary whitespace-pre-line",
                  severe ? "border-rose/20" : "border-amber/20",
                )}
              >
                {alert.description}
              </div>
            )}
          </article>
        );
      })}
    </section>
  );
}
