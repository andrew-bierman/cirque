import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import type { RegionPreset } from "@/lib/map-helpers";
import { CONTINENT_OPTIONS } from "@/lib/regions";
import { LocateFixed, Pause, Play, Radio } from "lucide-react";

function RadarStatusControls({
  radarQueryPending,
  radarAvailable,
  showRadar,
  radarTimeLabel,
  isPlayingRadar,
  onTogglePlayRadar,
}: {
  radarQueryPending: boolean;
  radarAvailable: boolean;
  showRadar: boolean;
  radarTimeLabel: string | null;
  isPlayingRadar: boolean;
  onTogglePlayRadar: () => void;
}) {
  if (radarQueryPending) {
    return (
      <div className="flex flex-wrap items-center gap-2">
        <Badge variant="outline">Loading radar…</Badge>
      </div>
    );
  }

  if (!radarAvailable) {
    return (
      <div className="flex flex-wrap items-center gap-2">
        <Badge variant="outline" title="Continuing with basemap and resort pins">
          Radar offline
        </Badge>
      </div>
    );
  }

  const label = showRadar
    ? `Live Radar${radarTimeLabel ? ` (${radarTimeLabel})` : ""}`
    : "Radar paused";

  return (
    <div className="flex flex-wrap items-center gap-2">
      <Badge variant={showRadar ? "glacier" : "outline"}>
        <Radio className="h-3 w-3" aria-hidden="true" />
        {label}
      </Badge>

      {showRadar && (
        <Button
          variant="outline"
          size="sm"
          onClick={onTogglePlayRadar}
          aria-label={isPlayingRadar ? "Pause radar loop" : "Play radar nowcast loop"}
        >
          {isPlayingRadar ? (
            <Pause className="h-3.5 w-3.5" aria-hidden="true" />
          ) : (
            <Play className="h-3.5 w-3.5" aria-hidden="true" />
          )}
          {isPlayingRadar ? "Pause" : "Play Loop"}
        </Button>
      )}
    </div>
  );
}

export function MapRegionAndRadarBar({
  regionPreset,
  onSelectPreset,
  radarQueryPending,
  radarAvailable,
  showRadar,
  radarTimeLabel,
  isPlayingRadar,
  onTogglePlayRadar,
}: {
  regionPreset: RegionPreset;
  onSelectPreset: (preset: RegionPreset) => void;
  radarQueryPending: boolean;
  radarAvailable: boolean;
  showRadar: boolean;
  radarTimeLabel: string | null;
  isPlayingRadar: boolean;
  onTogglePlayRadar: () => void;
}) {
  const presetEntries = [
    ["all", "All"],
    ...CONTINENT_OPTIONS.map((option) => [option.key, option.label] as const),
  ] as const;

  return (
    <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-surface-subtle/40 px-4 py-2.5">
      <div className="flex flex-wrap items-center gap-1.5">
        <span className="mr-1 inline-flex items-center gap-1 text-xs text-ink-muted">
          <LocateFixed className="h-3.5 w-3.5" aria-hidden="true" />
          Region:
        </span>
        {presetEntries.map(([key, label]) => (
          <Button
            key={key}
            size="sm"
            variant={regionPreset === key ? "primary" : "secondary"}
            aria-pressed={regionPreset === key}
            onClick={() => onSelectPreset(key)}
          >
            {label}
          </Button>
        ))}
      </div>

      <RadarStatusControls
        radarQueryPending={radarQueryPending}
        radarAvailable={radarAvailable}
        showRadar={showRadar}
        radarTimeLabel={radarTimeLabel}
        isPlayingRadar={isPlayingRadar}
        onTogglePlayRadar={onTogglePlayRadar}
      />
    </div>
  );
}

