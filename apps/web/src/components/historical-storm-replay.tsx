import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { buildHistoricalStormBarsMap } from "@/lib/accuracy-chart-metrics";
import {
  type StormReplayBarEntry,
  buildStormComparisonBars,
  extractStormTypes,
  filterHistoricalStorms,
} from "@/lib/storm-replay-utils";
import { type UnitSystem, convertSnowNumber, formatSnow } from "@/lib/units";
import { cn } from "@/lib/utils";
import { ChevronDown } from "lucide-react";
import { memo, useCallback, useMemo, useState } from "react";

export interface HistoricalStormBenchmark {
  id: string;
  name: string;
  dateRange: string;
  stormType: string;
  station: string;
  slrSummary: string;
  rawGfsCm: number;
  rawEcmwfCm: number;
  rawHrrrCm: number;
  cirqueMlCm: number;
  actualSnotelCm: number;
  synopticNotes: string;
}

const HISTORICAL_STORMS: ReadonlyArray<HistoricalStormBenchmark> = [
  {
    id: "jan-2023-ar",
    name: "Jan 2023 Atmospheric River",
    dateRange: "Jan 14–17, 2023",
    stormType: "Atmospheric River",
    station: "Alta–Collins (9,662 ft) / Atwater SNOTEL 1308",
    slrSummary: "7:1 base → 13:1 finish",
    rawGfsCm: 76,
    rawEcmwfCm: 91,
    rawHrrrCm: 127,
    cirqueMlCm: 111,
    actualSnotelCm: 114,
    synopticNotes:
      "Warm-sector Pacific moisture plume (IVT > 650 kg/m/s) dropped snow levels from 8,200 ft to 5,800 ft behind the cold front. Coarse global grids smoothed Little Cottonwood Canyon orographic lift, while Cirque's terrain-forced QPF downscaling and density-weighted SLR calibration tracked the mid-storm cooling transition.",
  },
  {
    id: "feb-2023-wasatch",
    name: "Feb 2023 Wasatch Deep Cycle",
    dateRange: "Feb 21–24, 2023",
    stormType: "Lake-Enhanced Cold Trough",
    station: "Alta–Collins (9,662 ft) / Snowbird SNOTEL 766",
    slrSummary: "18:1–22:1 blower",
    rawGfsCm: 89,
    rawEcmwfCm: 104,
    rawHrrrCm: 118,
    cirqueMlCm: 131,
    actualSnotelCm: 137,
    synopticNotes:
      "Multi-day northwest flow across an unfrozen Great Salt Lake sustained mesoscale lake-effect bands directly into Little Cottonwood Canyon at -14°C 700 mb temperatures. Raw NWP relied on fixed 10:1 assumptions and missed low-density crystal lofting captured by Cirque's SLR model.",
  },
  {
    id: "mar-2024-frontal",
    name: "Mar 2024 Cold Frontal Surge",
    dateRange: "Mar 2–4, 2024",
    stormType: "Cold Frontal Passage",
    station: "Alta–Collins (9,662 ft) / Atwater SNOTEL 1308",
    slrSummary: "8:1 pre-frontal → 15:1 post-frontal",
    rawGfsCm: 64,
    rawEcmwfCm: 73,
    rawHrrrCm: 98,
    cirqueMlCm: 83,
    actualSnotelCm: 86,
    synopticNotes:
      "Sharp baroclinic cold front with 45 mph WNW ridge gusts flipped cohesive pre-frontal snow into crisp post-frontal orographic showers within 4 hours. Cirque damped HRRR's windward over-amplification while preserving post-frontal orographic enhancement.",
  },
  {
    id: "nov-2024-orographic",
    name: "Nov 2024 Early Season Orographic",
    dateRange: "Nov 25–27, 2024",
    stormType: "Early Season Orographic",
    station: "Alta–Collins (9,662 ft) / Brighton SNOTEL 366",
    slrSummary: "14:1 orographic",
    rawGfsCm: 42,
    rawEcmwfCm: 50,
    rawHrrrCm: 69,
    cirqueMlCm: 59,
    actualSnotelCm: 61,
    synopticNotes:
      "Compact zonal shortwave with 35 kt WSW 700 mb cross-barrier flow focused upper-canyon orographic lift above 8,800 ft. Cirque's elevation-band downscaling separated upper-mountain accumulation from valley rain-snow shadowing.",
  },
];

