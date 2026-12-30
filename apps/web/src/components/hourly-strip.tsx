import {
  HourlyDayAndLensToolbar,
  HourlyHighlightsRow,
  HourlyHourCard,
  HourlyInspectorBar,
  type HourlyMetricLens,
} from "@/components/hourly-card";
import { StormWavePills } from "@/components/storm-wave-pills";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { preferredScrollBehavior } from "@/lib/a11y";
import {
  FORECAST_HORIZONS,
  type ForecastHorizon,
  type HourlyDaySummary,
  deriveHourlyDays,
  getHorizonHours,
  sliceHourlyBySelection,
} from "@/lib/hourly";
import {
  buildHourlyGlobalIndex,
  buildHourlySliceMetrics,
  findActiveWaveIdByIndex,
  resolveHighlightJumpTarget,
} from "@/lib/hourly-strip-metrics";
import { type StormWave, extractStormWaves } from "@/lib/storm-intelligence";
import { type UnitSystem, formatSnow } from "@/lib/units";
import { cn } from "@/lib/utils";
import type { HourlyHighlights, HourlyPoint } from "@cirque/contracts";
import { X } from "lucide-react";
import { type KeyboardEvent, memo, useCallback, useEffect, useMemo, useRef, useState } from "react";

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

function scrollHourCardIntoView(
  container: HTMLDivElement | null,
  time: string,
  options: { focus?: boolean; inline?: ScrollLogicalPosition } = {},
): boolean {
  const btn = container?.querySelector<HTMLButtonElement>(
    `[data-hour-time="${CSS.escape(time)}"]`,
  );
  if (!btn) {
    return false;
  }
  if (options.focus) {
    btn.focus({ preventScroll: true });
  }
  btn.scrollIntoView({
    behavior: preferredScrollBehavior(),
    block: "nearest",
    inline: options.inline ?? "nearest",
  });
  return true;
}

