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
  getLocalDateKey,
  sliceHourlyBySelection,
} from "@/lib/hourly";
import { type StormWave, extractStormWaves } from "@/lib/storm-intelligence";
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

function HourlyStripHeader({
  activeDaySummary,
  horizon,
  sliceLength,
  totalSliceSnowCm,
  hourlyHighlights,
  timezone,
  unit,
  selectedDate,
  onSelectDate,
  onSelectHorizon,
}: {
  activeDaySummary: HourlyDaySummary | undefined;
  horizon: ForecastHorizon;
  sliceLength: number;
  totalSliceSnowCm: number;
  hourlyHighlights: HourlyHighlights | undefined;
  timezone: string;
  unit: UnitSystem;
  selectedDate: string | null;
  onSelectDate: (date: string | null) => void;
  onSelectHorizon: (next: ForecastHorizon) => void;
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
}

function findActiveWaveId(
  hourly: readonly HourlyPoint[],
  inspectedPoint: HourlyPoint | undefined,
  stormWaves: readonly StormWave[],
): string | null {
  if (!inspectedPoint || stormWaves.length === 0) return null;
  const globalIdx = hourly.findIndex((pt) => pt.time === inspectedPoint.time);
  if (globalIdx === -1) return null;
  const match = stormWaves.find(
    (wave) => globalIdx >= wave.startIndex && globalIdx <= wave.endIndex,
  );
  return match?.id ?? null;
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
  const pendingScrollHourRef = useRef<string | null>(null);

  const horizon = controlledHorizon ?? internalHorizon;
  const selectedDate =
    controlledSelectedDate !== undefined ? controlledSelectedDate : internalSelectedDate;

  const applyHorizon = (next: ForecastHorizon) => {
    if (onHorizonChange) {
      onHorizonChange(next);
    } else {
      setInternalHorizon(next);
    }
  };

  const setSelectedDate = (next: string | null) => {
    if (onSelectDate) {
      onSelectDate(next);
    } else {
      setInternalSelectedDate(next);
    }
  };

  const setHorizon = (next: ForecastHorizon) => {
    applyHorizon(next);
    setSelectedDate(null);
  };

  const days = useMemo(() => deriveHourlyDays(hourly, timezone), [hourly, timezone]);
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

  const cumulativeSnowCm = useMemo(() => {
    let running = 0;
    return slice.map((pt) => {
      running += pt.snowfallCm;
      return running;
    });
  }, [slice]);

  // Day-boundary tags depend only on the slice, not on the selected hour; compute once per slice.
  const dayTags = useMemo(() => {
    let prevKey: string | null = null;
    return slice.map((pt) => {
      const key = getLocalDateKey(pt.time, timezone);
      const tag = prevKey !== null && key !== prevKey ? dayLabelByDate.get(key) : undefined;
      prevKey = key;
      return tag;
    });
  }, [slice, timezone, dayLabelByDate]);

  const maxSnow = Math.max(0.5, ...slice.map((h) => h.snowfallCm));
  const totalSliceSnowCm = cumulativeSnowCm[cumulativeSnowCm.length - 1] ?? 0;

  const effectiveSelectedHourTime = useMemo(() => {
    if (slice.length === 0) return null;
    if (selectedHourTime && slice.some((pt) => pt.time === selectedHourTime)) {
      return selectedHourTime;
    }
    return slice[0]?.time ?? null;
  }, [selectedHourTime, slice]);

  // Scroll strip back to start when horizon/day changes, unless jumping to a storm wave peak.
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const targetHour = pendingScrollHourRef.current;
    if (targetHour) {
      pendingScrollHourRef.current = null;
      const btn = el.querySelector<HTMLButtonElement>(
        `[data-hour-time="${CSS.escape(targetHour)}"]`,
      );
      if (btn) {
        btn.scrollIntoView({ behavior: preferredScrollBehavior(), block: "nearest", inline: "center" });
        return;
      }
    }
    el.scrollTo({ left: 0, behavior: preferredScrollBehavior() });
  }, [horizon, selectedDate, effectiveSelectedHourTime]);

  const activeDaySummary = selectedDate
    ? days.find((d) => d.date === selectedDate)
    : undefined;
  const activeIndex = Math.max(
    0,
    slice.findIndex((pt) => pt.time === effectiveSelectedHourTime),
  );
  const inspectedPoint = slice[activeIndex] ?? slice[0];
  const inspectedCumulCm = cumulativeSnowCm[activeIndex] ?? 0;
  const activeWaveId = useMemo(
    () => findActiveWaveId(hourly, inspectedPoint, stormWaves),
    [hourly, inspectedPoint, stormWaves],
  );

  const handleSelectWave = (wave: StormWave) => {
    pendingScrollHourRef.current = wave.peakTime;
    setSelectedHourTime(wave.peakTime);

    const neededHours = getHorizonHours(wave.requiredHorizon);
    const currentHours = getHorizonHours(horizon);
    if (selectedDate !== null || currentHours < neededHours) {
      applyHorizon(currentHours >= neededHours ? horizon : wave.requiredHorizon);
      setSelectedDate(null);
      return;
    }
    const btn = scrollRef.current?.querySelector<HTMLButtonElement>(
      `[data-hour-time="${CSS.escape(wave.peakTime)}"]`,
    );
    if (btn) {
      pendingScrollHourRef.current = null;
      btn.scrollIntoView({ behavior: preferredScrollBehavior(), block: "nearest", inline: "center" });
    }
  };

  const scrollByStep = (direction: -1 | 1) => {
    const el = scrollRef.current;
    if (!el) return;
    const distance = Math.max(240, Math.round(el.clientWidth * 0.72));
    el.scrollBy({ left: direction * distance, behavior: preferredScrollBehavior() });
  };

  const handleStripKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const delta = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0;
    if (delta === 0) return;
    e.preventDefault();
    const targetIdx = Math.max(0, Math.min(slice.length - 1, activeIndex + delta));
    const targetPt = slice[targetIdx];
    if (!targetPt) return;
    setSelectedHourTime(targetPt.time);
    const btn = scrollRef.current?.querySelector<HTMLButtonElement>(
      `[data-hour-time="${CSS.escape(targetPt.time)}"]`,
    );
    btn?.focus({ preventScroll: true });
    btn?.scrollIntoView({ behavior: preferredScrollBehavior(), block: "nearest", inline: "nearest" });
  };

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
        onSelectDate={setSelectedDate}
        onSelectHorizon={setHorizon}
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
          {slice.map((point, idx) => {
            const isNow = point.time === firstTime;
            const isSelected = point.time === inspectedPoint?.time;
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
                isPeakWaveHour={peakWaveTimes.has(point.time)}
                dayTag={dayTags[idx]}
                cumulCm={cumulativeSnowCm[idx] ?? 0}
                onSelect={setSelectedHourTime}
              />
            );
          })}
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
