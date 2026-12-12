import { Badge, type BadgeVariant } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "@/components/ui/card";
import { cn } from "@/lib/utils";
import { Link } from "@tanstack/react-router";
import { ArrowRight } from "lucide-react";

export interface MlHoldoutEntry {
  id: string;
  modelName: string;
  tag: string;
  tagVariant: BadgeVariant;
  isBaseline?: boolean;
  maeCm: number;
  crpsCm: number;
  coverage80Pct?: number;
  brier12In?: number;
  bestMetric: "mae" | "crps" | "coverage" | null;
}

export const ML_HOLDOUT_LEADERBOARD: ReadonlyArray<MlHoldoutEntry> = [
  {
    id: "pytorch-quantile-mlp",
    modelName: "Cirque PyTorch Quantile MLP (L4 GPU)",
    tag: "Best CRPS",
    tagVariant: "glacier",
    maeCm: 4.61,
    crpsCm: 2.9,
    coverage80Pct: 76.5,
    bestMetric: "crps",
  },
  {
    id: "catboost-multiquantile",
    modelName: "Cirque CatBoost MultiQuantile",
    tag: "Best MAE",
    tagVariant: "alpine",
    maeCm: 4.38,
    crpsCm: 3.34,
    brier12In: 0.0303,
    bestMetric: "mae",
  },
  {
    id: "edgemodel-v3",
    modelName: "Cirque EdgeModelV3 (LGBM+Conformal)",
    tag: "Best 80% Cov",
    tagVariant: "glacier",
    maeCm: 4.53,
    crpsCm: 3.34,
    coverage80Pct: 78.4,
    bestMetric: "coverage",
  },
  {
    id: "era5-land-raw",
    modelName: "ERA5-Land Snowfall (raw baseline)",
    tag: "Raw Baseline",
    tagVariant: "outline",
    isBaseline: true,
    maeCm: 5.97,
    crpsCm: 5.35,
    coverage80Pct: 14.4,
    bestMetric: null,
  },
];

export interface MlHoldoutLeaderboardProps {
  variant?: "compact" | "full";
  showAccuracyLink?: boolean;
  className?: string;
}

