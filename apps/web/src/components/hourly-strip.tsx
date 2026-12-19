import {
  HourlyDayAndLensToolbar,
  HourlyHighlightsRow,
  HourlyHourCard,
  HourlyInspectorBar,
  type HourlyMetricLens,
} from "@/components/hourly-card";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import {
  FORECAST_HORIZONS,
  type ForecastHorizon,
  deriveHourlyDays,
  getLocalDateKey,
  sliceHourlyBySelection,
} from "@/lib/hourly";
import { type UnitSystem, formatSnow } from "@/lib/units";
import { cn } from "@/lib/utils";
import type { HourlyHighlights, HourlyPoint } from "@cirque/contracts";
import { X } from "lucide-react";
import { type KeyboardEvent, useEffect, useMemo, useRef, useState } from "react";

export type { HourlyMetricLens };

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

  // Keep selectedHourTime valid when slice changes without a mount/prop effect.
  const effectiveSelectedHourTime = useMemo(() => {
    if (slice.length === 0) {
      return null;
    }
    if (selectedHourTime && slice.some((pt) => pt.time === selectedHourTime)) {
      return selectedHourTime;
    }
    return slice[0]?.time ?? null;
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
    slice.findIndex((pt) => pt.time === effectiveSelectedHourTime),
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
        btn?.focus({ preventScroll: true });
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
        btn?.focus({ preventScroll: true });
        btn?.scrollIntoView({ behavior: "smooth", block: "nearest", inline: "nearest" });
      }
    }
  };

  const firstTime = hourly[0]?.time;

  return (
    <Card data-testid="hourly-strip">
      <CardHeader className="flex flex-col gap-3 pb-3 sm:flex-row sm:items-start sm:justify-between">
        <div className="min-w-0 flex-1">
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
            <HourlyHighlightsRow
              hourlyHighlights={hourlyHighlights}
              timezone={timezone}
              unit={unit}
            />
          )}
        </div>

        <div className="flex shrink-0 flex-wrap items-center gap-2.5 sm:justify-end">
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
        <HourlyDayAndLensToolbar
          days={days}
          selectedDate={selectedDate}
          onSelectDate={setSelectedDate}
          lens={lens}
          onSelectLens={setLens}
          onScrollByStep={scrollByStep}
        />

        {/* Scrollable Hour Cards */}
        <div
          ref={scrollRef}
          role="region"
          tabIndex={0}
          onKeyDown={handleStripKeyDown}
          aria-label="Hourly forecast timeline"
          className="cirque-scroll flex gap-1.5 overflow-x-auto rounded-xl px-1 pb-1.5 [mask-image:linear-gradient(to_right,transparent,black_12px,black_calc(100%-12px),transparent)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-glacier"
        >
          {slice.map((point, idx) => {
            const isNow = point.time === firstTime;
            const isSelected = point.time === inspectedPoint?.time;
            const dateKey = getLocalDateKey(point.time, timezone);
            const prevDateKey = idx > 0 && slice[idx - 1] ? getLocalDateKey(slice[idx - 1]!.time, timezone) : dateKey;
            const isDayBoundary = idx > 0 && dateKey !== prevDateKey;
            const dayTag = isDayBoundary ? dayLabelByDate.get(dateKey) : undefined;
            const cumulCm = cumulativeSnowCm[idx] ?? 0;

            return (
              <HourlyHourCard
                key={point.time}
                point={point}
                timezone={timezone}
                unit={unit}
                lens={lens}
                maxSnow={maxSnow}
                isNow={isNow}
                isSelected={isSelected}
                dayTag={dayTag}
                cumulCm={cumulCm}
                onSelect={setSelectedHourTime}
              />
            );
          })}
        </div>

        {/* Selected Hour Inspector Bar */}
        {inspectedPoint && (
          <HourlyInspectorBar
            inspectedPoint={inspectedPoint}
            firstTime={firstTime}
            timezone={timezone}
            unit={unit}
            inspectedCumulCm={inspectedCumulCm}
          />
        )}
      </CardContent>
    </Card>
  );
}
