import { ChartDataTable } from "@/components/chart-data-table";
import { Badge, type BadgeVariant } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { fetchTrackRecord } from "@/lib/api";
import {
  OBSERVED_LABELS,
  describeTrackRecord,
  formatTrackRecordDay,
  observedSourceLabel,
} from "@/lib/chart-text";
import {
  type TrackRecordDayEvaluation,
  type TrackRecordIntervalStatus,
  type TrackRecordStats,
  summarizeTrackRecord,
} from "@/lib/track-record-stats";
import {
  type UnitSystem,
  formatBiasCm,
  formatErrorCm,
  formatSnow,
  formatSnowInterval,
} from "@/lib/units";
import { useIsHydrated } from "@/lib/use-hydrated";
import { cn } from "@/lib/utils";
import type {
  TrackRecordDay,
  TrackRecordResponse,
  TrackRecordUngradedDay,
} from "@cirque/contracts";
import { useQuery } from "@tanstack/react-query";
import { CheckCircle2, RefreshCw } from "lucide-react";
import { memo, useMemo, useState } from "react";

const TITLE = "Forecast track record";
/** Keeps a trace of snow from filling the whole width in a dry spell. */
const MIN_SCALE_CM = 5;

const OBSERVED_MARK = "h-2.5 w-2.5 rotate-45 rounded-[2px] bg-ink ring-2 ring-surface";
const EXPECTED_MARK = "h-2 w-2 rounded-full bg-glacier";
const RANGE_MARK = "h-2 rounded-full border border-glacier/35 bg-glacier/25";

const STATUS_BADGE: Record<TrackRecordIntervalStatus, { label: string; variant: BadgeVariant }> = {
  "in-range": { label: "In p10–p90 range", variant: "alpine" },
  "above-p90": { label: "Above p90", variant: "glacier" },
  "below-p10": { label: "Below p10", variant: "amber" },
};

const DayRow = memo(function DayRow({
  day,
  dayLabel,
  scaleCm,
  observedLabel,
  unit,
  isSelected,
}: {
  day: TrackRecordDay;
  dayLabel: string;
  scaleCm: number;
  observedLabel: string;
  unit: UnitSystem;
  isSelected: boolean;
}) {
  const percent = (cm: number) => `${(cm / scaleCm) * 100}%`;
  const range = formatSnowInterval(day, unit);
  return (
    <div
      title={`Forecast ${range}, ${observedLabel.toLowerCase()} ${formatSnow(day.observedCm, unit)} (${observedSourceLabel(day)})`}
      className={cn(
        "grid grid-cols-[5.25rem_minmax(0,1fr)_4.5rem] items-center gap-3 rounded-lg px-1.5 py-1.5 text-xs tabular-nums transition-colors",
        isSelected && "bg-glacier-soft/55 dark:bg-glacier/15",
      )}
    >
      <span className={cn(isSelected ? "font-semibold text-glacier" : "text-ink-secondary")}>
        {dayLabel}
      </span>
      <div className="relative mx-1.5 h-2 rounded-full bg-surface-subtle">
        {day.p90Cm > 0 && (
          <div
            className={`absolute top-0 ${RANGE_MARK}`}
            style={{ left: percent(day.p10Cm), width: percent(day.p90Cm - day.p10Cm) }}
          />
        )}
        <div
          className="absolute top-1/2 -translate-x-1/2 -translate-y-1/2"
          style={{ left: percent(day.p50Cm) }}
        >
          <div className={EXPECTED_MARK} />
        </div>
        <div
          className="absolute top-1/2 -translate-x-1/2 -translate-y-1/2"
          style={{ left: percent(day.observedCm) }}
        >
          <div className={OBSERVED_MARK} />
        </div>
      </div>
      <span className="text-right">
        <span className="block font-semibold text-ink">{formatSnow(day.observedCm, unit)}</span>
        <span className="block text-[10px] text-ink-muted">{observedSourceLabel(day)}</span>
      </span>
    </div>
  );
});

