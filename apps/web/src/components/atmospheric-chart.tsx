import { ChartDataTable } from "@/components/chart-data-table";
import { ChartScrub, type ScrubPoint } from "@/components/chart-scrub";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { describeAtmosphere } from "@/lib/chart-text";
import { formatResortTime } from "@/lib/hourly";
import { loadRecharts, useDeferredRecharts } from "@/lib/recharts-loader";
import {
  type UnitSystem,
  cToF,
  formatElevation,
  formatTemp,
  formatWind,
  kphToMph,
  tempUnitLabel,
  windUnitLabel,
} from "@/lib/units";
import type { BandForecast } from "@cirque/contracts";
import { Suspense, use, useMemo, useRef, useState } from "react";

export interface AtmosphericChartProps {
  band: BandForecast;
  timezone: string;
  unit: UnitSystem;
  embedded?: boolean;
  lockedMode?: AtmosphericMode;
}

type AtmosphericMode = "temp" | "wind";

interface AtmosphericDatum {
  label: string;
  temp: number;
  apparentTemp: number;
  wind: number;
  windGust: number;
  rawTempC: number;
  rawApparentTempC: number;
  rawWindKph: number;
  rawWindGustKph: number;
  freezingLevelM: number;
  snowLineM: number;
}

interface TooltipPayloadItem {
  payload?: AtmosphericDatum;
}

