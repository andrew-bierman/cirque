import { SnowQualityBadge } from "@/components/snow-quality-badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  type DailyOutlookSummary,
  STORM_DAY_THRESHOLD_CM,
  classifyDailyWindSeverity,
  summarizeDailyOutlook,
} from "@/lib/daily-outlook";
import {
  type UnitSystem,
  formatElevation,
  formatSlr,
  formatSnow,
  formatSnowInterval,
  formatTemp,
  formatWind,
} from "@/lib/units";
import { cn } from "@/lib/utils";
import type { DailySummary } from "@cirque/contracts";
import { CloudSnow, Moon, Wind } from "lucide-react";
import { type ReactNode, memo, useCallback, useMemo, useState } from "react";

export interface DailyForecastListProps {
  daily: DailySummary[];
  unit: UnitSystem;
  selectedDate?: string | null;
  onSelectDay?: (date: string | null) => void;
  availableHourlyDates?: Set<string>;
}

type HorizonWindow = "7d" | "all";

function DailySummaryJumpChip({
  testId,
  date,
  selectedDate,
  canSelect,
  tone,
  onSelectDay,
  children,
}: {
  testId: string;
  date: string | null;
  selectedDate: string | null;
  canSelect: boolean;
  tone: "glacier" | "amber";
  onSelectDay?: (date: string | null) => void;
  children: ReactNode;
}) {
  if (!canSelect || !date || !onSelectDay) {
    return (
      <span
        className={cn(
          "inline-flex items-center gap-1.5",
          tone === "amber" && "text-amber-ink",
        )}
      >
        {children}
      </span>
    );
  }

  const isSelected = selectedDate === date;
  const activeTone =
    tone === "glacier"
      ? "border-glacier/50 bg-glacier-soft text-ink"
      : "border-amber/50 bg-amber/15 text-amber-ink";
  const idleTone =
    tone === "glacier"
      ? "border-border/60 bg-surface/70 hover:border-glacier/40 hover:bg-glacier-soft/50 hover:text-ink"
      : "border-border/60 bg-surface/70 text-amber-ink hover:border-amber/40 hover:bg-amber/10";

  return (
    <button
      type="button"
      data-testid={testId}
      aria-pressed={isSelected}
      onClick={() => onSelectDay(isSelected ? null : date)}
      className={cn(
        "inline-flex cursor-pointer items-center gap-1.5 rounded-full border px-2 py-0.5 transition-colors focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-glacier",
        isSelected ? activeTone : idleTone,
      )}
    >
      {children}
    </button>
  );
}

const DailyOutlookSummaryStrip = memo(function DailyOutlookSummaryStrip({
  summary,
  dayCount,
  unit,
  selectedDate,
  canSelectPeakDay,
  canSelectGustDay,
  snowDaysOnly,
  onToggleSnowDaysOnly,
  onSelectDay,
}: {
  summary: DailyOutlookSummary;
  dayCount: number;
  unit: UnitSystem;
  selectedDate: string | null;
  canSelectPeakDay: boolean;
  canSelectGustDay: boolean;
  snowDaysOnly: boolean;
  onToggleSnowDaysOnly: () => void;
  onSelectDay?: (date: string | null) => void;
}) {
  if (!summary.peakDayName && summary.windyDayCount === 0 && summary.totalOvernightSnowCm < 1) {
    return null;
  }

  const canFilterStormDays = summary.stormDayCount > 0 && summary.stormDayCount < dayCount;

  return (
    <div
      data-testid="daily-outlook-summary"
      className="flex flex-wrap items-center gap-x-3.5 gap-y-1.5 border-t border-border/60 bg-surface-subtle/35 px-5 py-2 text-[11px] text-ink-secondary tabular-nums sm:px-6"
    >
      {summary.peakDayName && (
        <DailySummaryJumpChip
          testId="daily-jump-peak-day"
          date={summary.peakDayDate}
          selectedDate={selectedDate}
          canSelect={canSelectPeakDay}
          tone="glacier"
          onSelectDay={onSelectDay}
        >
          <CloudSnow className="h-3.5 w-3.5 text-glacier" aria-hidden="true" />
          <span>
            Peak day:{" "}
            <strong className="font-semibold text-ink">
              {summary.peakDayName} ({formatSnow(summary.peakDaySnowCm, unit)})
            </strong>
          </span>
        </DailySummaryJumpChip>
      )}
      {summary.stormDayCount > 0 &&
        (canFilterStormDays ? (
          <button
            type="button"
            data-testid="daily-storm-days-filter"
            aria-pressed={snowDaysOnly}
            onClick={onToggleSnowDaysOnly}
            className={cn(
              "inline-flex cursor-pointer items-center gap-1 rounded-full border px-2 py-0.5 transition-colors focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-glacier",
              snowDaysOnly
                ? "border-glacier/50 bg-glacier-soft text-ink"
                : "border-border/60 bg-surface/70 hover:border-glacier/40 hover:bg-glacier-soft/50 hover:text-ink",
            )}
          >
            <span>
              Storm days:{" "}
              <strong className="font-semibold text-ink">
                {summary.stormDayCount} of {dayCount}
              </strong>
            </span>
          </button>
        ) : (
          <span>
            Storm days:{" "}
            <strong className="font-semibold text-ink">
              {summary.stormDayCount} of {dayCount}
            </strong>
          </span>
        ))}
      {summary.totalOvernightSnowCm >= 1 && (
        <span className="inline-flex items-center gap-1">
          <Moon className="h-3 w-3 text-glacier" aria-hidden="true" />
          <span>
            Overnight total:{" "}
            <strong className="font-semibold text-ink">
              {formatSnow(summary.totalOvernightSnowCm, unit)}
            </strong>
          </span>
        </span>
      )}
      {summary.windyDayCount > 0 && (
        <DailySummaryJumpChip
          testId="daily-jump-gust-day"
          date={summary.maxGustDayDate}
          selectedDate={selectedDate}
          canSelect={canSelectGustDay}
          tone="amber"
          onSelectDay={onSelectDay}
        >
          <Wind className="h-3 w-3 text-amber" aria-hidden="true" />
          <span>
            Max gust <strong className="font-semibold">{formatWind(summary.maxGustKph, unit)}</strong>{" "}
            ({summary.windyDayCount} windy {summary.windyDayCount === 1 ? "day" : "days"})
          </span>
        </DailySummaryJumpChip>
      )}
    </div>
  );
});

