import type { TravelCorridorResponse } from "@/lib/api";
import type { TravelTractionCheckpoint } from "@cirque/contracts";

export type TravelCorridorPayload = TravelCorridorResponse & {
  traction: TravelCorridorResponse["traction"] & {
    checkpoints?: TravelTractionCheckpoint[];
  };
};

const RESORT_CORRIDORS: Record<string, string> = {
  alta: "little-cottonwood-canyon",
  snowbird: "little-cottonwood-canyon",
  "mt-superior": "little-cottonwood-canyon",
  brighton: "big-cottonwood-canyon",
  solitude: "big-cottonwood-canyon",
  "palisades-tahoe": "donner-pass-i80",
};

export interface CorridorBadge {
  label: string;
  variant: "rose" | "glacier";
}

export interface TravelCorridorCheckpointView {
  id: string;
  name: string;
  direction: string;
  milepost: number;
  code: string;
  isActiveRestriction: boolean;
}

export interface TravelCorridorViewModel {
  corridorName: string;
  roadway: string;
  corridorHeading: string;
  sourceUrl: string | null;
  traction: CorridorBadge | null;
  publishedOrderSummary: string | null;
  checkpoints: TravelCorridorCheckpointView[];
  closure: CorridorBadge | null;
  closureDetails: string[];
  alertBadge: CorridorBadge | null;
  showSampledScope: boolean;
  hasHazard: boolean;
  observations: TravelCorridorResponse["road"]["observations"];
  alerts: TravelCorridorResponse["alerts"]["items"];
  updatedLabel: string;
}

const CHECKED_TIMESTAMP_FORMAT = new Intl.DateTimeFormat(undefined, {
  month: "short",
  day: "numeric",
  hour: "numeric",
  minute: "2-digit",
});

const UPPERCASE_TRAVEL_TOKENS = new Set(["4WD", "AWD", "EB", "WB", "NB", "SB"]);

export function corridorIdForResort(slug: string): string | null {
  return Object.prototype.hasOwnProperty.call(RESORT_CORRIDORS, slug)
    ? RESORT_CORRIDORS[slug]!
    : null;
}

export function hasVerifiedTravelData(data: TravelCorridorPayload): boolean {
  const hasRoadObservations = data.road.status === "reported" && data.road.observations.length > 0;
  const hasTraction = data.traction.status !== "unknown";
  const hasFreshCheckpoints = (data.traction.checkpoints ?? []).some((cp) => cp.fresh);
  const hasClosure = data.closure.status !== "unknown";
  const hasAlerts = data.alerts.status === "reported" && data.alerts.items.length > 0;
  return hasRoadObservations || hasTraction || hasFreshCheckpoints || hasClosure || hasAlerts;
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
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return "Timestamp unavailable";
  return CHECKED_TIMESTAMP_FORMAT.format(ms);
}

function humanizeToken(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return "";
  if (!trimmed.includes("_")) return trimmed;
  return trimmed
    .split("_")
    .filter(Boolean)
    .map((part) => {
      const upper = part.toUpperCase();
      if (UPPERCASE_TRAVEL_TOKENS.has(upper)) {
        return upper;
      }
      if (part.toLowerCase() === "or") return "or";
      return part.charAt(0).toUpperCase() + part.slice(1).toLowerCase();
    })
    .join(" ");
}

function formatPublishedOrder(
  traction: TravelCorridorResponse["traction"],
): string | null {
  const order = traction.publishedOrder;
  if (!order || traction.status === "unknown") return null;
  const orderType = humanizeToken(order.type);
  if (!orderType || orderType.toLowerCase() === "none") return null;
  const direction = order.direction ? humanizeToken(order.direction) : "";
  return direction ? `${orderType} · ${direction}` : orderType;
}

function deriveFreshCheckpoints(
  checkpoints: readonly TravelTractionCheckpoint[] | undefined,
): TravelCorridorCheckpointView[] {
  if (!checkpoints || checkpoints.length === 0) return [];
  return checkpoints
    .filter((cp) => cp.fresh)
    .sort((a, b) => a.milepost - b.milepost || a.name.localeCompare(b.name))
    .slice(0, 6)
    .map((cp) => {
      const code = cp.code.trim().toUpperCase();
      return {
        id: cp.id,
        name: cp.name.trim(),
        direction: cp.direction.trim(),
        milepost: cp.milepost,
        code,
        isActiveRestriction: code !== "R-0" && code !== "R0" && code.length > 0,
      };
    });
}

function deriveClosureDetails(closure: TravelCorridorResponse["closure"]): string[] {
  if (closure.status === "unknown" || closure.events.length === 0) return [];
  return closure.events.slice(0, 4).map((ev) => {
    const scopeLabel =
      ev.scope === "both_directions" || ev.scope === "full"
        ? "Full closure (both directions)"
        : ev.scope === "directional"
          ? "Directional closure"
          : `${humanizeToken(ev.scope)} closure`;
    const direction = ev.direction ? humanizeToken(ev.direction) : "";
    return direction ? `${scopeLabel} · ${direction}` : scopeLabel;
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
  data: TravelCorridorPayload,
): TravelCorridorViewModel {
  const updatedIso =
    pickLatestValidTimestamp([
      data.road.source.updatedAt,
      data.closure.source.updatedAt,
      data.alerts.source.updatedAt,
      data.traction.source.updatedAt,
    ]) ?? data.checkedAt;
  const traction = tractionBadge(data.traction);
  const closure = closureBadge(data.closure);
  const alert = alertBadge(data.alerts);
  const checkpoints = deriveFreshCheckpoints(data.traction.checkpoints);
  const hasHazard =
    closure !== null ||
    traction?.variant === "rose" ||
    alert !== null ||
    checkpoints.some((cp) => cp.isActiveRestriction);

  return {
    corridorName: data.corridor.name,
    roadway: data.corridor.roadway,
    corridorHeading: formatCorridorHeading(data.corridor.roadway, data.corridor.name),
    sourceUrl: sanitizeSourceUrl(data.road.source.url),
    traction,
    publishedOrderSummary: formatPublishedOrder(data.traction),
    checkpoints,
    closure,
    closureDetails: deriveClosureDetails(data.closure),
    alertBadge: alert,
    showSampledScope: data.traction.scope === "sampled_checkpoints_only" && traction !== null,
    hasHazard,
    observations: data.road.status === "reported" ? data.road.observations.slice(0, 6) : [],
    alerts: data.alerts.status === "reported" ? data.alerts.items.slice(0, 2) : [],
    updatedLabel: formatCheckedTimestamp(updatedIso),
  };
}
