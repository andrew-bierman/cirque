import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Select } from "@/components/ui/select";
import {
  buildResortNameBySlug,
  findUncheckedUnavailableNames,
} from "@/lib/accuracy-chart-metrics";
import {
  POWDER_ALERT_PRESETS,
  findMatchingPowderPreset,
  previewPowderAlertMatches,
} from "@/lib/powder-alert-presets";
import { usePrefetchResort } from "@/lib/prefetch-resort";
import { powderAlertRulesAtom } from "@/lib/store";
import { type UnitSystem, formatSnow } from "@/lib/units";
import { useIsHydrated } from "@/lib/use-hydrated";
import { cn } from "@/lib/utils";
import {
  type CompareResortItem,
  DEFAULT_POWDER_ALERT_SCORE,
  DEFAULT_POWDER_ALERT_SNOW_CM,
  MAX_POWDER_ALERT_RULES,
  type PowderAlertRule,
  type Resort,
  evaluatePowderAlerts,
} from "@cirque/contracts";
import { Link } from "@tanstack/react-router";
import { useAtom } from "jotai";
import { BellRing, Plus, Trash2 } from "lucide-react";
import { type FormEvent, memo, useMemo, useState } from "react";

const LIMIT_MESSAGE_ID = "powder-alerts-limit";
const NO_RULES: PowderAlertRule[] = [];

function AddPowderAlertForm({
  resorts,
  items,
  unit,
  onSave,
  onCancel,
}: {
  resorts: Resort[];
  items: CompareResortItem[];
  unit: UnitSystem;
  onSave: (rule: PowderAlertRule) => void;
  onCancel: () => void;
}) {
  const [resortSlug, setResortSlug] = useState("");
  const [minSnow24hCm, setMinSnow24hCm] = useState(DEFAULT_POWDER_ALERT_SNOW_CM);
  const [minPowderScore, setMinPowderScore] = useState(DEFAULT_POWDER_ALERT_SCORE);

  const activePresetId = findMatchingPowderPreset(minSnow24hCm, minPowderScore);
  const preview = useMemo(
    () =>
      previewPowderAlertMatches(items, {
        resortSlug: resortSlug || null,
        minSnow24hCm,
        minPowderScore,
      }),
    [items, minPowderScore, minSnow24hCm, resortSlug],
  );

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    onSave({
      id: crypto.randomUUID(),
      resortSlug: resortSlug || null,
      minSnow24hCm,
      minPowderScore,
      isEnabled: true,
    });
  };

  return (
    <form
      aria-label="New powder alert"
      onSubmit={handleSubmit}
      className="space-y-3 rounded-xl border border-border bg-surface-subtle/60 p-3"
    >
      <div className="space-y-1.5">
        <span className="block text-xs font-medium text-ink-secondary">Quick presets</span>
        <div className="flex flex-wrap gap-1.5" role="group" aria-label="Powder alert presets">
          {POWDER_ALERT_PRESETS.map((preset) => {
            const isActive = activePresetId === preset.id;
            return (
              <button
                key={preset.id}
                type="button"
                aria-pressed={isActive}
                onClick={() => {
                  setMinSnow24hCm(preset.minSnow24hCm);
                  setMinPowderScore(preset.minPowderScore);
                }}
                className={cn(
                  "inline-flex cursor-pointer items-center gap-1 rounded-full border px-2.5 py-1 text-xs font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-glacier",
                  isActive
                    ? "border-glacier bg-glacier-soft text-ink"
                    : "border-border bg-surface text-ink-secondary hover:border-border-strong hover:text-ink",
                )}
              >
                <span>{preset.label}</span>
                <span className="text-ink-muted tabular-nums">
                  {formatSnow(preset.minSnow24hCm, unit)}+
                </span>
              </button>
            );
          })}
        </div>
      </div>
      <label className="block space-y-1 text-xs font-medium text-ink-secondary">
        <span>Resort</span>
        <Select
          wrapperClassName="w-full"
          value={resortSlug}
          onChange={(event) => setResortSlug(event.target.value)}
        >
          <option value="">Any tracked resort</option>
          {resorts.map((resort) => (
            <option key={resort.slug} value={resort.slug}>
              {resort.name}
            </option>
          ))}
        </Select>
      </label>
      <label className="block space-y-1 text-xs font-medium text-ink-secondary">
        <span className="tabular-nums">Minimum 24h snow: {formatSnow(minSnow24hCm, unit)}</span>
        <input
          type="range"
          min={5}
          max={50}
          step={2.5}
          value={minSnow24hCm}
          aria-valuetext={formatSnow(minSnow24hCm, unit)}
          onChange={(event) => setMinSnow24hCm(Number(event.target.value))}
          className="block w-full accent-glacier max-sm:py-2.5"
        />
      </label>
      <label className="block space-y-1 text-xs font-medium text-ink-secondary">
        <span className="tabular-nums">Minimum powder score: {minPowderScore.toFixed(1)}</span>
        <input
          type="range"
          min={5}
          max={9.5}
          step={0.5}
          value={minPowderScore}
          onChange={(event) => setMinPowderScore(Number(event.target.value))}
          className="block w-full accent-glacier max-sm:py-2.5"
        />
      </label>
      {items.length > 0 && (
        <p
          data-testid="powder-alert-preview"
          className="rounded-lg border border-border/70 bg-surface px-2.5 py-1.5 text-xs text-ink-secondary tabular-nums"
        >
          {preview.count === 0
            ? "0 resorts match right now — will trigger on the next qualifying storm."
            : `Matches ${preview.count} ${preview.count === 1 ? "resort" : "resorts"} now: ${preview.sampleNames.join(", ")}${preview.remainingCount > 0 ? ` +${preview.remainingCount} more` : ""}`}
        </p>
      )}
      <div className="flex justify-end gap-2">
        <Button variant="ghost" size="sm" className="max-sm:h-11" onClick={onCancel}>
          Cancel
        </Button>
        <Button type="submit" variant="primary" size="sm" className="max-sm:h-11">
          Save alert
        </Button>
      </div>
    </form>
  );
}

