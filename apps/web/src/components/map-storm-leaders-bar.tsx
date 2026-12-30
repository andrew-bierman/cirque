import {
  type MapStormLeader,
  type SnowWindow,
  getPowderScoreColors,
} from "@/lib/map-helpers";
import { type UnitSystem, formatSnow } from "@/lib/units";
import { cn } from "@/lib/utils";
import { Snowflake } from "lucide-react";
import { memo } from "react";

export interface MapStormLeadersBarProps {
  leaders: readonly MapStormLeader[];
  snowWindow: SnowWindow;
  unit: UnitSystem;
  selectedSlug: string;
  hasActivePointLocation: boolean;
  onJumpToLeader: (leader: MapStormLeader) => void;
}

export const MapStormLeadersBar = memo(function MapStormLeadersBar({
  leaders,
  snowWindow,
  unit,
  selectedSlug,
  hasActivePointLocation,
  onJumpToLeader,
}: MapStormLeadersBarProps) {
  if (leaders.length === 0) return null;

  return (
    <div
      data-testid="map-storm-leaders"
      role="group"
      aria-label={`Top ${snowWindow} storm leaders`}
      className="flex items-center gap-2 overflow-x-auto border-b border-border bg-surface px-4 py-2"
    >
      <span className="inline-flex shrink-0 items-center gap-1.5 text-xs font-medium text-ink-muted">
        <Snowflake className="h-3.5 w-3.5 text-glacier" aria-hidden="true" />
        <span>Top {snowWindow}:</span>
      </span>

      <div className="flex items-center gap-1.5">
        {leaders.map((leader, idx) => {
          const isSelected = !hasActivePointLocation && leader.slug === selectedSlug;
          const colors = getPowderScoreColors(leader.powderScore);
          const snowText = formatSnow(leader.snowCm, unit);
          return (
            <button
              key={leader.slug}
              type="button"
              aria-pressed={isSelected}
              onClick={() => onJumpToLeader(leader)}
              title={`Fly to ${leader.name} — ${snowText} (${snowWindow} p50, score ${leader.powderScore.toFixed(1)})`}
              className={cn(
                "inline-flex shrink-0 cursor-pointer items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-glacier",
                isSelected
                  ? "border-glacier bg-glacier-soft font-semibold text-ink"
                  : "border-border bg-surface-subtle/60 text-ink hover:border-border-strong hover:bg-surface-subtle",
              )}
            >
              <span
                className="h-2 w-2 shrink-0 rounded-full"
                style={{ backgroundColor: colors.bg }}
                aria-hidden="true"
              />
              <span className="text-ink-muted tabular-nums">#{idx + 1}</span>
              <span className="max-w-[140px] truncate font-medium text-ink">{leader.name}</span>
              <span className="font-semibold text-ink-secondary tabular-nums">{snowText}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
});
