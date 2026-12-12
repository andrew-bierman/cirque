import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { type UnitSystem, cmToIn, elevationUnitLabel, mToFt, snowUnitLabel } from "@/lib/units";
import type { BandForecast } from "@cirque/contracts";
import { useMemo, useState } from "react";
import {
  Area,
  Bar,
  CartesianGrid,
  ComposedChart,
  Line,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";

export interface SnowfallChartProps {
  band: BandForecast;
  timezone: string;
  unit: UnitSystem;
  embedded?: boolean;
}

type ChartWindow = "hourly" | "daily";

interface ChartDatum {
  label: string;
  p10: number;
  p50: number;
  p90: number;
  spread: number;
  snowLine: number;
}

function roundMetric(n: number, decimals = 1): number {
  const factor = 10 ** decimals;
  return Math.round(n * factor) / factor;
}

export function SnowfallChart({ band, timezone, unit, embedded = false }: SnowfallChartProps) {
  const [windowMode, setWindowMode] = useState<ChartWindow>("hourly");
  const snowLabel = snowUnitLabel(unit);
  const elevLabel = elevationUnitLabel(unit);

  const bandElevation = useMemo(() => {
    return unit === "imperial" ? Math.round(band.elevationFt) : Math.round(band.elevationM);
  }, [band.elevationFt, band.elevationM, unit]);

  const data: ChartDatum[] = useMemo(() => {
    const convertSnow = (cm: number) =>
      roundMetric(unit === "imperial" ? cmToIn(cm) : cm, unit === "imperial" ? 2 : 1);
    const convertElev = (m: number) => Math.round(unit === "imperial" ? mToFt(m) : m);

    if (windowMode === "hourly") {
      return band.hourly.slice(0, 36).map((h, idx) => {
        const p10 = convertSnow(h.snowP10Cm);
        const p50 = convertSnow(h.snowfallCm);
        const p90 = convertSnow(h.snowP90Cm);
        let label = `${idx}h`;
        try {
          label = new Intl.DateTimeFormat("en-US", {
            weekday: "short",
            hour: "numeric",
            timeZone: timezone,
          }).format(new Date(h.time));
        } catch {
          // Keep fallback index label.
        }
        return {
          label,
          p10,
          p50,
          p90,
          spread: roundMetric(Math.max(0, p90 - p10), 2),
          snowLine: convertElev(h.snowLineM),
        };
      });
    }

    return band.daily.map((d) => {
      const p10 = convertSnow(d.snow.p10Cm);
      const p50 = convertSnow(d.snow.p50Cm);
      const p90 = convertSnow(d.snow.p90Cm);
      return {
        label: d.dayName,
        p10,
        p50,
        p90,
        spread: roundMetric(Math.max(0, p90 - p10), 2),
        snowLine: convertElev((d.snowLineMinM + d.snowLineMaxM) / 2),
      };
    });
  }, [band.daily, band.hourly, timezone, unit, windowMode]);

  const windowTabs = (
    <Tabs value={windowMode} onValueChange={(v) => setWindowMode(v as ChartWindow)}>
      <TabsList>
        <TabsTrigger value="hourly">36h Hourly</TabsTrigger>
        <TabsTrigger value="daily">{band.daily.length}d Daily</TabsTrigger>
      </TabsList>
    </Tabs>
  );

  const chartBody = (
    <>
      {embedded && (
        <div className="mb-4 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <h3 className="text-sm font-semibold text-ink">
              Calibrated Ensemble Trajectory ({snowLabel})
            </h3>
            <p className="text-xs text-ink-muted">
              Expected p50 with calibrated p10–p90 envelope and snow line ({elevLabel})
            </p>
          </div>
          {windowTabs}
        </div>
      )}

      <div className="min-h-[260px] w-full flex-1">
        <ResponsiveContainer width="100%" height={260}>
          <ComposedChart data={data} margin={{ top: 10, right: 12, left: -12, bottom: 0 }}>
            <defs>
              <linearGradient id="cirqueUncertainty" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor="var(--cirque-glacier)" stopOpacity={0.28} />
                <stop offset="100%" stopColor="var(--cirque-glacier)" stopOpacity={0.04} />
              </linearGradient>
            </defs>
            <CartesianGrid stroke="var(--cirque-border)" strokeDasharray="3 3" vertical={false} />
            <XAxis
              dataKey="label"
              tick={{ fontSize: 11, fill: "var(--cirque-ink-muted)" }}
              axisLine={false}
              tickLine={false}
              minTickGap={22}
            />
            <YAxis
              yAxisId="snow"
              tick={{ fontSize: 11, fill: "var(--cirque-ink-muted)" }}
              axisLine={false}
              tickLine={false}
              unit={unit === "imperial" ? '"' : " cm"}
            />
            <YAxis
              yAxisId="elev"
              orientation="right"
              tick={{ fontSize: 11, fill: "var(--cirque-ink-muted)" }}
              axisLine={false}
              tickLine={false}
              domain={["dataMin - 400", "dataMax + 400"]}
              hide={false}
              width={58}
              tickFormatter={(v: number) => `${v.toLocaleString()} ${elevLabel}`}
            />
            <Tooltip
              contentStyle={{
                backgroundColor: "var(--cirque-surface-elevated)",
                border: "1px solid var(--cirque-border-strong)",
                borderRadius: "12px",
                fontSize: "12px",
                color: "var(--cirque-ink)",
              }}
              formatter={(value, name, item) => {
                const payload = item?.payload as ChartDatum | undefined;
                if (name === "p50" && payload) {
                  return [
                    `${payload.p50} ${snowLabel} (p10–p90: ${payload.p10}–${payload.p90} ${snowLabel})`,
                    "Expected Snow",
                  ];
                }
                if (name === "snowLine") {
                  return [`${Number(value).toLocaleString()} ${elevLabel}`, "Snow Line"];
                }
                return null;
              }}
            />
            <Area
              yAxisId="snow"
              type="monotone"
              dataKey="p10"
              stackId="range"
              stroke="none"
              fill="transparent"
              isAnimationActive={false}
            />
            <Area
              yAxisId="snow"
              type="monotone"
              dataKey="spread"
              stackId="range"
              stroke="none"
              fill="url(#cirqueUncertainty)"
              isAnimationActive={false}
            />
            <Bar
              yAxisId="snow"
              dataKey="p50"
              fill="var(--cirque-glacier)"
              radius={[4, 4, 0, 0]}
              maxBarSize={26}
            />
            <Line
              yAxisId="elev"
              type="monotone"
              dataKey="snowLine"
              stroke="var(--cirque-alpine)"
              strokeWidth={2}
              dot={false}
              activeDot={{ r: 4 }}
            />
            <ReferenceLine
              yAxisId="elev"
              y={bandElevation}
              stroke="var(--cirque-ink-muted)"
              strokeDasharray="4 4"
              strokeOpacity={0.55}
            />
          </ComposedChart>
        </ResponsiveContainer>
      </div>

      <div className="mt-3 flex flex-wrap items-center gap-5 border-t border-border pt-3 text-xs text-ink-muted">
        <span className="inline-flex items-center gap-2">
          <span className="h-2.5 w-2.5 rounded-xs bg-glacier" />
          Expected p50 ({snowLabel})
        </span>
        <span className="inline-flex items-center gap-2">
          <span className="h-2.5 w-4 rounded-xs bg-glacier/25" />
          Calibrated p10–p90 range
        </span>
        <span className="inline-flex items-center gap-2">
          <span className="h-0.5 w-4 bg-alpine" />
          Snow line ({elevLabel})
        </span>
        <span className="inline-flex items-center gap-2">
          <span className="h-0.5 w-4 border-t border-dashed border-ink-muted" />
          Selected elevation ({bandElevation.toLocaleString()} {elevLabel})
        </span>
      </div>
    </>
  );

  if (embedded) {
    return chartBody;
  }

  return (
    <Card className="flex h-full flex-col">
      <CardHeader className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <CardTitle>Snowfall &amp; Snow-Line Trajectory</CardTitle>
          <CardDescription>
            Expected p50 ({snowLabel}) with calibrated p10–p90 envelope and snow line ({elevLabel})
          </CardDescription>
        </div>

        {windowTabs}
      </CardHeader>

      <CardContent className="flex flex-1 flex-col justify-between">
        {chartBody}
      </CardContent>
    </Card>
  );
}
