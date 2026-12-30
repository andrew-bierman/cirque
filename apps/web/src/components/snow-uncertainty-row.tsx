import { Badge, type BadgeVariant } from "@/components/ui/badge";
import type { ConfidenceTier, SnowUncertaintySummary } from "@/lib/uncertainty";
import type { UnitSystem } from "@/lib/units";

const CONFIDENCE_VARIANT: Record<ConfidenceTier, BadgeVariant> = {
  high: "alpine",
  moderate: "glacier",
  low: "amber",
};

export function SnowUncertaintyRow({
  uncertainty,
  unit = "imperial",
}: {
  uncertainty: SnowUncertaintySummary;
  unit?: UnitSystem;
}) {
  const threshold6Label = unit === "metric" ? "15 cm+" : '6"+';
  const threshold12Label = unit === "metric" ? "30 cm+" : '12"+';

  return (
    <div className="flex flex-wrap items-center gap-x-2 gap-y-1 pt-0.5 text-[11px] text-ink-muted tabular-nums">
      <Badge
        variant={CONFIDENCE_VARIANT[uncertainty.confidenceTier]}
        className="px-1.5 py-0 text-[10px]"
      >
        {uncertainty.confidenceLabel}
      </Badge>
      {uncertainty.prob6InPct >= 10 && (
        <span>
          {threshold6Label} {uncertainty.prob6InPct}%
        </span>
      )}
      {uncertainty.prob12InPct >= 10 && (
        <span>
          {threshold12Label} {uncertainty.prob12InPct}%
        </span>
      )}
      {uncertainty.modelDivergenceNote && (
        <span className="text-ink-secondary">({uncertainty.modelDivergenceNote})</span>
      )}
    </div>
  );
}
