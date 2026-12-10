import { formatBriefingSnowQualityNote } from "@/components/ResortHeader";
import { Badge } from "@/components/ui/badge";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import {
  type UnitSystem,
  formatElevation,
  formatSnow,
  formatSnowRange,
  formatSwe,
} from "@/lib/units";
import type {
  ElevationBandKey,
  ForecastResponse,
  SnotelObservation,
  WeatherAlert,
} from "@cirque/contracts";
import { CalendarRange, Compass, FileText, Snowflake } from "lucide-react";

interface MountainReportCardProps {
  forecast: ForecastResponse;
  selectedBand: ElevationBandKey;
  unit: UnitSystem;
  observations?: SnotelObservation[];
  alerts?: WeatherAlert[];
}

export function MountainReportCard({
  forecast,
  selectedBand,
  unit,
  observations = [],
  alerts = [],
}: MountainReportCardProps) {
  const band = forecast.bands[selectedBand];
  const base = forecast.bands.base;
  const summit = forecast.bands.summit;
  const firstDay = band.daily[0];
  const extendedDays = band.daily.slice(2, 7);
  const extendedSnowCm = extendedDays.reduce((sum, d) => sum + d.snow.p50Cm, 0);
  const bestExtendedDay = extendedDays.reduce(
    (best, d) => (d.snow.p50Cm > (best?.snow.p50Cm ?? -1) ? d : best),
    extendedDays[0],
  );
  const topModel = [...forecast.models].sort(
    (a, b) => b.snow48hCm - a.snow48hCm,
  )[0];
  const lowModel = [...forecast.models].sort(
    (a, b) => a.snow48hCm - b.snow48hCm,
  )[0];
  const primaryStation = observations[0];

  const snowLineM =
    firstDay?.snowLineMaxM ?? band.hourly[0]?.snowLineM ?? base.elevationM;
  const snowLineRelation =
    snowLineM <= base.elevationM
      ? "all-mountain snow down to base"
      : snowLineM <= band.elevationM
        ? "rain/mix possible near base, pure snow above mid-mountain"
        : "snow levels elevated above mid-mountain";

  return (
    <Card>
      <CardHeader className="flex flex-col gap-2 pb-3 sm:flex-row sm:items-start sm:justify-between">
        <div>
          <CardTitle className="inline-flex items-center gap-2">
            <FileText className="h-4 w-4 text-glacier" aria-hidden="true" />
            Mountain Weather Report
          </CardTitle>
          <CardDescription>
            Multi-model NWP consensus, learned SLR, and live SNOTEL summary
          </CardDescription>
        </div>
        <Badge variant="outline" className="self-start text-xs tabular-nums">
          {forecast.briefing.modelAgreementPct}% consensus
        </Badge>
      </CardHeader>

      <CardContent className="px-0 pb-0">
        <div className="grid divide-y divide-border/70 border-t border-border/70 md:grid-cols-3 md:divide-x md:divide-y-0">
          <div className="space-y-2 p-5 sm:px-6 sm:py-5">
            <div className="flex items-center gap-1.5 text-xs font-semibold text-ink">
              <Snowflake className="h-3.5 w-3.5 text-glacier" aria-hidden="true" />
              <span>Short-Term (0–48h)</span>
            </div>
            <p className="text-[13px] leading-relaxed text-ink-secondary tabular-nums">
              Expect {formatSnowRange(band.snow48h, unit)} at{" "}
              {formatElevation(band.elevationM, unit)} ({formatSnow(base.snow48h.p50Cm, unit)} base
              to {formatSnow(summit.snow48h.p50Cm, unit)} summit). Best window:{" "}
              {forecast.briefing.bestWindow}, with {snowLineRelation} (snow line ~
              {formatElevation(snowLineM, unit)}).{" "}
              {formatBriefingSnowQualityNote(
                band,
                snowLineM,
                forecast.briefing.windHoldRisk,
                unit,
                {
                  includeSnowLine: false,
                },
              )}
            </p>
          </div>

          <div className="space-y-2 p-5 sm:px-6 sm:py-5">
            <div className="flex items-center gap-1.5 text-xs font-semibold text-ink">
              <CalendarRange className="h-3.5 w-3.5 text-powder" aria-hidden="true" />
              <span>Extended Outlook (Days 3–7)</span>
            </div>
            <p className="text-[13px] leading-relaxed text-ink-secondary tabular-nums">
              Days 3–7 add roughly {formatSnow(extendedSnowCm, unit)} of additional accumulation
              {bestExtendedDay && bestExtendedDay.snow.p50Cm >= 2
                ? `, peaking ${bestExtendedDay.dayName} (${formatSnow(bestExtendedDay.snow.p50Cm, unit)})`
                : ""}
              .{" "}
              {topModel && lowModel
                ? `48h model spread spans ${lowModel.displayName} (${formatSnow(lowModel.snow48hCm, unit)}) to ${topModel.displayName} (${formatSnow(topModel.snow48hCm, unit)}).`
                : "Multi-model guidance remains aligned."}
            </p>
          </div>

          <div className="space-y-2 p-5 sm:px-6 sm:py-5">
            <div className="flex items-center gap-1.5 text-xs font-semibold text-ink">
              <Compass className="h-3.5 w-3.5 text-alpine" aria-hidden="true" />
              <span>Snowpack &amp; Advisories</span>
            </div>
            <p className="text-[13px] leading-relaxed text-ink-secondary tabular-nums">
              {primaryStation
                ? `${primaryStation.stationName} (${formatElevation(primaryStation.elevationM, unit)}) reports ${formatSnow(primaryStation.snowDepthCm, unit)} settled depth (${formatSwe(primaryStation.sweMm, unit)} SWE) with ${formatSnow(primaryStation.snow24hCm, unit)} in the past 24h.`
                : "No automated SNOTEL station linked; tracking satellite and NWP snowpack estimates."}
              {alerts.length > 0
                ? ` Active advisory: ${alerts[0]?.event} — ${alerts[0]?.headline}.`
                : " No active NWS winter weather advisories."}
            </p>
          </div>
        </div>
      </CardContent>
    </Card>
  );
}
