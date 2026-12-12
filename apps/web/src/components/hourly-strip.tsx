import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import {
  FORECAST_HORIZONS,
  type ForecastHorizon,
  deriveHourlyDays,
  formatCompassDirection,
  formatHourShort,
  formatHourWithDay,
  getLocalDateKey,
  sliceHourlyBySelection,
} from "@/lib/hourly";
import {
  type UnitSystem,
  formatElevation,
  formatSlr,
  formatSnow,
  formatTemp,
  formatWind,
} from "@/lib/units";
import { cn } from "@/lib/utils";
import type { HourlyHighlights, HourlyPoint } from "@cirque/contracts";
import { ChevronLeft, ChevronRight, Snowflake, Thermometer, Wind, X } from "lucide-react";
import { type KeyboardEvent, useEffect, useMemo, useRef, useState } from "react";

export type HourlyMetricLens = "snow" | "temp" | "wind" | "detail";

const METRIC_LENSES: ReadonlyArray<{ value: HourlyMetricLens; label: string }> = [
  { value: "snow", label: "Snow" },
  { value: "temp", label: "Temp" },
  { value: "wind", label: "Wind" },
  { value: "detail", label: "Detail" },
];

export interface HourlyStripProps {
  hourly: HourlyPoint[];
  hourlyHighlights?: HourlyHighlights;
  timezone: string;
  unit: UnitSystem;
  horizon?: ForecastHorizon;
  onHorizonChange?: (horizon: ForecastHorizon) => void;
  selectedDate?: string | null;
  onSelectDate?: (date: string | null) => void;
}