function formatSignedSnowDelta(deltaCm: number, unit: UnitSystem): string {
  const converted = convertSnowNumber(deltaCm, unit);
  if (Math.abs(converted) < 0.05) {
    return unit === "imperial" ? '0"' : "0 cm";
  }
  const sign = deltaCm > 0 ? "+" : "-";
  return `${sign}${formatSnow(Math.abs(deltaCm), unit)}`;
}

const BAR_FILL_TONE: Record<StormReplayBarEntry["tone"], string> = {
  alpine: "bg-alpine",
  glacier: "bg-glacier",
  muted: "bg-ink-muted/45",
};

const STORM_TYPES = extractStormTypes(HISTORICAL_STORMS);
const STORM_BARS_BY_ID = buildHistoricalStormBarsMap(HISTORICAL_STORMS);

const StormComparisonBars = memo(function StormComparisonBars({
  storm,
  unit,
}: {
  storm: HistoricalStormBenchmark;
  unit: UnitSystem;
}) {
  const bars = STORM_BARS_BY_ID.get(storm.id) ?? buildStormComparisonBars(storm);
  return (
    <div className="mb-3 space-y-1.5" aria-label={`Snowfall comparison bars for ${storm.name}`} role="group">
      {bars.map((entry) => (
        <div key={entry.key} className="grid grid-cols-[100px_1fr_92px] items-center gap-2 text-[11px] tabular-nums">
          <span
            className={cn(
              "truncate",
              entry.key === "cirque"
                ? "font-semibold text-glacier"
                : entry.key === "actual"
                  ? "font-semibold text-alpine"
                  : "text-ink-muted",
            )}
          >
            {entry.label}
          </span>
          <div className="h-2 overflow-hidden rounded-full bg-surface-subtle">
            <div
              className={cn("h-full rounded-full", BAR_FILL_TONE[entry.tone])}
              style={{ width: `${entry.pct}%` }}
            />
          </div>
          <span className="text-right text-ink-secondary">
            <strong className="font-semibold text-ink">{formatSnow(entry.cm, unit)}</strong>
            {entry.key !== "actual" && (
              <span className="ml-1 text-ink-muted">
                ({formatSignedSnowDelta(entry.deltaCm, unit)})
              </span>
            )}
          </span>
        </div>
      ))}
    </div>
  );
});

