import { ChartScrub, type ScrubPoint } from "@/components/chart-scrub";
import { ChartDataTable } from "@/components/chart-data-table";
import { Badge, type BadgeVariant } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import {
  BAND_LABELS,
  type BandBarDatum,
  type DensityDatum,
  type DensityQualityTier,
  buildDensitySeries,
  buildElevationBandSeries,
} from "@/lib/chart-metrics";
import { describeBands, describeDensity } from "@/lib/chart-text";
import { loadRecharts, useDeferredRecharts } from "@/lib/recharts-loader";
import {
  type UnitSystem,
  formatElevation,
  formatSlr,
  formatSnow,
  formatSwe,
  snowUnitLabel,
} from "@/lib/units";
import type { ElevationBandKey, ForecastResponse } from "@cirque/contracts";
import { Suspense, memo, use, useCallback, useMemo, useRef } from "react";

export interface ElevationProfileChartProps {
  forecast: ForecastResponse;
  selectedBand: ElevationBandKey;
  unit: UnitSystem;
  embedded?: boolean;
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
  bandByKey: Partial<Record<ElevationBandKey, BandBarDatum>>;
  selectedBand: ElevationBandKey;
}

function BandAxisTick({ x = 0, y = 0, payload, bandByKey, selectedBand }: BandAxisTickProps) {
  const bandKey = payload?.value as ElevationBandKey | undefined;
  const item = bandKey ? bandByKey[bandKey] : undefined;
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

function ChartTooltipCard({
  title,
  rows,
  footer,
}: {
  title: string;
  rows: Array<{ label: string; value: string; swatchClass: string }>;
  footer?: { label: string; value: string };
}) {
  return (
    <div className="rounded-xl border border-border-strong bg-surface-elevated px-3 py-2.5 text-xs text-ink shadow-lg tabular-nums">
      <p className="mb-1.5 font-semibold text-ink">{title}</p>
      <div className="space-y-1">
        {rows.map((row) => (
          <div key={row.label} className="flex items-center justify-between gap-4">
            <span className="inline-flex items-center gap-1.5 text-ink-secondary">
              <span className={row.swatchClass} />
              {row.label}
            </span>
            <span className="font-semibold text-ink">{row.value}</span>
          </div>
        ))}
        {footer && (
          <div className="mt-1 flex items-center justify-between gap-4 border-t border-slate-200/70 pt-1 text-[11px] text-ink-muted dark:border-white/10">
            <span>{footer.label}</span>
            <span>{footer.value}</span>
          </div>
        )}
      </div>
    </div>
  );
}

function BandAccumulationTooltip({ active, payload, unit }: BandTooltipProps) {
  const datum = payload?.[0]?.payload;
  if (!active || !datum) {
    return null;
  }

  return (
    <ChartTooltipCard
      title={`${datum.bandLabel} (${datum.elevationLabel})`}
      rows={[
        { label: "24h Snow", value: formatSnow(datum.raw24hCm, unit), swatchClass: "h-2 w-2 rounded-xs bg-glacier" },
        { label: "48h Snow", value: formatSnow(datum.raw48hCm, unit), swatchClass: "h-2 w-2 rounded-xs bg-powder" },
        { label: "7d Snow", value: formatSnow(datum.raw7dCm, unit), swatchClass: "h-2 w-2 rounded-xs bg-alpine" },
      ]}
    />
  );
}

function DensityTooltip({ active, payload, label, unit }: DensityTooltipProps) {
  const datum = payload?.[0]?.payload;
  if (!active || !datum) {
    return null;
  }

  return (
    <ChartTooltipCard
      title={label ?? datum.label}
      rows={[
        { label: "Liquid SWE", value: formatSwe(datum.rawPrecipMm, unit), swatchClass: "h-2 w-2 rounded-xs bg-glacier" },
        { label: "Crystal Ratio (SLR)", value: formatSlr(datum.rawSlr), swatchClass: "h-0.5 w-2.5 bg-amber" },
      ]}
      footer={{ label: "Snowfall", value: formatSnow(datum.rawSnowCm, unit, { decimals: 1 }) }}
    />
  );
}

const BandAccumulationChartCanvas = memo(function BandAccumulationChartCanvas({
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
    ReferenceLine,
    ResponsiveContainer,
    Tooltip,
    XAxis,
    YAxis,
  } = use(loadRecharts());

  const points: ScrubPoint[] = useMemo(
    () =>
      bandData.map((d) => ({
        label: d.bandKey,
        readout: `${d.bandLabel} (${d.elevationLabel}): 24h ${formatSnow(d.raw24hCm, unit)}, 48h ${formatSnow(d.raw48hCm, unit)}, 7d ${formatSnow(d.raw7dCm, unit)}`,
      })),
    [bandData, unit],
  );

  const bandByKey = useMemo(() => {
    const map: Partial<Record<ElevationBandKey, BandBarDatum>> = {};
    for (let i = 0; i < bandData.length; i++) {
      const datum = bandData[i]!;
      map[datum.bandKey] = datum;
    }
    return map;
  }, [bandData]);

  const renderBandTick = useCallback(
    (tickProps: { x?: number | string; y?: number | string; payload?: { value?: string } }) => (
      <BandAxisTick
        x={tickProps.x}
        y={tickProps.y}
        payload={tickProps.payload}
        bandByKey={bandByKey}
        selectedBand={selectedBand}
      />
    ),
    [bandByKey, selectedBand],
  );

  return (
    <ChartScrub summary={summary} points={points}>
      {(activeLabel) => (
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
          tick={renderBandTick}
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
        {activeLabel !== null && (
          <ReferenceLine x={activeLabel} stroke="var(--cirque-ink)" strokeOpacity={0.6} />
        )}
      </BarChart>
    </ResponsiveContainer>
      )}
    </ChartScrub>
  );
});

const DensitySlrChartCanvas = memo(function DensitySlrChartCanvas({
  densityData,
  slrDomainMax,
  unit,
  summary,
}: {
  densityData: DensityDatum[];
  slrDomainMax: number;
  unit: UnitSystem;
  summary: string;
}) {
  const {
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
      densityData.map((d) => ({
        label: d.label,
        readout: `${d.label}: ${formatSnow(d.rawSnowCm, unit, { decimals: 1 })} snow, ${formatSwe(d.rawPrecipMm, unit)} liquid, ratio ${formatSlr(d.rawSlr)}`,
      })),
    [densityData, unit],
  );

  return (
    <ChartScrub summary={summary} points={points}>
      {(activeLabel) => (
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
          domain={[0, slrDomainMax]}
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
        {activeLabel !== null && (
          <ReferenceLine yAxisId="swe" x={activeLabel} stroke="var(--cirque-ink)" strokeOpacity={0.6} />
        )}
      </ComposedChart>
    </ResponsiveContainer>
      )}
    </ChartScrub>
  );
});

const DENSITY_TIER_VARIANT: Record<DensityQualityTier, BadgeVariant> = {
  Blower: "glacier",
  "Dry Powder": "alpine",
  Balanced: "glacier",
  Dense: "amber",
};

function DensityHighlights({
  densityTier,
  peakSlr,
  peakSlrLabel,
  wettestHourMm,
  wettestHourLabel,
  unit,
}: {
  densityTier: DensityQualityTier | null;
  peakSlr: number | null;
  peakSlrLabel: string | null;
  wettestHourMm: number;
  wettestHourLabel: string | null;
  unit: UnitSystem;
}) {
  if (!densityTier && peakSlr === null && wettestHourMm <= 0) {
    return null;
  }
  return (
    <div className="mt-2 flex flex-wrap items-center gap-2 text-xs text-ink-secondary tabular-nums">
      {densityTier && (
        <Badge variant={DENSITY_TIER_VARIANT[densityTier]} className="text-[11px]">
          {densityTier} crystals
        </Badge>
      )}
      {peakSlr !== null && peakSlrLabel && (
        <span>
          Peak ratio: <strong className="font-medium text-ink">{formatSlr(peakSlr)}</strong> (
          {peakSlrLabel})
        </span>
      )}
      {wettestHourMm > 0 && wettestHourLabel && (
        <span>
          Peak SWE:{" "}
          <strong className="font-medium text-ink">{formatSwe(wettestHourMm, unit)}</strong> (
          {wettestHourLabel})
        </span>
      )}
    </div>
  );
}

export const ElevationProfileChart = memo(function ElevationProfileChart({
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

  const { bandData, summit24hBonusCm, summit7dBonusCm, orographicRatio7d } = useMemo(
    () => buildElevationBandSeries(forecast.bands, unit),
    [forecast.bands, unit],
  );

  const {
    densityData,
    totalSweMm,
    slrDomainMax,
    peakSlr,
    peakSlrLabel,
    wettestHourMm,
    wettestHourLabel,
    densityTier,
  } = useMemo(
    () => buildDensitySeries(activeBand.hourly, forecast.timezone, unit),
    [activeBand.hourly, forecast.timezone, unit],
  );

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

        <div className="mt-2 flex flex-wrap items-center justify-between gap-3 border-t border-border/60 pt-3 text-xs text-ink-muted">
          <div className="flex flex-wrap items-center gap-4">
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
          {(summit7dBonusCm >= 1 || summit24hBonusCm >= 1) && (
            <span className="font-medium text-ink-secondary tabular-nums">
              {summit24hBonusCm >= 1 && `+${formatSnow(summit24hBonusCm, unit)} 24h`}
              {summit24hBonusCm >= 1 && summit7dBonusCm >= 1 && " • "}
              {summit7dBonusCm >= 1 && `+${formatSnow(summit7dBonusCm, unit)} summit vs base (7d)`}
              {orographicRatio7d !== null && ` (${orographicRatio7d}×)`}
            </span>
          )}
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
                slrDomainMax={slrDomainMax}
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

        <DensityHighlights
          densityTier={densityTier}
          peakSlr={peakSlr}
          peakSlrLabel={peakSlrLabel}
          wettestHourMm={wettestHourMm}
          wettestHourLabel={wettestHourLabel}
          unit={unit}
        />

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
});
