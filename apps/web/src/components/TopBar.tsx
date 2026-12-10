import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Select } from "@/components/ui/select";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { searchLocations } from "@/lib/api";
import type { ThemeMode } from "@/lib/theme";
import { type UnitSystem, formatElevation } from "@/lib/units";
import { cn } from "@/lib/utils";
import type { Resort, SearchLocationResult } from "@cirque/contracts";
import { useQuery } from "@tanstack/react-query";
import { Loader2, MapPin, Moon, Search, Star, Sun, X } from "lucide-react";
import { type KeyboardEvent, useEffect, useRef, useState } from "react";

export type AppTab = "forecast" | "map" | "compare" | "accuracy";

export interface TopBarProps {
  resorts: Resort[];
  selectedSlug: string;
  onSelectResort: (slug: string) => void;
  onSelectLocation: (loc: SearchLocationResult) => void;
  pointLocationName?: string;
  favorites: string[];
  onToggleFavorite: (slug: string) => void;
  unit: UnitSystem;
  onToggleUnit: () => void;
  theme: ThemeMode;
  onToggleTheme: () => void;
  activeTab: AppTab;
  onChangeTab: (tab: AppTab) => void;
  isOfflinePreview: boolean;
}

const POINT_SENTINEL = "__point__";

export function TopBar({
  resorts,
  selectedSlug,
  onSelectResort,
  onSelectLocation,
  pointLocationName,
  favorites,
  onToggleFavorite,
  unit,
  onToggleUnit,
  theme,
  onToggleTheme,
  activeTab,
  onChangeTab,
  isOfflinePreview,
}: TopBarProps) {
  const wasatchResorts = resorts.filter((r) => r.region === "Utah Wasatch");
  const northAmericaResorts = resorts.filter(
    (r) =>
      r.region !== "Utah Wasatch" && (r.country === "US" || r.country === "CA"),
  );
  const europeResorts = resorts.filter((r) =>
    ["FR", "AT", "CH", "IT", "SE"].includes(r.country),
  );
  const japanResorts = resorts.filter((r) => r.country === "JP");
  const southernHemisphereResorts = resorts.filter((r) =>
    ["CL", "NZ", "AU"].includes(r.country),
  );
  const categorizedSlugs = new Set(
    [
      ...wasatchResorts,
      ...northAmericaResorts,
      ...europeResorts,
      ...japanResorts,
      ...southernHemisphereResorts,
    ].map((r) => r.slug),
  );
  const otherResorts = resorts.filter((r) => !categorizedSlugs.has(r.slug));
  const isFav = !pointLocationName && favorites.includes(selectedSlug);

  const [searchInput, setSearchInput] = useState("");
  const [debouncedQuery, setDebouncedQuery] = useState("");
  const [isSearchOpen, setIsSearchOpen] = useState(false);
  const [highlightIndex, setHighlightIndex] = useState(-1);
  const searchContainerRef = useRef<HTMLDivElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    const trimmed = searchInput.trim();
    if (trimmed.length < 2) {
      setDebouncedQuery("");
      return;
    }
    const timer = window.setTimeout(() => {
      setDebouncedQuery(trimmed);
    }, 250);
    return () => window.clearTimeout(timer);
  }, [searchInput]);

  useEffect(() => {
    const handlePointerDown = (event: MouseEvent) => {
      if (
        searchContainerRef.current &&
        !searchContainerRef.current.contains(event.target as Node)
      ) {
        setIsSearchOpen(false);
      }
    };
    document.addEventListener("mousedown", handlePointerDown);
    return () => document.removeEventListener("mousedown", handlePointerDown);
  }, []);

  useEffect(() => {
    const handleGlobalKeyDown = (event: globalThis.KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        searchInputRef.current?.focus();
        searchInputRef.current?.select();
      }
    };
    window.addEventListener("keydown", handleGlobalKeyDown);
    return () => window.removeEventListener("keydown", handleGlobalKeyDown);
  }, []);

  const searchQuery = useQuery({
    queryKey: ["search-locations", debouncedQuery],
    queryFn: ({ signal }) => searchLocations(debouncedQuery, { signal }),
    enabled: debouncedQuery.length >= 2,
    staleTime: 1000 * 60 * 5,
  });

  const searchResults = searchQuery.data ?? [];
  const showPopover = isSearchOpen && searchInput.trim().length >= 2;

  const handleChooseResult = (loc: SearchLocationResult) => {
    onSelectLocation(loc);
    setSearchInput("");
    setDebouncedQuery("");
    setIsSearchOpen(false);
    setHighlightIndex(-1);
    searchInputRef.current?.blur();
  };

  const handleSearchKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Escape") {
      setIsSearchOpen(false);
      setHighlightIndex(-1);
      return;
    }
    if (!showPopover || searchResults.length === 0) {
      return;
    }
    if (event.key === "ArrowDown") {
      event.preventDefault();
      setHighlightIndex((prev) => (prev + 1) % searchResults.length);
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      setHighlightIndex((prev) =>
        prev <= 0 ? searchResults.length - 1 : prev - 1,
      );
    } else if (
      event.key === "Enter" &&
      highlightIndex >= 0 &&
      searchResults[highlightIndex]
    ) {
      event.preventDefault();
      handleChooseResult(searchResults[highlightIndex]);
    }
  };

  return (
    <header className="sticky top-0 z-30 border-b border-border/60 bg-surface/80 backdrop-blur-2xl backdrop-saturate-150 shadow-[inset_0_1px_0_rgba(255,255,255,0.45)] dark:bg-surface/75 dark:shadow-[inset_0_1px_0_rgba(255,255,255,0.06)]">
      <div className="mx-auto flex max-w-6xl flex-col gap-2.5 px-4 py-2.5 sm:px-6 lg:flex-row lg:items-center lg:justify-between lg:gap-3">
        <div className="flex flex-wrap items-center justify-between gap-2.5 lg:contents">
          <div className="flex shrink-0 items-center gap-2.5 lg:order-1">
            <button
              type="button"
              onClick={() => onChangeTab("forecast")}
              className="flex items-center gap-2 text-left cursor-pointer"
            >
              <img
                src="/cirque-icon.png"
                alt="Cirque"
                className="h-8 w-8 rounded-[9px] shadow-xs ring-1 ring-black/10 dark:ring-white/15 sm:h-9 sm:w-9 sm:rounded-[10px]"
              />
              <div>
                <span className="text-base font-semibold tracking-tight text-ink">
                  Cirque
                </span>
                <span className="ml-2 hidden text-xs text-ink-muted sm:inline lg:hidden">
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

          <div className="flex w-full flex-wrap items-center justify-end gap-2 sm:w-auto lg:order-4 lg:flex-nowrap">
            {/* Spotlight-style Global Mountain Search */}
            <div
              ref={searchContainerRef}
              className="relative min-w-0 flex-1 sm:w-64 sm:flex-none lg:w-48 xl:w-60"
            >
              <Search
                className="pointer-events-none absolute top-1/2 left-3.5 z-10 h-3.5 w-3.5 -translate-y-1/2 text-ink-secondary"
                aria-hidden="true"
              />
              <input
                ref={searchInputRef}
                type="search"
                aria-label="Search mountains worldwide"
                placeholder="Search any peak (Zermatt, Alta...)"
                value={searchInput}
                onFocus={() => setIsSearchOpen(true)}
                onChange={(e) => {
                  setSearchInput(e.target.value);
                  setIsSearchOpen(true);
                  setHighlightIndex(-1);
                }}
                onKeyDown={handleSearchKeyDown}
                className="h-9 w-full rounded-full border border-border/80 bg-surface-subtle/85 pr-8 pl-9 text-xs font-medium text-ink shadow-2xs backdrop-blur-md placeholder:text-ink-muted transition-all focus:border-glacier/60 focus:bg-surface focus:ring-4 focus:ring-glacier/15 focus:outline-none sm:pr-12"
              />
              {searchInput ? (
                <button
                  type="button"
                  aria-label="Clear mountain search"
                  onClick={() => {
                    setSearchInput("");
                    setDebouncedQuery("");
                    setHighlightIndex(-1);
                    searchInputRef.current?.focus();
                  }}
                  className="absolute top-1/2 right-2.5 z-10 -translate-y-1/2 rounded-full p-0.5 text-ink-secondary hover:text-ink cursor-pointer"
                >
                  <X className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
              ) : (
                <kbd
                  aria-hidden="true"
                  className="pointer-events-none absolute top-1/2 right-2.5 z-10 hidden -translate-y-1/2 items-center rounded-md border border-border-strong/80 bg-surface/80 px-1.5 py-0.5 font-sans text-[10px] font-medium text-ink-muted sm:inline-flex"
                >
                  ⌘K
                </kbd>
              )}

              {showPopover && (
                <div className="cirque-glass absolute right-0 left-0 z-50 mt-2 max-h-80 overflow-y-auto rounded-2xl border border-border-strong bg-surface-elevated/95 p-1.5 shadow-xl lg:left-auto lg:w-80">
                  {searchInput.trim() !== debouncedQuery ||
                  searchQuery.isFetching ? (
                    <div className="flex items-center gap-2 px-3 py-3 text-xs text-ink-muted">
                      <Loader2
                        className="h-3.5 w-3.5 animate-spin text-glacier"
                        aria-hidden="true"
                      />
                      Searching global mountains…
                    </div>
                  ) : searchQuery.isError ? (
                    <div className="px-3 py-3 text-xs text-rose">
                      {searchQuery.error instanceof Error
                        ? searchQuery.error.message
                        : "Search failed"}
                    </div>
                  ) : searchResults.length === 0 ? (
                    <div className="px-3 py-3 text-xs text-ink-muted">
                      No peaks found for “{debouncedQuery}”
                    </div>
                  ) : (
                    <div className="space-y-0.5">
                      {searchResults.map((loc, idx) => (
                        <button
                          key={`${loc.slug ?? loc.name}-${loc.latitude}-${loc.longitude}`}
                          type="button"
                          onClick={() => handleChooseResult(loc)}
                          className={cn(
                            "flex w-full items-center justify-between gap-2 rounded-xl px-2.5 py-2 text-left transition-colors cursor-pointer",
                            idx === highlightIndex
                              ? "bg-glacier-soft text-ink"
                              : "hover:bg-surface-subtle/80",
                          )}
                        >
                          <div className="flex min-w-0 items-start gap-2">
                            <MapPin
                              className={cn(
                                "mt-0.5 h-3.5 w-3.5 shrink-0",
                                loc.isCurated
                                  ? "text-glacier"
                                  : "text-ink-muted",
                              )}
                              aria-hidden="true"
                            />
                            <div className="min-w-0">
                              <p className="truncate text-xs font-semibold text-ink">
                                {loc.name}
                              </p>
                              <p className="truncate text-[11px] text-ink-muted">
                                {loc.region}
                                {loc.country ? `, ${loc.country}` : ""} •{" "}
                                {formatElevation(loc.elevationM, unit)}
                              </p>
                            </div>
                          </div>
                          <Badge
                            variant={loc.isCurated ? "glacier" : "secondary"}
                            className="shrink-0 text-[10px]"
                          >
                            {loc.isCurated ? "Curated" : "Point"}
                          </Badge>
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>

            <Button
              variant="outline"
              size="md"
              onClick={onToggleUnit}
              aria-label="Toggle imperial or metric units"
              className="min-w-[78px] shrink-0 rounded-full border-border/80 bg-surface-subtle/75 tabular-nums hover:bg-surface"
            >
              {unit === "imperial" ? "°F / in" : "°C / cm"}
            </Button>

            <Button
              variant="outline"
              size="icon"
              onClick={onToggleTheme}
              aria-label={
                theme === "dark"
                  ? "Switch to light mode"
                  : "Switch to dark mode"
              }
              title={
                theme === "dark"
                  ? "Switch to light mode"
                  : "Switch to dark mode"
              }
              className="shrink-0 rounded-full border-border/80 bg-surface-subtle/75 hover:bg-surface"
            >
              {theme === "dark" ? (
                <Sun className="h-4 w-4 text-amber" aria-hidden="true" />
              ) : (
                <Moon
                  className="h-4 w-4 text-ink-secondary"
                  aria-hidden="true"
                />
              )}
            </Button>
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2.5 lg:contents">
          <div className="flex items-center gap-1.5 lg:order-2">
            <Select
              aria-label="Select ski resort"
              value={pointLocationName ? POINT_SENTINEL : selectedSlug}
              onChange={(e) => {
                if (e.target.value === POINT_SENTINEL) return;
                onSelectResort(e.target.value);
                if (activeTab !== "forecast") {
                  onChangeTab("forecast");
                }
              }}
              wrapperClassName="min-w-[200px] sm:min-w-[230px] lg:min-w-0 lg:w-44 xl:w-52"
              className="rounded-full border-border/80 bg-surface-subtle/80 pr-9 pl-3.5 hover:bg-surface"
            >
              {pointLocationName && (
                <option value={POINT_SENTINEL} disabled>
                  Point: {pointLocationName}
                </option>
              )}
              <optgroup label="Utah Wasatch">
                {wasatchResorts.map((r) => (
                  <option key={r.slug} value={r.slug}>
                    {favorites.includes(r.slug) ? `★ ${r.name}` : r.name}
                  </option>
                ))}
              </optgroup>
              <optgroup label="North America">
                {northAmericaResorts.map((r) => (
                  <option key={r.slug} value={r.slug}>
                    {favorites.includes(r.slug)
                      ? `★ ${r.name} (${r.country})`
                      : `${r.name} (${r.country})`}
                  </option>
                ))}
              </optgroup>
              <optgroup label="Europe">
                {europeResorts.map((r) => (
                  <option key={r.slug} value={r.slug}>
                    {favorites.includes(r.slug)
                      ? `★ ${r.name} (${r.country})`
                      : `${r.name} (${r.country})`}
                  </option>
                ))}
              </optgroup>
              <optgroup label="Japan">
                {japanResorts.map((r) => (
                  <option key={r.slug} value={r.slug}>
                    {favorites.includes(r.slug)
                      ? `★ ${r.name} (${r.country})`
                      : `${r.name} (${r.country})`}
                  </option>
                ))}
              </optgroup>
              <optgroup label="Southern Hemisphere">
                {southernHemisphereResorts.map((r) => (
                  <option key={r.slug} value={r.slug}>
                    {favorites.includes(r.slug)
                      ? `★ ${r.name} (${r.country})`
                      : `${r.name} (${r.country})`}
                  </option>
                ))}
              </optgroup>
              {otherResorts.length > 0 && (
                <optgroup label="Other">
                  {otherResorts.map((r) => (
                    <option key={r.slug} value={r.slug}>
                      {favorites.includes(r.slug)
                        ? `★ ${r.name} (${r.country})`
                        : `${r.name} (${r.country})`}
                    </option>
                  ))}
                </optgroup>
              )}
            </Select>

            <Button
              variant="outline"
              size="icon"
              disabled={Boolean(pointLocationName)}
              aria-label={
                isFav
                  ? "Remove resort from favorites"
                  : "Add resort to favorites"
              }
              aria-pressed={isFav}
              onClick={() => onToggleFavorite(selectedSlug)}
              title={
                pointLocationName
                  ? "Favorites are available for curated resorts"
                  : isFav
                    ? "Remove from favorites"
                    : "Save to favorites"
              }
              className="rounded-full border-border/80 bg-surface-subtle/75 hover:bg-surface"
            >
              <Star
                className={cn(
                  "h-4 w-4 transition-colors",
                  isFav ? "fill-amber text-amber" : "text-ink-muted",
                )}
              />
            </Button>
          </div>

          <Tabs
            value={activeTab}
            onValueChange={(v) => onChangeTab(v as AppTab)}
            className="lg:order-3 lg:shrink-0"
          >
            <TabsList className="rounded-full border border-border/70 bg-surface-subtle/80 p-1">
              <TabsTrigger
                value="forecast"
                className="rounded-full px-3 py-1.5 lg:px-2.5 lg:text-xs xl:px-3 xl:text-sm"
              >
                Forecast
              </TabsTrigger>
              <TabsTrigger
                value="map"
                className="rounded-full px-3 py-1.5 lg:px-2.5 lg:text-xs xl:px-3 xl:text-sm"
              >
                Map
              </TabsTrigger>
              <TabsTrigger
                value="compare"
                className="rounded-full px-3 py-1.5 lg:px-2.5 lg:text-xs xl:px-3 xl:text-sm"
              >
                Compare
              </TabsTrigger>
              <TabsTrigger
                value="accuracy"
                className="rounded-full px-3 py-1.5 lg:px-2.5 lg:text-xs xl:px-3 xl:text-sm"
              >
                Accuracy
              </TabsTrigger>
            </TabsList>
          </Tabs>
        </div>
      </div>
    </header>
  );
}
