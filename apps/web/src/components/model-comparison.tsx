import { ChartDataTable } from "@/components/chart-data-table";
import { Badge, type BadgeVariant } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { describeModels } from "@/lib/chart-text";
import { formatModelSpreadBriefing } from "@/lib/model-comparison-export";
import {
  type ConsensusTightness,
  type ModelHorizonKey,
  type ModelSortOrder,
  type ModelSpreadSummaryData,
  getModelHorizonCm,
  isConsensusModel,
  shortenModelName,
  sortModelBreakdown,
  summarizeModelSpread,
} from "@/lib/model-spread";
import { loadRecharts, useDeferredRecharts } from "@/lib/recharts-loader";
import {
  type UnitSystem,
  cmToIn,
  convertSnowNumber,
  formatSnow,
  snowUnitLabel,
} from "@/lib/units";
import { cn } from "@/lib/utils";
import type { ModelBreakdown } from "@cirque/contracts";
import { Check, Copy } from "lucide-react";
import { Suspense, memo, use, useCallback, useEffect, useMemo, useRef, useState } from "react";

export interface ModelComparisonProps {
  models: ModelBreakdown[];
  unit: UnitSystem;
  embedded?: boolean;
}

interface ModelChartDatum {
  shortName: string;
  displayName: string;
  provider: string;
  snow24h: number;
  snow48h: number;
  snow7d: number;
  raw24hCm: number;
  raw48hCm: number;
  raw7dCm: number;
}

interface ModelTooltipProps {
  active?: boolean;
  payload?: Array<{ payload?: ModelChartDatum }>;
  unit: UnitSystem;
}

const TIGHTNESS_META: Record<ConsensusTightness, { label: string; variant: BadgeVariant }> = {
  tight: { label: "Tight agreement", variant: "alpine" },
  moderate: { label: "Moderate spread", variant: "amber" },
  wide: { label: "Wide spread", variant: "rose" },
};

const SORT_ORDER_OPTIONS: ReadonlyArray<readonly [ModelSortOrder, string]> = [
  ["default", "Default"],
  ["snow-desc", "Highest snow"],
  ["weight-desc", "Weight"],
];

function ModelSpreadCopyButton({
  models,
  horizon,
  unit,
}: {
  models: readonly ModelBreakdown[];
  horizon: ModelHorizonKey;
  unit: UnitSystem;
}) {
  const [copied, setCopied] = useState(false);
  const timerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
      }
    };
  }, []);

  const handleCopy = useCallback(async () => {
    const text = formatModelSpreadBriefing(models, horizon, unit);
    if (!text || typeof navigator === "undefined" || !navigator.clipboard?.writeText) {
      return;
    }
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
      }
      timerRef.current = window.setTimeout(() => setCopied(false), 2000);
    } catch {
      // Ignore clipboard permission errors in restricted contexts.
    }
  }, [horizon, models, unit]);

  return (
    <button
      type="button"
      data-testid="model-spread-copy"
      onClick={handleCopy}
      aria-label={copied ? "Model spread copied" : `Copy ${horizon} model spread`}
      className="inline-flex cursor-pointer items-center gap-1 rounded-lg border border-border/70 bg-surface px-2 py-1 text-[11px] font-medium text-ink-secondary transition-colors hover:bg-surface-elevated hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-glacier"
    >
      {copied ? (
        <Check className="h-3 w-3 text-glacier" aria-hidden="true" />
      ) : (
        <Copy className="h-3 w-3" aria-hidden="true" />
      )}
      <span>{copied ? "Copied" : "Copy"}</span>
    </button>
  );
}

function roundMetric(n: number, decimals = 1): number {
  const factor = 10 ** decimals;
  return Math.round(n * factor) / factor;
}

function formatSignedSnowDelta(deltaCm: number, unit: UnitSystem): string {
  const converted = convertSnowNumber(deltaCm, unit);
  if (Math.abs(converted) < 0.05) {
    return unit === "imperial" ? '0"' : "0 cm";
  }
  const sign = deltaCm > 0 ? "+" : "-";
  return `${sign}${formatSnow(Math.abs(deltaCm), unit)}`;
}

function getDeltaPillClass(isConsensus: boolean, deltaCm: number): string {
  if (isConsensus) return "border-glacier/30 bg-glacier-soft text-glacier";
  if (deltaCm > 0) return "border-alpine/30 bg-alpine/10 text-alpine";
  if (deltaCm < 0) return "border-amber/30 bg-amber/10 text-amber-ink";
  return "border-border bg-surface-subtle text-ink-muted";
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
        <div className="flex items-center justify-between gap-4">
          <span className="inline-flex items-center gap-1.5 text-ink-secondary">
            <span className="h-2 w-2 rounded-xs bg-alpine" />
            7d Snow
          </span>
          <span className="font-semibold text-ink">{formatSnow(datum.raw7dCm, unit)}</span>
        </div>
      </div>
    </div>
  );
}