function DailyStormDetailsLine({
  day,
  unit,
}: {
  day: DailySummary;
  unit: UnitSystem;
}) {
  const windSeverity = classifyDailyWindSeverity(day.gustMaxKph);
  const hasTimingSplit = day.overnightSnowCm >= 1 || day.daytimeSnowCm >= 1;
  const hasSnowLine =
    day.snow.p50Cm >= 1 &&
    Number.isFinite(day.snowLineMinM) &&
    Number.isFinite(day.snowLineMaxM) &&
    day.snowLineMaxM > 0;

  if (!hasTimingSplit && !hasSnowLine && windSeverity === "normal") {
    return null;
  }

  return (
    <div className="col-span-2 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[11px] text-ink-muted tabular-nums sm:col-span-3 sm:order-4">
      {hasTimingSplit && (
        <span>
          Overnight{" "}
          <strong className="font-medium text-ink-secondary">
            {formatSnow(day.overnightSnowCm, unit)}
          </strong>{" "}
          · Day{" "}
          <strong className="font-medium text-ink-secondary">
            {formatSnow(day.daytimeSnowCm, unit)}
          </strong>
        </span>
      )}
      {day.snow.p50Cm >= 1 && day.avgSlr > 0 && <span>{formatSlr(day.avgSlr)}</span>}
      {hasSnowLine && (
        <span>
          Snow line {formatElevation(day.snowLineMinM, unit)}–
          {formatElevation(day.snowLineMaxM, unit)}
        </span>
      )}
      {windSeverity !== "normal" && (
        <span
          className={cn(
            "inline-flex items-center gap-1 font-medium",
            windSeverity === "severe" ? "text-rose" : "text-amber-ink",
          )}
        >
          <Wind className="h-3 w-3" aria-hidden="true" />
          Gusts {formatWind(day.gustMaxKph, unit)}
        </span>
      )}
    </div>
  );
}

