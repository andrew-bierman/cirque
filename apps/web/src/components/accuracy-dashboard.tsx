import { MlHoldoutLeaderboard } from "@/components/ml-holdout-leaderboard";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { SortableHeaderButton, getAriaSort } from "@/components/ui/sortable-header";
import { type UnitSystem, cmToIn, convertSnowNumber, formatSnow, snowUnitLabel } from "@/lib/units";
import { cn } from "@/lib/utils";
import type { AccuracyScorecard, ModelMetric } from "@cirque/contracts";
import { type SortingState, flexRender } from "@tanstack/react-table";
import {
  type LegacyColumnDef,
  getCoreRowModel,
  getSortedRowModel,
  legacyCreateColumnHelper,
  useLegacyTable,
} from "@tanstack/react-table/legacy";
import { CheckCircle2, ChevronDown, ShieldCheck } from "lucide-react";
import { useMemo, useState } from "react";
import {
  Bar,
  BarChart,
  CartesianGrid,
  Legend,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";

export interface AccuracyDashboardProps {
  scorecard?: AccuracyScorecard;
  isLoading: boolean;
  unit: UnitSystem;
}

const columnHelper = legacyCreateColumnHelper<ModelMetric>();

const RIGHT_ALIGNED_COLUMNS = new Set([
  "maeCm",
  "rmseCm",
  "biasCm",
  "slrMae",
  "brierScore15cm",
  "skillScoreVsRaw",
]);

function getColumnHeaderPadding(columnId: string): string {
  if (columnId === "displayName") return "py-3 pr-2 pl-6";
  if (columnId === "skillScoreVsRaw") return "py-3 pr-6 pl-3 text-right";
  if (RIGHT_ALIGNED_COLUMNS.has(columnId)) return "px-3 py-3 text-right";
  return "px-3 py-3";
}

function getColumnCellPadding(columnId: string): string {
  if (columnId === "displayName") return "py-3.5 pr-2 pl-6";
  if (columnId === "skillScoreVsRaw") return "py-3.5 pr-6 pl-3 text-right tabular-nums";
  if (RIGHT_ALIGNED_COLUMNS.has(columnId)) return "px-3 py-3.5 text-right tabular-nums";
  return "px-3 py-3.5";
}

function formatErrorCm(cm: number, unit: UnitSystem): string {
  if (unit === "imperial") {
    return `${cmToIn(cm).toFixed(2)}"`;
  }
  return `${cm.toFixed(1)} cm`;
}

function formatBiasCm(cm: number, unit: UnitSystem): string {
  const sign = cm > 0 ? "+" : "";
  if (unit === "imperial") {
    return `${sign}${cmToIn(cm).toFixed(2)}"`;
  }
  return `${sign}${cm.toFixed(1)} cm`;
}

function formatSignedSnowDelta(deltaCm: number, unit: UnitSystem): string {
  const converted = convertSnowNumber(deltaCm, unit);
  if (Math.abs(converted) < 0.05) {
    return unit === "imperial" ? '0"' : "0 cm";
  }
  const sign = deltaCm > 0 ? "+" : "-";
  return `${sign}${formatSnow(Math.abs(deltaCm), unit)}`;
}

interface HistoricalStormBenchmark {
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

const HISTORICAL_STORMS: HistoricalStormBenchmark[] = [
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

export function AccuracyDashboard({ scorecard, isLoading, unit }: AccuracyDashboardProps) {
  const [sorting, setSorting] = useState<SortingState>([
    { id: "maeCm", desc: false },
  ]);
  const [expandedStormIds, setExpandedStormIds] = useState<Set<string>>(() => new Set());

  const toggleStorm = (stormId: string) => {
    setExpandedStormIds((prev) => {
      const next = new Set(prev);
      if (next.has(stormId)) {
        next.delete(stormId);
      } else {
        next.add(stormId);
      }
      return next;
    });
  };

  const models = scorecard?.models ?? [];

  const columns = useMemo(
    () =>
      [
        columnHelper.accessor("displayName", {
        id: "displayName",
        header: "Model",
        cell: ({ row }) => {
          const m = row.original;
          const isCirque = m.category === "cirque_ml";
          return (
            <div className="flex items-center gap-2">
              <span className="font-semibold text-ink">{m.displayName}</span>
              {isCirque && <Badge variant="glacier">ML Ensemble</Badge>}
            </div>
          );
        },
      }),
      columnHelper.accessor("maeCm", {
        id: "maeCm",
        header: "MAE",
        cell: ({ row }) => (
          <span className="font-semibold text-ink">
            {formatErrorCm(row.original.maeCm, unit)}
          </span>
        ),
      }),
      columnHelper.accessor("rmseCm", {
        id: "rmseCm",
        header: "RMSE",
        cell: ({ row }) => (
          <span className="text-ink">{formatErrorCm(row.original.rmseCm, unit)}</span>
        ),
      }),
      columnHelper.accessor("biasCm", {
        id: "biasCm",
        header: "Bias",
        cell: ({ row }) => (
          <span className="text-ink">{formatBiasCm(row.original.biasCm, unit)}</span>
        ),
      }),
      columnHelper.accessor("slrMae", {
        id: "slrMae",
        header: "SLR MAE",
        cell: ({ row }) => (
          <span className="text-ink-secondary">{row.original.slrMae.toFixed(1)}:1</span>
        ),
      }),
      columnHelper.accessor("brierScore15cm", {
        id: "brierScore15cm",
        header: "Brier (15 cm)",
        cell: ({ row }) => (
          <span className="text-ink-secondary">
            {row.original.brierScore15cm.toFixed(3)}
          </span>
        ),
      }),
      columnHelper.accessor("skillScoreVsRaw", {
        id: "skillScoreVsRaw",
        header: "Skill vs Raw",
        sortDescFirst: true,
        cell: ({ row }) => {
          const skill = row.original.skillScoreVsRaw;
          return (
            <span
              className={cn(
                "font-semibold",
                skill > 0.3 ? "text-alpine" : "text-ink-secondary",
              )}
            >
              {skill > 0 ? `+${Math.round(skill * 100)}%` : "Baseline"}
            </span>
          );
        },
      }),
    ] as LegacyColumnDef<ModelMetric>[],
    [unit],
  );

  const table = useLegacyTable({
    data: models,
    columns,
    state: { sorting },
    onSortingChange: setSorting,
    getCoreRowModel: getCoreRowModel(),
    getSortedRowModel: getSortedRowModel(),
  });

  if (isLoading || !scorecard) {
    return (
      <div className="space-y-4">
        <Skeleton className="h-24 w-full" />
        <Skeleton className="h-72 w-full" />
        <Skeleton className="h-64 w-full" />
      </div>
    );
  }

  const cirqueModel =
    scorecard.models.find((m) => m.category === "cirque_ml") ?? scorecard.models[0];
  const h24 = scorecard.horizons.find((h) => h.horizonHours === 24) ?? scorecard.horizons[0];
  const unitLbl = snowUnitLabel(unit);

  const horizonData = scorecard.horizons.map((h) => ({
    horizon: `${h.horizonHours}h`,
    cirque: Number((unit === "imperial" ? cmToIn(h.cirqueMaeCm) : h.cirqueMaeCm).toFixed(2)),
    nws: Number((unit === "imperial" ? cmToIn(h.nwsMaeCm) : h.nwsMaeCm).toFixed(2)),
    rawNwp: Number((unit === "imperial" ? cmToIn(h.rawNwpMaeCm) : h.rawNwpMaeCm).toFixed(2)),
    improvementPct: h.improvementPct,
  }));

  const rows = table.getRowModel().rows;

  return (
    <section className="space-y-8">
      <div className="space-y-2">
        <h1 className="text-2xl font-semibold tracking-tight text-ink sm:text-3xl">
          {scorecard.benchmarkName}
        </h1>
        <div className="flex flex-wrap items-center gap-2 text-xs text-ink-muted">
          <Badge variant="alpine">
            <ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" />
            {scorecard.powderBenchCompatible ? "Historical SNOTEL Verification" : "Custom Verification"}
          </Badge>
          <span className="text-ink-secondary tabular-nums">{scorecard.evaluationPeriod}</span>
          <span className="hidden text-ink-muted/40 sm:inline" aria-hidden="true">•</span>
          <span>Reference verification: {scorecard.referenceStation}</span>
        </div>
      </div>

      {/* Unified Summary KPI Strip */}
      <Card>
        <div className="grid divide-y divide-border/70 sm:grid-cols-3 sm:divide-x sm:divide-y-0">
          <div className="p-5 sm:px-6 sm:py-5">
            <p className="text-xs font-medium text-ink-muted">Cirque ML 48h MAE</p>
            <p className="mt-1 text-3xl font-light tracking-tight text-ink tabular-nums">
              {cirqueModel ? formatErrorCm(cirqueModel.maeCm, unit) : "—"}
            </p>
            <p className="mt-1 text-xs text-ink-secondary tabular-nums">
              Out-of-sample chronological holdout ({cirqueModel?.sampleCount.toLocaleString()}{" "}
              events)
            </p>
          </div>

          <div className="p-5 sm:px-6 sm:py-5">
            <p className="text-xs font-medium text-ink-muted">24h Gain vs Raw NWP</p>
            <p className="mt-1 text-3xl font-light tracking-tight text-alpine tabular-nums">
              {h24 ? `+${h24.improvementPct.toFixed(1)}%` : "—"}
            </p>
            <p className="mt-1 text-xs text-ink-secondary">
              MAE reduction over uncalibrated global NWP
            </p>
          </div>

          <div className="p-5 sm:px-6 sm:py-5">
            <p className="text-xs font-medium text-ink-muted">Powder Day Brier Score</p>
            <p className="mt-1 text-3xl font-light tracking-tight text-glacier tabular-nums">
              {cirqueModel ? cirqueModel.brierScore15cm.toFixed(3) : "—"}
            </p>
            <p className="mt-1 text-xs text-ink-secondary tabular-nums">
              Lower is better for ≥15 cm (6 in) storm alerts
            </p>
          </div>
        </div>
      </Card>

      {/* Cirque ML 10-Winter Holdout Leaderboard */}
      <MlHoldoutLeaderboard variant="full" />

      {/* Horizon Improvement Chart */}
      <Card>
        <CardHeader>
          <CardTitle>MAE by Forecast Horizon</CardTitle>
          <CardDescription>
            Mean Absolute Error ({unitLbl}) from 24h to 168h (7 days); lower is better
          </CardDescription>
        </CardHeader>
        <CardContent>
          <div className="h-[280px] w-full">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={horizonData} margin={{ top: 8, right: 12, left: -12, bottom: 0 }}>
                <CartesianGrid
                  stroke="var(--cirque-border)"
                  strokeDasharray="3 3"
                  vertical={false}
                />
                <XAxis
                  dataKey="horizon"
                  tick={{ fontSize: 12, fill: "var(--cirque-ink-muted)" }}
                  axisLine={false}
                  tickLine={false}
                />
                <YAxis
                  tick={{ fontSize: 11, fill: "var(--cirque-ink-muted)" }}
                  axisLine={false}
                  tickLine={false}
                  unit={unit === "imperial" ? '"' : " cm"}
                />
                <Tooltip
                  contentStyle={{
                    backgroundColor: "var(--cirque-surface-elevated)",
                    border: "1px solid var(--cirque-border-strong)",
                    borderRadius: "12px",
                    fontSize: "12px",
                    color: "var(--cirque-ink)",
                  }}
                />
                <Legend wrapperStyle={{ fontSize: "12px" }} />
                <Bar
                  dataKey="cirque"
                  name={`Cirque Consensus ML (${unitLbl})`}
                  fill="var(--cirque-glacier)"
                  radius={[4, 4, 0, 0]}
                />
                <Bar
                  dataKey="nws"
                  name={`NWS NBM (${unitLbl})`}
                  fill="var(--cirque-alpine)"
                  radius={[4, 4, 0, 0]}
                />
                <Bar
                  dataKey="rawNwp"
                  name={`Raw Global NWP (${unitLbl})`}
                  fill="var(--cirque-ink-muted)"
                  fillOpacity={0.45}
                  radius={[4, 4, 0, 0]}
                />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </CardContent>
      </Card>

      {/* Model Scorecard Table */}
      <Card>
        <CardHeader>
          <CardTitle>Model Verification Scorecard</CardTitle>
          <CardDescription>
            Error, bias, snow-to-liquid ratio (SLR), and probabilistic skill. Click a column
            header to sort.
          </CardDescription>
        </CardHeader>
        <CardContent className="px-0 pb-2">
          {/* Mobile Scorecard Cards */}
          <div className="divide-y divide-border border-t border-border md:hidden">
            {rows.map((row) => {
              const m = row.original;
              const isCirque = m.category === "cirque_ml";
              return (
                <div
                  key={row.id}
                  className={cn(
                    "space-y-2.5 px-4 py-3.5",
                    isCirque && "bg-glacier-soft/40",
                  )}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-semibold text-ink">{m.displayName}</span>
                    {isCirque && <Badge variant="glacier">ML Ensemble</Badge>}
                  </div>
                  <dl className="grid grid-cols-3 gap-x-3 gap-y-2 text-xs tabular-nums">
                    <div>
                      <dt className="text-[11px] text-ink-muted">MAE</dt>
                      <dd className="font-semibold text-ink">{formatErrorCm(m.maeCm, unit)}</dd>
                    </div>
                    <div>
                      <dt className="text-[11px] text-ink-muted">RMSE</dt>
                      <dd className="font-medium text-ink">{formatErrorCm(m.rmseCm, unit)}</dd>
                    </div>
                    <div>
                      <dt className="text-[11px] text-ink-muted">Bias</dt>
                      <dd className="font-medium text-ink">{formatBiasCm(m.biasCm, unit)}</dd>
                    </div>
                    <div>
                      <dt className="text-[11px] text-ink-muted">SLR MAE</dt>
                      <dd className="font-medium text-ink">{m.slrMae.toFixed(1)}:1</dd>
                    </div>
                    <div>
                      <dt className="text-[11px] text-ink-muted">Brier (15 cm)</dt>
                      <dd className="font-medium text-ink">{m.brierScore15cm.toFixed(3)}</dd>
                    </div>
                    <div>
                      <dt className="text-[11px] text-ink-muted">Skill vs Raw</dt>
                      <dd
                        className={cn(
                          "font-semibold",
                          m.skillScoreVsRaw > 0.3 ? "text-alpine" : "text-ink-secondary",
                        )}
                      >
                        {m.skillScoreVsRaw > 0
                          ? `+${Math.round(m.skillScoreVsRaw * 100)}%`
                          : "Baseline"}
                      </dd>
                    </div>
                  </dl>
                </div>
              );
            })}
          </div>

          <div className="hidden overflow-x-auto md:block">
            <table className="w-full min-w-[720px] border-collapse text-left text-sm">
              <thead>
                {table.getHeaderGroups().map((headerGroup) => (
                  <tr
                    key={headerGroup.id}
                    className="border-y border-border bg-surface-subtle/50 text-xs font-medium text-ink-secondary"
                  >
                    {headerGroup.headers.map((header) => {
                      const isRight = RIGHT_ALIGNED_COLUMNS.has(header.column.id);
                      return (
                        <th
                          key={header.id}
                          scope="col"
                          aria-sort={getAriaSort(header.column.getIsSorted())}
                          className={getColumnHeaderPadding(header.column.id)}
                        >
                          <SortableHeaderButton
                            header={header}
                            align={isRight ? "right" : "left"}
                          >
                            {flexRender(
                              header.column.columnDef.header,
                              header.getContext(),
                            )}
                          </SortableHeaderButton>
                        </th>
                      );
                    })}
                  </tr>
                ))}
              </thead>
              <tbody className="divide-y divide-border">
                {rows.map((row) => {
                  const isCirque = row.original.category === "cirque_ml";
                  return (
                    <tr
                      key={row.id}
                      className={cn(
                        "transition-colors hover:bg-surface-subtle/40",
                        isCirque && "bg-glacier-soft/40 hover:bg-glacier-soft/55",
                      )}
                    >
                      {row.getVisibleCells().map((cell) => (
                        <td
                          key={cell.id}
                          className={getColumnCellPadding(cell.column.id)}
                        >
                          {flexRender(
                            cell.column.columnDef.cell,
                            cell.getContext(),
                          )}
                        </td>
                      ))}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </CardContent>
      </Card>

      {/* Historical Storm Time Machine */}
      <Card>
        <CardHeader>
          <CardTitle>Historical Storm Replay</CardTitle>
          <CardDescription>
            Alta–Collins and Wasatch SNOTEL storm benchmarks. Select a storm to view model errors
            and weather notes.
          </CardDescription>
        </CardHeader>
        <CardContent className="px-0 pb-2">
          <div className="divide-y divide-border/60">
            {HISTORICAL_STORMS.map((storm) => {
              const isExpanded = expandedStormIds.has(storm.id);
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
                <div key={storm.id}>
                  <button
                    type="button"
                    aria-expanded={isExpanded}
                    aria-controls={detailId}
                    onClick={() => toggleStorm(storm.id)}
                    className="flex w-full cursor-pointer flex-col gap-3 px-5 py-3.5 text-left transition-colors hover:bg-surface-subtle/40 focus-visible:bg-surface-subtle/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-glacier/50 focus-visible:ring-inset sm:px-6"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-sm font-semibold text-ink">{storm.name}</span>
                        <span className="text-xs text-ink-muted tabular-nums">
                          {storm.dateRange}
                        </span>
                        <Badge variant="outline">{storm.stormType}</Badge>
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
                      <div className="grid gap-3 sm:grid-cols-3">
                        {comparisons.map((cmp) => (
                          <div key={cmp.label} className="space-y-0.5 tabular-nums">
                            <p className="font-semibold text-ink">
                              Cirque beat {cmp.label} by {formatSnow(Math.max(0, cmp.beatCm), unit)}
                            </p>
                            <p className="text-ink-muted">
                              {cmp.label}: {formatSignedSnowDelta(cmp.forecastCm - storm.actualSnotelCm, unit)}{" "}
                              vs Cirque: {formatSignedSnowDelta(storm.cirqueMlCm - storm.actualSnotelCm, unit)}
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
            })}
          </div>
        </CardContent>
      </Card>

      {scorecard.notes.length > 0 && (
        <Card>
          <CardHeader>
            <CardTitle>Verification Protocol</CardTitle>
          </CardHeader>
          <CardContent className="space-y-2">
            {scorecard.notes.map((note) => (
              <div key={note} className="flex items-start gap-2.5 text-sm text-ink-secondary">
                <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-alpine" aria-hidden="true" />
                <span>{note}</span>
              </div>
            ))}
          </CardContent>
        </Card>
      )}
    </section>
  );
}