const TrackRecordSummaryStrip = memo(function TrackRecordSummaryStrip({
  stats,
  unit,
}: {
  stats: TrackRecordStats;
  unit: UnitSystem;
}) {
  if (stats.totalDays === 0) {
    return null;
  }

  return (
    <div
      data-testid="track-record-summary"
      className="mb-3 flex flex-wrap items-center gap-x-4 gap-y-1.5 rounded-xl border border-border/70 bg-surface-subtle/40 px-3 py-2 text-xs text-ink-secondary tabular-nums"
    >
      <span className="inline-flex items-center gap-1.5">
        <CheckCircle2 className="h-3.5 w-3.5 text-alpine" aria-hidden="true" />
        <span>
          Interval hit rate:{" "}
          <strong className="font-semibold text-ink">
            {stats.inRangeDays}/{stats.totalDays} ({stats.coveragePct}%)
          </strong>
        </span>
      </span>
      <span>
        MAE <strong className="font-semibold text-ink">{formatErrorCm(stats.maeCm, unit)}</strong>
      </span>
      <span>
        Bias <strong className="font-semibold text-ink">{formatBiasCm(stats.biasCm, unit)}</strong>
      </span>
    </div>
  );
});

function TrackRecordDayInspector({
  day,
  evaluation,
  observedLabel,
  unit,
}: {
  day: TrackRecordDay;
  evaluation: TrackRecordDayEvaluation | undefined;
  observedLabel: string;
  unit: UnitSystem;
}) {
  const statusMeta = evaluation ? STATUS_BADGE[evaluation.status] : null;
  return (
    <div
      data-testid="track-record-inspector"
      className="mt-2 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border/60 bg-surface-subtle/45 px-3 py-2 text-xs tabular-nums"
    >
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <span className="font-semibold text-ink">{formatTrackRecordDay(day.date)}</span>
        <span className="text-ink-secondary">
          {observedLabel}{" "}
          <strong className="font-semibold text-ink">{formatSnow(day.observedCm, unit)}</strong> (
          {observedSourceLabel(day).toLowerCase()})
        </span>
        <span className="text-ink-secondary">
          Expected{" "}
          <strong className="font-medium text-ink">{formatSnow(day.p50Cm, unit)}</strong> (
          {formatSnowInterval(day, unit)})
        </span>
        {evaluation && (
          <span className="text-ink-muted">
            Delta {formatBiasCm(evaluation.deltaCm, unit)}
          </span>
        )}
      </div>
      {statusMeta && <Badge variant={statusMeta.variant}>{statusMeta.label}</Badge>}
    </div>
  );
}

function TrackRecordChart({ record, unit }: { record: TrackRecordResponse; unit: UnitSystem }) {
  const [selectedDate, setSelectedDate] = useState<string | null>(null);
  const text = useMemo(() => describeTrackRecord(record, unit), [record, unit]);
  const observedLabel = OBSERVED_LABELS[record.truth];
  const stats = useMemo(() => summarizeTrackRecord(record.days), [record.days]);
  const { scaleCm, dayLabels, daysByDate } = useMemo(() => {
    let maxCm = MIN_SCALE_CM;
    const labels = new Array<string>(record.days.length);
    const byDate = new Map<string, TrackRecordDay>();
    for (let i = 0; i < record.days.length; i++) {
      const day = record.days[i]!;
      if (day.p90Cm > maxCm) maxCm = day.p90Cm;
      if (day.observedCm > maxCm) maxCm = day.observedCm;
      labels[i] = formatTrackRecordDay(day.date);
      byDate.set(day.date, day);
    }
    return { scaleCm: maxCm, dayLabels: labels, daysByDate: byDate };
  }, [record.days]);
  const inspectedDay = selectedDate !== null ? daysByDate.get(selectedDate) : undefined;

  return (
    <div>
      {record.score && <TrackRecordSummaryStrip stats={stats} unit={unit} />}
      <div className="mb-2 flex flex-wrap gap-x-4 gap-y-1 text-xs text-ink-muted">
        <span className="inline-flex items-center gap-2">
          <span className={`w-5 ${RANGE_MARK}`} />
          Forecast range
        </span>
        <span className="inline-flex items-center gap-2">
          <span className={EXPECTED_MARK} />
          Expected
        </span>
        <span className="inline-flex items-center gap-2">
          <span className={OBSERVED_MARK} />
          {observedLabel}
        </span>
      </div>
      <div role="img" aria-label={text.summary}>
        {record.days.map((day, idx) => (
          <DayRow
            key={day.date}
            day={day}
            dayLabel={dayLabels[idx]!}
            scaleCm={scaleCm}
            observedLabel={observedLabel}
            unit={unit}
            isSelected={day.date === inspectedDay?.date}
          />
        ))}
      </div>

      <div
        role="group"
        aria-label="Inspect track record day"
        className="mt-2.5 flex flex-wrap items-center gap-1"
      >
        {record.days.map((day, idx) => {
          const active = day.date === inspectedDay?.date;
          return (
            <button
              key={day.date}
              type="button"
              aria-pressed={active}
              onClick={() => setSelectedDate(active ? null : day.date)}
              className={cn(
                "cursor-pointer rounded-full border px-2 py-0.5 text-[11px] font-medium tabular-nums transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-glacier",
                active
                  ? "border-glacier/50 bg-glacier-soft text-glacier"
                  : "border-border/60 bg-surface-subtle/40 text-ink-secondary hover:border-border-strong hover:text-ink",
              )}
            >
              {dayLabels[idx]!}
            </button>
          );
        })}
      </div>

      {inspectedDay && (
        <TrackRecordDayInspector
          day={inspectedDay}
          evaluation={stats.byDate.get(inspectedDay.date)}
          observedLabel={observedLabel}
          unit={unit}
        />
      )}

      <ChartDataTable title={TITLE} text={text} />
    </div>
  );
}

