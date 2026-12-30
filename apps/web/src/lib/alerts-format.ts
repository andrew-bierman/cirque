import type { WeatherAlert } from "@cirque/contracts";

const SEVERITY_RANK: Record<string, number> = {
  extreme: 4,
  severe: 3,
  moderate: 2,
  minor: 1,
  unknown: 0,
};

const MINUTE_MS = 60_000;
const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;

function formatDurationCompact(ms: number): string {
  const clampedMs = Math.max(MINUTE_MS, ms);
  if (clampedMs >= DAY_MS) {
    const days = Math.floor(clampedMs / DAY_MS);
    const hours = Math.floor((clampedMs % DAY_MS) / HOUR_MS);
    return hours > 0 ? `${days}d ${hours}h` : `${days}d`;
  }
  if (clampedMs >= HOUR_MS) {
    const hours = Math.floor(clampedMs / HOUR_MS);
    const mins = Math.floor((clampedMs % HOUR_MS) / MINUTE_MS);
    return mins > 0 ? `${hours}h ${mins}m` : `${hours}h`;
  }
  return `${Math.max(1, Math.round(clampedMs / MINUTE_MS))}m`;
}

const MAX_ALERT_EXPIRY_FORMATTERS = 64;
const alertExpiryFormatterCache = new Map<string, Intl.DateTimeFormat | null>();

function getAlertExpiryFormatter(timeZone: string): Intl.DateTimeFormat | null {
  const cached = alertExpiryFormatterCache.get(timeZone);
  if (cached !== undefined) {
    alertExpiryFormatterCache.delete(timeZone);
    alertExpiryFormatterCache.set(timeZone, cached);
    return cached;
  }
  let formatter: Intl.DateTimeFormat | null;
  try {
    formatter = new Intl.DateTimeFormat("en-US", {
      weekday: "short",
      hour: "numeric",
      minute: "2-digit",
      timeZone,
    });
  } catch {
    formatter = null;
  }
  while (alertExpiryFormatterCache.size >= MAX_ALERT_EXPIRY_FORMATTERS) {
    const oldestKey = alertExpiryFormatterCache.keys().next().value;
    if (oldestKey === undefined) break;
    alertExpiryFormatterCache.delete(oldestKey);
  }
  alertExpiryFormatterCache.set(timeZone, formatter);
  return formatter;
}

/** Sorts alerts by descending severity (`extreme > severe > moderate > minor`), then earliest expiry. */
export function sortWeatherAlertsBySeverity(alerts: readonly WeatherAlert[]): WeatherAlert[] {
  if (alerts.length <= 1) return [...alerts];
  const keyed = new Array<{
    alert: WeatherAlert;
    rank: number;
    expMs: number;
    hasValidExp: boolean;
  }>(alerts.length);
  for (let i = 0; i < alerts.length; i++) {
    const alert = alerts[i]!;
    const expMs = Date.parse(alert.expiresAt);
    keyed[i] = {
      alert,
      rank: SEVERITY_RANK[alert.severity.toLowerCase()] ?? 0,
      expMs,
      hasValidExp: Number.isFinite(expMs),
    };
  }
  keyed.sort((a, b) => {
    const rankDiff = b.rank - a.rank;
    if (rankDiff !== 0) return rankDiff;
    if (a.hasValidExp && b.hasValidExp && a.expMs !== b.expMs) return a.expMs - b.expMs;
    if (a.hasValidExp !== b.hasValidExp) return a.hasValidExp ? -1 : 1;
    return a.alert.id.localeCompare(b.alert.id);
  });
  const sorted = new Array<WeatherAlert>(keyed.length);
  for (let i = 0; i < keyed.length; i++) {
    sorted[i] = keyed[i]!.alert;
  }
  return sorted;
}

/** Formats a relative countdown (`Starts in 2h`, `4h 15m left`) when `now` is hydrated and timestamps are valid. */
export function formatAlertCountdown(
  alert: Pick<WeatherAlert, "startsAt" | "expiresAt">,
  now: number | null,
): string | null {
  if (now === null || !Number.isFinite(now)) return null;
  const startsMs = Date.parse(alert.startsAt);
  if (Number.isFinite(startsMs) && startsMs > now + MINUTE_MS) {
    return `Starts in ${formatDurationCompact(startsMs - now)}`;
  }
  const expiresMs = Date.parse(alert.expiresAt);
  if (Number.isFinite(expiresMs) && expiresMs > now) {
    return `${formatDurationCompact(expiresMs - now)} left`;
  }
  return null;
}

/** Formats an alert expiration timestamp in the resort's local timezone. */
export function formatAlertExpiry(expiresAt: string, timezone?: string): string | null {
  if (!expiresAt) return null;
  const ts = Date.parse(expiresAt);
  if (!Number.isFinite(ts)) return null;
  const formatter = getAlertExpiryFormatter(timezone || "UTC");
  if (formatter) {
    try {
      return formatter.format(ts);
    } catch {
      // Fall back to ISO timestamp below if formatting fails.
    }
  }
  return new Date(ts).toISOString().slice(0, 16).replace("T", " ");
}
