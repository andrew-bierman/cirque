import type { TravelCorridorResponse } from "@/lib/api";

const RESORT_CORRIDORS: Record<string, string> = {
  alta: "little-cottonwood-canyon",
  snowbird: "little-cottonwood-canyon",
  brighton: "big-cottonwood-canyon",
  solitude: "big-cottonwood-canyon",
  "palisades-tahoe": "donner-pass-i80",
};

export interface CorridorBadge {
  label: string;
  variant: "rose" | "glacier";
}

export interface TravelCorridorViewModel {
  corridorName: string;
  roadway: string;
  corridorHeading: string;
  sourceUrl: string | null;
  traction: CorridorBadge | null;
  closure: CorridorBadge | null;
  alertBadge: CorridorBadge | null;
  showSampledScope: boolean;
  observations: TravelCorridorResponse["road"]["observations"];
  alerts: TravelCorridorResponse["alerts"]["items"];
  updatedLabel: string;
}

export function corridorIdForResort(slug: string): string | null {
  return RESORT_CORRIDORS[slug] ?? null;
}

export function hasVerifiedTravelData(data: TravelCorridorResponse): boolean {
  const hasRoadObservations = data.road.status === "reported" && data.road.observations.length > 0;
  const hasTraction = data.traction.status !== "unknown";
  const hasClosure = data.closure.status !== "unknown";
  const hasAlerts = data.alerts.status === "reported" && data.alerts.items.length > 0;
  return hasRoadObservations || hasTraction || hasClosure || hasAlerts;
}

function formatCorridorHeading(roadway: string, corridorName: string): string {
  const cleanRoadway = roadway.trim();
  const cleanName = corridorName.trim();
  if (!cleanRoadway) return cleanName;
  if (!cleanName) return cleanRoadway;
  if (
    cleanName.toLowerCase() === cleanRoadway.toLowerCase() ||
    cleanName.toLowerCase().startsWith(`${cleanRoadway.toLowerCase()} `)
  ) {
    return cleanName;
  }
  return `${cleanRoadway} ${cleanName}`;
}

function sanitizeSourceUrl(rawUrl: string | null | undefined): string | null {
  const trimmed = rawUrl?.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === "https:" || parsed.protocol === "http:" ? trimmed : null;
  } catch {
    return null;
  }
}

function pickLatestValidTimestamp(candidates: Array<string | null | undefined>): string | null {
  let latestIso: string | null = null;
  let latestMs = Number.NEGATIVE_INFINITY;
  for (const iso of candidates) {
    if (!iso) continue;
    const ms = Date.parse(iso);
    if (Number.isFinite(ms) && ms > latestMs) {
      latestMs = ms;
      latestIso = iso;
    }
  }
  return latestIso;
}

function formatCheckedTimestamp(iso: string | null | undefined): string {
  if (!iso) return "Timestamp unavailable";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "Timestamp unavailable";
  return date.toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

function tractionBadge(traction: TravelCorridorResponse["traction"]): CorridorBadge | null {
  if (traction.status === "required") {
    return { label: "Traction Law Required", variant: "rose" };
  }
  if (traction.status === "not_required") {
    return { label: "No Active Traction Order", variant: "glacier" };
  }
  return null;
}

function closureBadge(closure: TravelCorridorResponse["closure"]): CorridorBadge | null {
  if (closure.status === "closed") {
    return { label: "Road Closed", variant: "rose" };
  }
  if (closure.status === "directional") {
    return { label: "Directional Hold / Closure", variant: "rose" };
  }
  return null;
}

function alertBadge(alerts: TravelCorridorResponse["alerts"]): CorridorBadge | null {
  if (alerts.status !== "reported" || alerts.items.length === 0) {
    return null;
  }
  return {
    label: alerts.items.length === 1 ? "Active Weather Alert" : `${alerts.items.length} Active Alerts`,
    variant: "rose",
  };
}

export function deriveTravelCorridorViewModel(
  data: TravelCorridorResponse,
): TravelCorridorViewModel {
  const updatedIso =
    pickLatestValidTimestamp([
      data.road.source.updatedAt,
      data.closure.source.updatedAt,
      data.alerts.source.updatedAt,
      data.traction.source.updatedAt,
    ]) ?? data.checkedAt;
  const traction = tractionBadge(data.traction);

  return {
    corridorName: data.corridor.name,
    roadway: data.corridor.roadway,
    corridorHeading: formatCorridorHeading(data.corridor.roadway, data.corridor.name),
    sourceUrl: sanitizeSourceUrl(data.road.source.url),
    traction,
    closure: closureBadge(data.closure),
    alertBadge: alertBadge(data.alerts),
    showSampledScope: data.traction.scope === "sampled_checkpoints_only" && traction !== null,
    observations: data.road.status === "reported" ? data.road.observations.slice(0, 6) : [],
    alerts: data.alerts.status === "reported" ? data.alerts.items.slice(0, 2) : [],
    updatedLabel: formatCheckedTimestamp(updatedIso),
  };
}