const ModelSpreadChartCanvas = memo(function ModelSpreadChartCanvas({
  chartData,
  horizon,
  unit,
  summary,
}: {
  chartData: ModelChartDatum[];
  horizon: ModelHorizonKey;
  unit: UnitSystem;
  summary: string;
}) {
  const { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } = use(
    loadRecharts(),
  );

  return (
    <div role="img" aria-label={summary} className="h-full w-full">
      <ResponsiveContainer width="100%" height="100%">
        <BarChart data={chartData} margin={{ top: 8, right: 8, left: -14, bottom: 0 }}>
          <CartesianGrid stroke="var(--cirque-border)" strokeDasharray="3 3" vertical={false} />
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
          {horizon === "7d" ? (
            <Bar
              dataKey="snow7d"
              name="7d"
              fill="var(--cirque-alpine)"
              radius={[4, 4, 0, 0]}
              maxBarSize={28}
              isAnimationActive={false}
            />
          ) : (
            <>
              <Bar
                dataKey="snow24h"
                name="24h"
                fill="var(--cirque-glacier)"
                radius={[4, 4, 0, 0]}
                maxBarSize={22}
                isAnimationActive={false}
              />
              <Bar
                dataKey="snow48h"
                name="48h"
                fill="var(--cirque-powder)"
                radius={[4, 4, 0, 0]}
                maxBarSize={22}
                isAnimationActive={false}
              />
            </>
          )}
        </BarChart>
      </ResponsiveContainer>
    </div>
  );
});

const ModelSpreadSummaryBar = memo(function ModelSpreadSummaryBar({
  models,
  horizon,
  spread,
  sortOrder,
  focusedModelId,
  onSelectSortOrder,
  onToggleFocusModel,
  unit,
}: {
  models: readonly ModelBreakdown[];
  horizon: ModelHorizonKey;
  spread: ModelSpreadSummaryData;
  sortOrder: ModelSortOrder;
  focusedModelId: string | null;
  onSelectSortOrder: (next: ModelSortOrder) => void;
  onToggleFocusModel: (modelId: string) => void;
  unit: UnitSystem;
}) {
  const tightness = TIGHTNESS_META[spread.tightness];
  const isBullishFocused = Boolean(
    spread.bullishModelId && focusedModelId === spread.bullishModelId,
  );
  const isConservativeFocused = Boolean(
    spread.conservativeModelId && focusedModelId === spread.conservativeModelId,
  );

  return (
    <div
      data-testid="model-spread-summary"
      className="flex flex-wrap items-center justify-between gap-2.5 rounded-xl border border-border/70 bg-surface-subtle/40 px-3.5 py-2 text-xs tabular-nums"
    >
      <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
        <Badge variant={tightness.variant}>{tightness.label}</Badge>
        <span className="text-ink-secondary">
          Spread{" "}
          <strong className="font-semibold text-ink">{formatSnow(spread.spreadCm, unit)}</strong>
        </span>
        {spread.bullishModel && spread.bullishModelId && (
          <button
            type="button"
            data-testid="model-focus-bullish"
            aria-pressed={isBullishFocused}
            onClick={() => onToggleFocusModel(spread.bullishModelId!)}
            className={cn(
              "inline-flex cursor-pointer items-center gap-1 rounded-full border px-2 py-0.5 text-ink-secondary transition-colors focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-glacier",
              isBullishFocused
                ? "border-alpine/50 bg-alpine/12 text-ink"
                : "border-transparent hover:border-alpine/35 hover:bg-alpine/8",
            )}
          >
            <span>
              High:{" "}
              <strong className="font-medium text-ink">{spread.bullishModel.shortName}</strong>{" "}
              <span className="text-alpine">
                ({formatSignedSnowDelta(spread.bullishModel.deltaCm, unit)})
              </span>
            </span>
          </button>
        )}
        {spread.conservativeModel && spread.conservativeModelId && (
          <button
            type="button"
            data-testid="model-focus-conservative"
            aria-pressed={isConservativeFocused}
            onClick={() => onToggleFocusModel(spread.conservativeModelId!)}
            className={cn(
              "inline-flex cursor-pointer items-center gap-1 rounded-full border px-2 py-0.5 text-ink-secondary transition-colors focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-glacier",
              isConservativeFocused
                ? "border-amber/50 bg-amber/12 text-ink"
                : "border-transparent hover:border-amber/35 hover:bg-amber/8",
            )}
          >
            <span>
              Low:{" "}
              <strong className="font-medium text-ink">
                {spread.conservativeModel.shortName}
              </strong>{" "}
              <span className="text-amber-ink">
                ({formatSignedSnowDelta(spread.conservativeModel.deltaCm, unit)})
              </span>
            </span>
          </button>
        )}
      </div>

      <div className="flex flex-wrap items-center gap-1.5">
        <div
          role="group"
          aria-label="Sort models"
          className="inline-flex items-center gap-0.5 rounded-lg border border-border/70 bg-surface p-0.5"
        >
          {SORT_ORDER_OPTIONS.map(([key, label]) => {
            const active = sortOrder === key;
            return (
              <button
                key={key}
                type="button"
                aria-pressed={active}
                onClick={() => onSelectSortOrder(key)}
                className={cn(
                  "cursor-pointer rounded-md px-2 py-0.5 text-[11px] font-medium transition-colors",
                  active
                    ? "bg-surface-elevated text-ink shadow-2xs"
                    : "text-ink-muted hover:text-ink",
                )}
              >
                {label}
              </button>
            );
          })}
        </div>
        <ModelSpreadCopyButton models={models} horizon={horizon} unit={unit} />
      </div>
    </div>
  );
});

