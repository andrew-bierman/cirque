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

/** Sorts alerts by descending severity (`extreme > severe > moderate > minor`), then earliest expiry. */
export function sortWeatherAlertsBySeverity(alerts: readonly WeatherAlert[]): WeatherAlert[] {
  if (alerts.length <= 1) return [...alerts];
  return [...alerts].sort((a, b) => {
    const rankDiff =
      (SEVERITY_RANK[b.severity.toLowerCase()] ?? 0) -
      (SEVERITY_RANK[a.severity.toLowerCase()] ?? 0);
    if (rankDiff !== 0) return rankDiff;

    const expA = Date.parse(a.expiresAt);
    const expB = Date.parse(b.expiresAt);
    const validA = Number.isFinite(expA);
    const validB = Number.isFinite(expB);
    if (validA && validB && expA !== expB) return expA - expB;
    if (validA !== validB) return validA ? -1 : 1;
    return a.id.localeCompare(b.id);
  });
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
