import { ModelComparison } from "@/components/model-comparison";
import { SnowfallChart } from "@/components/snowfall-chart";
import {
  PhysicsTelemetryPanel,
  SnowpackTelemetryPanel,
  WindTelemetryPanel,
} from "@/components/telemetry-panels";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import type { AlertsSource } from "@/lib/data-source";
import { computeTelemetryWindowStats } from "@/lib/forecast-shell-utils";
import type { ForecastHorizon } from "@/lib/hourly";
import {
  type TelemetryGlanceItem,
  type TelemetryGlanceTone,
  type TelemetryTabKey,
  buildTelemetryGlance,
} from "@/lib/telemetry-summary";
import type { UnitSystem } from "@/lib/units";
import { cn } from "@/lib/utils";
import type {
  BandForecast,
  ElevationBandKey,
  ForecastResponse,
  ObservationsResponse,
} from "@cirque/contracts";
import { memo, useMemo, useState } from "react";

const MemoModelComparison = memo(ModelComparison);
const MemoSnowfallChart = memo(SnowfallChart);

export interface ForecastTelemetryTabsProps {
  forecast: ForecastResponse;
  band: BandForecast;
  selectedBand: ElevationBandKey;
  unit: UnitSystem;
  observations?: ObservationsResponse;
  observationsLoading: boolean;
  observationsError?: boolean;
  onRetryObservations?: () => void;
  alerts: AlertsSource;
  now: number | null;
  onRetryAlerts?: () => void;
  horizon: ForecastHorizon;
  onHorizonChange: (horizon: ForecastHorizon) => void;
}

const GLANCE_DOT_TONE: Record<TelemetryGlanceTone, string> = {
  default: "bg-ink-muted",
  glacier: "bg-glacier",
  alpine: "bg-alpine",
  amber: "bg-amber",
  rose: "bg-rose",
};

const TelemetryGlanceStrip = memo(function TelemetryGlanceStrip({
  items,
  activeTab,
  onSelectTab,
}: {
  items: readonly TelemetryGlanceItem[];
  activeTab: TelemetryTabKey;
  onSelectTab: (tab: TelemetryTabKey) => void;
}) {
  return (
    <div
      data-testid="telemetry-glance-strip"
      className="grid grid-cols-2 gap-2 border-b border-border/70 bg-surface-subtle/30 px-5 py-3 sm:px-6 lg:grid-cols-4"
    >
      {items.map((item) => {
        const isActive = item.tab === activeTab;
        return (
          <button
            key={item.tab}
            type="button"
            aria-pressed={isActive}
            onClick={() => onSelectTab(item.tab)}
            className={cn(
              "flex min-w-0 cursor-pointer flex-col items-start rounded-xl border px-3 py-2 text-left transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-glacier",
              isActive
                ? "border-glacier/50 bg-glacier-soft/60"
                : "border-border/70 bg-surface hover:border-border-strong hover:bg-surface-subtle/60",
            )}
          >
            <span className="inline-flex items-center gap-1.5 text-[11px] font-medium text-ink-muted">
              <span
                aria-hidden="true"
                className={cn("h-1.5 w-1.5 shrink-0 rounded-full", GLANCE_DOT_TONE[item.tone])}
              />
              <span>{item.label}</span>
            </span>
            <span className="mt-0.5 w-full truncate text-xs font-semibold text-ink tabular-nums">
              {item.primary}
            </span>
            <span className="w-full truncate text-[11px] text-ink-secondary tabular-nums">
              {item.secondary}
            </span>
          </button>
        );
      })}
    </div>
  );
});

const TELEMETRY_TABS: ReadonlyArray<{
  value: TelemetryTabKey;
  label: string;
  description: string;
}> = [
  {
    value: "models",
    label: "Model Spread",
    description: "HRRR, ECMWF, NBM, GFS, GEM and ICON spread alongside calibrated p10–p90 trajectory",
  },
  {
    value: "snowpack",
    label: "Snowpack & SNOTEL",
    description: "Automated NRCS ground-truth stations, SWE density, and extended 7-day accumulation",
  },
  {
    value: "wind",
    label: "Wind & Advisories",
    description: "48h ridge gusts, storm-slab loading checks, and active winter weather advisories",
  },
  {
    value: "physics",
    label: "Upper-Air Physics",
    description: "Freezing level, snow line, wind chill, and base-to-summit orographic crystal ratios",
  },
];

