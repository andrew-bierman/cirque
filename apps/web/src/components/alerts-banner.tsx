import { Badge } from "@/components/ui/badge";
import { getAlertSeverityTone, isSevereAlertSeverity } from "@/lib/alert-severity";
import {
  formatAlertCountdown,
  formatAlertExpiry,
  sortWeatherAlertsBySeverity,
} from "@/lib/alerts-format";
import { type AlertsSource, formatLastChecked } from "@/lib/data-source";
import { cn } from "@/lib/utils";
import type { WeatherAlert } from "@cirque/contracts";
import { AlertTriangle, ChevronDown, ChevronUp } from "lucide-react";
import { memo, useCallback, useMemo, useState } from "react";

export interface AlertsBannerProps {
  source: AlertsSource;
  timezone: string;
  now: number | null;
}

const AlertBannerCard = memo(function AlertBannerCard({
  alert,
  isExpanded,
  timezone,
  now,
  onToggle,
}: {
  alert: WeatherAlert;
  isExpanded: boolean;
  timezone: string;
  now: number | null;
  onToggle: (id: string) => void;
}) {
  const severe = isSevereAlertSeverity(alert.severity);
  const expiresLabel = useMemo(
    () => formatAlertExpiry(alert.expiresAt, timezone),
    [alert.expiresAt, timezone],
  );
  const countdown = formatAlertCountdown(alert, now);

  return (
    <article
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
              <span className="text-sm font-semibold tracking-tight text-ink">{alert.event}</span>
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
                  {countdown ? ` (${countdown})` : ""}
                </span>
              )}
            </div>
            <p className="text-xs leading-relaxed text-ink-secondary">{alert.headline}</p>
          </div>
        </div>

        {alert.description && (
          <button
            type="button"
            onClick={() => onToggle(alert.id)}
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
});

export function AlertsBanner({ source, timezone, now }: AlertsBannerProps) {
  const [expandedIds, setExpandedIds] = useState<Record<string, boolean>>({});
  const sortedAlerts = useMemo(() => sortWeatherAlertsBySeverity(source.alerts), [source.alerts]);
  const expandableAlerts = useMemo(
    () => sortedAlerts.filter((alert) => Boolean(alert.description)),
    [sortedAlerts],
  );
  const toggleAlert = useCallback((id: string) => {
    setExpandedIds((prev) => ({ ...prev, [id]: !prev[id] }));
  }, []);

  if (sortedAlerts.length === 0) {
    return null;
  }

  const lastChecked = formatLastChecked(source, timezone, now);
  const allExpanded =
    expandableAlerts.length > 1 && expandableAlerts.every((alert) => Boolean(expandedIds[alert.id]));

  const toggleAll = () => {
    if (allExpanded) {
      setExpandedIds({});
      return;
    }
    const next: Record<string, boolean> = {};
    for (const alert of expandableAlerts) {
      next[alert.id] = true;
    }
    setExpandedIds(next);
  };

  return (
    <section aria-label="Active weather alerts" className="space-y-2.5">
      {(lastChecked || expandableAlerts.length > 1) && (
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-ink-secondary">
          <span className="tabular-nums">
            {lastChecked
              ? `Alerts could not be updated. ${lastChecked}`
              : `${sortedAlerts.length} active advisories`}
          </span>
          {expandableAlerts.length > 1 && (
            <button
              type="button"
              onClick={toggleAll}
              className="cursor-pointer font-medium text-glacier underline-offset-2 hover:underline"
            >
              {allExpanded ? "Collapse all alerts" : "Expand all alerts"}
            </button>
          )}
        </div>
      )}
      {sortedAlerts.map((alert) => (
        <AlertBannerCard
          key={alert.id}
          alert={alert}
          isExpanded={Boolean(expandedIds[alert.id])}
          timezone={timezone}
          now={now}
          onToggle={toggleAlert}
        />
      ))}
    </section>
  );
}
