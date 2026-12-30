import {
  formatCompassDirection,
  formatHourShort,
  formatHourWithDay,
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
import { memo } from "react";
import { ChevronLeft, ChevronRight, Snowflake, Thermometer, Wind } from "lucide-react";

export type HourlyMetricLens = "snow" | "temp" | "wind" | "detail";

const METRIC_LENSES: ReadonlyArray<{ value: HourlyMetricLens; label: string }> = [
  { value: "snow", label: "Snow" },
  { value: "temp", label: "Temp" },
  { value: "wind", label: "Wind" },
  { value: "detail", label: "Detail" },
];

export const HourlyDayAndLensToolbar = memo(function HourlyDayAndLensToolbar({
  days,
  selectedDate,
  onSelectDate,
  lens,
  onSelectLens,
  onScrollByStep,
}: {
  days: ReadonlyArray<{ date: string; label: string; totalSnowCm: number }>;
  selectedDate: string | null;
  onSelectDate: (date: string | null) => void;
  lens: HourlyMetricLens;
  onSelectLens: (lens: HourlyMetricLens) => void;
  onScrollByStep: (direction: -1 | 1) => void;
}) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-2 border-y border-border/60 py-2">
      <div
        role="group"
        aria-label="Jump to day"
        className="cirque-scroll flex w-full max-w-full items-center gap-1 overflow-x-auto py-0.5 pr-4 [mask-image:linear-gradient(to_right,black_calc(100%-16px),transparent)] sm:w-auto sm:pr-0 sm:[mask-image:none]"
      >
        {days.map((day) => {
          const isSelected = selectedDate === day.date;
          const hasSnow = day.totalSnowCm >= 2;
          return (
            <button
              key={day.date}
              type="button"
              aria-pressed={isSelected}
              onClick={() => onSelectDate(isSelected ? null : day.date)}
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
                onClick={() => onSelectLens(item.value)}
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
            onClick={() => onScrollByStep(-1)}
            aria-label="Scroll hourly forecast left"
            className="inline-flex h-7 w-7 cursor-pointer items-center justify-center rounded-lg border border-border/70 bg-surface-subtle/60 text-ink-secondary transition-colors hover:bg-surface-elevated hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-glacier"
          >
            <ChevronLeft className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
          <button
            type="button"
            onClick={() => onScrollByStep(1)}
            aria-label="Scroll hourly forecast right"
            className="inline-flex h-7 w-7 cursor-pointer items-center justify-center rounded-lg border border-border/70 bg-surface-subtle/60 text-ink-secondary transition-colors hover:bg-surface-elevated hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-glacier"
          >
            <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        </div>
      </div>
    </div>
  );
});

export const HourlyHighlightsRow = memo(function HourlyHighlightsRow({
  hourlyHighlights,
  timezone,
  unit,
  selectedHourTime,
  onJumpToHour,
}: {
  hourlyHighlights: HourlyHighlights;
  timezone: string;
  unit: UnitSystem;
  selectedHourTime?: string | null;
  onJumpToHour?: (time: string) => void;
}) {
  const peakSnow = hourlyHighlights.peakSnowHour;
  const peakGust = hourlyHighlights.peakGustHour;
  const isPeakSnowSelected = Boolean(peakSnow && selectedHourTime === peakSnow.time);
  const isPeakGustSelected = Boolean(peakGust && selectedHourTime === peakGust.time);

  return (
    <div
      data-testid="hourly-highlights"
      className="mt-1.5 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[11px] text-ink-muted tabular-nums"
    >
      {peakSnow &&
        (onJumpToHour ? (
          <button
            type="button"
            data-testid="hourly-jump-peak-snow"
            aria-pressed={isPeakSnowSelected}
            onClick={() => onJumpToHour(peakSnow.time)}
            title="Jump to peak snowfall hour"
            className={cn(
              "inline-flex cursor-pointer items-center gap-1 rounded-full border px-2 py-0.5 transition-colors focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-glacier",
              isPeakSnowSelected
                ? "border-glacier/50 bg-glacier-soft text-ink"
                : "border-border/60 bg-surface-subtle/50 hover:border-glacier/40 hover:bg-glacier-soft/50 hover:text-ink",
            )}
          >
            <span>
              Peak snow{" "}
              <strong className="font-semibold text-ink">
                {formatHourWithDay(peakSnow.time, timezone)}
              </strong>{" "}
              ({formatSnow(peakSnow.snowfallCm, unit)}/hr · {formatSlr(peakSnow.slr)})
            </span>
          </button>
        ) : (
          <span>
            Peak snow{" "}
            <strong className="font-semibold text-ink">
              {formatHourWithDay(peakSnow.time, timezone)}
            </strong>{" "}
            ({formatSnow(peakSnow.snowfallCm, unit)}/hr · {formatSlr(peakSnow.slr)})
          </span>
        ))}
      {peakGust &&
        (onJumpToHour ? (
          <button
            type="button"
            data-testid="hourly-jump-peak-gust"
            aria-pressed={isPeakGustSelected}
            onClick={() => onJumpToHour(peakGust.time)}
            title="Jump to peak wind gust hour"
            className={cn(
              "inline-flex cursor-pointer items-center gap-1 rounded-full border px-2 py-0.5 transition-colors focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-glacier",
              isPeakGustSelected
                ? "border-sky-400/50 bg-sky-500/12 text-ink"
                : "border-border/60 bg-surface-subtle/50 hover:border-sky-400/40 hover:bg-sky-500/10 hover:text-ink",
            )}
          >
            <span>
              Peak gust{" "}
              <strong className="font-semibold text-ink">
                {formatWind(peakGust.windGustKph, unit)}
              </strong>
            </span>
          </button>
        ) : (
          <span>
            Peak gust{" "}
            <strong className="font-semibold text-ink">
              {formatWind(peakGust.windGustKph, unit)}
            </strong>
          </span>
        ))}
      <span>
        Range{" "}
        <strong className="font-semibold text-ink">
          {formatTemp(hourlyHighlights.minTempC, unit)} –{" "}
          {formatTemp(hourlyHighlights.maxTempC, unit)}
        </strong>
      </span>
      {hourlyHighlights.minSnowLineM !== null && hourlyHighlights.maxSnowLineM !== null && (
        <span>
          Snow line{" "}
          <strong className="font-semibold text-ink">
            {formatElevation(hourlyHighlights.minSnowLineM, unit)}–
            {formatElevation(hourlyHighlights.maxSnowLineM, unit)}
          </strong>
        </span>
      )}
    </div>
  );
});

function HourlyCardBody({
  point,
  unit,
  lens,
  maxSnow,
  cumulCm,
}: {
  point: HourlyPoint;
  unit: UnitSystem;
  lens: HourlyMetricLens;
  maxSnow: number;
  cumulCm: number;
}) {
  const intensity = Math.min(1, point.snowfallCm / maxSnow);
  const hasSnow = point.snowfallCm >= 0.08;

  if (lens === "temp") {
    return (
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
    );
  }

  if (lens === "wind") {
    return (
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
    );
  }

  if (lens === "detail") {
    return (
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
    );
  }

  return (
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
  );
}

function getHourCardClassName(
  isSelected: boolean,
  isNow: boolean,
  isSnowyHour: boolean,
): string {
  if (isSelected) {
    return "border-glacier bg-glacier-soft/90 text-ink shadow-xs dark:border-glacier/70 dark:bg-glacier/22";
  }
  if (isNow && isSnowyHour) {
    return "border-glacier/45 bg-glacier-soft text-ink shadow-[inset_0_1px_0_rgba(255,255,255,0.45)] dark:border-glacier/50 dark:bg-glacier/20 dark:shadow-[inset_0_1px_0_rgba(186,230,253,0.22)]";
  }
  if (isNow) {
    return "border-border-strong bg-surface/85 shadow-2xs dark:border-glacier/35 dark:bg-surface-elevated/90";
  }
  if (isSnowyHour) {
    return "border-glacier/25 bg-glacier-soft/75 hover:border-glacier/45 hover:bg-glacier-soft dark:border-glacier/25 dark:bg-glacier/14 dark:hover:border-glacier/45 dark:hover:bg-glacier/22";
  }
  return "border-transparent hover:border-border hover:bg-surface-subtle/60 dark:hover:border-border dark:hover:bg-surface-elevated/65";
}

function HourCardTopBadge({
  dayTag,
  isPeakWaveHour,
}: {
  dayTag: string | undefined;
  isPeakWaveHour: boolean;
}) {
  if (dayTag) {
    return (
      <span className="rounded-full bg-surface-subtle px-1.5 py-0 text-[9px] font-semibold uppercase tracking-wide text-glacier">
        {dayTag}
      </span>
    );
  }
  if (isPeakWaveHour) {
    return (
      <span className="rounded-full bg-glacier/15 px-1.5 py-0 text-[9px] font-semibold uppercase tracking-wide text-glacier">
        Peak
      </span>
    );
  }
  return null;
}

function HourlyHourCardImpl({
  point,
  timezone,
  unit,
  lens,
  maxSnow,
  isNow,
  isSelected,
  isPeakWaveHour = false,
  dayTag,
  cumulCm,
  onSelect,
}: {
  point: HourlyPoint;
  timezone: string;
  unit: UnitSystem;
  lens: HourlyMetricLens;
  maxSnow: number;
  isNow: boolean;
  isSelected: boolean;
  isPeakWaveHour?: boolean;
  dayTag: string | undefined;
  cumulCm: number;
  onSelect: (time: string) => void;
}) {
  const isSnowyHour = point.snowfallCm >= 0.3;

  return (
    <button
      type="button"
      data-hour-time={point.time}
      aria-pressed={isSelected}
      onClick={() => onSelect(point.time)}
      className={cn(
        "flex min-w-[74px] shrink-0 cursor-pointer flex-col items-center justify-between gap-1.5 rounded-xl border px-2 py-2.5 text-center transition-colors duration-150 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-glacier",
        getHourCardClassName(isSelected, isNow, isSnowyHour),
      )}
    >
      <div className="flex flex-col items-center gap-0.5">
        <HourCardTopBadge dayTag={dayTag} isPeakWaveHour={isPeakWaveHour} />
        <span
          className={cn(
            "text-[11px] font-medium tabular-nums",
            isNow ? "font-semibold text-glacier" : "text-ink-secondary",
          )}
        >
          {isNow ? "Now" : formatHourShort(point.time, timezone)}
        </span>
      </div>

      <HourlyCardBody
        point={point}
        unit={unit}
        lens={lens}
        maxSnow={maxSnow}
        cumulCm={cumulCm}
      />
    </button>
  );
}

/** Memoized: selecting one hour only re-renders the two cards whose `isSelected` flips. */
export const HourlyHourCard = memo(HourlyHourCardImpl);

export const HourlyInspectorBar = memo(function HourlyInspectorBar({
  inspectedPoint,
  firstTime,
  timezone,
  unit,
  inspectedCumulCm,
}: {
  inspectedPoint: HourlyPoint;
  firstTime: string | undefined;
  timezone: string;
  unit: UnitSystem;
  inspectedCumulCm: number;
}) {
  return (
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
        {inspectedPoint.snowP90Cm > 0.1 && (
          <span className="text-ink-muted">
            (p10–p90: {formatSnow(inspectedPoint.snowP10Cm, unit, { decimals: 1 })}–
            {formatSnow(inspectedPoint.snowP90Cm, unit, { decimals: 1 })})
          </span>
        )}
        <span className="text-ink-secondary">
          ({formatSnow(inspectedCumulCm, unit)} cumul.)
        </span>
      </div>

      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-ink-secondary">
        <span>PoP {Math.round(inspectedPoint.precipProbPct)}%</span>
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
  );
});
