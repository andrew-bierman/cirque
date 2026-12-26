import { ChartDataTable } from "@/components/chart-data-table";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { describeBands, describeDensity } from "@/lib/chart-text";
import { formatResortTime } from "@/lib/hourly";
import { loadRecharts, useDeferredRecharts } from "@/lib/recharts-loader";
import {
  type UnitSystem,
  cmToIn,
  formatElevation,
  formatSlr,
  formatSnow,
  formatSwe,
  mmToIn,
  snowUnitLabel,
} from "@/lib/units";
import type { ElevationBandKey, ForecastResponse } from "@cirque/contracts";
import { Suspense, use, useMemo, useRef } from "react";

export interface ElevationProfileChartProps {
  forecast: ForecastResponse;
  selectedBand: ElevationBandKey;
  unit: UnitSystem;
  embedded?: boolean;
}

const BAND_ORDER: ElevationBandKey[] = ["base", "mid", "summit"];

const BAND_LABELS: Record<ElevationBandKey, string> = {
  base: "Base",
  mid: "Mid",
  summit: "Summit",
};

interface BandBarDatum {
  bandKey: ElevationBandKey;
  bandLabel: string;
  elevationLabel: string;
  snow24h: number;
  snow48h: number;
  snow7d: number;
  raw24hCm: number;
  raw48hCm: number;
  raw7dCm: number;
}

interface DensityDatum {
  label: string;
  precip: number;
  slr: number | null;
  rawPrecipMm: number;
  rawSlr: number;
  rawSnowCm: number;
}

interface BandTooltipProps {
  active?: boolean;
  payload?: Array<{ payload?: BandBarDatum }>;
  unit: UnitSystem;
}

interface DensityTooltipProps {
  active?: boolean;
  payload?: Array<{ payload?: DensityDatum }>;
  label?: string;
  unit: UnitSystem;
}

interface BandAxisTickProps {
  x?: number | string;
  y?: number | string;
  payload?: { value?: string };
  bands: BandBarDatum[];
  selectedBand: ElevationBandKey;
}

function roundMetric(n: number, decimals = 1): number {
  const factor = 10 ** decimals;
  return Math.round(n * factor) / factor;
}

function formatHourAxisLabel(isoTime: string, timezone: string, index: number): string {
  try {
    return formatResortTime(isoTime, timezone, { weekday: "short", hour: "numeric" });
  } catch {
    return `${index}h`;
  }
}

function BandAxisTick({ x = 0, y = 0, payload, bands, selectedBand }: BandAxisTickProps) {
  const bandKey = payload?.value as ElevationBandKey | undefined;
  const item = bands.find((b) => b.bandKey === bandKey);
  const isSelected = bandKey === selectedBand;

  return (
    <g transform={`translate(${Number(x)},${Number(y)})`}>
      <text
        x={0}
        y={0}
        dy={12}
        textAnchor="middle"
        fontSize={11}
        fontWeight={isSelected ? 600 : 500}
        fill={isSelected ? "var(--cirque-glacier)" : "var(--cirque-ink)"}
      >
        {item?.bandLabel ?? bandKey}
      </text>
      <text
        x={0}
        y={0}
        dy={26}
        textAnchor="middle"
        fontSize={11}
        fill="var(--cirque-ink-muted)"
      >
        {item?.elevationLabel ?? ""}
      </text>
    </g>
  );
}