interface AtmosphericTooltipProps {
  active?: boolean;
  payload?: TooltipPayloadItem[];
  label?: string;
  mode: AtmosphericMode;
  unit: UnitSystem;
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

function formatElevationSpan(minM: number, maxM: number, unit: UnitSystem): string {
  const low = formatElevation(minM, unit);
  const high = formatElevation(maxM, unit);
  return low === high ? low : `${low}–${high}`;
}

function AtmosphericTooltip({ active, payload, label, mode, unit }: AtmosphericTooltipProps) {
  const datum = payload?.[0]?.payload;
  if (!active || !datum) {
    return null;
  }

  return (
    <div className="rounded-xl border border-border-strong bg-surface-elevated px-3 py-2.5 text-xs text-ink shadow-lg tabular-nums">
      <p className="mb-1.5 font-semibold text-ink">{label ?? datum.label}</p>
      {mode === "temp" ? (
        <div className="space-y-1">
          <div className="flex items-center justify-between gap-4">
            <span className="inline-flex items-center gap-1.5 text-ink-secondary">
              <span className="h-2 w-2 rounded-full bg-glacier" />
              Air Temp
            </span>
            <span className="font-semibold text-ink">{formatTemp(datum.rawTempC, unit)}</span>
          </div>
          <div className="flex items-center justify-between gap-4">
            <span className="inline-flex items-center gap-1.5 text-ink-secondary">
              <span className="h-0.5 w-2.5 bg-powder" />
              Wind Chill
            </span>
            <span className="font-semibold text-ink">
              {formatTemp(datum.rawApparentTempC, unit)}
            </span>
          </div>
          <div className="mt-1 flex items-center justify-between gap-4 border-t border-slate-200/70 pt-1 text-[11px] text-ink-muted dark:border-white/10">
            <span>Freezing Level</span>
            <span>{formatElevation(datum.freezingLevelM, unit)}</span>
          </div>
        </div>
      ) : (
        <div className="space-y-1">
          <div className="flex items-center justify-between gap-4">
            <span className="inline-flex items-center gap-1.5 text-ink-secondary">
              <span className="h-2 w-2 rounded-full bg-alpine" />
              Sustained
            </span>
            <span className="font-semibold text-ink">{formatWind(datum.rawWindKph, unit)}</span>
          </div>
          <div className="flex items-center justify-between gap-4">
            <span className="inline-flex items-center gap-1.5 text-ink-secondary">
              <span className="h-0.5 w-2.5 bg-amber" />
              Ridge Gust
            </span>
            <span className="font-semibold text-ink">
              {formatWind(datum.rawWindGustKph, unit)}
            </span>
          </div>
          <div className="mt-1 flex items-center justify-between gap-4 border-t border-slate-200/70 pt-1 text-[11px] text-ink-muted dark:border-white/10">
            <span>Snow Line</span>
            <span>{formatElevation(datum.snowLineM, unit)}</span>
          </div>
        </div>
      )}
    </div>
  );
}

function AtmosphericChartCanvas({
  data,
  mode,
  unit,
  tempUnit,
  windUnit,
  freezingThreshold,
  windHoldThreshold,
  summary,
}: {
  data: AtmosphericDatum[];
  mode: AtmosphericMode;
  unit: UnitSystem;
  tempUnit: string;
  windUnit: string;
  freezingThreshold: number;
  windHoldThreshold: number;
  summary: string;
}) {
  const {
    Area,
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
        readout:
          mode === "temp"
            ? `${d.label}: ${formatTemp(d.rawTempC, unit)} air, ${formatTemp(d.rawApparentTempC, unit)} wind chill, freezing level ${formatElevation(d.freezingLevelM, unit)}`
            : `${d.label}: wind ${formatWind(d.rawWindKph, unit)}, gusts ${formatWind(d.rawWindGustKph, unit)}`,
      })),
    [data, mode, unit],
  );

  return (
    <ChartScrub summary={summary} points={points}>
      {(activeLabel) => (
      <ResponsiveContainer width="100%" height="100%">
      <ComposedChart data={data} margin={{ top: 12, right: 12, left: -10, bottom: 0 }}>
        <defs>
          <linearGradient id="cirqueTempArea" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="var(--cirque-glacier)" stopOpacity={0.28} />
            <stop offset="100%" stopColor="var(--cirque-glacier)" stopOpacity={0.03} />
          </linearGradient>
          <linearGradient id="cirqueWindArea" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="var(--cirque-alpine)" stopOpacity={0.28} />
            <stop offset="100%" stopColor="var(--cirque-alpine)" stopOpacity={0.03} />
          </linearGradient>
        </defs>

        <CartesianGrid stroke="var(--cirque-border)" strokeDasharray="3 3" vertical={false} />
        <XAxis
          dataKey="label"
          tick={{ fontSize: 11, fill: "var(--cirque-ink-muted)" }}
          axisLine={false}
          tickLine={false}
          minTickGap={24}
        />

        {mode === "temp" ? (
          <YAxis
            yAxisId="left"
            tick={{ fontSize: 11, fill: "var(--cirque-ink-muted)" }}
            axisLine={false}
            tickLine={false}
            width={48}
            domain={[
              Math.floor(
                Math.min(
                  ...data.map((d) => Math.min(d.temp, d.apparentTemp)),
                  freezingThreshold,
                ) - 4,
              ),
              Math.ceil(
                Math.max(
                  ...data.map((d) => Math.max(d.temp, d.apparentTemp)),
                  freezingThreshold,
                ) + 4,
              ),
            ]}
            tickFormatter={(v: number) => `${Math.round(v)}${tempUnit}`}
          />
        ) : (
          <YAxis
            yAxisId="left"
            tick={{ fontSize: 11, fill: "var(--cirque-ink-muted)" }}
            axisLine={false}
            tickLine={false}
            width={56}
            domain={[
              0,
              Math.max(
                Math.ceil(Math.max(0, ...data.map((d) => d.windGust)) + 5),
                windHoldThreshold + 6,
              ),
            ]}
            tickFormatter={(v: number) => `${Math.round(v)} ${windUnit}`}
          />
        )}

        <Tooltip content={<AtmosphericTooltip mode={mode} unit={unit} />} />

        {mode === "temp" && (
          <Area
            yAxisId="left"
            type="monotone"
            dataKey="temp"
            stroke="var(--cirque-glacier)"
            strokeWidth={2.2}
            fill="url(#cirqueTempArea)"
            dot={false}
            activeDot={{ r: 4 }}
            isAnimationActive={false}
          />
        )}
        {mode === "temp" && (
          <Line
            yAxisId="left"
            type="monotone"
            dataKey="apparentTemp"
            stroke="var(--cirque-powder)"
            strokeWidth={2}
            strokeDasharray="5 4"
            dot={false}
            activeDot={{ r: 4 }}
            isAnimationActive={false}
          />
        )}
        {mode === "temp" && (
          <ReferenceLine
            yAxisId="left"
            y={freezingThreshold}
            stroke="var(--cirque-rose)"
            strokeDasharray="4 4"
            strokeOpacity={0.75}
            label={{
              value: `Freezing (${unit === "imperial" ? "32°F" : "0°C"})`,
              position: "insideTopRight",
              fill: "var(--cirque-rose)",
              fontSize: 11,
            }}
          />
        )}

        {mode === "wind" && (
          <Area
            yAxisId="left"
            type="monotone"
            dataKey="wind"
            stroke="var(--cirque-alpine)"
            strokeWidth={2.2}
            fill="url(#cirqueWindArea)"
            dot={false}
            activeDot={{ r: 4 }}
            isAnimationActive={false}
          />
        )}
        {mode === "wind" && (
          <Line
            yAxisId="left"
            type="monotone"
            dataKey="windGust"
            stroke="var(--cirque-amber)"
            strokeWidth={2}
            dot={false}
            activeDot={{ r: 4 }}
            isAnimationActive={false}
          />
        )}
        {mode === "wind" && (
          <ReferenceLine
            yAxisId="left"
            y={windHoldThreshold}
            stroke="var(--cirque-rose)"
            strokeDasharray="4 4"
            strokeOpacity={0.75}
            label={{
              value: `Ridge Hold (${unit === "imperial" ? "35 mph" : "56 kph"})`,
              position: "insideTopRight",
              fill: "var(--cirque-rose)",
              fontSize: 11,
            }}
          />
        )}
        {activeLabel !== null && (
          <ReferenceLine yAxisId="left" x={activeLabel} stroke="var(--cirque-ink)" strokeOpacity={0.6} />
        )}
      </ComposedChart>
    </ResponsiveContainer>
      )}
    </ChartScrub>
  );
}

