import { ChartDataTable } from "@/components/chart-data-table";
import { ChartScrub, type ScrubPoint } from "@/components/chart-scrub";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  type SnowLineBandStatus,
  type SnowfallChartDatum,
  type SnowfallChartWindow,
  buildSnowfallSeries,
  describeSnowLineStatus,
  roundMetric,
} from "@/lib/chart-metrics";
import { type ChartText, describeSnowfall } from "@/lib/chart-text";
import { FORECAST_HORIZONS, type ForecastHorizon } from "@/lib/hourly";
import { loadRecharts, useDeferredRecharts } from "@/lib/recharts-loader";
import {
  type UnitSystem,
  cmToIn,
  elevationUnitLabel,
  formatSnowDisplayValue,
  snowUnitLabel,
} from "@/lib/units";
import type { BandForecast } from "@cirque/contracts";
import { Suspense, memo, use, useMemo, useRef, useState } from "react";

export interface SnowfallChartProps {
  band: BandForecast;
  timezone: string;
  unit: UnitSystem;
  embedded?: boolean;
  horizon?: ForecastHorizon;
  onHorizonChange?: (horizon: ForecastHorizon) => void;
}

const SnowfallChartCanvas = memo(function SnowfallChartCanvas({
  data,
  windowMode,
  unit,
  snowLabel,
  elevLabel,
  bandElevation,
  peakLabel,
  summary,
}: {
  data: SnowfallChartDatum[];
  windowMode: SnowfallChartWindow;
  unit: UnitSystem;
  snowLabel: string;
  elevLabel: string;
  bandElevation: number;
  peakLabel: string | null;
  summary: string;
}) {
  const {
    Area,
    Bar,
    CartesianGrid,
    ComposedChart,
    Line,
    ReferenceLine,
    ResponsiveContainer,
    Tooltip,
    XAxis,
    YAxis,
  } = use(loadRecharts());

  const points: ScrubPoint[] = useMemo(
    () =>
      data.map((d) => ({
        label: d.label,
        readout: `${d.label}: ${d.p50} ${snowLabel} expected (p10–p90 ${d.p10}–${d.p90}), ${d.cumulative} ${snowLabel} cumulative, snow line ${d.snowLine.toLocaleString("en-US")} ${elevLabel}`,
      })),
    [data, snowLabel, elevLabel],
  );

  return (
    <ChartScrub summary={summary} points={points} className="h-[260px] w-full">
      {(activeLabel) => (
      <ResponsiveContainer width="100%" height={260}>
      <ComposedChart data={data} margin={{ top: 10, right: 4, left: -16, bottom: 0 }}>
        <defs>
          <linearGradient id="cirqueUncertainty" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="var(--cirque-glacier)" stopOpacity={0.28} />
            <stop offset="100%" stopColor="var(--cirque-glacier)" stopOpacity={0.04} />
          </linearGradient>
        </defs>
        <CartesianGrid stroke="var(--cirque-border)" strokeDasharray="3 3" vertical={false} />
        <XAxis
          dataKey="label"
          tick={{ fontSize: 11, fill: "var(--cirque-ink-muted)" }}
          axisLine={false}
          tickLine={false}
          minTickGap={windowMode === "7d" ? 36 : 22}
        />
        <YAxis
          yAxisId="snow"
          tick={{ fontSize: 11, fill: "var(--cirque-ink-muted)" }}
          axisLine={false}
          tickLine={false}
          unit={unit === "imperial" ? '"' : " cm"}
        />
        <YAxis
          yAxisId="cumul"
          hide
          domain={[0, (dataMax: number) => Math.max(0.5, dataMax * 1.15)]}
        />
        <YAxis
          yAxisId="elev"
          orientation="right"
          tick={{ fontSize: 11, fill: "var(--cirque-ink-muted)" }}
          axisLine={false}
          tickLine={false}
          domain={["dataMin - 400", "dataMax + 400"]}
          hide={false}
          width={52}
          tickFormatter={(v: number) =>
            v >= 1000 ? `${(v / 1000).toFixed(1)}k ${elevLabel}` : `${v} ${elevLabel}`
          }
        />
        <Tooltip
          contentStyle={{
            backgroundColor: "var(--cirque-surface-elevated)",
            border: "1px solid var(--cirque-border-strong)",
            borderRadius: "12px",
            fontSize: "12px",
            color: "var(--cirque-ink)",
          }}
          formatter={(value, name, item) => {
            const payload = item?.payload as SnowfallChartDatum | undefined;
            if (name === "p50" && payload) {
              return [
                `${payload.p50} ${snowLabel} (p10–p90: ${payload.p10}–${payload.p90} ${snowLabel})`,
                "Expected Snow",
              ];
            }
            if (name === "cumulative" && payload) {
              return [`${payload.cumulative} ${snowLabel}`, "Cumulative Total"];
            }
            if (name === "snowLine") {
              return [`${Number(value).toLocaleString("en-US")} ${elevLabel}`, "Snow Line"];
            }
            return null;
          }}
        />
        <Area
          yAxisId="snow"
          type="monotone"
          dataKey="p10"
          stackId="range"
          stroke="none"
          fill="transparent"
          isAnimationActive={false}
        />
        <Area
          yAxisId="snow"
          type="monotone"
          dataKey="spread"
          stackId="range"
          stroke="none"
          fill="url(#cirqueUncertainty)"
          isAnimationActive={false}
        />
        <Bar
          yAxisId="snow"
          dataKey="p50"
          fill="var(--cirque-glacier)"
          radius={[4, 4, 0, 0]}
          maxBarSize={windowMode === "7d" ? 8 : windowMode === "72h" ? 14 : 26}
          isAnimationActive={false}
        />
        <Line
          yAxisId="cumul"
          type="monotone"
          dataKey="cumulative"
          stroke="var(--cirque-glacier)"
          strokeWidth={1.75}
          strokeDasharray="4 3"
          dot={false}
          activeDot={{ r: 3.5 }}
          isAnimationActive={false}
        />
        <Line
          yAxisId="elev"
          type="monotone"
          dataKey="snowLine"
          stroke="var(--cirque-alpine)"
          strokeWidth={2}
          dot={false}
          activeDot={{ r: 4 }}
          isAnimationActive={false}
        />
        <ReferenceLine
          yAxisId="elev"
          y={bandElevation}
          stroke="var(--cirque-ink-muted)"
          strokeDasharray="4 4"
          strokeOpacity={0.55}
        />
        {activeLabel === null && peakLabel !== null && (
          <ReferenceLine
            yAxisId="snow"
            x={peakLabel}
            stroke="var(--cirque-glacier)"
            strokeDasharray="3 3"
            strokeOpacity={0.5}
          />
        )}
        {activeLabel !== null && (
          <ReferenceLine yAxisId="snow" x={activeLabel} stroke="var(--cirque-ink)" strokeOpacity={0.6} />
        )}
      </ComposedChart>
      </ResponsiveContainer>
      )}
    </ChartScrub>
  );
});

