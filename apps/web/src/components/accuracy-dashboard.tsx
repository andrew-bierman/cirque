import { AccuracyScorecardCard } from "@/components/accuracy-scorecard-card";
import { ChartDataTable } from "@/components/chart-data-table";
import { ChartScrub } from "@/components/chart-scrub";
import { HistoricalStormReplayCard } from "@/components/historical-storm-replay";
import { MlHoldoutLeaderboard } from "@/components/ml-holdout-leaderboard";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import {
  type HorizonMaeDatum,
  buildHorizonMaeScrubPoints,
  buildHorizonMaeSeries,
  describeHorizonMae,
} from "@/lib/accuracy-chart-metrics";
import { loadRecharts, useDeferredRecharts } from "@/lib/recharts-loader";
import {
  type UnitSystem,
  formatBiasCm,
  formatErrorCm,
  formatSignedPercent,
  snowUnitLabel,
} from "@/lib/units";
import { cn } from "@/lib/utils";
import type { AccuracyScorecard, ModelMetric } from "@cirque/contracts";
import { type SortingState } from "@tanstack/react-table";
import {
  type LegacyColumnDef,
  getCoreRowModel,
  getSortedRowModel,
  legacyCreateColumnHelper,
  useLegacyTable,
} from "@tanstack/react-table/legacy";
import { CheckCircle2, ShieldCheck } from "lucide-react";
import { Suspense, memo, use, useMemo, useRef, useState } from "react";

export interface AccuracyDashboardProps {
  scorecard?: AccuracyScorecard;
  isLoading: boolean;
  unit: UnitSystem;
}

interface AccuracyTableMeta {
  unit: UnitSystem;
}

const columnHelper = legacyCreateColumnHelper<ModelMetric>();
const EMPTY_MODELS: ModelMetric[] = [];
const EMPTY_HORIZONS: AccuracyScorecard["horizons"] = [];

function getTableUnit(meta: unknown): UnitSystem {
  return (meta as AccuracyTableMeta | undefined)?.unit ?? "imperial";
}

