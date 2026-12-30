import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { fetchTravelCorridor } from "@/lib/api";
import {
  type TravelCorridorCheckpointView,
  type TravelCorridorViewModel,
  corridorIdForResort,
  deriveTravelCorridorViewModel,
  hasVerifiedTravelData,
} from "@/lib/travel-corridor";
import { useIsHydrated } from "@/lib/use-hydrated";
import { cn } from "@/lib/utils";
import { useQuery } from "@tanstack/react-query";
import { AlertTriangle, Car, ExternalLink, ShieldAlert } from "lucide-react";
import { useMemo } from "react";

function TravelCorridorBadges({ view }: { view: TravelCorridorViewModel }) {
  if (!view.traction && !view.closure && !view.alertBadge) {
    return null;
  }
  return (
    <div className="flex flex-wrap items-center gap-2">
      {view.traction && <Badge variant={view.traction.variant}>{view.traction.label}</Badge>}
      {view.closure && <Badge variant={view.closure.variant}>{view.closure.label}</Badge>}
      {view.alertBadge && <Badge variant={view.alertBadge.variant}>{view.alertBadge.label}</Badge>}
      {view.publishedOrderSummary && (
        <span
          data-testid="travel-published-order"
          className="font-medium text-ink-secondary"
        >
          {view.publishedOrderSummary}
        </span>
      )}
      {view.showSampledScope && (
        <span className="text-ink-muted">Sampled checkpoints only</span>
      )}
    </div>
  );
}

function TravelClosureEvents({ details }: { details: readonly string[] }) {
  if (details.length === 0) {
    return null;
  }
  return (
    <ul
      data-testid="travel-closures"
      className="space-y-1 rounded-xl border border-rose/25 bg-rose/5 px-3 py-2 text-ink"
    >
      {details.map((detail) => (
        <li key={detail} className="flex items-center gap-1.5 font-medium">
          <ShieldAlert className="h-3.5 w-3.5 shrink-0 text-rose" aria-hidden="true" />
          <span>{detail}</span>
        </li>
      ))}
    </ul>
  );
}

function TravelCheckpointsList({
  checkpoints,
}: {
  checkpoints: readonly TravelCorridorCheckpointView[];
}) {
  if (checkpoints.length === 0) {
    return null;
  }
  return (
    <div data-testid="travel-checkpoints" className="space-y-1.5">
      <p className="text-[11px] font-medium uppercase tracking-wide text-ink-muted">
        Verified Chain-Control Checkpoints
      </p>
      <div className="flex flex-wrap gap-1.5">
        {checkpoints.map((cp) => (
          <span
            key={cp.id}
            className={cn(
              "inline-flex items-center gap-1.5 rounded-lg border px-2 py-1 text-[11px] tabular-nums",
              cp.isActiveRestriction
                ? "border-rose/35 bg-rose/10 text-ink"
                : "border-border/70 bg-surface-subtle/55 text-ink-secondary",
            )}
          >
            <strong
              className={cn(
                "font-semibold",
                cp.isActiveRestriction ? "text-rose" : "text-ink",
              )}
            >
              {cp.code}
            </strong>
            <span>{cp.name}</span>
            {cp.direction && <span className="text-ink-muted">{cp.direction}</span>}
            <span className="text-ink-muted">MP {cp.milepost}</span>
          </span>
        ))}
      </div>
    </div>
  );
}

function TravelCorridorObservations({
  observations,
}: {
  observations: TravelCorridorViewModel["observations"];
}) {
  if (observations.length === 0) {
    return null;
  }
  return (
    <ul className="space-y-1 text-ink-secondary">
      {observations.map((obs) => (
        <li key={`${obs.segment}-${obs.condition}-${obs.restriction ?? ""}-${obs.updatedAt ?? ""}`}>
          <span className="font-medium text-ink">{obs.segment}:</span> {obs.condition}
          {obs.weather ? ` · ${obs.weather}` : ""}
          {obs.restriction ? ` (${obs.restriction})` : ""}
        </li>
      ))}
    </ul>
  );
}

function TravelCorridorAlerts({ alerts }: { alerts: TravelCorridorViewModel["alerts"] }) {
  if (alerts.length === 0) {
    return null;
  }
  return (
    <ul className="space-y-1 text-ink-secondary">
      {alerts.map((alert) => (
        <li key={alert.id} className="flex items-start gap-1.5">
          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber" aria-hidden="true" />
          <span>{alert.message}</span>
        </li>
      ))}
    </ul>
  );
}

export function TravelCorridorCard({ resortSlug }: { resortSlug: string }) {
  const isHydrated = useIsHydrated();
  const corridorId = corridorIdForResort(resortSlug);

  const query = useQuery({
    queryKey: ["travel-corridor", corridorId],
    queryFn: ({ signal }) => fetchTravelCorridor(corridorId ?? "", { signal }),
    enabled: corridorId !== null,
    staleTime: 60_000,
    retry: 1,
  });

  const view = useMemo(() => {
    if (!query.data || !hasVerifiedTravelData(query.data)) {
      return null;
    }
    return deriveTravelCorridorViewModel(query.data);
  }, [query.data]);

  if (!isHydrated || !corridorId || !view) {
    return null;
  }

  return (
    <Card className={cn(view.hasHazard && "border-rose/30")}>
      <CardHeader className="pb-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <CardTitle className="flex items-center gap-2 text-base">
            <Car
              className={cn("h-4 w-4", view.hasHazard ? "text-rose" : "text-glacier")}
              aria-hidden="true"
            />
            <span>Ski-Access Road Status — {view.corridorHeading}</span>
          </CardTitle>
          {view.sourceUrl && (
            <a
              href={view.sourceUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1 text-xs font-medium text-glacier hover:underline"
            >
              Official Agency Feed
              <ExternalLink className="h-3 w-3" aria-hidden="true" />
            </a>
          )}
        </div>
      </CardHeader>
      <CardContent className="space-y-3 text-xs">
        <TravelCorridorBadges view={view} />
        <TravelClosureEvents details={view.closureDetails} />
        <TravelCheckpointsList checkpoints={view.checkpoints} />
        <TravelCorridorObservations observations={view.observations} />
        <TravelCorridorAlerts alerts={view.alerts} />
        <p className="text-[11px] text-ink-muted">
          Road conditions are separate from mountain snowfall forecasts. Checked {view.updatedLabel}.
        </p>
      </CardContent>
    </Card>
  );
}
