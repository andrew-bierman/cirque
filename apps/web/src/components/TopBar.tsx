import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Select } from "@/components/ui/select";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import type { UnitSystem } from "@/lib/units";
import { cn } from "@/lib/utils";
import type { Resort } from "@cirque/contracts";
import { MountainSnow, Star } from "lucide-react";

export type AppTab = "forecast" | "compare" | "accuracy";

export interface TopBarProps {
  resorts: Resort[];
  selectedSlug: string;
  onSelectResort: (slug: string) => void;
  favorites: string[];
  onToggleFavorite: (slug: string) => void;
  unit: UnitSystem;
  onToggleUnit: () => void;
  activeTab: AppTab;
  onChangeTab: (tab: AppTab) => void;
  isOfflinePreview: boolean;
}

export function TopBar({
  resorts,
  selectedSlug,
  onSelectResort,
  favorites,
  onToggleFavorite,
  unit,
  onToggleUnit,
  activeTab,
  onChangeTab,
  isOfflinePreview,
}: TopBarProps) {
  const wasatchResorts = resorts.filter((r) => r.region === "Utah Wasatch");
  const globalResorts = resorts.filter((r) => r.region !== "Utah Wasatch");
  const isFav = favorites.includes(selectedSlug);

  return (
    <header className="sticky top-0 z-30 border-b border-border bg-surface/85 backdrop-blur-xl">
      <div className="mx-auto flex max-w-6xl flex-col gap-3 px-4 py-3 sm:px-6 lg:flex-row lg:items-center lg:justify-between">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <button
            type="button"
            onClick={() => onChangeTab("forecast")}
            className="flex items-center gap-2.5 text-left cursor-pointer"
          >
            <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-glacier-soft text-glacier">
              <MountainSnow className="h-5 w-5" aria-hidden="true" />
            </div>
            <div>
              <span className="text-base font-semibold tracking-tight text-ink">Cirque</span>
              <span className="ml-2 hidden text-xs text-ink-muted sm:inline">
                Open Mountain Weather
              </span>
            </div>
          </button>

          {isOfflinePreview && (
            <Badge
              variant="outline"
              title="API unreachable in local preview; showing deterministic golden fixture"
            >
              Preview Fixture
            </Badge>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <div className="flex items-center gap-1.5">
            <Select
              aria-label="Select ski resort"
              value={selectedSlug}
              onChange={(e) => {
                onSelectResort(e.target.value);
                if (activeTab !== "forecast") {
                  onChangeTab("forecast");
                }
              }}
              wrapperClassName="min-w-[205px]"
            >
              <optgroup label="Utah Wasatch">
                {wasatchResorts.map((r) => (
                  <option key={r.slug} value={r.slug}>
                    {favorites.includes(r.slug) ? `★ ${r.name}` : r.name}
                  </option>
                ))}
              </optgroup>
              <optgroup label="Global">
                {globalResorts.map((r) => (
                  <option key={r.slug} value={r.slug}>
                    {favorites.includes(r.slug)
                      ? `★ ${r.name} (${r.country})`
                      : `${r.name} (${r.country})`}
                  </option>
                ))}
              </optgroup>
            </Select>

            <Button
              variant="outline"
              size="icon"
              aria-label={isFav ? "Remove resort from favorites" : "Add resort to favorites"}
              aria-pressed={isFav}
              onClick={() => onToggleFavorite(selectedSlug)}
            >
              <Star
                className={cn(
                  "h-4 w-4 transition-colors",
                  isFav ? "fill-amber text-amber" : "text-ink-muted",
                )}
              />
            </Button>
          </div>

          <Button
            variant="outline"
            size="md"
            onClick={onToggleUnit}
            aria-label="Toggle imperial or metric units"
            className="min-w-[84px] tabular-nums"
          >
            {unit === "imperial" ? "°F / in" : "°C / cm"}
          </Button>

          <Tabs value={activeTab} onValueChange={(v) => onChangeTab(v as AppTab)}>
            <TabsList>
              <TabsTrigger value="forecast">Forecast</TabsTrigger>
              <TabsTrigger value="compare">Compare</TabsTrigger>
              <TabsTrigger value="accuracy">Accuracy</TabsTrigger>
            </TabsList>
          </Tabs>
        </div>
      </div>
    </header>
  );
}