/** Past forecasts with nothing trustworthy to grade them against. */
function UngradedDays({ days, unit }: { days: TrackRecordUngradedDay[]; unit: UnitSystem }) {
  return (
    <div data-testid="track-record-ungraded">
      <p className="mb-1 text-xs font-medium text-ink-secondary">Not scored</p>
      <ul className="divide-y divide-border/50 text-xs tabular-nums">
        {days.map((day) => (
          <li key={day.date} className="flex flex-wrap justify-between gap-x-3 py-1.5">
            <span className="text-ink-secondary">
              {formatTrackRecordDay(day.date)}
              <span className="text-ink-muted"> · forecast {formatSnowInterval(day, unit)}</span>
            </span>
            <span className="text-ink-muted">
              {day.reason === "station_no_new_snow"
                ? "Station registered no new snow"
                : day.modelEstimateCm === null
                  ? "No measurement"
                  : `Model estimate ${formatSnow(day.modelEstimateCm, unit)}`}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** Recent forecasts for this mountain beside the snow then measured. */
export function TrackRecordCard({ resortSlug, unit }: { resortSlug: string; unit: UnitSystem }) {
  const isHydrated = useIsHydrated();
  const query = useQuery({
    queryKey: ["track-record", resortSlug],
    queryFn: ({ signal }) => fetchTrackRecord(resortSlug, { signal }),
    staleTime: 1000 * 60 * 30,
  });
  const record = isHydrated ? query.data : undefined;
  // Offline, a request waits instead of failing
  const isUnavailable = isHydrated && !record && (query.isError || query.isPaused);

  return (
    <Card role="region" aria-label={TITLE}>
      <CardHeader>
        <CardTitle>{TITLE}</CardTitle>
        <CardDescription>24-hour mid-mountain forecasts, made around 6 AM</CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        {record && (
          <>
            <p className="text-sm font-semibold text-ink">{record.headline}</p>
            {record.days.length > 0 && <TrackRecordChart record={record} unit={unit} />}
            {record.ungradedDays && record.ungradedDays.length > 0 && (
              <UngradedDays days={record.ungradedDays} unit={unit} />
            )}
            <p className="text-xs text-ink-muted">{record.truthNote}</p>
          </>
        )}
        {isUnavailable && (
          <div className="flex flex-wrap items-center justify-between gap-3 text-sm text-ink-secondary">
            <p>The track record could not be loaded.</p>
            <Button
              variant="outline"
              size="sm"
              aria-label="Retry loading the track record"
              onClick={() => void query.refetch()}
            >
              <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
              Retry
            </Button>
          </div>
        )}
        {!record && !isUnavailable && (
          <div role="status" aria-busy="true" aria-label="Loading track record">
            <Skeleton className="h-24 w-full" />
          </div>
        )}
      </CardContent>
    </Card>
  );
}
