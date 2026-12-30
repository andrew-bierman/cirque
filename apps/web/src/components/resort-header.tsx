import { ResortHeroCard } from "@/components/resort-header-card";
import { Badge } from "@/components/ui/badge";
import {
  copyTextToClipboard,
  formatResortBriefingText,
} from "@/lib/forecast-export";
import { getStormSlabAdvisory, copyForecastUrl } from "@/lib/resort-header-utils";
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
  ClipboardList,
  Compass,
  Share2,
  X,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";

export interface ResortHeaderProps {
  resort: Resort;
  forecast: ForecastResponse;
  /** When the forecast was made, such as "Made 2:00 AM MST (5 h ago)". */
  madeLabel: string;
  observations?: ObservationsResponse;
  selectedBand: ElevationBandKey;
  onSelectBand: (band: ElevationBandKey) => void;
  unit: UnitSystem;
  isSaved?: boolean;
  onToggleSave?: () => void;
}

type CopyState = "idle" | "copied" | "failed";

interface CopyActionLabels {
  idle: string;
  copied: string;
  failed: string;
  copiedAnnouncement: string;
  failedAnnouncement: string;
}

const SHARE_LABELS: CopyActionLabels = {
  idle: "Share",
  copied: "Copied",
  failed: "Copy failed",
  copiedAnnouncement: "Forecast link copied to clipboard",
  failedAnnouncement: "Could not copy the forecast link",
};

const BRIEFING_LABELS: CopyActionLabels = {
  idle: "Briefing",
  copied: "Briefing copied",
  failed: "Briefing failed",
  copiedAnnouncement: "Forecast briefing copied to clipboard",
  failedAnnouncement: "Could not copy the forecast briefing",
};

function HeaderCopyButton({
  title,
  labels,
  idleIcon,
  onCopy,
}: {
  title: string;
  labels: CopyActionLabels;
  idleIcon: React.ReactNode;
  onCopy: () => Promise<boolean>;
}) {
  const [state, setState] = useState<CopyState>("idle");
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (timerRef.current !== null) {
        clearTimeout(timerRef.current);
      }
    };
  }, []);

  const handleClick = async () => {
    const ok = await onCopy();
    setState(ok ? "copied" : "failed");
    if (timerRef.current !== null) {
      clearTimeout(timerRef.current);
    }
    timerRef.current = setTimeout(() => {
      setState("idle");
      timerRef.current = null;
    }, 2000);
  };

  const announcement =
    state === "copied"
      ? labels.copiedAnnouncement
      : state === "failed"
        ? labels.failedAnnouncement
        : "";

  return (
    <>
      <button
        type="button"
        onClick={handleClick}
        title={title}
        className={cn(
          "inline-flex h-8 items-center gap-1.5 rounded-full border px-2.5 text-xs font-medium transition-colors cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-glacier",
          state === "copied"
            ? "border-glacier/40 bg-glacier-soft text-glacier"
            : state === "failed"
              ? "border-rose/40 bg-rose/10 text-rose-ink"
              : "border-border-strong/75 bg-surface-subtle/80 text-ink-secondary hover:bg-surface hover:text-ink",
        )}
      >
        {state === "copied" ? (
          <Check className="h-3.5 w-3.5" aria-hidden="true" />
        ) : state === "failed" ? (
          <X className="h-3.5 w-3.5" aria-hidden="true" />
        ) : (
          idleIcon
        )}
        <span>{labels[state]}</span>
      </button>
      {/* Always mounted so assistive tech registers the live region before it changes. */}
      <span aria-live="polite" className="sr-only">
        {announcement}
      </span>
    </>
  );
}

function getPowderTier(powderScore: number): string {
  if (powderScore >= 9) return "Deep Powder";
  if (powderScore >= 8) return "Powder Day";
  if (powderScore >= 6.5) return "Good Riding";
  return "Steady";
}

export function ResortHeader({
  resort,
  forecast,
  madeLabel,
  observations,
  selectedBand,
  onSelectBand,
  unit,
  isSaved = false,
  onToggleSave,
}: ResortHeaderProps) {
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

  const handleShare = () => {
    const href = typeof window !== "undefined" ? window.location.href : "";
    return copyForecastUrl(href);
  };

  const handleCopyBriefing = () => {
    const href = typeof window !== "undefined" ? window.location.href : undefined;
    const summary = formatResortBriefingText({
      forecast,
      bandForecast,
      activeBandMeta,
      snowLineM,
      powderTier,
      slabAdvisory,
      unit,
      url: href,
    });
    return copyTextToClipboard(summary);
  };

  return (
    <section className="space-y-4">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div className="min-w-0 flex-1 space-y-1">
          <h1 className="w-fit max-w-full truncate text-2xl font-semibold tracking-tight text-ink sm:text-3xl lg:text-4xl">
            {forecast.resortName}
          </h1>
          <div className="flex flex-wrap items-center gap-2 text-xs text-ink-muted">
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
          <p data-testid="forecast-made" className="text-xs text-ink-muted tabular-nums">
            {madeLabel}
          </p>
        </div>

        <div className="flex shrink-0 flex-wrap items-center gap-1.5 sm:justify-end sm:pt-0.5">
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
          <HeaderCopyButton
            title="Copy plain-text storm briefing"
            labels={BRIEFING_LABELS}
            idleIcon={<ClipboardList className="h-3.5 w-3.5" aria-hidden="true" />}
            onCopy={handleCopyBriefing}
          />
          <HeaderCopyButton
            title="Copy forecast link"
            labels={SHARE_LABELS}
            idleIcon={<Share2 className="h-3.5 w-3.5" aria-hidden="true" />}
            onCopy={handleShare}
          />
        </div>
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
        resort={resort}
        selectedBand={selectedBand}
        onSelectBand={onSelectBand}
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
