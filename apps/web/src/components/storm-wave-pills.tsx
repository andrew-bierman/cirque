import { summarizeStormWaves } from "@/lib/compare-h2h-brief";
import type { StormWave } from "@/lib/storm-intelligence";
import { type UnitSystem, formatSlr, formatSnow } from "@/lib/units";
import { cn } from "@/lib/utils";
import { CloudSnow } from "lucide-react";
import { memo, useMemo } from "react";

export interface StormWavePillsProps {
  waves: readonly StormWave[];
  activeWaveId: string | null;
  unit: UnitSystem;
  onSelectWave: (wave: StormWave) => void;
}

export const StormWavePills = memo(function StormWavePills({
  waves,
  activeWaveId,
  unit,
  onSelectWave,
}: StormWavePillsProps) {
  const summary = useMemo(() => summarizeStormWaves(waves), [waves]);

  if (waves.length === 0) {
    return null;
  }

  return (
    <div
      data-testid="storm-waves"
      className="flex flex-wrap items-center gap-1.5"
      role="group"
      aria-label="Storm waves"
    >
      <span className="inline-flex items-center gap-1 text-[11px] font-medium text-ink-muted tabular-nums">
        <CloudSnow className="h-3.5 w-3.5 text-glacier" aria-hidden="true" />
        <span>
          {summary.count > 1
            ? `${summary.count} storm waves (${formatSnow(summary.totalSnowCm, unit)}):`
            : "Storm waves:"}
        </span>
      </span>
      {waves.map((wave) => {
        const isActive = wave.id === activeWaveId;
        const isHeaviest = summary.heaviestWaveId === wave.id;
        return (
          <button
            key={wave.id}
            type="button"
            data-testid={`storm-wave-pill-${wave.index}`}
            aria-pressed={isActive}
            onClick={() => onSelectWave(wave)}
            className={cn(
              "inline-flex cursor-pointer items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-medium transition-colors tabular-nums focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-glacier",
              isActive
                ? "border-glacier/55 bg-glacier-soft text-glacier"
                : "border-border/70 bg-surface-subtle/50 text-ink-secondary hover:border-glacier/40 hover:text-ink",
            )}
          >
            <span className="font-semibold text-ink">
              {waves.length > 1 ? `Wave ${wave.index}` : "Storm"}
            </span>
            <span>{wave.windowLabel}</span>
            <span className="font-semibold text-glacier">
              {formatSnow(wave.totalSnowCm, unit)}
            </span>
            {isHeaviest && (
              <span className="rounded-full bg-glacier/15 px-1.5 py-0.25 text-[10px] font-semibold text-glacier">
                Peak
              </span>
            )}
            <span className="hidden text-ink-muted sm:inline">
              (peak {formatSnow(wave.peakRateCmHr, unit, { decimals: 1 })}/hr ·{" "}
              {formatSlr(wave.avgSlr)})
            </span>
          </button>
        );
      })}
    </div>
  );
});