const HourlyStripHeader = memo(function HourlyStripHeader({
  activeDaySummary,
  horizon,
  sliceLength,
  totalSliceSnowCm,
  hourlyHighlights,
  timezone,
  unit,
  selectedDate,
  selectedHourTime,
  onSelectDate,
  onSelectHorizon,
  onJumpToHour,
}: {
  activeDaySummary: HourlyDaySummary | undefined;
  horizon: ForecastHorizon;
  sliceLength: number;
  totalSliceSnowCm: number;
  hourlyHighlights: HourlyHighlights | undefined;
  timezone: string;
  unit: UnitSystem;
  selectedDate: string | null;
  selectedHourTime: string | null;
  onSelectDate: (date: string | null) => void;
  onSelectHorizon: (next: ForecastHorizon) => void;
  onJumpToHour: (time: string) => void;
}) {
  return (
    <CardHeader className="flex flex-col gap-3 pb-3 sm:flex-row sm:items-start sm:justify-between">
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-2">
          <CardTitle>Hourly Forecast</CardTitle>
          {activeDaySummary && (
            <button
              type="button"
              onClick={() => onSelectDate(null)}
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
            : `Next ${horizon === "7d" ? `7 days (${sliceLength}h)` : horizon} • ${formatSnow(totalSliceSnowCm, unit)} total`}
        </CardDescription>
        {hourlyHighlights && (
          <HourlyHighlightsRow
            hourlyHighlights={hourlyHighlights}
            timezone={timezone}
            unit={unit}
            selectedHourTime={selectedHourTime}
            onJumpToHour={onJumpToHour}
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
                onClick={() => onSelectHorizon(opt.value)}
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
  );
});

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
  const pendingScrollHourRef = useRef<string | null>(null);

  const horizon = controlledHorizon ?? internalHorizon;
  const selectedDate =
    controlledSelectedDate !== undefined ? controlledSelectedDate : internalSelectedDate;

  const applyHorizon = useCallback(
    (next: ForecastHorizon) => {
      if (onHorizonChange) {
        onHorizonChange(next);
      } else {
        setInternalHorizon(next);
      }
    },
    [onHorizonChange],
  );

  const setSelectedDate = useCallback(
    (next: string | null) => {
      if (onSelectDate) {
        onSelectDate(next);
      } else {
        setInternalSelectedDate(next);
      }
    },
    [onSelectDate],
  );

  const setHorizon = useCallback(
    (next: ForecastHorizon) => {
      applyHorizon(next);
      setSelectedDate(null);
    },
    [applyHorizon, setSelectedDate],
  );

  const days = useMemo(() => deriveHourlyDays(hourly, timezone), [hourly, timezone]);
  const globalIndexByTime = useMemo(() => buildHourlyGlobalIndex(hourly), [hourly]);
  const stormWaves = useMemo(() => extractStormWaves(hourly, timezone), [hourly, timezone]);
  const peakWaveTimes = useMemo(
    () => new Set(stormWaves.map((wave) => wave.peakTime)),
    [stormWaves],
  );
  const dayLabelByDate = useMemo(
    () => new Map(days.map((d) => [d.date, d.label])),
    [days],
  );
  const slice = useMemo(
    () => sliceHourlyBySelection(hourly, timezone, horizon, selectedDate),
    [hourly, timezone, horizon, selectedDate],
  );

  const sliceMetrics = useMemo(
    () => buildHourlySliceMetrics(slice, timezone, dayLabelByDate),
    [slice, timezone, dayLabelByDate],
  );
  const { cumulativeSnowCm, dayTags, maxSnow, totalSliceSnowCm, indexByTime } = sliceMetrics;

  const effectiveSelectedHourTime = useMemo(() => {
    if (slice.length === 0) return null;
    if (selectedHourTime && indexByTime.has(selectedHourTime)) {
      return selectedHourTime;
    }
    return slice[0]?.time ?? null;
  }, [selectedHourTime, slice, indexByTime]);

  // Reset horizontal scroll only when the visible window (horizon/day) changes — never when
  // clicking an hour card inside the current slice — and honor pending storm/peak jump targets.
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const targetHour = pendingScrollHourRef.current;
    if (targetHour) {
      pendingScrollHourRef.current = null;
      if (scrollHourCardIntoView(el, targetHour, { inline: "center" })) {
        return;
      }
    }
    el.scrollTo({ left: 0, behavior: preferredScrollBehavior() });
  }, [horizon, selectedDate]);

  const activeDaySummary = useMemo(
    () => (selectedDate ? days.find((d) => d.date === selectedDate) : undefined),
    [days, selectedDate],
  );
  const activeIndex = effectiveSelectedHourTime
    ? (indexByTime.get(effectiveSelectedHourTime) ?? 0)
    : 0;
  const inspectedPoint = slice[activeIndex] ?? slice[0];
  const inspectedCumulCm = cumulativeSnowCm[activeIndex] ?? 0;
  const activeWaveId = useMemo(
    () => findActiveWaveIdByIndex(globalIndexByTime, inspectedPoint?.time, stormWaves),
    [globalIndexByTime, inspectedPoint?.time, stormWaves],
  );

  const handleSelectWave = useCallback(
    (wave: StormWave) => {
      pendingScrollHourRef.current = wave.peakTime;
      setSelectedHourTime(wave.peakTime);

      const neededHours = getHorizonHours(wave.requiredHorizon);
      const currentHours = getHorizonHours(horizon);
      if (selectedDate !== null || currentHours < neededHours) {
        if (currentHours < neededHours) {
          applyHorizon(wave.requiredHorizon);
        }
        if (selectedDate !== null) {
          setSelectedDate(null);
        }
        return;
      }
      if (scrollHourCardIntoView(scrollRef.current, wave.peakTime, { inline: "center" })) {
        pendingScrollHourRef.current = null;
      }
    },
    [horizon, selectedDate, applyHorizon, setSelectedDate],
  );

  const handleJumpToHour = useCallback(
    (targetTime: string) => {
      const resolution = resolveHighlightJumpTarget(
        globalIndexByTime,
        targetTime,
        horizon,
        selectedDate,
        indexByTime,
      );
      if (!resolution.found) {
        return;
      }
      setSelectedHourTime(targetTime);
      if (!resolution.needsViewChange) {
        scrollHourCardIntoView(scrollRef.current, targetTime, { inline: "center" });
        return;
      }
      pendingScrollHourRef.current = targetTime;
      if (resolution.nextHorizon !== horizon) {
        applyHorizon(resolution.nextHorizon);
      }
      if (resolution.clearSelectedDate) {
        setSelectedDate(null);
      }
    },
    [globalIndexByTime, horizon, selectedDate, indexByTime, applyHorizon, setSelectedDate],
  );

  const scrollByStep = useCallback((direction: -1 | 1) => {
    const el = scrollRef.current;
    if (!el) return;
    const distance = Math.max(240, Math.round(el.clientWidth * 0.72));
    el.scrollBy({ left: direction * distance, behavior: preferredScrollBehavior() });
  }, []);

  const handleStripKeyDown = useCallback(
    (e: KeyboardEvent<HTMLDivElement>) => {
      let targetIdx: number | null = null;
      if (e.key === "ArrowRight") {
        targetIdx = Math.min(slice.length - 1, activeIndex + 1);
      } else if (e.key === "ArrowLeft") {
        targetIdx = Math.max(0, activeIndex - 1);
      } else if (e.key === "Home") {
        targetIdx = 0;
      } else if (e.key === "End") {
        targetIdx = slice.length - 1;
      }
      if (targetIdx === null) return;
      e.preventDefault();
      const targetPt = slice[targetIdx];
      if (!targetPt) return;
      setSelectedHourTime(targetPt.time);
      scrollHourCardIntoView(scrollRef.current, targetPt.time, { focus: true });
    },
    [slice, activeIndex],
  );

  const firstTime = hourly[0]?.time;

  return (
    <Card data-testid="hourly-strip">
      <HourlyStripHeader
        activeDaySummary={activeDaySummary}
        horizon={horizon}
        sliceLength={slice.length}
        totalSliceSnowCm={totalSliceSnowCm}
        hourlyHighlights={hourlyHighlights}
        timezone={timezone}
        unit={unit}
        selectedDate={selectedDate}
        selectedHourTime={inspectedPoint?.time ?? null}
        onSelectDate={setSelectedDate}
        onSelectHorizon={setHorizon}
        onJumpToHour={handleJumpToHour}
      />

      <CardContent className="space-y-3 pt-0 pb-4">
        <StormWavePills
          waves={stormWaves}
          activeWaveId={activeWaveId}
          unit={unit}
          onSelectWave={handleSelectWave}
        />

        <HourlyDayAndLensToolbar
          days={days}
          selectedDate={selectedDate}
          onSelectDate={setSelectedDate}
          lens={lens}
          onSelectLens={setLens}
          onScrollByStep={scrollByStep}
        />

        <div
          ref={scrollRef}
          role="region"
          tabIndex={0}
          onKeyDown={handleStripKeyDown}
          aria-label="Hourly forecast timeline"
          className="cirque-scroll flex gap-1.5 overflow-x-auto rounded-xl px-1 pb-1.5 [mask-image:linear-gradient(to_right,transparent,black_12px,black_calc(100%-12px),transparent)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-glacier"
        >
          {slice.map((point, idx) => (
            <HourlyHourCard
              key={point.time}
              point={point}
              timezone={timezone}
              unit={unit}
              lens={lens}
              maxSnow={maxSnow}
              isNow={point.time === firstTime}
              isSelected={point.time === inspectedPoint?.time}
              isPeakWaveHour={peakWaveTimes.has(point.time)}
              dayTag={dayTags[idx]}
              cumulCm={cumulativeSnowCm[idx] ?? 0}
              onSelect={setSelectedHourTime}
            />
          ))}
        </div>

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