export const ForecastTelemetryTabs = memo(function ForecastTelemetryTabs({
  forecast,
  band,
  selectedBand,
  unit,
  observations,
  observationsLoading,
  observationsError = false,
  onRetryObservations,
  alerts,
  now,
  onRetryAlerts,
  horizon,
  onHorizonChange,
}: ForecastTelemetryTabsProps) {
  const [activeTab, setActiveTab] = useState<TelemetryTabKey>("models");
  const activeTabMeta = TELEMETRY_TABS.find((t) => t.value === activeTab) ?? TELEMETRY_TABS[0];

  const { totalSwe48hMm, peakGust48hKph, minFreezeM, maxFreezeM } = useMemo(
    () => computeTelemetryWindowStats(band),
    [band],
  );

  const glanceItems = useMemo(
    () =>
      buildTelemetryGlance({
        forecast,
        band,
        unit,
        observations,
        observationsLoading,
        observationsError,
        alerts,
        totalSwe48hMm,
        peakGust48hKph,
      }),
    [
      alerts,
      band,
      forecast,
      observations,
      observationsError,
      observationsLoading,
      peakGust48hKph,
      totalSwe48hMm,
      unit,
    ],
  );

  return (
    <Card className="rounded-3xl">
      <Tabs value={activeTab} onValueChange={(v) => setActiveTab(v as TelemetryTabKey)}>
        <CardHeader className="flex flex-col gap-4 border-b border-border/70 pb-5 lg:flex-row lg:items-start lg:justify-between">
          <div className="min-w-0 flex-1">
            <CardTitle>Meteorological Telemetry</CardTitle>
            <CardDescription>{activeTabMeta.description}</CardDescription>
          </div>

          <TabsList className="grid w-full shrink-0 grid-cols-2 gap-1 rounded-2xl p-1 sm:grid-cols-4 lg:inline-flex lg:w-fit lg:rounded-full">
            {TELEMETRY_TABS.map((tab) => (
              <TabsTrigger
                key={tab.value}
                value={tab.value}
                className="rounded-xl px-3 py-1.5 text-xs font-medium sm:rounded-full sm:px-3.5"
              >
                {tab.label}
              </TabsTrigger>
            ))}
          </TabsList>
        </CardHeader>

        <TelemetryGlanceStrip
          items={glanceItems}
          activeTab={activeTab}
          onSelectTab={setActiveTab}
        />

        <CardContent className="pt-6">
          <TabsContent value="models" className="space-y-8">
            <MemoModelComparison models={forecast.models} unit={unit} embedded />
            <div className="border-t border-border/70 pt-6">
              <MemoSnowfallChart
                band={band}
                timezone={forecast.timezone}
                unit={unit}
                embedded
                horizon={horizon}
                onHorizonChange={onHorizonChange}
              />
            </div>
          </TabsContent>

          <TabsContent value="snowpack">
            <SnowpackTelemetryPanel
              forecast={forecast}
              band={band}
              unit={unit}
              observations={observations}
              observationsLoading={observationsLoading}
              observationsError={observationsError}
              onRetryObservations={onRetryObservations}
              now={now}
              totalSwe48hMm={totalSwe48hMm}
            />
          </TabsContent>

          <TabsContent value="wind">
            <WindTelemetryPanel
              forecast={forecast}
              band={band}
              unit={unit}
              alerts={alerts}
              now={now}
              onRetryAlerts={onRetryAlerts}
              peakGust48hKph={peakGust48hKph}
            />
          </TabsContent>

          <TabsContent value="physics">
            <PhysicsTelemetryPanel
              forecast={forecast}
              band={band}
              selectedBand={selectedBand}
              unit={unit}
              minFreezeM={minFreezeM}
              maxFreezeM={maxFreezeM}
            />
          </TabsContent>
        </CardContent>
      </Tabs>
    </Card>
  );
});
