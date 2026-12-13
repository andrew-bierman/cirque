import { ResortHeroCard, ResortSwitcherSelect } from "@/components/resort-header-card";
import { Badge } from "@/components/ui/badge";
import { getStormSlabAdvisory, copyForecastUrl } from "@/lib/resort-header-utils";
import type { SavedMountain } from "@/lib/store";
import {
  type UnitSystem,
  formatElevation,
  formatSnow,
  formatWind,
} from "@/lib/units";
import { cn } from "@/lib/utils";
import type {
  BandForecast,
  ElevationBandKey,
  ForecastResponse,
  ObservationsResponse,
  Resort,
} from "@cirque/contracts";
import {
  AlertTriangle,
  Bookmark,
  Check,
  Compass,
  Share2,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";

export interface ResortHeaderProps {
  resort: Resort;
  forecast: ForecastResponse;
  observations?: ObservationsResponse;
  selectedBand: ElevationBandKey;
  onSelectBand: (band: ElevationBandKey) => void;
  unit: UnitSystem;
  isSaved?: boolean;
  onToggleSave?: () => void;
  resorts?: Resort[];
  selectedSlug?: string;
  onSelectResort?: (slug: string) => void;
  savedMountains?: SavedMountain[];
  onSelectSavedMountain?: (mountain: SavedMountain) => void;
  activePointId?: string;
  pointLocationName?: string;
}

const POINT_SENTINEL = "__point__";
const EMPTY_RESORTS: Resort[] = [];
const EMPTY_SAVED_MOUNTAINS: SavedMountain[] = [];

const BAND_ORDER: ElevationBandKey[] = ["base", "mid", "summit"];

function partitionResorts(resorts: Resort[]) {
  const resortList: Resort[] = [];
  const backcountryList: Resort[] = [];
  for (const item of resorts) {
    if (item.region.toLowerCase().includes("backcountry")) {
      backcountryList.push(item);
    } else {
      resortList.push(item);
    }
  }
  return { resortOptions: resortList, backcountryOptions: backcountryList };
}

function getPowderTier(powderScore: number): string {
  if (powderScore >= 9) return "Deep Powder";
  if (powderScore >= 8) return "Powder Day";
  if (powderScore >= 6.5) return "Good Riding";
  return "Steady";
}

function getSelectorValue(
  matchedSavedPoint: Extract<SavedMountain, { kind: "point" }> | undefined,
  pointLocationName: string | undefined,
  selectedSlug: string,
): string {
  if (matchedSavedPoint) return `saved-point:${matchedSavedPoint.id}`;
  if (pointLocationName) return POINT_SENTINEL;
  return selectedSlug;
}

export function ResortHeader({
  resort,
  forecast,
  observations,
  selectedBand,
  onSelectBand,
  unit,
  isSaved = false,
  onToggleSave,
  resorts = EMPTY_RESORTS,
  selectedSlug = resort.slug,
  onSelectResort,
  savedMountains = EMPTY_SAVED_MOUNTAINS,
  onSelectSavedMountain,
  activePointId,
  pointLocationName,
}: ResortHeaderProps) {
  const [copied, setCopied] = useState(false);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const { resortOptions, backcountryOptions } = useMemo(
    () => partitionResorts(resorts),
    [resorts],
  );

  const matchedSavedPoint = useMemo(() => {
    if (!pointLocationName || !activePointId) {
      return undefined;
    }
    return savedMountains.find(
      (m): m is Extract<SavedMountain, { kind: "point" }> =>
        m.kind === "point" && m.id === activePointId,
    );
  }, [activePointId, pointLocationName, savedMountains]);

  const selectorValue = getSelectorValue(matchedSavedPoint, pointLocationName, selectedSlug);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  const handleShare = async () => {
    const href = typeof window !== "undefined" ? window.location.href : "";
    const ok = await copyForecastUrl(href);
    if (!ok) {
      return;
    }
    setCopied(true);
    if (copyTimerRef.current !== null) {
      clearTimeout(copyTimerRef.current);
    }
    copyTimerRef.current = setTimeout(() => {
      setCopied(false);
      copyTimerRef.current = null;
    }, 2000);
  };

  const bandForecast: BandForecast = forecast.bands[selectedBand];
  const activeBandMeta = resort.bands[selectedBand];
  const today = bandForecast.daily[0];
  const currentHour = bandForecast.hourly[0];
  const slabAdvisory = getStormSlabAdvisory(bandForecast);

  const snowLineM =
    currentHour?.snowLineM ??
    today?.snowLineMinM ??
    forecast.bands.base.elevationM;

  const powderTier = getPowderTier(bandForecast.powderScore);

  return (
    <section className="space-y-4">
      <div className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-2.5 sm:grid-cols-[minmax(0,1fr)_auto_auto] sm:gap-y-1.5">
        <div className="col-start-1 row-start-1 flex min-w-0 flex-wrap items-baseline gap-2.5">
          <h1 className="text-3xl font-semibold tracking-tight text-ink sm:text-4xl">
            {forecast.resortName}
          </h1>
          {resorts.length > 0 && onSelectResort && (
            <ResortSwitcherSelect
              selectorValue={selectorValue}
              pointLocationName={pointLocationName}
              matchedSavedPoint={matchedSavedPoint}
              savedMountains={savedMountains}
              resortOptions={resortOptions}
              backcountryOptions={backcountryOptions}
              onSelectResort={onSelectResort}
              onSelectSavedMountain={onSelectSavedMountain}
            />
          )}
        </div>

        <div className="col-start-2 row-start-1 flex shrink-0 items-center justify-end gap-1.5 sm:col-start-3 sm:row-span-2 sm:self-start sm:pt-0.5">
          {onToggleSave && (
            <button
              type="button"
              onClick={onToggleSave}
              aria-pressed={isSaved}
              title="Saved locally on this device"
              className={cn(
                "inline-flex h-8 items-center gap-1.5 rounded-full border px-2.5 text-xs font-medium transition-colors cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-glacier",
                isSaved
                  ? "border-glacier/40 bg-glacier-soft text-glacier"
                  : "border-border-strong/75 bg-surface-subtle/80 text-ink-secondary hover:bg-surface hover:text-ink",
              )}
            >
              <Bookmark
                className={cn("h-3.5 w-3.5", isSaved && "fill-current")}
                aria-hidden="true"
              />
              <span>{isSaved ? "Saved" : "Save"}</span>
            </button>
          )}
          <button
            type="button"
            onClick={handleShare}
            title="Copy forecast link"
            className={cn(
              "inline-flex h-8 items-center gap-1.5 rounded-full border px-2.5 text-xs font-medium transition-colors cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-glacier",
              copied
                ? "border-glacier/40 bg-glacier-soft text-glacier"
                : "border-border-strong/75 bg-surface-subtle/80 text-ink-secondary hover:bg-surface hover:text-ink",
            )}
          >
            {copied ? (
              <Check className="h-3.5 w-3.5" aria-hidden="true" />
            ) : (
              <Share2 className="h-3.5 w-3.5" aria-hidden="true" />
            )}
            <span>{copied ? "Copied" : "Share"}</span>
          </button>
        </div>

        <div className="col-span-2 row-start-2 flex flex-wrap items-center gap-2 text-xs text-ink-muted sm:col-span-1 sm:col-start-1">
          <span className="font-medium text-ink-secondary">{forecast.region}</span>
          <span className="text-ink-muted/40" aria-hidden="true">•</span>
          <span className="inline-flex items-center gap-1">
            <Compass className="h-3.5 w-3.5" aria-hidden="true" />
            {resort.primaryAspect} aspect
          </span>
          <span className="text-ink-muted/40" aria-hidden="true">•</span>
          <span className="tabular-nums">
            {activeBandMeta.label} (
            {formatElevation(
              bandForecast.elevationM,
              unit,
              bandForecast.elevationFt,
            )}
            )
          </span>
        </div>

        {/* Base / Mid / Summit Pill Segmented Control */}
        <fieldset
          aria-label="Elevation band"
          className="cirque-glass-pill col-span-2 row-start-3 m-0 grid w-full grid-cols-3 p-1 sm:col-span-1 sm:col-start-2 sm:row-span-2 sm:row-start-1 sm:inline-grid sm:w-auto sm:self-start sm:pt-0.5"
        >
          {BAND_ORDER.map((bandKey) => {
            const bandInfo = resort.bands[bandKey];
            const active = selectedBand === bandKey;
            return (
              <button
                key={bandKey}
                type="button"
                onClick={() => onSelectBand(bandKey)}
                aria-pressed={active}
                className={cn(
                  "flex flex-col items-center rounded-full px-3.5 py-1.5 text-center transition-all cursor-pointer sm:px-4",
                  active
                    ? "bg-surface text-ink shadow-sm dark:bg-surface-elevated"
                    : "text-ink-muted hover:text-ink",
                )}
              >
                <span className="text-xs font-semibold capitalize">
                  {bandKey}
                </span>
                <span className="text-[11px] text-ink-muted tabular-nums">
                  {formatElevation(
                    bandInfo.elevationM,
                    unit,
                    bandInfo.elevationFt,
                  )}
                </span>
              </button>
            );
          })}
        </fieldset>
      </div>

      {slabAdvisory.active && (
        <div
          role="status"
          data-testid="wind-slab-advisory"
          className="flex flex-wrap items-center justify-between gap-2.5 rounded-2xl border border-amber/35 bg-amber/10 px-4 py-2.5 text-xs shadow-2xs backdrop-blur-sm"
        >
          <div className="flex items-start gap-2.5 sm:items-center">
            <AlertTriangle
              className="mt-0.5 h-4 w-4 shrink-0 text-amber sm:mt-0"
              aria-hidden="true"
            />
            <div className="flex flex-wrap items-center gap-2">
              <Badge variant="amber" className="font-semibold">
                Wind-Slab Advisory
              </Badge>
              <span className="font-medium text-ink tabular-nums">
                Rapid storm-slab loading ({formatSnow(slabAdvisory.snow24hCm, unit)} / 24h) + ridge wind transport ({formatWind(slabAdvisory.maxWind24hKph, unit)} sustained).
              </span>
            </div>
          </div>
          <span className="text-[11px] font-medium text-ink-secondary">
            Evaluate leeward wind-loaded slopes carefully.
          </span>
        </div>
      )}

      <ResortHeroCard
        forecast={forecast}
        observations={observations}
        bandForecast={bandForecast}
        activeBandMeta={activeBandMeta}
        unit={unit}
        snowLineM={snowLineM}
        powderTier={powderTier}
      />
    </section>
  );
}
