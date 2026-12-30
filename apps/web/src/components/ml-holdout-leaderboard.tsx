import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "@/components/ui/card";
import {
  HOLDOUT_SORT_OPTIONS,
  type HoldoutSortKey,
  computeBaselineImprovementPct,
  computeHoldoutBarWidthPct,
  sortHoldoutLeaderboard,
} from "@/lib/holdout-utils";
import { ML_HOLDOUT_LEADERBOARD, type MlHoldoutEntry } from "@/lib/ml-holdout-data";
import { type UnitSystem, cmToIn } from "@/lib/units";
import { cn } from "@/lib/utils";
import {
  CIRQUE_BENCHMARKS,
  CIRQUE_BENCHMARK_SUMMARY,
  CIRQUE_CONUS_MODEL_ID,
  CIRQUE_MODEL_DISPLAY_NAME,
} from "@cirque/contracts";
import { Link } from "@tanstack/react-router";
import { ArrowRight, CheckCircle2 } from "lucide-react";
import { memo, useMemo, useState } from "react";

const EN_US_NUMBER_FORMAT = new Intl.NumberFormat("en-US");
const RAW_HRRR_BASELINE = ML_HOLDOUT_LEADERBOARD.find((entry) => entry.isBaseline);
const MAX_CRPS_CM = ML_HOLDOUT_LEADERBOARD.reduce(
  (max, entry) => (entry.crpsCm > max ? entry.crpsCm : max),
  1,
);
const BASELINE_CRPS_CM = RAW_HRRR_BASELINE?.crpsCm ?? MAX_CRPS_CM;
const FORMATTED_TOTAL_HOLDOUT_STORMS_V3 = EN_US_NUMBER_FORMAT.format(
  CIRQUE_BENCHMARK_SUMMARY.totalHoldoutStormsV3,
);
const FORMATTED_TOTAL_STORM_ROWS = EN_US_NUMBER_FORMAT.format(
  CIRQUE_BENCHMARK_SUMMARY.totalStormRows,
);
const FORMATTED_CONUS_HOLDOUT_STORMS = EN_US_NUMBER_FORMAT.format(
  CIRQUE_BENCHMARKS.conus2026Unseen.holdoutStorms,
);

export interface MlHoldoutLeaderboardProps {
  variant?: "compact" | "full";
  showAccuracyLink?: boolean;
  unit?: UnitSystem;
  className?: string;
}

function formatHoldoutError(cm: number, unit: UnitSystem): string {
  if (unit === "imperial") {
    return `${cmToIn(cm).toFixed(2)}"`;
  }
  return `${cm.toFixed(2)} cm`;
}

type MetricGlossaryItem = { term: string; plain: string };

function buildMetricGlossary(unit: UnitSystem): readonly MetricGlossaryItem[] {
  const { conus2026Unseen } = CIRQUE_BENCHMARKS;
  const thresholdLabel = unit === "imperial" ? '12"+ (30 cm)' : '30 cm+ (12")';
  return [
    {
      term: "MAE (Average Miss)",
      plain:
        "How many inches or cm off our median forecast is on a typical storm. Lower is closer to the snow stake.",
    },
    {
      term: "CRPS (Range Accuracy)",
      plain:
        "Scores the entire p10–p90 snowfall range, not just one number — rewarding honest, sharp uncertainty.",
    },
    {
      term: "80% Conformal Coverage",
      plain:
        "How often the real storm total lands inside our predicted range on offline holdout storms. Live operational coverage is tracked separately in the Live Verification Ledger.",
    },
    {
      term: unit === "imperial" ? 'Brier 12" (Big-Storm Call)' : "Brier 30 cm (Big-Storm Call)",
      plain: `Probability accuracy for calling a ${thresholdLabel} powder day ahead of time. 0.000 is a perfect call.`,
    },
    {
      term: "SWE & SLR (Snow Density)",
      plain:
        "SWE is liquid water inside the storm; SLR is fluffiness (15:1 blower powder vs 7:1 wet cement).",
    },
    {
      term: "700 hPa DGZ (~10,000 ft)",
      plain: `Storm-cloud layer between -12°C and -18°C where snow crystals grow light flakes; distilled into ${conus2026Unseen.model} (${CIRQUE_CONUS_MODEL_ID}.json, < 5 ms).`,
    },
    {
      term: "Unseen 2025–26 Winter & NOAA NBM 2.5km",
      plain: `On unseen 2025–26 storms across ${conus2026Unseen.days} storm days (n = ${FORMATTED_CONUS_HOLDOUT_STORMS}), ${conus2026Unseen.model} reaches ${formatHoldoutError(conus2026Unseen.crpsCm, unit)} CRPS (${conus2026Unseen.heavyStormCovPct}% >=30 cm cov) vs operational NOAA NBM 2.5km (${formatHoldoutError(conus2026Unseen.noaaNbmCrpsCm, unit)} CRPS).`,
    },
    {
      term: "Statistical Baselines & DM Significance",
      plain: `Outperforms Censored-Normal EMOS (${formatHoldoutError(conus2026Unseen.emosCrpsCm, unit)} CRPS) and raw HRRR Kuchera (${formatHoldoutError(conus2026Unseen.hrrrKucheraCrpsCm, unit)} CRPS) on date-clustered Diebold–Mariano holdout tests.`,
    },
    {
      term: "SNOTEL SWE (WTEQ) vs. Depth (SNWD)",
      plain:
        "Snow pillows measure liquid mass (WTEQ) without ultrasonic settling noise; QC bounds enforce >= 2 mm SWE, >= 1.5 cm depth, and 3–30 SLR (median 8.57:1).",
    },
  ];
}