export function AtmosphericChart({
  band,
  timezone,
  unit,
  embedded = false,
  lockedMode,
}: AtmosphericChartProps) {
  const [selectedMode, setSelectedMode] = useState<AtmosphericMode>(lockedMode ?? "temp");
  const chartContainerRef = useRef<HTMLDivElement>(null);
  const chartReady = useDeferredRecharts(chartContainerRef);
  const mode = lockedMode ?? selectedMode;
  const tempUnit = tempUnitLabel(unit);
  const windUnit = windUnitLabel(unit);
  const freezingThreshold = unit === "imperial" ? 32 : 0;
  const windHoldThreshold = unit === "imperial" ? 35 : 56;

  const { data, stats } = useMemo(() => {
    const slice = band.hourly.slice(0, 48);
    const points: AtmosphericDatum[] = slice.map((h, idx) => ({
      label: formatHourAxisLabel(h.time, timezone, idx),
      temp: roundMetric(unit === "imperial" ? cToF(h.tempC) : h.tempC, 1),
      apparentTemp: roundMetric(unit === "imperial" ? cToF(h.apparentTempC) : h.apparentTempC, 1),
      wind: roundMetric(unit === "imperial" ? kphToMph(h.windKph) : h.windKph, 1),
      windGust: roundMetric(unit === "imperial" ? kphToMph(h.windGustKph) : h.windGustKph, 1),
      rawTempC: h.tempC,
      rawApparentTempC: h.apparentTempC,
      rawWindKph: h.windKph,
      rawWindGustKph: h.windGustKph,
      freezingLevelM: h.freezingLevelM,
      snowLineM: h.snowLineM,
    }));

    if (slice.length === 0) {
      return {
        data: points,
        stats: {
          minTempC: 0,
          maxTempC: 0,
          peakGustKph: 0,
          minFreezeM: band.elevationM,
          maxFreezeM: band.elevationM,
          minSnowLineM: band.elevationM,
          maxSnowLineM: band.elevationM,
        },
      };
    }

    return {
      data: points,
      stats: {
        minTempC: Math.min(...slice.map((h) => h.tempC)),
        maxTempC: Math.max(...slice.map((h) => h.tempC)),
        peakGustKph: Math.max(...slice.map((h) => h.windGustKph)),
        minFreezeM: Math.min(...slice.map((h) => h.freezingLevelM)),
        maxFreezeM: Math.max(...slice.map((h) => h.freezingLevelM)),
        minSnowLineM: Math.min(...slice.map((h) => h.snowLineM)),
        maxSnowLineM: Math.max(...slice.map((h) => h.snowLineM)),
      },
    };
  }, [band.elevationM, band.hourly, timezone, unit]);

  const text = useMemo(() => describeAtmosphere(data, mode, unit), [data, mode, unit]);

  const modeSelector = lockedMode ? null : (
    <Tabs value={mode} onValueChange={(v) => setSelectedMode(v as AtmosphericMode)}>
      <TabsList className="flex-wrap">
        <TabsTrigger value="temp" className="px-2.5 text-xs sm:px-3">
          Temperature &amp; Wind Chill
        </TabsTrigger>
        <TabsTrigger value="wind" className="px-2.5 text-xs sm:px-3">
          Wind &amp; Ridge Gusts
        </TabsTrigger>
      </TabsList>
    </Tabs>
  );

  const chartBody = (
    <>
      {embedded && (
        <div className="mb-4 flex flex-col gap-2.5 border-b border-border/60 pb-3 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <h3 className="text-sm font-semibold text-ink">
              {mode === "wind"
                ? "48h Wind & Ridge Gusts"
                : "48h Temperature, Wind Chill & Freezing Level"}
            </h3>
            <p className="text-xs text-ink-muted tabular-nums">
              Freezing level {formatElevationSpan(stats.minFreezeM, stats.maxFreezeM, unit)} • Snow
              line {formatElevationSpan(stats.minSnowLineM, stats.maxSnowLineM, unit)}
            </p>
          </div>
          {modeSelector}
        </div>
      )}

      <div ref={chartContainerRef} className="h-[270px] w-full">
        {chartReady ? (
          <Suspense fallback={<Skeleton className="h-full w-full rounded-xl" />}>
            <AtmosphericChartCanvas
              data={data}
              mode={mode}
              unit={unit}
              tempUnit={tempUnit}
              windUnit={windUnit}
              freezingThreshold={freezingThreshold}
              windHoldThreshold={windHoldThreshold}
              summary={text.summary}
            />
          </Suspense>
        ) : (
          <Skeleton className="h-full w-full rounded-xl" />
        )}
      </div>

      <div className="mt-3 flex flex-wrap items-center justify-between gap-3 border-t border-border/60 pt-3 text-xs text-ink-muted">
        {mode === "temp" ? (
          <>
            <div className="flex flex-wrap items-center gap-5">
              <span className="inline-flex items-center gap-2">
                <span className="h-2.5 w-2.5 rounded-xs bg-glacier" />
                Air temperature ({tempUnit})
              </span>
              <span className="inline-flex items-center gap-2">
                <span className="h-0.5 w-4 border-t-2 border-dashed border-powder" />
                Wind chill ({tempUnit})
              </span>
              <span className="inline-flex items-center gap-2">
                <span className="h-0.5 w-4 border-t border-dashed border-rose" />
                Freezing ({unit === "imperial" ? "32°F" : "0°C"})
              </span>
            </div>
            <span className="font-medium text-ink-secondary tabular-nums">
              48h range: {formatTemp(stats.minTempC, unit)} to {formatTemp(stats.maxTempC, unit)}
            </span>
          </>
        ) : (
          <>
            <div className="flex flex-wrap items-center gap-5">
              <span className="inline-flex items-center gap-2">
                <span className="h-2.5 w-2.5 rounded-xs bg-alpine" />
                Sustained wind ({windUnit})
              </span>
              <span className="inline-flex items-center gap-2">
                <span className="h-0.5 w-4 bg-amber" />
                Ridge gusts ({windUnit})
              </span>
              <span className="inline-flex items-center gap-2">
                <span className="h-0.5 w-4 border-t border-dashed border-rose" />
                Wind hold threshold ({unit === "imperial" ? "35 mph" : "56 kph"})
              </span>
            </div>
            <span className="font-medium text-ink-secondary tabular-nums">
              Peak 48h gust: {formatWind(stats.peakGustKph, unit)}
            </span>
          </>
        )}
      </div>

      <ChartDataTable
        title={mode === "temp" ? "Temperature and wind chill" : "Wind and ridge gusts"}
        text={text}
      />
    </>
  );

  if (embedded) {
    return chartBody;
  }

  return (
    <Card>
      <CardHeader className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div className="min-w-0 flex-1">
          <CardTitle>Atmospheric &amp; Ridge Conditions</CardTitle>
          <CardDescription className="tabular-nums">
            48h profile • Freezing level{" "}
            {formatElevationSpan(stats.minFreezeM, stats.maxFreezeM, unit)} • Snow line{" "}
            {formatElevationSpan(stats.minSnowLineM, stats.maxSnowLineM, unit)}
          </CardDescription>
        </div>

        <div className="shrink-0">{modeSelector}</div>
      </CardHeader>

      <CardContent>{chartBody}</CardContent>
    </Card>
  );
}
