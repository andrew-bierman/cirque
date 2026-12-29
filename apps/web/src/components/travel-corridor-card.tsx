import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { fetchTravelCorridor } from "@/lib/api";
import {
  type TravelCorridorViewModel,
  corridorIdForResort,
  deriveTravelCorridorViewModel,
  hasVerifiedTravelData,
} from "@/lib/travel-corridor";
import { useIsHydrated } from "@/lib/use-hydrated";
import { useQuery } from "@tanstack/react-query";
import { Car, ExternalLink } from "lucide-react";

function TravelCorridorBadges({ view }: { view: TravelCorridorViewModel }) {
  if (!view.traction && !view.closure && !view.alertBadge) {
    return null;
  }
  return (
    <div className="flex flex-wrap items-center gap-2">
      {view.traction && <Badge variant={view.traction.variant}>{view.traction.label}</Badge>}
      {view.closure && <Badge variant={view.closure.variant}>{view.closure.label}</Badge>}
      {view.alertBadge && <Badge variant={view.alertBadge.variant}>{view.alertBadge.label}</Badge>}
      {view.showSampledScope && (
        <span className="text-ink-muted">Sampled checkpoints only</span>
      )}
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
        <li key={alert.id}>{alert.message}</li>
      ))}
    </ul>
  );
}

export function TravelCorridorCard({ resortSlug }: { resortSlug: string }) {
  const isHydrated = useIsHydrated();
  const corridorId = corridorIdForResort(resortSlug);

  const query = useQuery({
    queryKey: ["travel-corridor", corridorId],
    queryFn: () => fetchTravelCorridor(corridorId ?? ""),
    enabled: corridorId !== null,
    staleTime: 60_000,
    retry: 1,
  });

  if (!isHydrated || !corridorId || !query.data || !hasVerifiedTravelData(query.data)) {
    return null;
  }

  const view = deriveTravelCorridorViewModel(query.data);

  return (
    <Card>
      <CardHeader className="pb-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <CardTitle className="flex items-center gap-2 text-base">
            <Car className="h-4 w-4 text-glacier" aria-hidden="true" />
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
        <TravelCorridorObservations observations={view.observations} />
        <TravelCorridorAlerts alerts={view.alerts} />
        <p className="text-[11px] text-ink-muted">
          Road conditions are separate from mountain snowfall forecasts. Checked {view.updatedLabel}.
        </p>
      </CardContent>
    </Card>
  );
}