export const PowderAlertsCard = memo(function PowderAlertsCard({
  resorts,
  items,
  unavailableResorts,
  unit,
}: {
  resorts: Resort[];
  items: CompareResortItem[];
  /** Resorts with no current forecast, which no rule can be checked against. */
  unavailableResorts: Resort[];
  unit: UnitSystem;
}) {
  const [storedRules, setRules] = useAtom(powderAlertRulesAtom);
  const [isAdding, setIsAdding] = useState(false);
  const prefetchResort = usePrefetchResort();
  const rules = useIsHydrated() ? storedRules : NO_RULES;
  const isAtLimit = rules.length >= MAX_POWDER_ALERT_RULES;
  const matches = useMemo(() => evaluatePowderAlerts(items, rules), [items, rules]);
  const resortNameBySlug = useMemo(() => buildResortNameBySlug(resorts), [resorts]);
  const uncheckedNames = useMemo(
    () => findUncheckedUnavailableNames(unavailableResorts, rules),
    [rules, unavailableResorts],
  );

  return (
    <Card data-testid="powder-alerts-card">
      <CardHeader className="flex-row items-start justify-between gap-3">
        <div className="min-w-0 space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <CardTitle>Powder Alerts</CardTitle>
            {matches.length > 0 && (
              <Badge variant="glacier" className="tabular-nums">
                {matches.length} active
              </Badge>
            )}
          </div>
          <CardDescription>
            Checked against mid-mountain forecasts while Cirque is open. Saved on this device.
          </CardDescription>
        </div>
        {!isAdding && (
          <Button
            variant="outline"
            size="sm"
            aria-disabled={isAtLimit || undefined}
            aria-describedby={isAtLimit ? LIMIT_MESSAGE_ID : undefined}
            className="shrink-0 max-sm:h-11 aria-disabled:cursor-not-allowed aria-disabled:opacity-50"
            onClick={() => {
              if (!isAtLimit) setIsAdding(true);
            }}
          >
            <Plus className="h-3.5 w-3.5" aria-hidden="true" />
            Add alert
          </Button>
        )}
      </CardHeader>
      <CardContent className="space-y-4">
        {isAtLimit && (
          <p id={LIMIT_MESSAGE_ID} className="text-xs text-ink-muted">
            Limit of {MAX_POWDER_ALERT_RULES} rules reached
          </p>
        )}
        {isAdding && (
          <AddPowderAlertForm
            resorts={resorts}
            items={items}
            unit={unit}
            onCancel={() => setIsAdding(false)}
            onSave={(rule) => {
              setRules((prev) => [...prev, rule]);
              setIsAdding(false);
            }}
          />
        )}

        {rules.length === 0 ? (
          <p className="text-xs text-ink-muted">
            No alerts yet. Add one to flag resorts that meet your snowfall and powder score.
          </p>
        ) : (
          <>
            {items.length === 0 ? (
              <p className="text-xs text-ink-muted">Forecasts are not available to check yet.</p>
            ) : matches.length === 0 ? (
              <p className="text-xs text-ink-muted">No forecasts meet your alerts right now.</p>
            ) : (
              <ul
                aria-label="Triggered powder alerts"
                className="max-h-72 divide-y divide-border overflow-y-auto rounded-xl border border-glacier/40 bg-glacier-soft/40"
              >
                {matches.map((item) => (
                  <li key={item.slug}>
                    <Link
                      to="/forecast/$slug"
                      params={{ slug: item.slug }}
                      onMouseEnter={() => prefetchResort(item.slug)}
                      onFocus={() => prefetchResort(item.slug)}
                      className="flex items-center justify-between gap-3 px-3 py-2 text-sm transition-colors hover:bg-surface-subtle/60 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-glacier"
                    >
                      <span className="flex min-w-0 items-center gap-2 font-medium text-ink">
                        <BellRing className="h-3.5 w-3.5 shrink-0 text-glacier" aria-hidden="true" />
                        <span className="truncate">{item.name}</span>
                      </span>
                      <span className="shrink-0 text-xs text-ink-secondary tabular-nums">
                        {formatSnow(item.snow24h.p50Cm, unit)} / 24h · {item.powderScore.toFixed(1)}
                      </span>
                    </Link>
                  </li>
                ))}
              </ul>
            )}

            {items.length > 0 && uncheckedNames.length > 0 && (
              <p className="text-xs text-ink-secondary">
                Not checked, no current forecast: {uncheckedNames.join(", ")}
              </p>
            )}

            <ul aria-label="Powder alert rules" className="space-y-2">
              {rules.map((rule) => {
                const name =
                  rule.resortSlug === null
                    ? "Any tracked resort"
                    : (resortNameBySlug.get(rule.resortSlug) ?? rule.resortSlug);
                const thresholds = `≥ ${formatSnow(rule.minSnow24hCm, unit)} / 24h · score ≥ ${rule.minPowderScore.toFixed(1)}`;
                return (
                  <li key={rule.id} className="flex items-center justify-between gap-3">
                    <label className="flex min-h-11 min-w-0 flex-1 cursor-pointer items-center gap-2.5 sm:min-h-0">
                      <input
                        type="checkbox"
                        checked={rule.isEnabled}
                        onChange={() =>
                          setRules((prev) =>
                            prev.map((entry) =>
                              entry.id === rule.id
                                ? { ...entry, isEnabled: !entry.isEnabled }
                                : entry,
                            ),
                          )
                        }
                        className="h-4 w-4 shrink-0 accent-glacier"
                      />
                      <span className="min-w-0">
                        <span className="block truncate text-xs font-medium text-ink">{name}</span>
                        <span className="block text-xs text-ink-muted tabular-nums">
                          {thresholds}
                        </span>
                      </span>
                    </label>
                    <Button
                      variant="ghost"
                      size="icon"
                      className="shrink-0 max-sm:h-11 max-sm:w-11"
                      aria-label={`Delete alert: ${name}, ${thresholds}`}
                      onClick={() =>
                        setRules((prev) => prev.filter((entry) => entry.id !== rule.id))
                      }
                    >
                      <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                    </Button>
                  </li>
                );
              })}
            </ul>
          </>
        )}
      </CardContent>
    </Card>
  );
});