/** Displays the 10-winter 2024–25 chronological holdout leaderboard vs raw ERA5-Land. */
export function MlHoldoutLeaderboard({
  variant = "compact",
  showAccuracyLink = false,
  className,
}: MlHoldoutLeaderboardProps) {
  return (
    <Card className={className}>
      <CardHeader className="flex flex-row flex-wrap items-start justify-between gap-2 pb-3">
        <div className="space-y-1">
          <CardTitle>Cirque ML Holdout Leaderboard</CardTitle>
          <CardDescription>
            10-winter benchmark · 2024–25 chronological holdout vs raw ERA5-Land
          </CardDescription>
        </div>
        <Badge variant="alpine" className="shrink-0 tabular-nums">
          2024–25 Holdout
        </Badge>
      </CardHeader>

      <CardContent className="px-0 pb-2">
        {variant === "full" && (
          <div className="hidden overflow-x-auto sm:block">
            <table className="w-full min-w-[680px] border-collapse text-left text-sm">
              <thead>
                <tr className="border-y border-border bg-surface-subtle/50 text-xs font-medium text-ink-secondary">
                  <th scope="col" className="py-3 pr-3 pl-6">
                    Model
                  </th>
                  <th scope="col" className="px-3 py-3 text-right">
                    Holdout MAE
                  </th>
                  <th scope="col" className="px-3 py-3 text-right">
                    CRPS
                  </th>
                  <th scope="col" className="px-3 py-3 text-right">
                    80% Cov
                  </th>
                  <th scope="col" className="py-3 pr-6 pl-3 text-right">
                    Brier 12&quot;
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {ML_HOLDOUT_LEADERBOARD.map((entry) => (
                  <tr
                    key={entry.id}
                    className={cn(
                      "transition-colors hover:bg-surface-subtle/40",
                      entry.isBaseline ? "bg-surface-subtle/35 text-ink-secondary" : "bg-glacier-soft/20",
                    )}
                  >
                    <td className="py-3.5 pr-3 pl-6">
                      <div className="flex flex-wrap items-center gap-2">
                        <span
                          className={cn(
                            "font-semibold",
                            entry.isBaseline ? "text-ink-secondary" : "text-ink",
                          )}
                        >
                          {entry.modelName}
                        </span>
                        <Badge variant={entry.tagVariant}>{entry.tag}</Badge>
                      </div>
                    </td>
                    <td
                      className={cn(
                        "px-3 py-3.5 text-right tabular-nums",
                        entry.bestMetric === "mae"
                          ? "font-semibold text-alpine"
                          : entry.isBaseline
                            ? "text-ink-secondary"
                            : "font-medium text-ink",
                      )}
                    >
                      {entry.maeCm.toFixed(2)} cm
                    </td>
                    <td
                      className={cn(
                        "px-3 py-3.5 text-right tabular-nums",
                        entry.bestMetric === "crps"
                          ? "font-semibold text-glacier"
                          : entry.isBaseline
                            ? "text-ink-secondary"
                            : "font-medium text-ink",
                      )}
                    >
                      {entry.crpsCm.toFixed(2)} cm
                    </td>
                    <td
                      className={cn(
                        "px-3 py-3.5 text-right tabular-nums",
                        entry.bestMetric === "coverage"
                          ? "font-semibold text-glacier"
                          : entry.isBaseline
                            ? "text-rose"
                            : "font-medium text-ink",
                      )}
                    >
                      {entry.coverage80Pct !== undefined ? `${entry.coverage80Pct.toFixed(1)}%` : "—"}
                    </td>
                    <td
                      className={cn(
                        "py-3.5 pr-6 pl-3 text-right tabular-nums",
                        entry.brier12In !== undefined
                          ? "font-semibold text-alpine"
                          : "text-ink-muted",
                      )}
                    >
                      {entry.brier12In !== undefined ? entry.brier12In.toFixed(4) : "—"}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <div
          className={cn(
            "divide-y divide-border border-t border-border",
            variant === "full" && "sm:hidden",
          )}
        >
            {ML_HOLDOUT_LEADERBOARD.map((entry) => {
              const thirdMetricLabel =
                entry.brier12In !== undefined ? 'Brier 12"' : "80% Cov";
              const thirdMetricValue =
                entry.brier12In !== undefined
                  ? entry.brier12In.toFixed(4)
                  : `${(entry.coverage80Pct ?? 0).toFixed(1)}%`;

              return (
                <div
                  key={entry.id}
                  className={cn(
                    "space-y-2 px-6 py-3.5 transition-colors",
                    entry.isBaseline ? "bg-surface-subtle/40" : "hover:bg-surface-subtle/35",
                  )}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span
                      className={cn(
                        "text-xs font-semibold tracking-tight sm:text-sm",
                        entry.isBaseline ? "text-ink-secondary" : "text-ink",
                      )}
                    >
                      {entry.modelName}
                    </span>
                    <Badge variant={entry.tagVariant} className="text-[11px]">
                      {entry.tag}
                    </Badge>
                  </div>

                  <dl className="grid grid-cols-3 gap-2 text-xs tabular-nums">
                    <div>
                      <dt className="text-[11px] text-ink-muted">MAE</dt>
                      <dd
                        className={cn(
                          "font-semibold",
                          entry.bestMetric === "mae"
                            ? "text-alpine"
                            : entry.isBaseline
                              ? "text-ink-secondary"
                              : "text-ink",
                        )}
                      >
                        {entry.maeCm.toFixed(2)} cm
                      </dd>
                    </div>
                    <div>
                      <dt className="text-[11px] text-ink-muted">CRPS</dt>
                      <dd
                        className={cn(
                          "font-semibold",
                          entry.bestMetric === "crps"
                            ? "text-glacier"
                            : entry.isBaseline
                              ? "text-ink-secondary"
                              : "text-ink",
                        )}
                      >
                        {entry.crpsCm.toFixed(2)} cm
                      </dd>
                    </div>
                    <div>
                      <dt className="text-[11px] text-ink-muted">{thirdMetricLabel}</dt>
                      <dd
                        className={cn(
                          "font-semibold",
                          entry.bestMetric === "coverage"
                            ? "text-glacier"
                            : entry.brier12In !== undefined
                              ? "text-alpine"
                              : entry.isBaseline
                                ? "text-rose"
                                : "text-ink",
                        )}
                      >
                        {thirdMetricValue}
                      </dd>
                    </div>
                  </dl>
                </div>
              );
            })}
        </div>
      </CardContent>

      {showAccuracyLink && (
        <CardFooter className="justify-between gap-3">
          <span className="text-xs text-ink-muted">
            Chronological 10-winter SNOTEL out-of-sample split
          </span>
          <Link
            to="/accuracy"
            className="inline-flex items-center gap-1 text-xs font-medium text-glacier underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-glacier"
          >
            Full SNOTEL Scorecard
            <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
          </Link>
        </CardFooter>
      )}
    </Card>
  );
}