const ModelBreakdownRow = memo(function ModelBreakdownRow({
  model,
  horizon,
  maxVal,
  consensusModel,
  isFocused,
  unit,
  onToggleFocus,
}: {
  model: ModelBreakdown;
  horizon: ModelHorizonKey;
  maxVal: number;
  consensusModel: ModelBreakdown | undefined;
  isFocused: boolean;
  unit: UnitSystem;
  onToggleFocus: (modelId: string) => void;
}) {
  const isConsensus = isConsensusModel(model);
  const valCm = getModelHorizonCm(model, horizon);
  const pct = Math.min(100, Math.max(3, (valCm / maxVal) * 100));
  const weightPct = Math.round(model.weight * 100);
  const activeDeltaCm =
    valCm - (consensusModel ? getModelHorizonCm(consensusModel, horizon) : valCm);

  return (
    <button
      type="button"
      aria-pressed={isFocused}
      onClick={() => onToggleFocus(model.modelId)}
      className={cn(
        "block w-full cursor-pointer py-3 text-left transition-colors focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-glacier",
        isConsensus && "-mx-3 w-[calc(100%+1.5rem)] rounded-xl bg-glacier-soft/45 px-3",
        isFocused &&
          !isConsensus &&
          "-mx-3 w-[calc(100%+1.5rem)] rounded-xl bg-surface-subtle/80 px-3 ring-1 ring-inset ring-glacier/40",
        isFocused && isConsensus && "ring-1 ring-inset ring-glacier/50",
      )}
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
            {model.resolutionKm} km · {model.provider}
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-3 text-xs tabular-nums">
          <span className="text-ink-muted">
            24h: <strong className="font-medium text-ink">{formatSnow(model.snow24hCm, unit)}</strong>
          </span>
          <span className="text-ink-muted">
            48h: <strong className="font-medium text-ink">{formatSnow(model.snow48hCm, unit)}</strong>
          </span>
          <span className="text-ink-muted">
            7d: <strong className="font-medium text-ink">{formatSnow(model.snow7dCm, unit)}</strong>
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
        <div className="flex shrink-0 items-center gap-2 tabular-nums">
          <span
            className={cn(
              "rounded-full border px-2 py-0.5 text-[11px] font-medium",
              getDeltaPillClass(isConsensus, activeDeltaCm),
            )}
          >
            {isConsensus ? "Baseline" : formatSignedSnowDelta(activeDeltaCm, unit)}
          </span>
          <span className="w-12 text-right text-sm font-semibold text-ink">
            {formatSnow(valCm, unit)}
          </span>
        </div>
      </div>
    </button>
  );
});