const HistoricalStormRow = memo(function HistoricalStormRow({
  storm,
  isExpanded,
  unit,
  onToggleStorm,
}: {
  storm: HistoricalStormBenchmark;
  isExpanded: boolean;
  unit: UnitSystem;
  onToggleStorm: (id: string) => void;
}) {
  const detailId = `storm-replay-${storm.id}`;
  const cirqueErrCm = Math.abs(storm.cirqueMlCm - storm.actualSnotelCm);
  const comparisons = [
    {
      label: "Raw GFS",
      forecastCm: storm.rawGfsCm,
      beatCm: Math.abs(storm.rawGfsCm - storm.actualSnotelCm) - cirqueErrCm,
    },
    {
      label: "Raw ECMWF",
      forecastCm: storm.rawEcmwfCm,
      beatCm: Math.abs(storm.rawEcmwfCm - storm.actualSnotelCm) - cirqueErrCm,
    },
    {
      label: "Raw HRRR",
      forecastCm: storm.rawHrrrCm,
      beatCm: Math.abs(storm.rawHrrrCm - storm.actualSnotelCm) - cirqueErrCm,
    },
  ];

  return (
    <div>
      <button
        type="button"
        aria-expanded={isExpanded}
        aria-controls={detailId}
        onClick={() => onToggleStorm(storm.id)}
        className="flex w-full cursor-pointer flex-col gap-3 px-5 py-3.5 text-left transition-colors hover:bg-surface-subtle/40 focus-visible:bg-surface-subtle/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-glacier/50 focus-visible:ring-inset sm:px-6"
      >
        <div className="flex items-start justify-between gap-2">
          <div className="flex flex-col items-start gap-1 sm:flex-row sm:flex-wrap sm:items-center sm:gap-2">
            <span className="text-sm font-semibold text-ink">{storm.name}</span>
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-xs text-ink-muted tabular-nums">{storm.dateRange}</span>
              <Badge variant="outline">{storm.stormType}</Badge>
            </div>
          </div>
          <ChevronDown
            className={cn(
              "mt-0.5 h-4 w-4 shrink-0 text-ink-muted transition-transform duration-150",
              isExpanded && "rotate-180",
            )}
            aria-hidden="true"
          />
        </div>

        <div className="grid grid-cols-2 gap-x-4 gap-y-2 text-xs tabular-nums sm:grid-cols-5">
          <div>
            <span className="block text-[11px] text-ink-muted">Raw GFS</span>
            <span className="font-medium text-ink">
              {formatSnow(storm.rawGfsCm, unit)}
            </span>
          </div>
          <div>
            <span className="block text-[11px] text-ink-muted">Raw ECMWF</span>
            <span className="font-medium text-ink">
              {formatSnow(storm.rawEcmwfCm, unit)}
            </span>
          </div>
          <div>
            <span className="block text-[11px] text-ink-muted">Raw HRRR</span>
            <span className="font-medium text-ink">
              {formatSnow(storm.rawHrrrCm, unit)}
            </span>
          </div>
          <div>
            <span className="block text-[11px] text-ink-muted">Cirque ML</span>
            <span className="font-semibold text-glacier">
              {formatSnow(storm.cirqueMlCm, unit)}
            </span>
          </div>
          <div>
            <span className="block text-[11px] text-ink-muted">Actual SNOTEL</span>
            <span className="font-semibold text-alpine">
              {formatSnow(storm.actualSnotelCm, unit)}
            </span>
          </div>
        </div>
      </button>

      {isExpanded && (
        <div
          id={detailId}
          className="border-t border-border/50 bg-surface-subtle/30 px-5 py-3.5 text-xs sm:px-6"
        >
          <StormComparisonBars storm={storm} unit={unit} />
          <div className="grid gap-3 border-t border-border/40 pt-3 sm:grid-cols-3">
            {comparisons.map((cmp) => (
              <div key={cmp.label} className="space-y-0.5 tabular-nums">
                <p className="font-semibold text-ink">
                  Cirque beat {cmp.label} by{" "}
                  {formatSnow(Math.max(0, cmp.beatCm), unit)}
                </p>
                <p className="text-ink-muted">
                  {cmp.label}:{" "}
                  {formatSignedSnowDelta(cmp.forecastCm - storm.actualSnotelCm, unit)} vs
                  Cirque:{" "}
                  {formatSignedSnowDelta(storm.cirqueMlCm - storm.actualSnotelCm, unit)}
                </p>
              </div>
            ))}
          </div>

          <div className="mt-3 border-t border-border/40 pt-2.5">
            <p className="font-medium text-ink-secondary tabular-nums">
              {storm.station} • SLR {storm.slrSummary}
            </p>
            <p className="mt-1 leading-relaxed text-ink-secondary">
              {storm.synopticNotes}
            </p>
          </div>
        </div>
      )}
    </div>
  );
});

