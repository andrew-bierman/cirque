import { ModelComparison } from "@/components/model-comparison";
import { SnowfallChart } from "@/components/snowfall-chart";
import {
  type AlertsStatus,
  PhysicsTelemetryPanel,
  SnowpackTelemetryPanel,
  WindTelemetryPanel,
} from "@/components/telemetry-panels";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import type { ForecastHorizon } from "@/lib/hourly";
import type { UnitSystem } from "@/lib/units";
import type {
  BandForecast,
  ElevationBandKey,
  ForecastResponse,
  ObservationsResponse,
  WeatherAlert,
} from "@cirque/contracts";
import { useMemo, useState } from "react";

export interface ForecastTelemetryTabsProps {
  forecast: ForecastResponse;
  band: BandForecast;
  selectedBand: ElevationBandKey;
  unit: UnitSystem;
  observations?: ObservationsResponse;
  observationsLoading: boolean;
  observationsError?: boolean;
  onRetryObservations?: () => void;
  alerts: WeatherAlert[];
  alertsStatus?: AlertsStatus;
  onRetryAlerts?: () => void;
  horizon: ForecastHorizon;
  onHorizonChange: (horizon: ForecastHorizon) => void;
}

type TelemetryTabKey = "models" | "snowpack" | "wind" | "physics";

const TELEMETRY_TABS: ReadonlyArray<{
  value: TelemetryTabKey;
  label: string;
  description: string;
}> = [
  {
    value: "models",
    label: "Model Spread",
    description: "HRRR, ECMWF, NBM, and GFS spread alongside calibrated p10–p90 trajectory",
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

export function ForecastTelemetryTabs({
  forecast,
  band,
  selectedBand,
  unit,
  observations,
  observationsLoading,
  observationsError = false,
  onRetryObservations,
  alerts,
  alertsStatus = "ok",
  onRetryAlerts,
  horizon,
  onHorizonChange,
}: ForecastTelemetryTabsProps) {
  const [activeTab, setActiveTab] = useState<TelemetryTabKey>("models");
  const activeTabMeta = TELEMETRY_TABS.find((t) => t.value === activeTab) ?? TELEMETRY_TABS[0];

  const { totalSwe48hMm, peakGust48hKph, minFreezeM, maxFreezeM } = useMemo(() => {
    const hourly48h = band.hourly.slice(0, 48);
    if (hourly48h.length === 0) {
      return {
        totalSwe48hMm: 0,
        peakGust48hKph: band.currentWindKph,
        minFreezeM: band.elevationM,
        maxFreezeM: band.elevationM,
      };
    }
    let sweSum = 0;
    let maxGust = band.currentWindKph;
    let minFreeze = hourly48h[0].freezingLevelM;
    let maxFreeze = hourly48h[0].freezingLevelM;
    for (const h of hourly48h) {
      sweSum += h.precipMm;
      if (h.windGustKph > maxGust) maxGust = h.windGustKph;
      if (h.freezingLevelM < minFreeze) minFreeze = h.freezingLevelM;
      if (h.freezingLevelM > maxFreeze) maxFreeze = h.freezingLevelM;
    }
    return {
      totalSwe48hMm: sweSum,
      peakGust48hKph: maxGust,
      minFreezeM: minFreeze,
      maxFreezeM: maxFreeze,
    };
  }, [band.currentWindKph, band.elevationM, band.hourly]);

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

        <CardContent className="pt-6">
          <TabsContent value="models" className="space-y-8">
            <ModelComparison models={forecast.models} unit={unit} embedded />
            <div className="border-t border-border/70 pt-6">
              <SnowfallChart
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
              totalSwe48hMm={totalSwe48hMm}
            />
          </TabsContent>

          <TabsContent value="wind">
            <WindTelemetryPanel
              forecast={forecast}
              band={band}
              unit={unit}
              alerts={alerts}
              alertsStatus={alertsStatus}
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
}