// Memoized so toggling a selected day only re-renders the two rows whose `isSelected` changes.
const DailyRowItem = memo(function DailyRowItem({
  day,
  idx,
  summary,
  tempSpan,
  unit,
  isSelected,
  isHourlyAvailable,
  onSelectDay,
}: {
  day: DailySummary;
  idx: number;
  summary: DailyOutlookSummary;
  tempSpan: number;
  unit: UnitSystem;
  isSelected: boolean;
  isHourlyAvailable: boolean;
  onSelectDay?: (date: string | null) => void;
}) {
  const tempLeftPct = Math.max(
    0,
    Math.min(88, ((day.tempMinC - summary.minTempC) / tempSpan) * 100),
  );
  const tempWidthPct = Math.min(
    100 - tempLeftPct,
    Math.max(12, ((day.tempMaxC - day.tempMinC) / tempSpan) * 100),
  );
  const p50Pct = Math.max(0, Math.min(100, (day.snow.p50Cm / summary.maxSnowP90Cm) * 100));
  const p10Pct = Math.max(0, Math.min(p50Pct, (day.snow.p10Cm / summary.maxSnowP90Cm) * 100));
  const p90Pct = Math.max(p50Pct, Math.min(100, (day.snow.p90Cm / summary.maxSnowP90Cm) * 100));
  const rangeWidthPct = day.snow.p90Cm > 0.2 ? Math.max(6, p90Pct - p10Pct) : 0;
  const isPeakDay = summary.peakDayDate !== null && day.date === summary.peakDayDate;

  const rowClassName = cn(
    "grid w-full grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-1.5 px-5 py-3 text-left transition-colors sm:grid-cols-[9.5rem_minmax(0,1fr)_10.5rem] sm:px-6",
    isHourlyAvailable &&
      "cursor-pointer hover:bg-surface-subtle/55 focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-glacier",
    isSelected &&
      "bg-glacier-soft/55 hover:bg-glacier-soft/75 dark:bg-glacier/14 dark:hover:bg-glacier/20",
  );

  const rowContent = (
    <>
      <div className="flex min-w-0 items-center justify-between gap-2 sm:justify-start">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-baseline gap-1.5">
            <span className={cn("text-sm font-semibold", isSelected ? "text-glacier" : "text-ink")}>
              {day.dayName}
            </span>
            <span className="shrink-0 whitespace-nowrap text-[11px] text-ink-muted tabular-nums">
              <span className="hidden sm:inline">{day.date.slice(0, 5)}</span>
              {day.date.slice(5)}
            </span>
            {isPeakDay && (
              <span className="rounded-full bg-glacier-soft px-1.5 py-0.5 text-[10px] font-semibold text-glacier">
                Peak
              </span>
            )}
            {idx >= 7 && (
              <span className="rounded-full bg-surface-subtle px-1.5 py-0.5 text-[10px] font-medium text-ink-muted">
                Ext
              </span>
            )}
          </div>
        </div>
        <SnowQualityBadge quality={day.snowQuality} compact className="shrink-0 sm:hidden" />
      </div>

      <div className="flex shrink-0 items-center justify-end gap-2 tabular-nums sm:order-3">
        <span className="w-8 text-right text-xs text-ink-muted">
          {formatTemp(day.tempMinC, unit)}
        </span>
        <div
          role="img"
          className="relative h-1.5 w-14 overflow-hidden rounded-full bg-surface-subtle sm:w-16"
          aria-label={`Temperature range from ${formatTemp(day.tempMinC, unit)} to ${formatTemp(day.tempMaxC, unit)}`}
        >
          <div
            className="absolute top-0 h-full rounded-full bg-gradient-to-r from-sky-500 via-cyan-400 to-amber-400"
            style={{ left: `${tempLeftPct}%`, width: `${tempWidthPct}%` }}
          />
        </div>
        <span className="w-8 text-right text-xs font-semibold text-ink">
          {formatTemp(day.tempMaxC, unit)}
        </span>
      </div>

      <div className="col-span-2 flex items-center gap-3 sm:col-span-1 sm:order-2">
        <SnowQualityBadge quality={day.snowQuality} compact className="hidden shrink-0 sm:inline-flex" />
        <span
          className={cn(
            "w-11 shrink-0 text-right text-sm font-semibold tabular-nums",
            day.snow.p50Cm >= 8 ? "text-glacier" : "text-ink",
          )}
        >
          {formatSnow(day.snow.p50Cm, unit)}
        </span>
        <div
          role="img"
          className="relative h-2 flex-1 overflow-hidden rounded-full bg-surface-subtle"
          aria-label={`Expected snow ${formatSnow(day.snow.p50Cm, unit)}, p10 to p90 range ${formatSnowInterval(day.snow, unit)}, ${Math.round(day.confidencePct)}% confidence`}
        >
          {rangeWidthPct > 0 && (
            <div
              className="absolute top-0 h-full rounded-full border border-glacier/35 bg-glacier/25"
              style={{
                left: `${Math.min(100 - rangeWidthPct, p10Pct)}%`,
                width: `${rangeWidthPct}%`,
              }}
            />
          )}
          {day.snow.p50Cm > 0.2 && (
            <div
              className="absolute top-1/2 h-2 w-2 -translate-x-1/2 -translate-y-1/2 rounded-full bg-glacier shadow-2xs"
              style={{ left: `${Math.max(3, Math.min(97, p50Pct))}%` }}
            />
          )}
        </div>
        <span className="w-16 shrink-0 text-right text-[11px] text-ink-muted tabular-nums">
          {formatSnowInterval(day.snow, unit)}
        </span>
        <span
          className="hidden w-9 shrink-0 text-right text-[10px] text-ink-muted/80 tabular-nums md:inline"
          title={`${Math.round(day.confidencePct)}% model confidence`}
        >
          {Math.round(day.confidencePct)}%
        </span>
      </div>

      <DailyStormDetailsLine day={day} unit={unit} />
    </>
  );

  if (isHourlyAvailable && onSelectDay) {
    return (
      <button
        type="button"
        aria-pressed={isSelected}
        data-daily-date={day.date}
        onClick={() => onSelectDay(isSelected ? null : day.date)}
        className={rowClassName}
      >
        {rowContent}
      </button>
    );
  }

  return <div className={rowClassName}>{rowContent}</div>;
});