export const HistoricalStormReplayCard = memo(function HistoricalStormReplayCard({
  unit,
  expandedStormIds: controlledExpandedIds,
  onToggleStorm: controlledToggleStorm,
  onSetExpandedStormIds: controlledSetExpandedIds,
}: {
  unit: UnitSystem;
  expandedStormIds?: ReadonlySet<string>;
  onToggleStorm?: (id: string) => void;
  onSetExpandedStormIds?: (next: Set<string>) => void;
}) {
  const [internalExpandedIds, setInternalExpandedIds] = useState<Set<string>>(() => new Set());
  const [selectedType, setSelectedType] = useState<string | null>(null);
  const expandedStormIds = controlledExpandedIds ?? internalExpandedIds;

  const handleToggleStorm = useCallback(
    (stormId: string) => {
      if (controlledToggleStorm) {
        controlledToggleStorm(stormId);
        return;
      }
      setInternalExpandedIds((prev) => {
        const next = new Set(prev);
        if (next.has(stormId)) {
          next.delete(stormId);
        } else {
          next.add(stormId);
        }
        return next;
      });
    },
    [controlledToggleStorm],
  );

  const visibleStorms = useMemo(
    () => filterHistoricalStorms(HISTORICAL_STORMS, selectedType),
    [selectedType],
  );
  const allVisibleExpanded =
    visibleStorms.length > 0 && visibleStorms.every((storm) => expandedStormIds.has(storm.id));

  const setExpandedIds = controlledSetExpandedIds ?? (controlledExpandedIds ? undefined : setInternalExpandedIds);

  const handleToggleAllVisible = () => {
    if (!setExpandedIds) return;
    const next = new Set(expandedStormIds);
    if (allVisibleExpanded) {
      for (const storm of visibleStorms) next.delete(storm.id);
    } else {
      for (const storm of visibleStorms) next.add(storm.id);
    }
    setExpandedIds(next);
  };

  return (
    <Card>
      <CardHeader className="space-y-3">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="min-w-0 flex-1 space-y-1">
            <CardTitle>Historical Storm Replay</CardTitle>
            <CardDescription>
              Alta–Collins and Wasatch SNOTEL storm benchmarks. Select a storm to view model errors
              and weather notes.
            </CardDescription>
          </div>
          {setExpandedIds && visibleStorms.length > 0 && (
            <Button variant="outline" size="sm" onClick={handleToggleAllVisible}>
              {allVisibleExpanded ? "Collapse all" : "Expand all"}
            </Button>
          )}
        </div>

        <div
          role="group"
          aria-label="Filter historical storms by type"
          className="flex flex-wrap items-center gap-1.5"
        >
          <button
            type="button"
            aria-pressed={selectedType === null}
            onClick={() => setSelectedType(null)}
            className={cn(
              "cursor-pointer rounded-full border px-2.5 py-0.5 text-xs font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-glacier",
              selectedType === null
                ? "border-glacier/50 bg-glacier-soft text-ink"
                : "border-border bg-surface text-ink-muted hover:border-border-strong hover:text-ink",
            )}
          >
            All storms ({HISTORICAL_STORMS.length})
          </button>
          {STORM_TYPES.map((type) => {
            const active = selectedType === type;
            return (
              <button
                key={type}
                type="button"
                aria-pressed={active}
                onClick={() => setSelectedType(active ? null : type)}
                className={cn(
                  "cursor-pointer rounded-full border px-2.5 py-0.5 text-xs font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-glacier",
                  active
                    ? "border-glacier/50 bg-glacier-soft text-ink"
                    : "border-border bg-surface text-ink-muted hover:border-border-strong hover:text-ink",
                )}
              >
                {type}
              </button>
            );
          })}
        </div>
      </CardHeader>
      <CardContent className="px-0 pb-2">
        <div className="divide-y divide-border/60">
          {visibleStorms.map((storm) => (
            <HistoricalStormRow
              key={storm.id}
              storm={storm}
              isExpanded={expandedStormIds.has(storm.id)}
              unit={unit}
              onToggleStorm={handleToggleStorm}
            />
          ))}
        </div>
      </CardContent>
    </Card>
  );
});
