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
  sourceUrl: string;
  traction: CorridorBadge | null;
  closure: CorridorBadge | null;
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

export function deriveTravelCorridorViewModel(
  data: TravelCorridorResponse,
): TravelCorridorViewModel {
  const updatedIso =
    data.road.source.updatedAt ??
    data.closure.source.updatedAt ??
    data.alerts.source.updatedAt ??
    data.traction.source.updatedAt ??
    data.checkedAt;

  return {
    corridorName: data.corridor.name,
    roadway: data.corridor.roadway,
    sourceUrl: data.road.source.url,
    traction: tractionBadge(data.traction),
    closure: closureBadge(data.closure),
    showSampledScope: data.traction.scope === "sampled_checkpoints_only",
    observations: data.road.status === "reported" ? data.road.observations.slice(0, 6) : [],
    alerts: data.alerts.status === "reported" ? data.alerts.items.slice(0, 2) : [],
    updatedLabel: formatCheckedTimestamp(updatedIso),
  };
}
