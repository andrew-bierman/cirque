import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { SortableHeaderButton, getAriaSort } from "@/components/ui/sortable-header";
import { type UnitSystem, cmToIn, snowUnitLabel } from "@/lib/units";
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
import { CheckCircle2, ShieldCheck } from "lucide-react";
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

export function AccuracyDashboard({ scorecard, isLoading, unit }: AccuracyDashboardProps) {
  const [sorting, setSorting] = useState<SortingState>([
    { id: "maeCm", desc: false },
  ]);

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
          <span className="text-ink-muted/40" aria-hidden="true">•</span>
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
              Lower is sharper for ≥15 cm (6 in) storm alerts
            </p>
          </div>
        </div>
      </Card>

      {/* Horizon Improvement Chart */}
      <Card>
        <CardHeader>
          <CardTitle>MAE by Forecast Horizon</CardTitle>
          <CardDescription>
            Mean Absolute Error ({unitLbl}) from 24h through 168h (7 days) — lower bars mean tighter
            accuracy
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
            Error, bias, snow-to-liquid ratio (SLR), and probabilistic skill — click column headers
            to sort
          </CardDescription>
        </CardHeader>
        <CardContent className="px-0 pb-2">
          <div className="overflow-x-auto">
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
