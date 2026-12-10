import { AtmosphericChart } from "@/components/AtmosphericChart";
import { ElevationProfileChart } from "@/components/ElevationProfileChart";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import type { UnitSystem } from "@/lib/units";
import type { BandForecast, ElevationBandKey, ForecastResponse } from "@cirque/contracts";
import { useState } from "react";

export interface MountainTelemetrySectionProps {
  forecast: ForecastResponse;
  band: BandForecast;
  selectedBand: ElevationBandKey;
  unit: UnitSystem;
}

type TelemetryView = "atmosphere" | "elevation";

export function MountainTelemetrySection({
  forecast,
  band,
  selectedBand,
  unit,
}: MountainTelemetrySectionProps) {
  const [view, setView] = useState<TelemetryView>("atmosphere");

  return (
    <Card>
      <CardHeader className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <CardTitle>Mountain Telemetry</CardTitle>
          <CardDescription>
            {view === "atmosphere"
              ? "48h temperature, wind chill, ridge gusts, and freezing level"
              : "Base, mid, and summit snowfall gradient with 48h crystal density (SLR & SWE)"}
          </CardDescription>
        </div>

        <Tabs value={view} onValueChange={(v) => setView(v as TelemetryView)}>
          <TabsList className="rounded-full p-1">
            <TabsTrigger value="atmosphere" className="rounded-full px-3.5 py-1 text-xs font-medium">
              Atmosphere &amp; Wind
            </TabsTrigger>
            <TabsTrigger value="elevation" className="rounded-full px-3.5 py-1 text-xs font-medium">
              Elevation Profile
            </TabsTrigger>
          </TabsList>
        </Tabs>
      </CardHeader>

      <CardContent>
        {view === "atmosphere" ? (
          <AtmosphericChart band={band} timezone={forecast.timezone} unit={unit} embedded />
        ) : (
          <ElevationProfileChart
            forecast={forecast}
            selectedBand={selectedBand}
            unit={unit}
            embedded
          />
        )}
      </CardContent>
    </Card>
  );
}