function SnowfallInsightStrip({
  totalCumulative,
  peakPoint,
  measurablePeriods,
  totalPeriods,
  snowLineStatus,
  windowMode,
  unit,
  snowLabel,
}: {
  totalCumulative: number;
  peakPoint: SnowfallChartDatum | null;
  measurablePeriods: number;
  totalPeriods: number;
  snowLineStatus: SnowLineBandStatus;
  windowMode: SnowfallChartWindow;
  unit: UnitSystem;
  snowLabel: string;
}) {
  if (totalPeriods === 0) return null;
  const periodUnit = windowMode === "daily" ? "days" : "hrs";

  return (
    <div className="mb-3 flex flex-wrap items-center gap-2 text-xs tabular-nums">
      <span className="inline-flex items-center gap-1.5 rounded-full border border-border/70 bg-surface-subtle/70 px-2.5 py-0.5 text-ink-secondary">
        <span className="text-ink-muted">Window total:</span>
        <strong className="font-semibold text-ink">
          {formatSnowDisplayValue(totalCumulative, unit)} {snowLabel}
        </strong>
      </span>
      <span className="inline-flex items-center gap-1.5 rounded-full border border-border/70 bg-surface-subtle/70 px-2.5 py-0.5 text-ink-secondary">
        <span className="text-ink-muted">Active:</span>
        <strong className="font-semibold text-ink">
          {measurablePeriods}/{totalPeriods} {periodUnit}
        </strong>
      </span>
      {peakPoint && (
        <span className="inline-flex items-center gap-1.5 rounded-full border border-border/70 bg-surface-subtle/70 px-2.5 py-0.5 text-ink-secondary">
          <span className="text-ink-muted">Peak:</span>
          <strong className="font-semibold text-ink">
            {formatSnowDisplayValue(peakPoint.p50, unit)} {snowLabel}
            {windowMode === "daily" ? "" : "/hr"} ({peakPoint.label})
          </strong>
        </span>
      )}
      {snowLineStatus === "below" && (
        <Badge variant="alpine" className="text-[11px]">
          All-snow elevation
        </Badge>
      )}
      {snowLineStatus === "crosses" && (
        <Badge variant="amber" className="text-[11px]">
          Snow line crosses band
        </Badge>
      )}
      {snowLineStatus === "above" && (
        <Badge variant="amber" className="text-[11px]">
          Snow line above band
        </Badge>
      )}
    </div>
  );
}