export const ModelComparison = memo(function ModelComparison({
  models,
  unit,
  embedded = false,
}: ModelComparisonProps) {
  const [horizon, setHorizon] = useState<ModelHorizonKey>("24h");
  const [sortOrder, setSortOrder] = useState<ModelSortOrder>("default");
  const [focusedModelId, setFocusedModelId] = useState<string | null>(null);
  const chartContainerRef = useRef<HTMLDivElement>(null);
  const chartReady = useDeferredRecharts(chartContainerRef);

  const snowLabel = snowUnitLabel(unit);
  const consensusModel = useMemo(
    () => models.find(isConsensusModel) ?? models[0],
    [models],
  );
  const spread = useMemo(() => summarizeModelSpread(models, horizon), [models, horizon]);
  const sortedModels = useMemo(
    () => sortModelBreakdown(models, horizon, sortOrder),
    [models, horizon, sortOrder],
  );
  const maxVal = Math.max(1, spread.maxCm);

  const handleToggleFocusModel = useCallback((modelId: string) => {
    setFocusedModelId((prev) => (prev === modelId ? null : modelId));
  }, []);

  const chartData: ModelChartDatum[] = useMemo(() => {
    const convertSnow = (cm: number) =>
      roundMetric(unit === "imperial" ? cmToIn(cm) : cm, unit === "imperial" ? 1 : 0);

    return sortedModels.map((model) => ({
      shortName: shortenModelName(model),
      displayName: model.displayName,
      provider: model.provider,
      snow24h: convertSnow(model.snow24hCm),
      snow48h: convertSnow(model.snow48hCm),
      snow7d: convertSnow(model.snow7dCm),
      raw24hCm: model.snow24hCm,
      raw48hCm: model.snow48hCm,
      raw7dCm: model.snow7dCm,
    }));
  }, [sortedModels, unit]);

  const text = useMemo(() => describeModels(chartData, unit), [chartData, unit]);

  const horizonSelector = (
    <Tabs value={horizon} onValueChange={(v) => setHorizon(v as ModelHorizonKey)}>
      <TabsList className="grid w-full grid-cols-3 sm:inline-flex sm:w-fit">
        <TabsTrigger value="24h">24h</TabsTrigger>
        <TabsTrigger value="48h">48h</TabsTrigger>
        <TabsTrigger value="7d">7d</TabsTrigger>
      </TabsList>
    </Tabs>
  );

  const body = (
    <div className="space-y-5">
      {embedded && (
        <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
          <div className="min-w-0 flex-1">
            <h3 className="text-sm font-semibold text-ink">Multi-Model Consensus Spread</h3>
            <p className="text-xs text-ink-muted">
              Skill-weighted ensemble compared against HRRR, ECMWF, NBM, and GFS ({snowLabel})
            </p>
          </div>
          <div className="shrink-0">{horizonSelector}</div>
        </div>
      )}

      {models.length >= 2 && (
        <ModelSpreadSummaryBar
          models={models}
          horizon={horizon}
          spread={spread}
          sortOrder={sortOrder}
          focusedModelId={focusedModelId}
          onSelectSortOrder={setSortOrder}
          onToggleFocusModel={handleToggleFocusModel}
          unit={unit}
        />
      )}

      <div>
        <div className="mb-2 flex flex-wrap items-center justify-between gap-2 text-xs text-ink-muted">
          <span>
            {horizon === "7d"
              ? `7d model spread (${snowLabel})`
              : `24h vs. 48h model spread (${snowLabel})`}
            {models.length >= 2 && (
              <span className="ml-2 text-ink-secondary tabular-nums">
                ({formatSnow(spread.minCm, unit)}–{formatSnow(spread.maxCm, unit)})
              </span>
            )}
          </span>
          <div className="flex items-center gap-4">
            {horizon === "7d" ? (
              <span className="inline-flex items-center gap-1.5">
                <span className="h-2.5 w-2.5 rounded-xs bg-alpine" />
                7d
              </span>
            ) : (
              <>
                <span className="inline-flex items-center gap-1.5">
                  <span className="h-2.5 w-2.5 rounded-xs bg-glacier" />
                  24h
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <span className="h-2.5 w-2.5 rounded-xs bg-powder" />
                  48h
                </span>
              </>
            )}
          </div>
        </div>

        <div ref={chartContainerRef} className="h-[208px] w-full">
          {chartReady ? (
            <Suspense fallback={<Skeleton className="h-full w-full rounded-xl" />}>
              <ModelSpreadChartCanvas
                chartData={chartData}
                horizon={horizon}
                unit={unit}
                summary={text.summary}
              />
            </Suspense>
          ) : (
            <Skeleton className="h-full w-full rounded-xl" />
          )}
        </div>

        <ChartDataTable title="Snowfall by model" text={text} />
      </div>

      <div className="divide-y divide-border/60 border-t border-border/70">
        {sortedModels.map((model) => (
          <ModelBreakdownRow
            key={model.modelId}
            model={model}
            horizon={horizon}
            maxVal={maxVal}
            consensusModel={consensusModel}
            isFocused={focusedModelId === model.modelId}
            unit={unit}
            onToggleFocus={handleToggleFocusModel}
          />
        ))}
      </div>
    </div>
  );

  if (embedded) {
    return body;
  }

  return (
    <Card className="flex h-full flex-col">
      <CardHeader className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div className="min-w-0 flex-1">
          <CardTitle>Multi-Model Consensus</CardTitle>
          <CardDescription>
            Skill-weighted ensemble vs individual open NWP models
          </CardDescription>
        </div>
        <div className="shrink-0">{horizonSelector}</div>
      </CardHeader>

      <CardContent className="flex-1">{body}</CardContent>
    </Card>
  );
});
