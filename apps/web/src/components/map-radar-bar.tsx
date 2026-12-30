import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import type { RadarFrameSummary, RegionPreset } from "@/lib/map-helpers";
import { CONTINENT_OPTIONS } from "@/lib/regions";
import { ChevronLeft, ChevronRight, LocateFixed, Pause, Play, Radio } from "lucide-react";
import { memo } from "react";

const REGION_PRESET_ENTRIES: ReadonlyArray<readonly [RegionPreset, string]> = [
  ["all", "All"],
  ...CONTINENT_OPTIONS.map((option) => [option.key, option.label] as const),
];

interface RadarScrubberProps {
  radarFrameCount: number;
  activeRadarIdx: number;
  radarFrameSummary: RadarFrameSummary | null;
  radarTimeLabel: string | null;
  onSelectRadarFrame: (index: number) => void;
  onStepRadarFrame: (delta: number) => void;
}

const RadarTimelineScrubber = memo(function RadarTimelineScrubber({
  radarFrameCount,
  activeRadarIdx,
  radarFrameSummary,
  radarTimeLabel,
  onSelectRadarFrame,
  onStepRadarFrame,
}: RadarScrubberProps) {
  const valueText = radarFrameSummary
    ? `${radarFrameSummary.phaseLabel} frame ${radarFrameSummary.positionLabel}${radarTimeLabel ? ` (${radarTimeLabel})` : ""}`
    : undefined;

  return (
    <div data-testid="map-radar-scrubber" title={valueText} className="flex items-center gap-1.5">
      <Button
        variant="outline"
        size="sm"
        className="h-8 w-8 px-0"
        onClick={() => onStepRadarFrame(-1)}
        aria-label="Previous radar frame"
      >
        <ChevronLeft className="h-3.5 w-3.5" aria-hidden="true" />
      </Button>
      <input
        type="range"
        min={0}
        max={radarFrameCount - 1}
        value={activeRadarIdx}
        onChange={(event) => onSelectRadarFrame(Number(event.target.value))}
        aria-label="Scrub radar timeline"
        aria-valuetext={valueText}
        className="h-1.5 w-20 cursor-pointer accent-glacier sm:w-24"
      />
      <Button
        variant="outline"
        size="sm"
        className="h-8 w-8 px-0"
        onClick={() => onStepRadarFrame(1)}
        aria-label="Next radar frame"
      >
        <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />
      </Button>
      {radarFrameSummary && (
        <span className="hidden items-center gap-1.5 text-xs text-ink-muted tabular-nums md:inline-flex">
          <Badge
            data-testid="map-radar-phase"
            variant={radarFrameSummary.phaseLabel === "Nowcast" ? "glacier" : "outline"}
            className="px-1.5 py-0 text-[11px]"
          >
            {radarFrameSummary.phaseLabel}
          </Badge>
          <span>{radarFrameSummary.positionLabel}</span>
        </span>
      )}
    </div>
  );
});

const RadarStatusControls = memo(function RadarStatusControls({
  radarQueryPending,
  radarAvailable,
  showRadar,
  radarTimeLabel,
  radarFrameCount,
  activeRadarIdx,
  radarFrameSummary,
  isPlayingRadar,
  onTogglePlayRadar,
  onSelectRadarFrame,
  onStepRadarFrame,
}: {
  radarQueryPending: boolean;
  radarAvailable: boolean;
  showRadar: boolean;
  radarTimeLabel: string | null;
  radarFrameCount: number;
  activeRadarIdx: number;
  radarFrameSummary: RadarFrameSummary | null;
  isPlayingRadar: boolean;
  onTogglePlayRadar: () => void;
  onSelectRadarFrame: (index: number) => void;
  onStepRadarFrame: (delta: number) => void;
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

      {showRadar && radarFrameCount > 1 && (
        <RadarTimelineScrubber
          radarFrameCount={radarFrameCount}
          activeRadarIdx={activeRadarIdx}
          radarFrameSummary={radarFrameSummary}
          radarTimeLabel={radarTimeLabel}
          onSelectRadarFrame={onSelectRadarFrame}
          onStepRadarFrame={onStepRadarFrame}
        />
      )}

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
});

export const MapRegionAndRadarBar = memo(function MapRegionAndRadarBar({
  regionPreset,
  onSelectPreset,
  radarQueryPending,
  radarAvailable,
  showRadar,
  radarTimeLabel,
  radarFrameCount,
  activeRadarIdx,
  radarFrameSummary,
  isPlayingRadar,
  onTogglePlayRadar,
  onSelectRadarFrame,
  onStepRadarFrame,
}: {
  regionPreset: RegionPreset;
  onSelectPreset: (preset: RegionPreset) => void;
  radarQueryPending: boolean;
  radarAvailable: boolean;
  showRadar: boolean;
  radarTimeLabel: string | null;
  radarFrameCount: number;
  activeRadarIdx: number;
  radarFrameSummary: RadarFrameSummary | null;
  isPlayingRadar: boolean;
  onTogglePlayRadar: () => void;
  onSelectRadarFrame: (index: number) => void;
  onStepRadarFrame: (delta: number) => void;
}) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-surface-subtle/40 px-4 py-2.5">
      <div className="flex flex-wrap items-center gap-1.5">
        <span className="mr-1 inline-flex items-center gap-1 text-xs text-ink-muted">
          <LocateFixed className="h-3.5 w-3.5" aria-hidden="true" />
          Region:
        </span>
        {REGION_PRESET_ENTRIES.map(([key, label]) => (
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
        radarFrameCount={radarFrameCount}
        activeRadarIdx={activeRadarIdx}
        radarFrameSummary={radarFrameSummary}
        isPlayingRadar={isPlayingRadar}
        onTogglePlayRadar={onTogglePlayRadar}
        onSelectRadarFrame={onSelectRadarFrame}
        onStepRadarFrame={onStepRadarFrame}
      />
    </div>
  );
});