function BandAccumulationTooltip({ active, payload, unit }: BandTooltipProps) {
  const datum = payload?.[0]?.payload;
  if (!active || !datum) {
    return null;
  }

  return (
    <div className="rounded-xl border border-border-strong bg-surface-elevated px-3 py-2.5 text-xs text-ink shadow-lg tabular-nums">
      <p className="mb-1.5 font-semibold text-ink">
        {datum.bandLabel} ({datum.elevationLabel})
      </p>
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

function DensityTooltip({ active, payload, label, unit }: DensityTooltipProps) {
  const datum = payload?.[0]?.payload;
  if (!active || !datum) {
    return null;
  }

  return (
    <div className="rounded-xl border border-border-strong bg-surface-elevated px-3 py-2.5 text-xs text-ink shadow-lg tabular-nums">
      <p className="mb-1.5 font-semibold text-ink">{label ?? datum.label}</p>
      <div className="space-y-1">
        <div className="flex items-center justify-between gap-4">
          <span className="inline-flex items-center gap-1.5 text-ink-secondary">
            <span className="h-2 w-2 rounded-xs bg-glacier" />
            Liquid SWE
          </span>
          <span className="font-semibold text-ink">{formatSwe(datum.rawPrecipMm, unit)}</span>
        </div>
        <div className="flex items-center justify-between gap-4">
          <span className="inline-flex items-center gap-1.5 text-ink-secondary">
            <span className="h-0.5 w-2.5 bg-amber" />
            Crystal Ratio (SLR)
          </span>
          <span className="font-semibold text-ink">{formatSlr(datum.rawSlr)}</span>
        </div>
        <div className="mt-1 flex items-center justify-between gap-4 border-t border-slate-200/70 pt-1 text-[11px] text-ink-muted dark:border-white/10">
          <span>Snowfall</span>
          <span>{formatSnow(datum.rawSnowCm, unit, { decimals: 1 })}</span>
        </div>
      </div>
    </div>
  );
}

function BandAccumulationChartCanvas({
  bandData,
  selectedBand,
  unit,
  summary,
}: {
  bandData: BandBarDatum[];
  selectedBand: ElevationBandKey;
  unit: UnitSystem;
  summary: string;
}) {
  const {
    Bar,
    BarChart,
    CartesianGrid,
    ResponsiveContainer,
    Tooltip,
    XAxis,
    YAxis,
  } = use(loadRecharts());

  return (
    <div role="img" aria-label={summary} className="h-full w-full">
      <ResponsiveContainer width="100%" height="100%">
        <BarChart data={bandData} margin={{ top: 10, right: 10, left: -12, bottom: 18 }}>
          <CartesianGrid
          stroke="var(--cirque-border)"
          strokeDasharray="3 3"
          vertical={false}
        />
        <XAxis
          dataKey="bandKey"
          axisLine={false}
          tickLine={false}
          interval={0}
          height={36}
          tick={(tickProps) => (
            <BandAxisTick
              x={tickProps.x}
              y={tickProps.y}
              payload={tickProps.payload}
              bands={bandData}
              selectedBand={selectedBand}
            />
          )}
        />
        <YAxis
          tick={{ fontSize: 11, fill: "var(--cirque-ink-muted)" }}
          axisLine={false}
          tickLine={false}
          unit={unit === "imperial" ? '"' : " cm"}
        />
        <Tooltip
          cursor={{ fill: "var(--cirque-surface-subtle)", opacity: 0.45 }}
          content={<BandAccumulationTooltip unit={unit} />}
        />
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
        <Bar
          dataKey="snow7d"
          name="7d"
          fill="var(--cirque-alpine)"
          radius={[4, 4, 0, 0]}
          maxBarSize={22}
          isAnimationActive={false}
        />
      </BarChart>
    </ResponsiveContainer>
    </div>
  );
}

function DensitySlrChartCanvas({
  densityData,
  unit,
  summary,
}: {
  densityData: DensityDatum[];
  unit: UnitSystem;
  summary: string;
}) {
  const {
    Bar,
    CartesianGrid,
    ComposedChart,
    Line,
    ResponsiveContainer,
    Tooltip,
    XAxis,
    YAxis,
  } = use(loadRecharts());

  return (
    <div role="img" aria-label={summary} className="h-full w-full">
      <ResponsiveContainer width="100%" height="100%">
        <ComposedChart
          data={densityData}
          margin={{ top: 10, right: 4, left: -12, bottom: 18 }}
        >
          <CartesianGrid
          stroke="var(--cirque-border)"
          strokeDasharray="3 3"
          vertical={false}
        />
        <XAxis
          dataKey="label"
          tick={{ fontSize: 11, fill: "var(--cirque-ink-muted)" }}
          axisLine={false}
          tickLine={false}
          minTickGap={26}
        />
        <YAxis
          yAxisId="swe"
          tick={{ fontSize: 11, fill: "var(--cirque-ink-muted)" }}
          axisLine={false}
          tickLine={false}
          width={56}
          tickFormatter={(v: number) => {
            if (unit === "imperial") {
              if (v === 0) return "0 in";
              return `${Number(v.toFixed(v < 0.05 ? 3 : 2))} in`;
            }
            return `${Number(v.toFixed(v < 2 ? 1 : 0))} mm`;
          }}
        />
        <YAxis
          yAxisId="slr"
          orientation="right"
          tick={{ fontSize: 11, fill: "var(--cirque-ink-muted)" }}
          axisLine={false}
          tickLine={false}
          width={42}
          domain={[0, (dataMax: number) => Math.max(20, Math.ceil(dataMax + 2))]}
          tickFormatter={(v: number) => `${Math.round(v)}:1`}
        />
        <Tooltip content={<DensityTooltip unit={unit} />} />
        <Bar
          yAxisId="swe"
          dataKey="precip"
          fill="var(--cirque-glacier)"
          fillOpacity={0.78}
          radius={[3, 3, 0, 0]}
          maxBarSize={14}
          isAnimationActive={false}
        />
        <Line
          yAxisId="slr"
          type="monotone"
          dataKey="slr"
          stroke="var(--cirque-amber)"
          strokeWidth={2}
          dot={false}
          activeDot={{ r: 4 }}
          connectNulls={false}
          isAnimationActive={false}
        />
      </ComposedChart>
    </ResponsiveContainer>
    </div>
  );
}

export function ElevationProfileChart({
  forecast,
  selectedBand,
  unit,
  embedded = false,
}: ElevationProfileChartProps) {
  const bandChartRef = useRef<HTMLDivElement>(null);
  const densityChartRef = useRef<HTMLDivElement>(null);
  const bandChartReady = useDeferredRecharts(bandChartRef);
  const densityChartReady = useDeferredRecharts(densityChartRef);
  const activeBand = forecast.bands[selectedBand];
  const snowLabel = snowUnitLabel(unit);
  const sweUnit = unit === "imperial" ? "in" : "mm";

  const bandData: BandBarDatum[] = useMemo(() => {
    const convertSnow = (cm: number) =>
      roundMetric(unit === "imperial" ? cmToIn(cm) : cm, unit === "imperial" ? 1 : 0);

    return BAND_ORDER.map((bandKey) => {
      const b = forecast.bands[bandKey];
      return {
        bandKey,
        bandLabel: BAND_LABELS[bandKey],
        elevationLabel: formatElevation(b.elevationM, unit, b.elevationFt),
        snow24h: convertSnow(b.snow24h.p50Cm),
        snow48h: convertSnow(b.snow48h.p50Cm),
        snow7d: convertSnow(b.snow7d.p50Cm),
        raw24hCm: b.snow24h.p50Cm,
        raw48hCm: b.snow48h.p50Cm,
        raw7dCm: b.snow7d.p50Cm,
      };
    });
  }, [forecast.bands, unit]);

  const { densityData, totalSweMm } = useMemo(() => {
    const slice = activeBand.hourly.slice(0, 48);
    const points: DensityDatum[] = slice.map((h, idx) => ({
      label: formatHourAxisLabel(h.time, forecast.timezone, idx),
      precip: roundMetric(
        unit === "imperial" ? mmToIn(h.precipMm) : h.precipMm,
        unit === "imperial" ? 2 : 1,
      ),
      slr: h.slr > 0 ? roundMetric(h.slr, 1) : null,
      rawPrecipMm: h.precipMm,
      rawSlr: h.slr,
      rawSnowCm: h.snowfallCm,
    }));
    const sweSum = slice.reduce((acc, h) => acc + h.precipMm, 0);
    return { densityData: points, totalSweMm: sweSum };
  }, [activeBand.hourly, forecast.timezone, unit]);

  const bandText = useMemo(() => describeBands(bandData, unit), [bandData, unit]);
  const densityText = useMemo(() => describeDensity(densityData, unit), [densityData, unit]);

  const content = (
    <div className="grid gap-6 lg:grid-cols-2">
      <div>
        <div className="mb-3 flex flex-wrap items-baseline justify-between gap-2">
          <h3 className="text-sm font-semibold text-ink">Band Accumulation ({snowLabel})</h3>
          <span className="text-xs text-ink-muted tabular-nums">
            Active: {BAND_LABELS[selectedBand]} (
            {formatElevation(activeBand.elevationM, unit, activeBand.elevationFt)})
          </span>
        </div>

        <div ref={bandChartRef} className="h-[248px] w-full">
          {bandChartReady ? (
            <Suspense fallback={<Skeleton className="h-full w-full rounded-xl" />}>
              <BandAccumulationChartCanvas
                bandData={bandData}
                selectedBand={selectedBand}
                unit={unit}
                summary={bandText.summary}
              />
            </Suspense>
          ) : (
            <Skeleton className="h-full w-full rounded-xl" />
          )}
        </div>

        <div className="mt-2 flex flex-wrap items-center gap-4 border-t border-border/60 pt-3 text-xs text-ink-muted">
          <span className="inline-flex items-center gap-2">
            <span className="h-2.5 w-2.5 rounded-xs bg-glacier" />
            24h p50
          </span>
          <span className="inline-flex items-center gap-2">
            <span className="h-2.5 w-2.5 rounded-xs bg-powder" />
            48h p50
          </span>
          <span className="inline-flex items-center gap-2">
            <span className="h-2.5 w-2.5 rounded-xs bg-alpine" />
            7d p50
          </span>
        </div>

        <ChartDataTable title="Snow by elevation" text={bandText} />
      </div>

      <div className="border-t border-border/60 pt-5 lg:border-t-0 lg:border-l lg:pt-0 lg:pl-6">
        <div className="mb-3 flex flex-wrap items-baseline justify-between gap-2">
          <h3 className="text-sm font-semibold text-ink">48h Snow-to-Liquid Ratio &amp; SWE</h3>
          <span className="text-xs text-ink-muted tabular-nums">
            24h Avg {formatSlr(activeBand.avgSlr24h)} • Total {formatSwe(totalSweMm, unit)}
          </span>
        </div>

        <div ref={densityChartRef} className="h-[248px] w-full">
          {densityChartReady ? (
            <Suspense fallback={<Skeleton className="h-full w-full rounded-xl" />}>
              <DensitySlrChartCanvas
                densityData={densityData}
                unit={unit}
                summary={densityText.summary}
              />
            </Suspense>
          ) : (
            <Skeleton className="h-full w-full rounded-xl" />
          )}
        </div>

        <div className="mt-2 flex flex-wrap items-center gap-4 border-t border-border/60 pt-3 text-xs text-ink-muted">
          <span className="inline-flex items-center gap-2">
            <span className="h-2.5 w-2.5 rounded-xs bg-glacier/80" />
            Hourly SWE ({sweUnit})
          </span>
          <span className="inline-flex items-center gap-2">
            <span className="h-0.5 w-4 bg-amber" />
            Crystal ratio (SLR)
          </span>
        </div>

        <ChartDataTable title="Snow-to-liquid ratio and water" text={densityText} />
      </div>
    </div>
  );

  if (embedded) {
    return content;
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>Elevation Profile &amp; Crystal Density</CardTitle>
        <CardDescription>
          Orographic snowfall gradient across Base, Mid, and Summit alongside 48h snow-to-liquid
          ratio and liquid SWE
        </CardDescription>
      </CardHeader>

      <CardContent>{content}</CardContent>
    </Card>
  );
}