export function SnowfallChart({
  band,
  timezone,
  unit,
  embedded = false,
  horizon: controlledHorizon,
  onHorizonChange,
}: SnowfallChartProps) {
  const [internalWindow, setInternalWindow] = useState<SnowfallChartWindow>("24h");
  const [prevControlledHorizon, setPrevControlledHorizon] = useState<ForecastHorizon | undefined>(
    controlledHorizon,
  );
  const chartContainerRef = useRef<HTMLDivElement>(null);
  const chartReady = useDeferredRecharts(chartContainerRef);
  if (controlledHorizon !== prevControlledHorizon) {
    setPrevControlledHorizon(controlledHorizon);
    if (controlledHorizon !== undefined) {
      setInternalWindow(controlledHorizon);
    }
  }
  const windowMode: SnowfallChartWindow =
    internalWindow === "daily" ? "daily" : (controlledHorizon ?? internalWindow);

  const handleWindowChange = (next: SnowfallChartWindow) => {
    setInternalWindow(next);
    if (next !== "daily" && onHorizonChange) {
      onHorizonChange(next);
    }
  };
  const snowLabel = snowUnitLabel(unit);
  const elevLabel = elevationUnitLabel(unit);

  const bandElevation = useMemo(() => {
    return unit === "imperial" ? Math.round(band.elevationFt) : Math.round(band.elevationM);
  }, [band.elevationFt, band.elevationM, unit]);

  const { data, totalCumulative, peakPoint, measurablePeriods, minSnowLine, maxSnowLine } = useMemo(
    () => buildSnowfallSeries(band.hourly, band.daily, windowMode, timezone, unit),
    [band.daily, band.hourly, timezone, unit, windowMode],
  );
  const snowLineStatus = describeSnowLineStatus(minSnowLine, maxSnowLine, bandElevation);

  const text: ChartText = useMemo(() => {
    const windowRange =
      windowMode === "24h"
        ? band.snow24h
        : windowMode === "48h"
          ? band.snow48h
          : windowMode === "7d"
            ? band.snow7d
            : undefined;
    const convert = (cm: number) => roundMetric(unit === "imperial" ? cmToIn(cm) : cm);
    return describeSnowfall(
      data,
      windowMode,
      { snow: snowLabel, elevation: elevLabel },
      windowRange && {
        low: convert(windowRange.p10Cm),
        high: convert(windowRange.p90Cm),
      },
    );
  }, [band.snow24h, band.snow48h, band.snow7d, data, elevLabel, snowLabel, unit, windowMode]);

  const windowTabs = (
    <Tabs value={windowMode} onValueChange={(v) => handleWindowChange(v as SnowfallChartWindow)}>
      <TabsList
        aria-label="Snowfall chart horizon"
        className="grid w-full grid-cols-5 sm:inline-flex sm:w-fit"
      >
        {FORECAST_HORIZONS.map((opt) => (
          <TabsTrigger key={opt.value} value={opt.value} className="px-2 py-1 text-xs tabular-nums sm:px-2.5">
            {opt.label}
          </TabsTrigger>
        ))}
        <TabsTrigger value="daily" className="px-2 py-1 text-xs tabular-nums sm:px-2.5">
          {band.daily.length > 0 ? `${band.daily.length}d Daily` : "Daily"}
        </TabsTrigger>
      </TabsList>
    </Tabs>
  );

  const chartBody = (
    <>
      {embedded && (
        <div className="mb-4 flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
          <div className="min-w-0 flex-1">
            <h3 className="text-sm font-semibold text-ink">
              Calibrated Ensemble Trajectory ({snowLabel})
            </h3>
            <p className="text-xs text-ink-muted">
              Expected p50 with calibrated p10–p90 envelope and snow line ({elevLabel})
            </p>
          </div>
          <div className="shrink-0">{windowTabs}</div>
        </div>
      )}

      <SnowfallInsightStrip
        totalCumulative={totalCumulative}
        peakPoint={peakPoint}
        measurablePeriods={measurablePeriods}
        totalPeriods={data.length}
        snowLineStatus={snowLineStatus}
        windowMode={windowMode}
        unit={unit}
        snowLabel={snowLabel}
      />

      <div ref={chartContainerRef} className="min-h-[260px] w-full flex-1">
        {chartReady ? (
          <Suspense fallback={<Skeleton className="h-[260px] w-full rounded-xl" />}>
            <SnowfallChartCanvas
              data={data}
              windowMode={windowMode}
              unit={unit}
              snowLabel={snowLabel}
              elevLabel={elevLabel}
              bandElevation={bandElevation}
              peakLabel={peakPoint?.label ?? null}
              summary={text.summary}
            />
          </Suspense>
        ) : (
          <Skeleton className="h-[260px] w-full rounded-xl" />
        )}
      </div>

      <div className="mt-3 flex flex-wrap items-center justify-between gap-3 border-t border-border pt-3 text-xs text-ink-muted">
        <div className="flex flex-wrap items-center gap-5">
          <span className="inline-flex items-center gap-2">
            <span className="h-2.5 w-2.5 rounded-xs bg-glacier" />
            Expected p50 ({snowLabel})
          </span>
          <span className="inline-flex items-center gap-2">
            <span className="h-0.5 w-4 border-t-2 border-dashed border-glacier" />
            Cumulative ({formatSnowDisplayValue(totalCumulative, unit)} {snowLabel})
          </span>
          <span className="inline-flex items-center gap-2">
            <span className="h-2.5 w-4 rounded-xs bg-glacier/25" />
            Calibrated p10–p90 range
          </span>
          <span className="inline-flex items-center gap-2">
            <span className="h-0.5 w-4 bg-alpine" />
            Snow line ({elevLabel})
          </span>
          <span className="inline-flex items-center gap-2">
            <span className="h-0.5 w-4 border-t border-dashed border-ink-muted" />
            Selected elevation ({bandElevation.toLocaleString("en-US")} {elevLabel})
          </span>
        </div>
        {peakPoint && (
          <span className="font-medium text-ink-secondary tabular-nums">
            Peak {windowMode === "daily" ? "day" : "rate"}:{" "}
            {formatSnowDisplayValue(peakPoint.p50, unit)} {snowLabel}
            {windowMode === "daily" ? "" : "/hr"} ({peakPoint.label})
          </span>
        )}
      </div>

      <ChartDataTable title="Snowfall forecast" text={text} />
    </>
  );

  if (embedded) {
    return chartBody;
  }

  return (
    <Card className="flex h-full flex-col">
      <CardHeader className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div className="min-w-0 flex-1">
          <CardTitle>Snowfall &amp; Snow-Line Trajectory</CardTitle>
          <CardDescription>
            Expected p50 ({snowLabel}) with calibrated p10–p90 envelope and snow line ({elevLabel})
          </CardDescription>
        </div>

        <div className="shrink-0">{windowTabs}</div>
      </CardHeader>

      <CardContent className="flex flex-1 flex-col justify-between">
        {chartBody}
      </CardContent>
    </Card>
  );
}