// Static column definitions read `unit` via table.options.meta so toggling units never rebuilds columns.
const ACCURACY_COLUMNS = [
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
    cell: ({ row, table }) => (
      <span className="font-semibold text-ink">
        {formatErrorCm(row.original.maeCm, getTableUnit(table.options.meta))}
      </span>
    ),
  }),
  columnHelper.accessor("rmseCm", {
    id: "rmseCm",
    header: "RMSE",
    cell: ({ row, table }) => (
      <span className="text-ink">
        {formatErrorCm(row.original.rmseCm, getTableUnit(table.options.meta))}
      </span>
    ),
  }),
  columnHelper.accessor("biasCm", {
    id: "biasCm",
    header: "Bias",
    cell: ({ row, table }) => (
      <span className="text-ink">
        {formatBiasCm(row.original.biasCm, getTableUnit(table.options.meta))}
      </span>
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
] as LegacyColumnDef<ModelMetric>[];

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

const HorizonMaeChartCanvas = memo(function HorizonMaeChartCanvas({
  horizonData,
  unit,
  unitLbl,
  summary,
}: {
  horizonData: readonly HorizonMaeDatum[];
  unit: UnitSystem;
  unitLbl: string;
  summary: string;
}) {
  const {
    Bar,
    BarChart,
    CartesianGrid,
    Legend,
    ReferenceLine,
    ResponsiveContainer,
    Tooltip,
    XAxis,
    YAxis,
  } = use(loadRecharts());

  const points = useMemo(
    () => buildHorizonMaeScrubPoints(horizonData, unit),
    [horizonData, unit],
  );

  return (
    <ChartScrub summary={summary} points={points}>
      {(activeLabel) => (
        <ResponsiveContainer width="100%" height="100%">
          <BarChart data={[...horizonData]} margin={{ top: 8, right: 12, left: -12, bottom: 0 }}>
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
              isAnimationActive={false}
            />
            <Bar
              dataKey="nws"
              name={`NWS NBM (${unitLbl})`}
              fill="var(--cirque-alpine)"
              radius={[4, 4, 0, 0]}
              isAnimationActive={false}
            />
            <Bar
              dataKey="rawNwp"
              name={`Raw Global NWP (${unitLbl})`}
              fill="var(--cirque-ink-muted)"
              fillOpacity={0.45}
              radius={[4, 4, 0, 0]}
              isAnimationActive={false}
            />
            {activeLabel !== null && (
              <ReferenceLine x={activeLabel} stroke="var(--cirque-ink)" strokeOpacity={0.6} />
            )}
          </BarChart>
        </ResponsiveContainer>
      )}
    </ChartScrub>
  );
});

export function AccuracyDashboard({ scorecard, isLoading, unit }: AccuracyDashboardProps) {
  const [sorting, setSorting] = useState<SortingState>([
    { id: "maeCm", desc: false },
  ]);
  const horizonChartRef = useRef<HTMLDivElement>(null);
  const horizonChartReady = useDeferredRecharts(horizonChartRef);

  const models = scorecard?.models ?? EMPTY_MODELS;
  const horizons = scorecard?.horizons ?? EMPTY_HORIZONS;
  const tableMeta = useMemo<AccuracyTableMeta>(() => ({ unit }), [unit]);

  const table = useLegacyTable({
    data: models,
    columns: ACCURACY_COLUMNS,
    meta: tableMeta,
    state: { sorting },
    onSortingChange: setSorting,
    getCoreRowModel: getCoreRowModel(),
    getSortedRowModel: getSortedRowModel(),
  });

  const cirqueModel = useMemo(
    () => models.find((m) => m.category === "cirque_ml") ?? models[0],
    [models],
  );
  const h24 = useMemo(
    () => horizons.find((h) => h.horizonHours === 24) ?? horizons[0],
    [horizons],
  );
  const horizonData = useMemo(() => buildHorizonMaeSeries(horizons, unit), [horizons, unit]);
  const horizonText = useMemo(() => describeHorizonMae(horizonData, unit), [horizonData, unit]);

  if (isLoading || !scorecard) {
    return (
      <div className="space-y-4">
        <Skeleton className="h-24 w-full" />
        <Skeleton className="h-72 w-full" />
        <Skeleton className="h-64 w-full" />
      </div>
    );
  }

  const unitLbl = snowUnitLabel(unit);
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
              Average miss on unseen storms (
              {cirqueModel ? `${cirqueModel.sampleCount.toLocaleString("en-US")} events, ` : ""}
              each tested in a region the model never trained on)
            </p>
          </div>

          <div className="p-5 sm:px-6 sm:py-5">
            <p className="text-xs font-medium text-ink-muted">24h Gain vs Raw NWP</p>
            <p className="mt-1 text-3xl font-light tracking-tight text-alpine tabular-nums">
              {h24 ? formatSignedPercent(h24.improvementPct) : "—"}
            </p>
            <p className="mt-1 text-xs text-ink-secondary">
              Closer to the snow stake than raw global weather models (MAE reduction)
            </p>
          </div>

          <div className="p-5 sm:px-6 sm:py-5">
            <p className="text-xs font-medium text-ink-muted">Powder Day Brier Score</p>
            <p className="mt-1 text-3xl font-light tracking-tight text-glacier tabular-nums">
              {cirqueModel ? cirqueModel.brierScore15cm.toFixed(3) : "—"}
            </p>
            <p className="mt-1 text-xs text-ink-secondary tabular-nums">
              Storm-alert probability accuracy for ≥15 cm (6 in) days — 0.000 is perfect
            </p>
          </div>
        </div>
      </Card>

      {/* Cirque ML Holdout Leaderboard */}
      <MlHoldoutLeaderboard variant="full" unit={unit} />

      {/* Horizon Improvement Chart */}
      <Card>
        <CardHeader>
          <CardTitle>MAE by Forecast Horizon</CardTitle>
          <CardDescription>
            Mean Absolute Error ({unitLbl}) from 24h to 168h (7 days); lower is better
          </CardDescription>
        </CardHeader>
        <CardContent>
          <div ref={horizonChartRef} className="h-[280px] w-full">
            {horizonChartReady ? (
              <Suspense fallback={<Skeleton className="h-full w-full rounded-xl" />}>
                <HorizonMaeChartCanvas
                  horizonData={horizonData}
                  unit={unit}
                  unitLbl={unitLbl}
                  summary={horizonText.summary}
                />
              </Suspense>
            ) : (
              <Skeleton className="h-full w-full rounded-xl" />
            )}
          </div>
          <ChartDataTable title="MAE by forecast horizon" text={horizonText} />
        </CardContent>
      </Card>

      {/* Model Scorecard Table */}
      <AccuracyScorecardCard
        table={table}
        rows={rows}
        unit={unit}
        rightAlignedColumns={RIGHT_ALIGNED_COLUMNS}
        getColumnHeaderPadding={getColumnHeaderPadding}
        getColumnCellPadding={getColumnCellPadding}
      />

      {/* Historical Storm Time Machine */}
      <HistoricalStormReplayCard unit={unit} />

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
