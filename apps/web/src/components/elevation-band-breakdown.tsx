import {
  type BandPhaseStatus,
  deriveElevationBandBreakdown,
} from "@/lib/storm-intelligence";
import {
  type UnitSystem,
  formatElevation,
  formatSlr,
  formatSnow,
  formatTemp,
} from "@/lib/units";
import { cn } from "@/lib/utils";
import type { ElevationBandKey, ForecastResponse, Resort } from "@cirque/contracts";
import { memo, useMemo } from "react";

const PHASE_COPY: Record<BandPhaseStatus, { label: string; className: string }> = {
  snow: {
    label: "All snow",
    className: "text-glacier",
  },
  "snow-line": {
    label: "Near snow line",
    className: "text-amber",
  },
  "mix-risk": {
    label: "Mix / rain risk",
    className: "text-rose",
  },
};

export interface ElevationBandBreakdownProps {
  resort: Resort;
  forecast: ForecastResponse;
  selectedBand: ElevationBandKey;
  onSelectBand: (band: ElevationBandKey) => void;
  snowLineM: number;
  unit: UnitSystem;
}

export const ElevationBandBreakdown = memo(function ElevationBandBreakdown({
  resort,
  forecast,
  selectedBand,
  onSelectBand,
  snowLineM,
  unit,
}: ElevationBandBreakdownProps) {
  const rows = useMemo(
    () => deriveElevationBandBreakdown(resort, forecast, snowLineM),
    [resort, forecast, snowLineM],
  );

  return (
    <section
      aria-label="Elevation band snowfall breakdown"
      data-testid="elevation-band-breakdown"
      className="border-t border-border/70 px-5 py-3.5 sm:px-6"
    >
      <div className="mb-2 flex items-center justify-between gap-2 text-[11px] text-ink-muted">
        <span className="font-medium uppercase tracking-wide">
          Elevation Snow Breakdown
        </span>
        <span className="tabular-nums">
          Snow line {formatElevation(snowLineM, unit)}
        </span>
      </div>

      <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
        {rows.map((row) => {
          const isSelected = row.bandKey === selectedBand;
          const phase = PHASE_COPY[row.phaseStatus];
          return (
            <button
              key={row.bandKey}
              type="button"
              data-testid={`band-breakdown-${row.bandKey}`}
              aria-pressed={isSelected}
              onClick={() => onSelectBand(row.bandKey)}
              className={cn(
                "flex cursor-pointer flex-col gap-1.5 rounded-2xl border px-3 py-2.5 text-left transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-glacier",
                isSelected
                  ? "border-glacier/50 bg-glacier-soft/55 dark:border-glacier/55 dark:bg-glacier/14"
                  : "border-border/60 bg-surface-subtle/35 hover:border-border-strong hover:bg-surface-subtle/70",
              )}
            >
              <div className="flex items-baseline justify-between gap-2">
                <span className="text-xs font-semibold text-ink">
                  {row.label}
                  <span className="ml-1.5 font-normal text-ink-muted tabular-nums">
                    {formatElevation(row.elevationM, unit, row.elevationFt)}
                  </span>
                </span>
                <span className="text-sm font-semibold text-ink tabular-nums">
                  {formatSnow(row.snow24h.p50Cm, unit)}
                  <span className="ml-1 text-[10px] font-normal text-ink-muted">24h</span>
                </span>
              </div>

              <div
                aria-hidden="true"
                className="h-1.5 w-full overflow-hidden rounded-full bg-surface-subtle"
              >
                {row.relativeSnow24hPct > 0 && (
                  <div
                    className={cn(
                      "h-full rounded-full transition-all duration-200",
                      isSelected ? "bg-glacier" : "bg-glacier/65",
                    )}
                    style={{ width: `${row.relativeSnow24hPct}%` }}
                  />
                )}
              </div>

              <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-0.5 text-[11px] tabular-nums">
                <span className="text-ink-secondary">
                  {formatTemp(row.currentTempC, unit)} · {formatSlr(row.avgSlr24h)} · 7d{" "}
                  <strong className="font-medium text-ink">
                    {formatSnow(row.snow7d.p50Cm, unit)}
                  </strong>
                </span>
                <span className={cn("font-medium", phase.className)}>{phase.label}</span>
              </div>
            </button>
          );
        })}
      </div>
    </section>
  );
});