const METRIC_GLOSSARY_BY_UNIT: Record<UnitSystem, readonly MetricGlossaryItem[]> = {
  imperial: buildMetricGlossary("imperial"),
  metric: buildMetricGlossary("metric"),
};

const HoldoutFullDesktopTable = memo(function HoldoutFullDesktopTable({
  entries,
  maxCrpsCm,
  baselineCrpsCm,
  unit,
  brierHeaderLabel,
  brierSubLabel,
}: {
  entries: readonly MlHoldoutEntry[];
  maxCrpsCm: number;
  baselineCrpsCm: number;
  unit: UnitSystem;
  brierHeaderLabel: string;
  brierSubLabel: string;
}) {
  return (
    <div className="hidden overflow-x-auto sm:block">
      <table className="w-full min-w-[680px] border-collapse text-left text-sm">
        <thead>
          <tr className="border-y border-border bg-surface-subtle/50 text-xs font-medium text-ink-secondary">
            <th scope="col" className="py-3 pr-3 pl-6">
              Model
            </th>
            <th scope="col" className="px-3 py-3 text-right">
              <div>Holdout MAE</div>
              <div className="text-[11px] font-normal text-ink-muted">avg miss</div>
            </th>
            <th scope="col" className="px-3 py-3 text-right">
              <div>CRPS</div>
              <div className="text-[11px] font-normal text-ink-muted">range accuracy</div>
            </th>
            <th scope="col" className="px-3 py-3 text-right">
              <div>80% Cov</div>
              <div className="text-[11px] font-normal text-ink-muted">storms in range</div>
            </th>
            <th scope="col" className="py-3 pr-6 pl-3 text-right">
              <div>{brierHeaderLabel}</div>
              <div className="text-[11px] font-normal text-ink-muted">{brierSubLabel}</div>
            </th>
          </tr>
        </thead>
        <tbody className="divide-y divide-border">
          {entries.map((entry) => {
            const isBestMae = entry.bestMetric === "mae" || entry.bestMetric === "both";
            const isBestCrps = entry.bestMetric === "crps" || entry.bestMetric === "both";
            const barWidthPct = computeHoldoutBarWidthPct(entry.crpsCm, maxCrpsCm);
            const crpsGainPct = entry.isBaseline
              ? null
              : computeBaselineImprovementPct(entry.crpsCm, baselineCrpsCm);
            return (
              <tr
                key={entry.id}
                className={cn(
                  "transition-colors hover:bg-surface-subtle/40",
                  entry.isBaseline
                    ? "bg-surface-subtle/35 text-ink-secondary"
                    : "bg-glacier-soft/20",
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
                    isBestMae
                      ? "font-semibold text-alpine"
                      : entry.isBaseline
                        ? "text-ink-secondary"
                        : "font-medium text-ink",
                  )}
                >
                  {formatHoldoutError(entry.maeCm, unit)}
                </td>
                <td
                  className={cn(
                    "px-3 py-3.5 text-right tabular-nums",
                    isBestCrps
                      ? "font-semibold text-glacier"
                      : entry.isBaseline
                        ? "text-ink-secondary"
                        : "font-medium text-ink",
                  )}
                >
                  <div className="flex flex-col items-end gap-1">
                    <div className="flex items-center gap-1.5">
                      <span>{formatHoldoutError(entry.crpsCm, unit)}</span>
                      {crpsGainPct !== null && crpsGainPct > 0 && (
                        <span className="text-[11px] font-medium text-alpine">
                          -{crpsGainPct}%
                        </span>
                      )}
                    </div>
                    <div className="h-1.5 w-24 overflow-hidden rounded-full bg-surface-subtle">
                      <div
                        className={cn(
                          "h-full rounded-full",
                          entry.isBaseline ? "bg-ink-muted/45" : "bg-glacier",
                        )}
                        style={{ width: `${barWidthPct}%` }}
                      />
                    </div>
                  </div>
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
            );
          })}
        </tbody>
      </table>
    </div>
  );
});

