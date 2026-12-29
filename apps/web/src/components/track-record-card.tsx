import { ChartDataTable } from "@/components/chart-data-table";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { fetchTrackRecord } from "@/lib/api";
import { OBSERVED_LABELS, describeTrackRecord, formatTrackRecordDay } from "@/lib/chart-text";
import { type UnitSystem, formatSnow, formatSnowInterval } from "@/lib/units";
import { useIsHydrated } from "@/lib/use-hydrated";
import type { TrackRecordDay, TrackRecordResponse } from "@cirque/contracts";
import { useQuery } from "@tanstack/react-query";
import { RefreshCw } from "lucide-react";

const TITLE = "Forecast track record";
/** Keeps a trace of snow from filling the whole width in a dry spell. */
const MIN_SCALE_CM = 5;

const OBSERVED_MARK = "h-2.5 w-2.5 rotate-45 rounded-[2px] bg-ink ring-2 ring-surface";
const EXPECTED_MARK = "h-2 w-2 rounded-full bg-glacier";
const RANGE_MARK = "h-2 rounded-full border border-glacier/35 bg-glacier/25";

function DayRow({
  day,
  scaleCm,
  observedLabel,
  unit,
}: {
  day: TrackRecordDay;
  scaleCm: number;
  observedLabel: string;
  unit: UnitSystem;
}) {
  const percent = (cm: number) => `${(cm / scaleCm) * 100}%`;
  const range = formatSnowInterval(day, unit);
  return (
    <div
      title={`Forecast ${range}, ${observedLabel.toLowerCase()} ${formatSnow(day.observedCm, unit)}`}
      className="grid grid-cols-[5.25rem_minmax(0,1fr)_3rem] items-center gap-3 py-1.5 text-xs tabular-nums"
    >
      <span className="text-ink-secondary">{formatTrackRecordDay(day.date)}</span>
      <div className="relative mx-1.5 h-2 rounded-full bg-surface-subtle">
        {day.p90Cm > 0 && (
          <div
            className={`absolute top-0 ${RANGE_MARK}`}
            style={{ left: percent(day.p10Cm), width: percent(day.p90Cm - day.p10Cm) }}
          />
        )}
        {[
          { cm: day.p50Cm, mark: EXPECTED_MARK },
          { cm: day.observedCm, mark: OBSERVED_MARK },
        ].map(({ cm, mark }) => (
          <div
            key={mark}
            className="absolute top-1/2 -translate-x-1/2 -translate-y-1/2"
            style={{ left: percent(cm) }}
          >
            <div className={mark} />
          </div>
        ))}
      </div>
      <span className="text-right font-semibold text-ink">{formatSnow(day.observedCm, unit)}</span>
    </div>
  );
}

function TrackRecordChart({ record, unit }: { record: TrackRecordResponse; unit: UnitSystem }) {
  const text = describeTrackRecord(record, unit);
  const observedLabel = OBSERVED_LABELS[record.truth];
  const scaleCm = Math.max(
    MIN_SCALE_CM,
    ...record.days.flatMap(({ p90Cm, observedCm }) => [p90Cm, observedCm]),
  );
  return (
    <div>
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
        {record.days.map((day) => (
          <DayRow
            key={day.date}
            day={day}
            scaleCm={scaleCm}
            observedLabel={observedLabel}
            unit={unit}
          />
        ))}
      </div>
      <ChartDataTable title={TITLE} text={text} />
    </div>
  );
}

/** Recent forecasts for this mountain beside the snow that then fell. */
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
