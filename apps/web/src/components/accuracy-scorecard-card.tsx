import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { SortableHeaderButton } from "@/components/ui/sortable-header";
import { getAriaSort } from "@/lib/table-sort";
import { type UnitSystem, cmToIn } from "@/lib/units";
import { cn } from "@/lib/utils";
import type { ModelMetric } from "@cirque/contracts";
import { flexRender } from "@tanstack/react-table";
import type { LegacyRow, LegacyTable } from "@tanstack/react-table/legacy";

function formatErrorCm(cm: number, unit: UnitSystem): string {
  if (unit === "imperial") {
    return `${cmToIn(cm).toFixed(2)}"`;
  }
  return `${cm.toFixed(1)} cm`;
}

function formatBiasCm(cm: number, unit: UnitSystem): string {
  const val = unit === "imperial" ? cmToIn(cm) : cm;
  const sign = val > 0 ? "+" : "";
  const suffix = unit === "imperial" ? '"' : " cm";
  return `${sign}${val.toFixed(unit === "imperial" ? 2 : 1)}${suffix}`;
}

export function AccuracyScorecardCard({
  table,
  rows,
  unit,
  rightAlignedColumns,
  getColumnHeaderPadding,
  getColumnCellPadding,
}: {
  table: LegacyTable<ModelMetric>;
  rows: LegacyRow<ModelMetric>[];
  unit: UnitSystem;
  rightAlignedColumns: ReadonlySet<string>;
  getColumnHeaderPadding: (id: string) => string;
  getColumnCellPadding: (id: string) => string;
}) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>Model Verification Scorecard</CardTitle>
        <CardDescription>
          Error, bias, snow-to-liquid ratio (SLR), and probabilistic skill. Click a column header
          to sort.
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
                className={cn("space-y-2.5 px-4 py-3.5", isCirque && "bg-glacier-soft/40")}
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
                    const isRight = rightAlignedColumns.has(header.column.id);
                    return (
                      <th
                        key={header.id}
                        scope="col"
                        aria-sort={getAriaSort(header.column.getIsSorted())}
                        className={getColumnHeaderPadding(header.column.id)}
                      >
                        <SortableHeaderButton header={header} align={isRight ? "right" : "left"}>
                          {flexRender(header.column.columnDef.header, header.getContext())}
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
                      <td key={cell.id} className={getColumnCellPadding(cell.column.id)}>
                        {flexRender(cell.column.columnDef.cell, cell.getContext())}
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
  );
}