/** Displays the canonical Cirque-3.0 chronological research holdout leaderboard. */
export const MlHoldoutLeaderboard = memo(function MlHoldoutLeaderboard({
  variant = "compact",
  showAccuracyLink = false,
  unit = "imperial",
  className,
}: MlHoldoutLeaderboardProps) {
  const [sortBy, setSortBy] = useState<HoldoutSortKey>("crps");
  const { conus2026Unseen, globalV4 } = CIRQUE_BENCHMARKS;
  const sortedEntries = useMemo(
    () =>
      variant === "full"
        ? sortHoldoutLeaderboard(ML_HOLDOUT_LEADERBOARD, sortBy)
        : ML_HOLDOUT_LEADERBOARD,
    [sortBy, variant],
  );
  const glossaryItems = METRIC_GLOSSARY_BY_UNIT[unit];
  const brierHeaderLabel = unit === "imperial" ? 'Brier 12"' : "Brier 30 cm";
  const brierSubLabel = unit === "imperial" ? '12"+ storm call' : "30 cm+ storm call";
  const brierCompactLabel =
    unit === "imperial" ? 'Brier 12" · 12"+ call' : "Brier 30 cm · 30 cm+ call";

  return (
    <Card className={className}>
      <CardHeader className="flex flex-row items-start justify-between gap-3 pb-3">
        <div className="min-w-0 flex-1 space-y-1">
          <CardTitle>Cirque ML Research Holdout Leaderboard</CardTitle>
          <CardDescription>
            {conus2026Unseen.stations} US SNOTEL &amp; {globalV4.stations} global stations ·{" "}
            {FORMATTED_TOTAL_HOLDOUT_STORMS_V3} unseen holdout storms ({FORMATTED_TOTAL_STORM_ROWS}{" "}
            total) vs raw 3km NOAA HRRR
          </CardDescription>
        </div>
        <Badge variant="alpine" className="shrink-0 tabular-nums">
          {CIRQUE_MODEL_DISPLAY_NAME} · Research Holdout
        </Badge>
      </CardHeader>

      <CardContent className="px-0 pb-2">
        <div
          data-testid="ml-plain-english-strip"
          className="mx-6 mb-3 flex items-start gap-2.5 rounded-xl border border-glacier/25 bg-glacier-soft/35 px-3.5 py-2.5 text-xs leading-relaxed text-ink-secondary"
        >
          <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-glacier" aria-hidden="true" />
          <p>
            <span className="font-semibold text-ink">
              Offline 2025–26 CONUS holdout: {formatHoldoutError(conus2026Unseen.maeCm, unit)} MAE (
              {formatHoldoutError(conus2026Unseen.crpsCm, unit)} CRPS)
            </span>
            {` vs ${formatHoldoutError(RAW_HRRR_BASELINE?.maeCm ?? 7.19, unit)} raw NOAA HRRR (${(conus2026Unseen.coverage80pct * 100).toFixed(1)}% storm-filtered holdout coverage; live operational coverage is tracked separately in the Live Verification Ledger).`}
          </p>
        </div>

        {variant === "full" && (
          <div className="mx-6 mb-3 flex flex-wrap items-center justify-between gap-2">
            <span className="text-xs text-ink-muted">Sort holdout benchmarks:</span>
            <div
              role="group"
              aria-label="Sort holdout leaderboard"
              className="flex flex-wrap items-center gap-1"
            >
              {HOLDOUT_SORT_OPTIONS.map((opt) => {
                const active = sortBy === opt.key;
                return (
                  <button
                    key={opt.key}
                    type="button"
                    aria-pressed={active}
                    onClick={() => setSortBy(opt.key)}
                    className={cn(
                      "cursor-pointer rounded-full border px-2.5 py-0.5 text-xs font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-glacier",
                      active
                        ? "border-glacier/50 bg-glacier-soft text-ink"
                        : "border-border bg-surface text-ink-muted hover:border-border-strong hover:text-ink",
                    )}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>
          </div>
        )}

        {variant === "full" && (
          <HoldoutFullDesktopTable
            entries={sortedEntries}
            maxCrpsCm={MAX_CRPS_CM}
            baselineCrpsCm={BASELINE_CRPS_CM}
            unit={unit}
            brierHeaderLabel={brierHeaderLabel}
            brierSubLabel={brierSubLabel}
          />
        )}
        <div
          className={cn(
            "divide-y divide-border border-t border-border",
            variant === "full" && "sm:hidden",
          )}
        >
          {sortedEntries.map((entry) => {
            const isBestMae = entry.bestMetric === "mae" || entry.bestMetric === "both";
            const isBestCrps = entry.bestMetric === "crps" || entry.bestMetric === "both";
            const thirdMetricLabel =
              entry.brier12In !== undefined ? brierCompactLabel : "80% Cov · in range";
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
                    <dt className="text-[11px] text-ink-muted">MAE · avg miss</dt>
                    <dd
                      className={cn(
                        "font-semibold",
                        isBestMae
                          ? "text-alpine"
                          : entry.isBaseline
                            ? "text-ink-secondary"
                            : "text-ink",
                      )}
                    >
                      {formatHoldoutError(entry.maeCm, unit)}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-[11px] text-ink-muted">CRPS · range</dt>
                    <dd
                      className={cn(
                        "font-semibold",
                        isBestCrps
                          ? "text-glacier"
                          : entry.isBaseline
                            ? "text-ink-secondary"
                            : "text-ink",
                      )}
                    >
                      {formatHoldoutError(entry.crpsCm, unit)}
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

        {variant === "full" && (
          <details className="mx-6 mt-3 rounded-xl border border-border bg-surface-subtle/40 px-3.5 py-2.5 text-xs">
            <summary className="cursor-pointer font-semibold text-ink">
              Reading the weather &amp; ML metrics
            </summary>
            <div className="mt-3 grid gap-2.5 sm:grid-cols-2">
              {glossaryItems.map((item) => (
                <div key={item.term} className="space-y-0.5">
                  <p className="font-semibold text-ink">{item.term}</p>
                  <p className="leading-relaxed text-ink-secondary">{item.plain}</p>
                </div>
              ))}
            </div>
            <div className="mt-3 flex flex-wrap items-center gap-4 border-t border-border/60 pt-2.5 text-ink-secondary">
              <Link
                to="/research"
                className="font-medium text-glacier underline-offset-4 hover:underline"
              >
                Read White Paper &amp; Engineering Overview
              </Link>
              <a
                href="https://huggingface.co/andrewbierman/cirque-1-edge"
                target="_blank"
                rel="noreferrer"
                className="font-medium text-glacier underline-offset-4 hover:underline"
              >
                Hugging Face Weights ({CIRQUE_MODEL_DISPLAY_NAME})
              </a>
            </div>
          </details>
        )}
      </CardContent>

      {showAccuracyLink && (
        <CardFooter className="justify-between gap-3">
          <span className="text-xs text-ink-muted">
            Chronological {FORMATTED_TOTAL_STORM_ROWS}-storm SNOTEL + ARCO-ERA5 research holdout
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
});
