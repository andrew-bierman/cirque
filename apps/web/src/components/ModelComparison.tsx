import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  type UnitSystem,
  cmToIn,
  convertSnowNumber,
  formatSnow,
  snowUnitLabel,
} from "@/lib/units";
import { cn } from "@/lib/utils";
import type { ModelBreakdown } from "@cirque/contracts";
import { ChevronDown } from "lucide-react";
import { useMemo, useState } from "react";
import {
  Bar,
  BarChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";

export interface ModelComparisonProps {
  models: ModelBreakdown[];
  unit: UnitSystem;
}

type HorizonKey = "24h" | "48h" | "7d";

interface ModelChartDatum {
  shortName: string;
  displayName: string;
  provider: string;
  snow24h: number;
  snow48h: number;
  raw24hCm: number;
  raw48hCm: number;
}

interface ModelTooltipProps {
  active?: boolean;
  payload?: Array<{ payload?: ModelChartDatum }>;
  unit: UnitSystem;
}

function roundMetric(n: number, decimals = 1): number {
  const factor = 10 ** decimals;
  return Math.round(n * factor) / factor;
}

function shortenModelName(model: ModelBreakdown): string {
  if (model.modelId.includes("cirque")) {
    return "Cirque ML";
  }
  return model.displayName.replace(/^NOAA\s+/i, "");
}

function getHorizonValue(model: ModelBreakdown, horizon: HorizonKey): number {
  if (horizon === "24h") return model.snow24hCm;
  if (horizon === "48h") return model.snow48hCm;
  return model.snow7dCm;
}

function formatSignedSnowDelta(deltaCm: number, unit: UnitSystem): string {
  const converted = convertSnowNumber(deltaCm, unit);
  if (Math.abs(converted) < 0.05) {
    return unit === "imperial" ? '0"' : "0 cm";
  }
  const sign = deltaCm > 0 ? "+" : "-";
  return `${sign}${formatSnow(Math.abs(deltaCm), unit)}`;
}

function ModelSpreadTooltip({ active, payload, unit }: ModelTooltipProps) {
  const datum = payload?.[0]?.payload;
  if (!active || !datum) {
    return null;
  }

  return (
    <div className="rounded-xl border border-border-strong bg-surface-elevated px-3 py-2.5 text-xs text-ink shadow-lg tabular-nums">
      <p className="font-semibold text-ink">{datum.displayName}</p>
      <p className="mb-1.5 text-[11px] text-ink-muted">{datum.provider}</p>
      <div className="space-y-1">
        <div className="flex items-center justify-between gap-4">
          <span className="inline-flex items-center gap-1.5 text-ink-secondary">
            <span className="h-2 w-2 rounded-xs bg-glacier" />
            24h Snow
          </span>
          <span className="font-semibold text-ink">{formatSnow(datum.raw24hCm, unit)}</span>
        </div>
        <div className="flex items-center justify-between gap-4">
          <span className="inline-flex items-center gap-1.5 text-ink-secondary">
            <span className="h-2 w-2 rounded-xs bg-powder" />
            48h Snow
          </span>
          <span className="font-semibold text-ink">{formatSnow(datum.raw48hCm, unit)}</span>
        </div>
      </div>
    </div>
  );
}

export function ModelComparison({ models, unit }: ModelComparisonProps) {
  const [horizon, setHorizon] = useState<HorizonKey>("48h");
  const [expandedModelIds, setExpandedModelIds] = useState<Set<string>>(() => new Set());
  const maxVal = Math.max(1, ...models.map((m) => getHorizonValue(m, horizon)));
  const snowLabel = snowUnitLabel(unit);
  const consensusModel = models.find((m) => m.modelId.includes("cirque")) ?? models[0];

  const toggleModel = (modelId: string) => {
    setExpandedModelIds((prev) => {
      const next = new Set(prev);
      if (next.has(modelId)) {
        next.delete(modelId);
      } else {
        next.add(modelId);
      }
      return next;
    });
  };

  const chartData: ModelChartDatum[] = useMemo(() => {
    const convertSnow = (cm: number) =>
      roundMetric(unit === "imperial" ? cmToIn(cm) : cm, unit === "imperial" ? 1 : 0);

    return models.map((model) => ({
      shortName: shortenModelName(model),
      displayName: model.displayName,
      provider: model.provider,
      snow24h: convertSnow(model.snow24hCm),
      snow48h: convertSnow(model.snow48hCm),
      raw24hCm: model.snow24hCm,
      raw48hCm: model.snow48hCm,
    }));
  }, [models, unit]);

  return (
    <Card className="flex h-full flex-col">
      <CardHeader className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <CardTitle>Multi-Model Consensus</CardTitle>
          <CardDescription>
            Skill-weighted ensemble vs individual open NWP models
          </CardDescription>
        </div>
        <Tabs value={horizon} onValueChange={(v) => setHorizon(v as HorizonKey)}>
          <TabsList>
            <TabsTrigger value="24h">24h</TabsTrigger>
            <TabsTrigger value="48h">48h</TabsTrigger>
            <TabsTrigger value="7d">7d</TabsTrigger>
          </TabsList>
        </Tabs>
      </CardHeader>

      <CardContent className="flex flex-1 flex-col justify-between space-y-4">
        <div>
          <div className="mb-2 flex flex-wrap items-center justify-between gap-2 text-xs text-ink-muted">
            <span>24h vs. 48h model spread ({snowLabel})</span>
            <div className="flex items-center gap-4">
              <span className="inline-flex items-center gap-1.5">
                <span className="h-2.5 w-2.5 rounded-xs bg-glacier" />
                24h
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="h-2.5 w-2.5 rounded-xs bg-powder" />
                48h
              </span>
            </div>
          </div>

          <div className="h-[196px] w-full">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={chartData} margin={{ top: 8, right: 8, left: -14, bottom: 0 }}>
                <CartesianGrid
                  stroke="var(--cirque-border)"
                  strokeDasharray="3 3"
                  vertical={false}
                />
                <XAxis
                  dataKey="shortName"
                  tick={{ fontSize: 11, fill: "var(--cirque-ink-muted)" }}
                  axisLine={false}
                  tickLine={false}
                  interval={0}
                />
                <YAxis
                  tick={{ fontSize: 11, fill: "var(--cirque-ink-muted)" }}
                  axisLine={false}
                  tickLine={false}
                  unit={unit === "imperial" ? '"' : " cm"}
                />
                <Tooltip
                  cursor={{ fill: "var(--cirque-surface-subtle)", opacity: 0.45 }}
                  content={<ModelSpreadTooltip unit={unit} />}
                />
                <Bar
                  dataKey="snow24h"
                  name="24h"
                  fill="var(--cirque-glacier)"
                  radius={[4, 4, 0, 0]}
                  maxBarSize={20}
                  isAnimationActive={false}
                />
                <Bar
                  dataKey="snow48h"
                  name="48h"
                  fill="var(--cirque-powder)"
                  radius={[4, 4, 0, 0]}
                  maxBarSize={20}
                  isAnimationActive={false}
                />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </div>

        <div className="divide-y divide-border/60 border-t border-border/70 pt-2">
          {models.map((model) => {
            const isConsensus = model.modelId.includes("cirque");
            const valCm = getHorizonValue(model, horizon);
            const pct = Math.min(100, Math.max(3, (valCm / maxVal) * 100));
            const isExpanded = expandedModelIds.has(model.modelId);
            const detailId = `model-detail-${model.modelId}`;
            const weightPct = Math.round(model.weight * 100);
            const delta24hCm = model.snow24hCm - (consensusModel?.snow24hCm ?? model.snow24hCm);
            const delta48hCm = model.snow48hCm - (consensusModel?.snow48hCm ?? model.snow48hCm);
            const delta7dCm = model.snow7dCm - (consensusModel?.snow7dCm ?? model.snow7dCm);
            const activeDeltaCm =
              horizon === "24h" ? delta24hCm : horizon === "48h" ? delta48hCm : delta7dCm;

            return (
              <div
                key={model.modelId}
                className={cn(isConsensus && "-mx-3 rounded-xl bg-glacier-soft/45 px-3")}
              >
                <button
                  type="button"
                  aria-expanded={isExpanded}
                  aria-controls={detailId}
                  onClick={() => toggleModel(model.modelId)}
                  className="w-full cursor-pointer py-3 text-left transition-colors hover:bg-surface-subtle/40 focus-visible:bg-surface-subtle/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-glacier/50 focus-visible:ring-inset"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-sm font-semibold text-ink">{model.displayName}</span>
                      {isConsensus ? (
                        <Badge variant="glacier">Ensemble</Badge>
                      ) : (
                        <Badge variant="outline" className="tabular-nums">
                          {weightPct}% weight
                        </Badge>
                      )}
                      <span className="text-xs text-ink-muted tabular-nums">
                        {model.resolutionKm} km
                      </span>
                    </div>

                    <div className="flex items-center gap-3.5 text-xs tabular-nums">
                      <span className="text-ink-muted">
                        24h:{" "}
                        <strong className="font-medium text-ink">
                          {formatSnow(model.snow24hCm, unit)}
                        </strong>
                      </span>
                      <span className="text-ink-muted">
                        48h:{" "}
                        <strong className="font-medium text-ink">
                          {formatSnow(model.snow48hCm, unit)}
                        </strong>
                      </span>
                      <span className="text-ink-muted">
                        7d:{" "}
                        <strong className="font-medium text-ink">
                          {formatSnow(model.snow7dCm, unit)}
                        </strong>
                      </span>
                    </div>
                  </div>

                  <div className="mt-2 flex items-center gap-3">
                    <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-surface-subtle">
                      <div
                        className={cn(
                          "h-full rounded-full transition-all",
                          isConsensus ? "bg-glacier" : "bg-ink-muted/55",
                        )}
                        style={{ width: `${pct}%` }}
                      />
                    </div>
                    <span className="w-14 text-right text-sm font-semibold text-ink tabular-nums">
                      {formatSnow(valCm, unit)}
                    </span>
                    <ChevronDown
                      className={cn(
                        "h-3.5 w-3.5 shrink-0 text-ink-muted transition-transform duration-150",
                        isExpanded && "rotate-180",
                      )}
                      aria-hidden="true"
                    />
                  </div>
                </button>

                {isExpanded && (
                  <div
                    id={detailId}
                    className="border-t border-border/50 bg-surface-subtle/30 px-3 py-2.5 text-xs"
                  >
                    <dl className="grid grid-cols-2 gap-x-4 gap-y-2 sm:grid-cols-4">
                      <div>
                        <dt className="text-[11px] font-medium text-ink-muted">
                          Spatial resolution
                        </dt>
                        <dd className="mt-0.5 font-medium text-ink tabular-nums">
                          {model.resolutionKm} km ({model.provider})
                        </dd>
                      </div>
                      <div>
                        <dt className="text-[11px] font-medium text-ink-muted">
                          Ensemble weight
                        </dt>
                        <dd className="mt-0.5 font-medium text-ink tabular-nums">
                          {isConsensus ? "100% (Consensus)" : `${weightPct}%`}
                        </dd>
                      </div>
                      <div>
                        <dt className="text-[11px] font-medium text-ink-muted">
                          24h / 48h / 7d totals
                        </dt>
                        <dd className="mt-0.5 font-medium text-ink tabular-nums">
                          {formatSnow(model.snow24hCm, unit)} / {formatSnow(model.snow48hCm, unit)}{" "}
                          / {formatSnow(model.snow7dCm, unit)}
                        </dd>
                      </div>
                      <div>
                        <dt className="text-[11px] font-medium text-ink-muted">
                          Delta vs Cirque ({horizon})
                        </dt>
                        <dd
                          className={cn(
                            "mt-0.5 font-semibold tabular-nums",
                            isConsensus
                              ? "text-glacier"
                              : activeDeltaCm > 0
                                ? "text-alpine"
                                : activeDeltaCm < 0
                                  ? "text-amber"
                                  : "text-ink",
                          )}
                        >
                          {isConsensus
                            ? "Consensus baseline"
                            : formatSignedSnowDelta(activeDeltaCm, unit)}
                        </dd>
                      </div>
                    </dl>

                    {!isConsensus && (
                      <p className="mt-2 border-t border-border/40 pt-1.5 text-[11px] text-ink-secondary tabular-nums">
                        Horizon deltas vs Cirque: 24h {formatSignedSnowDelta(delta24hCm, unit)} •{" "}
                        48h {formatSignedSnowDelta(delta48hCm, unit)} • 7d{" "}
                        {formatSignedSnowDelta(delta7dCm, unit)}
                      </p>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </CardContent>
    </Card>
  );
}
