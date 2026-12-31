/** Pure matching and alert rules for comparing served forecasts with measured snowfall. */

export interface SnowObservation {
  resort?: string;
  date: string;
  observedCm: number;
}

export interface LedgerRow {
  targetWindowEnd: string;
  horizonHours: number;
  cirqueP10Cm: number;
  cirqueP50Cm: number;
  cirqueP90Cm: number;
}

export interface MatchedDay extends SnowObservation {
  targetWindowEnd: string;
  cirqueP10Cm: number;
  cirqueP50Cm: number;
  cirqueP90Cm: number;
}

const MATCH_TOLERANCE_MS = 90 * 60 * 1000;

function localToUtcMs(date: string, hour: number, timeZone: string): number {
  const [year, month, day] = date.split("-").map(Number);
  const guess = Date.UTC(year!, month! - 1, day!, hour);
  const format = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
  const offsetAt = (ms: number) => {
    const parts = format.formatToParts(new Date(ms));
    const get = (type: string) => Number(parts.find((part) => part.type === type)?.value);
    const asUtc = Date.UTC(
      get("year"),
      get("month") - 1,
      get("day"),
      get("hour"),
      get("minute"),
      get("second"),
    );
    return asUtc - ms;
  };
  const firstOffset = offsetAt(guess);
  const candidate = guess - firstOffset;
  const secondOffset = offsetAt(candidate);
  return secondOffset === firstOffset ? candidate : guess - secondOffset;
}

export function matchDays<T extends LedgerRow>(
  observations: SnowObservation[],
  ledgerEntries: T[],
  observedHour: number,
  timeZone: string,
): MatchedDay[] {
  const daily = ledgerEntries.filter((entry) => entry.horizonHours === 24);
  const matched: MatchedDay[] = [];
  for (const observation of observations) {
    const target = localToUtcMs(observation.date, observedHour, timeZone);
    let best: T | undefined;
    let bestDistance = Infinity;
    for (const entry of daily) {
      const end = Date.parse(entry.targetWindowEnd);
      if (!Number.isFinite(end)) continue;
      const distance = Math.abs(end - target);
      if (distance < bestDistance) {
        best = entry;
        bestDistance = distance;
      }
    }
    if (!best || bestDistance > MATCH_TOLERANCE_MS) continue;
    matched.push({
      ...observation,
      targetWindowEnd: best.targetWindowEnd,
      cirqueP10Cm: best.cirqueP10Cm,
      cirqueP50Cm: best.cirqueP50Cm,
      cirqueP90Cm: best.cirqueP90Cm,
    });
  }
  return matched;
}

const sum = (values: number[]) => values.reduce((total, value) => total + value, 0);
const pct = (value: number) => `${Math.round(value * 100)}%`;

export function findAlerts(matched: MatchedDay[], stationDays: number): string[] {
  const alerts: string[] = [];
  if (matched.length === 0 || matched.length < stationDays * 0.5) {
    alerts.push(`monitor blind: matched ${matched.length} of ${stationDays} station days`);
  }

  const observedBig = matched.filter((day) => day.observedCm >= 15);
  if (observedBig.length >= 3) {
    const ratio =
      sum(observedBig.map((day) => day.cirqueP50Cm)) /
      sum(observedBig.map((day) => day.observedCm));
    if (ratio < 0.5) {
      alerts.push(
        `observed >= 15 cm days (${observedBig.length}) were forecast at ${pct(ratio)} of what fell`,
      );
    }
  }

  const forecastBig = matched.filter((day) => day.cirqueP50Cm >= 15);
  if (forecastBig.length >= 5) {
    const ratio =
      sum(forecastBig.map((day) => day.cirqueP50Cm)) /
      sum(forecastBig.map((day) => day.observedCm));
    if (ratio < 0.6 || ratio > 1.6) {
      alerts.push(
        `forecast >= 15 cm days (${forecastBig.length}) averaged ${pct(ratio)} of what fell`,
      );
    }
  }

  const active = matched.filter((day) => day.observedCm >= 1 || day.cirqueP50Cm >= 1);
  if (active.length >= 20) {
    const inside = active.filter(
      (day) => day.observedCm >= day.cirqueP10Cm && day.observedCm <= day.cirqueP90Cm,
    );
    const share = inside.length / active.length;
    if (share < 0.5) {
      alerts.push(
        `only ${pct(share)} of observed snowfall fell inside the p10-p90 forecast range`,
      );
    }
  }

  for (const day of matched) {
    if (day.observedCm >= 25 && day.cirqueP50Cm < day.observedCm * 0.35) {
      alerts.push(
        `${day.resort ?? "unknown"} ${day.date}: observed ${day.observedCm} cm, forecast p50 ${day.cirqueP50Cm} cm`,
      );
    }
  }
  return alerts;
}