export function HourlyStrip({
  hourly,
  hourlyHighlights,
  timezone,
  unit,
  horizon: controlledHorizon,
  onHorizonChange,
  selectedDate: controlledSelectedDate,
  onSelectDate,
}: HourlyStripProps) {
  const [internalHorizon, setInternalHorizon] = useState<ForecastHorizon>("24h");
  const [internalSelectedDate, setInternalSelectedDate] = useState<string | null>(null);
  const [lens, setLens] = useState<HourlyMetricLens>("snow");
  const [selectedHourTime, setSelectedHourTime] = useState<string | null>(null);

  const scrollRef = useRef<HTMLDivElement>(null);

  const horizon = controlledHorizon ?? internalHorizon;
  const selectedDate =
    controlledSelectedDate !== undefined ? controlledSelectedDate : internalSelectedDate;

  const setHorizon = (next: ForecastHorizon) => {
    if (onHorizonChange) {
      onHorizonChange(next);
    } else {
      setInternalHorizon(next);
    }
    if (onSelectDate) {
      onSelectDate(null);
    } else {
      setInternalSelectedDate(null);
    }
  };

  const setSelectedDate = (next: string | null) => {
    if (onSelectDate) {
      onSelectDate(next);
    } else {
      setInternalSelectedDate(next);
    }
  };

  const days = useMemo(() => deriveHourlyDays(hourly, timezone), [hourly, timezone]);
  const dayLabelByDate = useMemo(
    () => new Map(days.map((d) => [d.date, d.label])),
    [days],
  );

  const slice = useMemo(
    () => sliceHourlyBySelection(hourly, timezone, horizon, selectedDate),
    [hourly, timezone, horizon, selectedDate],
  );

  // Compute cumulative snow across the visible slice.
  const cumulativeSnowCm = useMemo(() => {
    let running = 0;
    return slice.map((pt) => {
      running += pt.snowfallCm;
      return running;
    });
  }, [slice]);

  const maxSnow = Math.max(0.5, ...slice.map((h) => h.snowfallCm));
  const totalSliceSnowCm = cumulativeSnowCm[cumulativeSnowCm.length - 1] ?? 0;

  // Keep selectedHourTime valid when slice changes.
  useEffect(() => {
    if (slice.length === 0) {
      setSelectedHourTime(null);
      return;
    }
    if (!selectedHourTime || !slice.some((pt) => pt.time === selectedHourTime)) {
      setSelectedHourTime(slice[0]?.time ?? null);
    }
  }, [selectedHourTime, slice]);

  // Scroll strip back to start when horizon or selectedDate changes.
  useEffect(() => {
    if (scrollRef.current) {
      scrollRef.current.scrollTo({ left: 0, behavior: "smooth" });
    }
  }, [horizon, selectedDate]);

  const activeDaySummary = selectedDate
    ? days.find((d) => d.date === selectedDate)
    : undefined;

  const activeIndex = Math.max(
    0,
    slice.findIndex((pt) => pt.time === selectedHourTime),
  );
  const inspectedPoint = slice[activeIndex] ?? slice[0];
  const inspectedCumulCm = cumulativeSnowCm[activeIndex] ?? 0;

  const scrollByStep = (direction: -1 | 1) => {
    const el = scrollRef.current;
    if (!el) return;
    const distance = Math.max(240, Math.round(el.clientWidth * 0.72));
    el.scrollBy({ left: direction * distance, behavior: "smooth" });
  };

  const handleStripKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key === "ArrowRight") {
      e.preventDefault();
      const nextIdx = Math.min(slice.length - 1, activeIndex + 1);
      const nextPt = slice[nextIdx];
      if (nextPt) {
        setSelectedHourTime(nextPt.time);
        const btn = scrollRef.current?.querySelector<HTMLButtonElement>(
          `[data-hour-time="${CSS.escape(nextPt.time)}"]`,
        );
        btn?.scrollIntoView({ behavior: "smooth", block: "nearest", inline: "nearest" });
      }
    } else if (e.key === "ArrowLeft") {
      e.preventDefault();
      const prevIdx = Math.max(0, activeIndex - 1);
      const prevPt = slice[prevIdx];
      if (prevPt) {
        setSelectedHourTime(prevPt.time);
        const btn = scrollRef.current?.querySelector<HTMLButtonElement>(
          `[data-hour-time="${CSS.escape(prevPt.time)}"]`,
        );
        btn?.scrollIntoView({ behavior: "smooth", block: "nearest", inline: "nearest" });
      }
    }
  };

  const firstTime = hourly[0]?.time;

  return (
    <Card data-testid="hourly-strip">
      <CardHeader className="flex flex-col gap-3 pb-3 sm:flex-row sm:items-start sm:justify-between">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <CardTitle>Hourly Forecast</CardTitle>
            {activeDaySummary && (
              <button
                type="button"
                onClick={() => setSelectedDate(null)}
                className="inline-flex cursor-pointer items-center gap-1 rounded-full border border-glacier/35 bg-glacier-soft px-2.5 py-0.5 text-[11px] font-medium text-glacier transition-colors hover:bg-glacier/20 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-glacier"
                aria-label={`Clear ${activeDaySummary.label} filter and return to ${horizon} rolling view`}
              >
                <span>
                  {activeDaySummary.label} ({activeDaySummary.date})
                </span>
                <X className="h-3 w-3" aria-hidden="true" />
              </button>
            )}
          </div>
          <CardDescription className="tabular-nums">
            {activeDaySummary
              ? `${activeDaySummary.count}h breakdown • ${formatSnow(totalSliceSnowCm, unit)} expected`
              : `Next ${horizon === "7d" ? `7 days (${slice.length}h)` : horizon} • ${formatSnow(totalSliceSnowCm, unit)} total`}
          </CardDescription>
          {hourlyHighlights && (
            <div
              data-testid="hourly-highlights"
              className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-ink-muted tabular-nums"
            >
              {hourlyHighlights.peakSnowHour && (
                <span>
                  Peak snow{" "}
                  <strong className="font-semibold text-ink">
                    {formatHourWithDay(hourlyHighlights.peakSnowHour.time, timezone)}
                  </strong>{" "}
                  ({formatSnow(hourlyHighlights.peakSnowHour.snowfallCm, unit)}/hr ·{" "}
                  {formatSlr(hourlyHighlights.peakSnowHour.slr)})
                </span>
              )}
              {hourlyHighlights.peakGustHour && (
                <span>
                  Peak gust{" "}
                  <strong className="font-semibold text-ink">
                    {formatWind(hourlyHighlights.peakGustHour.windGustKph, unit)}
                  </strong>
                </span>
              )}
              <span>
                Range{" "}
                <strong className="font-semibold text-ink">
                  {formatTemp(hourlyHighlights.minTempC, unit)} –{" "}
                  {formatTemp(hourlyHighlights.maxTempC, unit)}
                </strong>
              </span>
              {hourlyHighlights.minSnowLineM !== null &&
                hourlyHighlights.maxSnowLineM !== null && (
                  <span>
                    Snow line{" "}
                    <strong className="font-semibold text-ink">
                      {formatElevation(hourlyHighlights.minSnowLineM, unit)}–
                      {formatElevation(hourlyHighlights.maxSnowLineM, unit)}
                    </strong>
                  </span>
                )}
            </div>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <div
            role="group"
            aria-label="Hourly horizon"
            className="cirque-glass-pill glass-surface inline-flex items-center gap-0.5 rounded-xl p-1"
          >
            {FORECAST_HORIZONS.map((opt) => {
              const isActive = !selectedDate && horizon === opt.value;
              return (
                <button
                  key={opt.value}
                  type="button"
                  aria-pressed={isActive}
                  onClick={() => setHorizon(opt.value)}
                  className={cn(
                    "cursor-pointer rounded-lg px-2.5 py-1 text-xs font-medium transition-all tabular-nums",
                    isActive
                      ? "bg-surface-elevated text-ink shadow-xs"
                      : "text-ink-muted hover:text-ink",
                  )}
                >
                  {opt.label}
                </button>
              );
            })}
          </div>

          <span className="hidden text-xs font-medium text-ink-muted tabular-nums lg:inline">
            {timezone.replace(/_/g, " ")}
          </span>
        </div>
      </CardHeader>

      <CardContent className="space-y-3 pt-0 pb-4">
        {/* Day-jump pills + Metric lens + Scroll controls */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-y border-border/60 py-2">
          <div
            role="group"
            aria-label="Jump to day"
            className="cirque-scroll flex max-w-full items-center gap-1 overflow-x-auto py-0.5"
          >
            {days.map((day) => {
              const isSelected = selectedDate === day.date;
              const hasSnow = day.totalSnowCm >= 2;
              return (
                <button
                  key={day.date}
                  type="button"
                  aria-pressed={isSelected}
                  onClick={() => setSelectedDate(isSelected ? null : day.date)}
                  className={cn(
                    "inline-flex shrink-0 cursor-pointer items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-medium transition-colors",
                    isSelected
                      ? "border-glacier/50 bg-glacier-soft text-glacier"
                      : "border-transparent bg-surface-subtle/60 text-ink-secondary hover:border-border hover:text-ink",
                  )}
                >
                  <span>{day.label}</span>
                  {hasSnow && (
                    <span
                      className={cn(
                        "h-1.5 w-1.5 rounded-full",
                        isSelected ? "bg-glacier" : "bg-glacier/70",
                      )}
                      aria-hidden="true"
                    />
                  )}
                </button>
              );
            })}
          </div>

          <div className="flex items-center gap-2">
            <div
              role="group"
              aria-label="Hourly metric lens"
              className="inline-flex items-center gap-0.5 rounded-lg border border-border/70 bg-surface-subtle/50 p-0.5"
            >
              {METRIC_LENSES.map((item) => {
                const active = lens === item.value;
                return (
                  <button
                    key={item.value}
                    type="button"
                    aria-pressed={active}
                    onClick={() => setLens(item.value)}
                    className={cn(
                      "cursor-pointer rounded-md px-2 py-0.5 text-[11px] font-medium transition-colors",
                      active
                        ? "bg-surface-elevated text-ink shadow-2xs"
                        : "text-ink-muted hover:text-ink",
                    )}
                  >
                    {item.label}
                  </button>
                );
              })}
            </div>

            <div className="hidden items-center gap-1 sm:inline-flex">
              <button
                type="button"
                onClick={() => scrollByStep(-1)}
                aria-label="Scroll hourly forecast left"
                className="inline-flex h-7 w-7 cursor-pointer items-center justify-center rounded-lg border border-border/70 bg-surface-subtle/60 text-ink-secondary transition-colors hover:bg-surface-elevated hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-glacier"
              >
                <ChevronLeft className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
              <button
                type="button"
                onClick={() => scrollByStep(1)}
                aria-label="Scroll hourly forecast right"
                className="inline-flex h-7 w-7 cursor-pointer items-center justify-center rounded-lg border border-border/70 bg-surface-subtle/60 text-ink-secondary transition-colors hover:bg-surface-elevated hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-glacier"
              >
                <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            </div>
          </div>
        </div>

        {/* Scrollable Hour Cards */}
        <div
          ref={scrollRef}
          tabIndex={0}
          onKeyDown={handleStripKeyDown}
          aria-label="Hourly forecast timeline"
          className="cirque-scroll flex gap-1.5 overflow-x-auto rounded-xl px-1 pb-1.5 [mask-image:linear-gradient(to_right,transparent,black_12px,black_calc(100%-12px),transparent)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-glacier"
        >
          {slice.map((point, idx) => {
            const intensity = Math.min(1, point.snowfallCm / maxSnow);
            const hasSnow = point.snowfallCm >= 0.08;
            const isSnowyHour = point.snowfallCm >= 0.3;
            const isNow = point.time === firstTime;
            const isSelected = point.time === inspectedPoint?.time;
            const dateKey = getLocalDateKey(point.time, timezone);
            const prevDateKey = idx > 0 && slice[idx - 1] ? getLocalDateKey(slice[idx - 1]!.time, timezone) : dateKey;
            const isDayBoundary = idx > 0 && dateKey !== prevDateKey;
            const dayTag = isDayBoundary ? dayLabelByDate.get(dateKey) : undefined;
            const cumulCm = cumulativeSnowCm[idx] ?? 0;

            return (
              <button
                key={point.time}
                type="button"
                data-hour-time={point.time}
                aria-pressed={isSelected}
                onClick={() => setSelectedHourTime(point.time)}
                className={cn(
                  "flex min-w-[74px] shrink-0 cursor-pointer flex-col items-center justify-between gap-1.5 rounded-xl border px-2 py-2.5 text-center transition-colors duration-150 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-glacier",
                  isSelected
                    ? "border-glacier bg-glacier-soft/90 text-ink shadow-xs dark:border-glacier/70 dark:bg-glacier/22"
                    : isNow && isSnowyHour
                      ? "border-glacier/45 bg-glacier-soft text-ink shadow-[inset_0_1px_0_rgba(255,255,255,0.45)] dark:border-glacier/50 dark:bg-glacier/20 dark:shadow-[inset_0_1px_0_rgba(186,230,253,0.22)]"
                      : isNow
                        ? "border-border-strong bg-surface/85 shadow-2xs dark:border-glacier/35 dark:bg-surface-elevated/90"
                        : isSnowyHour
                          ? "border-glacier/25 bg-glacier-soft/75 hover:border-glacier/45 hover:bg-glacier-soft dark:border-glacier/25 dark:bg-glacier/14 dark:hover:border-glacier/45 dark:hover:bg-glacier/22"
                          : "border-transparent hover:border-border hover:bg-surface-subtle/60 dark:hover:border-border dark:hover:bg-surface-elevated/65",
                )}
              >
                <div className="flex flex-col items-center gap-0.5">
                  {dayTag && (
                    <span className="rounded-full bg-surface-subtle px-1.5 py-0 text-[9px] font-semibold uppercase tracking-wide text-glacier">
                      {dayTag}
                    </span>
                  )}
                  <span
                    className={cn(
                      "text-[11px] font-medium tabular-nums",
                      isNow ? "font-semibold text-glacier" : "text-ink-secondary",
                    )}
                  >
                    {isNow ? "Now" : formatHourShort(point.time, timezone)}
                  </span>
                </div>

                {lens === "snow" && (
                  <>
                    <div className="flex flex-col items-center gap-0.5">
                      <Snowflake
                        className={cn(
                          "h-3.5 w-3.5 transition-opacity duration-150",
                          hasSnow ? "text-glacier" : "text-ink-muted",
                        )}
                        style={{ opacity: hasSnow ? 0.55 + intensity * 0.45 : 0.4 }}
                        aria-hidden="true"
                      />
                      <span
                        className={cn(
                          "text-xs font-semibold tabular-nums",
                          hasSnow ? "text-ink" : "text-ink-muted",
                        )}
                      >
                        {hasSnow ? formatSnow(point.snowfallCm, unit, { decimals: 1 }) : "—"}
                      </span>
                    </div>

                    <span className="text-xs font-medium text-ink tabular-nums">
                      {formatTemp(point.tempC, unit)}
                    </span>

                    <span className="inline-flex items-center gap-1 text-[11px] text-ink-muted tabular-nums">
                      <Wind className="h-3 w-3 shrink-0" aria-hidden="true" />
                      {formatWind(point.windKph, unit)}
                    </span>
                  </>
                )}

                {lens === "temp" && (
                  <>
                    <div className="flex flex-col items-center gap-0.5">
                      <Thermometer className="h-3.5 w-3.5 text-amber-400" aria-hidden="true" />
                      <span className="text-xs font-semibold text-ink tabular-nums">
                        {formatTemp(point.tempC, unit)}
                      </span>
                    </div>

                    <span className="text-[11px] text-ink-secondary tabular-nums">
                      FL {formatTemp(point.apparentTempC, unit)}
                    </span>

                    <span className="text-[10px] text-ink-muted tabular-nums">
                      {formatElevation(point.snowLineM, unit)}
                    </span>
                  </>
                )}

                {lens === "wind" && (
                  <>
                    <div className="flex flex-col items-center gap-0.5">
                      <Wind className="h-3.5 w-3.5 text-sky-400" aria-hidden="true" />
                      <span className="text-xs font-semibold text-ink tabular-nums">
                        {formatWind(point.windKph, unit)}
                      </span>
                    </div>

                    <span className="text-[11px] text-ink-secondary tabular-nums">
                      G {formatWind(point.windGustKph, unit)}
                    </span>

                    <span className="text-[10px] font-medium text-ink-muted tabular-nums">
                      {formatCompassDirection(point.windDirDeg)}
                    </span>
                  </>
                )}

                {lens === "detail" && (
                  <>
                    <span
                      className={cn(
                        "text-xs font-semibold tabular-nums",
                        hasSnow ? "text-glacier" : "text-ink-muted",
                      )}
                    >
                      {hasSnow ? formatSnow(point.snowfallCm, unit, { decimals: 1 }) : "—"}
                    </span>

                    <span className="text-[11px] font-medium text-ink tabular-nums">
                      Σ {formatSnow(cumulCm, unit)}
                    </span>

                    <span className="text-[10px] text-ink-muted tabular-nums">
                      {formatSlr(point.slr)} • {Math.round(point.precipProbPct)}%
                    </span>
                  </>
                )}
              </button>
            );
          })}
        </div>

        {/* Selected Hour Inspector Bar */}
        {inspectedPoint && (
          <div
            data-testid="hourly-inspector"
            className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1.5 rounded-xl border border-border/60 bg-surface-subtle/45 px-3.5 py-2 text-xs tabular-nums"
          >
            <div className="flex items-center gap-2">
              <span className="font-semibold text-ink">
                {inspectedPoint.time === firstTime
                  ? "Now"
                  : formatHourWithDay(inspectedPoint.time, timezone)}
              </span>
              <span className="text-ink-muted">•</span>
              <span className="font-medium text-glacier">
                {formatSnow(inspectedPoint.snowfallCm, unit, { decimals: 1 })} rate
              </span>
              <span className="text-ink-secondary">
                ({formatSnow(inspectedCumulCm, unit)} cumul.)
              </span>
            </div>

            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-ink-secondary">
              <span>
                {formatTemp(inspectedPoint.tempC, unit)} (feels{" "}
                {formatTemp(inspectedPoint.apparentTempC, unit)})
              </span>
              <span>
                Wind {formatWind(inspectedPoint.windKph, unit)} • Gust{" "}
                {formatWind(inspectedPoint.windGustKph, unit)}{" "}
                {formatCompassDirection(inspectedPoint.windDirDeg)}
              </span>
              <span>SLR {formatSlr(inspectedPoint.slr)}</span>
              <span>Snow line {formatElevation(inspectedPoint.snowLineM, unit)}</span>
            </div>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
