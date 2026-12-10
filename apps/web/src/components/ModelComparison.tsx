import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { type UnitSystem, formatSnow } from "@/lib/units";
import { cn } from "@/lib/utils";
import type { ModelBreakdown } from "@cirque/contracts";
import { useState } from "react";

export interface ModelComparisonProps {
  models: ModelBreakdown[];
  unit: UnitSystem;
}

type HorizonKey = "24h" | "48h" | "7d";

function getHorizonValue(model: ModelBreakdown, horizon: HorizonKey): number {
  if (horizon === "24h") return model.snow24hCm;
  if (horizon === "48h") return model.snow48hCm;
  return model.snow7dCm;
}

export function ModelComparison({ models, unit }: ModelComparisonProps) {
  const [horizon, setHorizon] = useState<HorizonKey>("48h");
  const maxVal = Math.max(1, ...models.map((m) => getHorizonValue(m, horizon)));

  return (
    <Card>
      <CardHeader className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <CardTitle>Multi-Model Consensus</CardTitle>
          <CardDescription>
            Dynamic skill-weighted ensemble vs individual open NWP models
          </CardDescription>
        </div>
        <Tabs value={horizon} onValueChange={(v) => setHorizon(v as HorizonKey)}>
          <TabsList>
            <TabsTrigger value="24h">24h</TabsTrigger>
            <TabsTrigger value="48h">48h</TabsTrigger>
            <TabsTrigger value="7d">7d</TabsTrigger>
          </TabsList>
        </Tabs>
      </CardHeader>

      <CardContent className="space-y-4">
        <div className="space-y-3">
          {models.map((model) => {
            const isConsensus = model.modelId.includes("cirque");
            const valCm = getHorizonValue(model, horizon);
            const pct = Math.min(100, Math.max(3, (valCm / maxVal) * 100));

            return (
              <div
                key={model.modelId}
                className={cn(
                  "rounded-xl border p-3.5 transition-colors",
                  isConsensus
                    ? "border-glacier/35 bg-glacier-soft/45"
                    : "border-border bg-surface-subtle/40",
                )}
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <span className="text-sm font-semibold text-ink">{model.displayName}</span>
                    {isConsensus ? (
                      <Badge variant="glacier">Ensemble</Badge>
                    ) : (
                      <Badge variant="outline" className="tabular-nums">
                        {Math.round(model.weight * 100)}% weight
                      </Badge>
                    )}
                    <span className="text-xs text-ink-muted tabular-nums">
                      {model.resolutionKm} km
                    </span>
                  </div>

                  <div className="flex items-center gap-4 text-xs tabular-nums">
                    <span className="text-ink-muted">
                      24h:{" "}
                      <strong className="font-medium text-ink">
                        {formatSnow(model.snow24hCm, unit)}
                      </strong>
                    </span>
                    <span className="text-ink-muted">
                      48h:{" "}
                      <strong className="font-medium text-ink">
                        {formatSnow(model.snow48hCm, unit)}
                      </strong>
                    </span>
                    <span className="text-ink-muted">
                      7d:{" "}
                      <strong className="font-medium text-ink">
                        {formatSnow(model.snow7dCm, unit)}
                      </strong>
                    </span>
                  </div>
                </div>

                <div className="mt-2.5 flex items-center gap-3">
                  <div className="h-2 flex-1 overflow-hidden rounded-full bg-surface-subtle">
                    <div
                      className={cn(
                        "h-full rounded-full transition-all",
                        isConsensus ? "bg-glacier" : "bg-ink-muted/55",
                      )}
                      style={{ width: `${pct}%` }}
                    />
                  </div>
                  <span className="w-16 text-right text-sm font-semibold text-ink tabular-nums">
                    {formatSnow(valCm, unit)}
                  </span>
                </div>
              </div>
            );
          })}
        </div>
      </CardContent>
    </Card>
  );
}
