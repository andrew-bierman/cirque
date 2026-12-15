import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { type TravelCorridorResponse, fetchTravelCorridor } from "@/lib/api";
import { useQuery } from "@tanstack/react-query";
import { Car, ExternalLink, ShieldAlert } from "lucide-react";

const RESORT_CORRIDORS: Record<string, string> = {
  alta: "little-cottonwood-canyon",
  snowbird: "little-cottonwood-canyon",
  brighton: "big-cottonwood-canyon",
  solitude: "big-cottonwood-canyon",
  "palisades-tahoe": "donner-pass-i80",
};

export function corridorIdForResort(slug: string): string | null {
  return RESORT_CORRIDORS[slug] ?? null;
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

function tractionBadge(traction: TravelCorridorResponse["traction"]): {
  label: string;
  variant: "rose" | "glacier" | "outline";
} {
  if (traction.status === "required") {
    return { label: "Traction Law Required", variant: "rose" };
  }
  if (traction.status === "not_required") {
    return { label: "No Active Traction Order", variant: "glacier" };
  }
  return { label: "Traction Status Unknown", variant: "outline" };
}

function closureBadge(closure: TravelCorridorResponse["closure"]): {
  label: string;
  variant: "rose" | "outline";
} {
  if (closure.status === "closed") {
    return { label: "Road Closed", variant: "rose" };
  }
  if (closure.status === "directional") {
    return { label: "Directional Hold / Closure", variant: "rose" };
  }
  return { label: "Closure Status Unknown", variant: "outline" };
}

export function TravelCorridorCard({ resortSlug }: { resortSlug: string }) {
  const corridorId = corridorIdForResort(resortSlug);

  const query = useQuery({
    queryKey: ["travel-corridor", corridorId],
    queryFn: () => fetchTravelCorridor(corridorId ?? ""),
    enabled: corridorId !== null,
    staleTime: 60_000,
    retry: 1,
  });

  if (!corridorId) return null;

  if (query.isPending) {
    return <Skeleton className="h-36 w-full rounded-2xl" />;
  }

  if (query.isError || !query.data) {
    return (
      <Card>
        <CardContent className="flex items-center gap-3 pt-6 text-xs text-ink-muted">
          <ShieldAlert className="h-4 w-4 shrink-0 text-ink-muted" aria-hidden="true" />
          <span>Ski-access road status is currently unavailable from the agency feed.</span>
        </CardContent>
      </Card>
    );
  }

  const data = query.data;
  const traction = tractionBadge(data.traction);
  const closure = closureBadge(data.closure);
  const updatedLabel = formatCheckedTimestamp(data.road.source.updatedAt ?? data.checkedAt);

  return (
    <Card>
      <CardHeader className="pb-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <CardTitle className="flex items-center gap-2 text-base">
            <Car className="h-4 w-4 text-glacier" aria-hidden="true" />
            <span>
              Ski-Access Road Status — {data.corridor.roadway} {data.corridor.name}
            </span>
          </CardTitle>
          <a
            href={data.road.source.url}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1 text-xs font-medium text-glacier hover:underline"
          >
            Official Agency Feed
            <ExternalLink className="h-3 w-3" aria-hidden="true" />
          </a>
        </div>
      </CardHeader>
      <CardContent className="space-y-3 text-xs">
        <div className="flex flex-wrap items-center gap-2">
          <Badge variant={traction.variant}>{traction.label}</Badge>
          <Badge variant={closure.variant}>{closure.label}</Badge>
          {data.traction.scope === "sampled_checkpoints_only" && (
            <span className="text-ink-muted">Sampled checkpoints only</span>
          )}
        </div>

        {data.road.status === "reported" && data.road.observations.length > 0 ? (
          <ul className="space-y-1 text-ink-secondary">
            {data.road.observations.slice(0, 3).map((obs) => (
              <li key={`${obs.segment}-${obs.condition}`}>
                <span className="font-medium text-ink">{obs.segment}:</span> {obs.condition}
                {obs.restriction ? ` (${obs.restriction})` : ""}
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-ink-muted">
            {data.road.reason ?? "No road surface observations currently reported."}
          </p>
        )}

        <p className="text-[11px] text-ink-muted">
          Road conditions are separate from mountain snowfall forecasts. Checked {updatedLabel}.
        </p>
      </CardContent>
    </Card>
  );
}