export const DailyForecastList = memo(function DailyForecastList({
  daily,
  unit,
  selectedDate = null,
  onSelectDay,
  availableHourlyDates,
}: DailyForecastListProps) {
  const [horizon, setHorizon] = useState<HorizonWindow>("7d");
  const [snowDaysOnly, setSnowDaysOnly] = useState(false);
  const handleToggleSnowDaysOnly = useCallback(() => setSnowDaysOnly((prev) => !prev), []);
  const hasExtended = daily.length > 7;
  const visibleDays = useMemo(
    () => (horizon === "7d" ? daily.slice(0, 7) : daily),
    [daily, horizon],
  );
  const summary = useMemo(() => summarizeDailyOutlook(visibleDays), [visibleDays]);
  const effectiveSnowDaysOnly =
    snowDaysOnly && summary.stormDayCount > 0 && summary.stormDayCount < visibleDays.length;
  const displayedDays = useMemo(
    () =>
      effectiveSnowDaysOnly
        ? visibleDays.filter((day) => day.snow.p50Cm >= STORM_DAY_THRESHOLD_CM)
        : visibleDays,
    [effectiveSnowDaysOnly, visibleDays],
  );
  const tempSpan = Math.max(1, summary.maxTempC - summary.minTempC);

  if (daily.length === 0) {
    return (
      <Card>
        <CardHeader className="pb-3">
          <CardTitle>Snowfall Outlook</CardTitle>
          <CardDescription>
            Daily snowfall outlook is not available for this location yet.
          </CardDescription>
        </CardHeader>
      </Card>
    );
  }

  return (
    <Card>
      <CardHeader className="flex flex-row items-start justify-between gap-3 pb-3">
        <div className="min-w-0 flex-1">
          <CardTitle>{visibleDays.length}-Day Snowfall Outlook</CardTitle>
          <CardDescription className="tabular-nums">
            {formatSnow(summary.totalSnowCm, unit)} expected total • p50 with p10–p90 range bars
            {onSelectDay ? " • Tap a day for hourly" : ""}
          </CardDescription>
        </div>

        {hasExtended && (
          <Tabs
            value={horizon}
            onValueChange={(v) => setHorizon(v as HorizonWindow)}
            className="shrink-0"
          >
            <TabsList>
              <TabsTrigger value="7d" className="px-2.5 py-1 text-xs">
                7d
              </TabsTrigger>
              <TabsTrigger value="all" className="px-2.5 py-1 text-xs">
                {daily.length}d
              </TabsTrigger>
            </TabsList>
          </Tabs>
        )}
      </CardHeader>

      <CardContent className="px-0 pb-2">
        <DailyOutlookSummaryStrip
          summary={summary}
          dayCount={visibleDays.length}
          unit={unit}
          selectedDate={selectedDate}
          canSelectPeakDay={Boolean(
            onSelectDay &&
              summary.peakDayDate &&
              (!availableHourlyDates || availableHourlyDates.has(summary.peakDayDate)),
          )}
          canSelectGustDay={Boolean(
            onSelectDay &&
              summary.maxGustDayDate &&
              (!availableHourlyDates || availableHourlyDates.has(summary.maxGustDayDate)),
          )}
          snowDaysOnly={effectiveSnowDaysOnly}
          onToggleSnowDaysOnly={handleToggleSnowDaysOnly}
          onSelectDay={onSelectDay}
        />
        <div className="divide-y divide-border/60 border-t border-border/60">
          {displayedDays.map((day, idx) => {
            const isHourlyAvailable =
              Boolean(onSelectDay) &&
              (!availableHourlyDates || availableHourlyDates.has(day.date));
            const isSelected = Boolean(isHourlyAvailable && selectedDate === day.date);

            return (
              <DailyRowItem
                key={day.date}
                day={day}
                idx={idx}
                summary={summary}
                tempSpan={tempSpan}
                unit={unit}
                isSelected={isSelected}
                isHourlyAvailable={isHourlyAvailable}
                onSelectDay={onSelectDay}
              />
            );
          })}
        </div>
      </CardContent>
    </Card>
  );
});
