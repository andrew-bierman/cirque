import { Badge } from "@/components/ui/badge";
import { Select } from "@/components/ui/select";
import { searchLocations } from "@/lib/api";
import type { AppTab } from "@/lib/search-params";
import { type SavedMountain, getSavedMountainId } from "@/lib/store";
import type { ThemeMode } from "@/lib/theme";
import { type UnitSystem, formatElevation } from "@/lib/units";
import { cn } from "@/lib/utils";
import type { Resort, SearchLocationResult } from "@cirque/contracts";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Bookmark, Loader2, MapPin, Moon, Search, Sun, X } from "lucide-react";
import { type KeyboardEvent, useEffect, useMemo, useRef, useState } from "react";

export type { AppTab };

export interface TopBarProps {
  resorts: Resort[];
  selectedSlug: string;
  onSelectResort: (slug: string) => void;
  onSelectLocation: (loc: SearchLocationResult) => void;
  savedMountains: SavedMountain[];
  onSelectSavedMountain: (mountain: SavedMountain) => void;
  activePointId?: string;
  pointLocationName?: string;
  unit: UnitSystem;
  onToggleUnit: () => void;
  theme: ThemeMode;
  onToggleTheme: () => void;
  activeTab: AppTab;
  onChangeTab?: (tab: AppTab) => void;
  isOfflinePreview: boolean;
}

const POINT_SENTINEL = "__point__";

const NAV_TABS: ReadonlyArray<{ value: AppTab; label: string }> = [
  { value: "dashboard", label: "Dashboard" },
  { value: "forecast", label: "Forecast" },
  { value: "compare", label: "Compare" },
  { value: "map", label: "Map" },
  { value: "accuracy", label: "Accuracy" },
];

export function TopBar({
  resorts,
  selectedSlug,
  onSelectResort,
  onSelectLocation,
  savedMountains,
  onSelectSavedMountain,
  activePointId,
  pointLocationName,
  unit,
  onToggleUnit,
  theme,
  onToggleTheme,
  activeTab,
  isOfflinePreview,
}: TopBarProps) {
  const { resortOptions, backcountryOptions } = useMemo(() => {
    const resortList: Resort[] = [];
    const backcountryList: Resort[] = [];
    for (const resort of resorts) {
      if (resort.region.toLowerCase().includes("backcountry")) {
        backcountryList.push(resort);
      } else {
        resortList.push(resort);
      }
    }
    return { resortOptions: resortList, backcountryOptions: backcountryList };
  }, [resorts]);

  const [searchInput, setSearchInput] = useState("");
  const [debouncedQuery, setDebouncedQuery] = useState("");
  const [isSearchOpen, setIsSearchOpen] = useState(false);
  const [highlightIndex, setHighlightIndex] = useState(-1);
  const searchContainerRef = useRef<HTMLDivElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const searchTriggerRef = useRef<HTMLButtonElement | null>(null);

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
    if (!isSearchOpen) {
      return;
    }
    const raf = window.requestAnimationFrame(() => {
      searchInputRef.current?.focus();
      searchInputRef.current?.select();
    });
    return () => window.cancelAnimationFrame(raf);
  }, [isSearchOpen]);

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
        setIsSearchOpen(true);
        window.requestAnimationFrame(() => {
          searchInputRef.current?.focus();
          searchInputRef.current?.select();
        });
      }
    };
    window.addEventListener("keydown", handleGlobalKeyDown);
    return () => window.removeEventListener("keydown", handleGlobalKeyDown);
  }, []);

  const searchQuery = useQuery({
    queryKey: ["search-locations", debouncedQuery],
    queryFn: ({ signal }) => searchLocations(debouncedQuery, { signal }),
    enabled: isSearchOpen && debouncedQuery.length >= 2,
    staleTime: 1000 * 60 * 5,
  });

  const searchResults = searchQuery.data ?? [];
  const hasSearchQuery = searchInput.trim().length >= 2;

  const closeSpotlight = (restoreFocus = false) => {
    setIsSearchOpen(false);
    setHighlightIndex(-1);
    if (restoreFocus) {
      searchTriggerRef.current?.focus();
    }
  };

  const handleChooseResult = (loc: SearchLocationResult) => {
    onSelectLocation(loc);
    setSearchInput("");
    setDebouncedQuery("");
    closeSpotlight(false);
  };

  const handleSearchKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Escape") {
      event.preventDefault();
      closeSpotlight(true);
      return;
    }
    if (!hasSearchQuery || searchResults.length === 0) {
      return;
    }
    if (event.key === "ArrowDown") {
      event.preventDefault();
      setHighlightIndex((prev) => (prev + 1) % searchResults.length);
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      setHighlightIndex((prev) => (prev <= 0 ? searchResults.length - 1 : prev - 1));
    } else if (
      event.key === "Enter" &&
      highlightIndex >= 0 &&
      searchResults[highlightIndex]
    ) {
      event.preventDefault();
      handleChooseResult(searchResults[highlightIndex]);
    }
  };

  const matchedSavedPoint = useMemo(() => {
    if (!pointLocationName || !activePointId) {
      return undefined;
    }
    return savedMountains.find(
      (m): m is Extract<SavedMountain, { kind: "point" }> =>
        m.kind === "point" && m.id === activePointId,
    );
  }, [activePointId, pointLocationName, savedMountains]);

  const selectorValue = matchedSavedPoint
    ? `saved-point:${matchedSavedPoint.id}`
    : pointLocationName
      ? POINT_SENTINEL
      : selectedSlug;

  const renderResortSelector = (wrapperClassName: string) => (
    <Select
      aria-label="Select resort or backcountry peak"
      value={selectorValue}
      onChange={(e) => {
        const value = e.target.value;
        if (value === POINT_SENTINEL) return;
        if (value.startsWith("saved-point:")) {
          const pointId = value.slice("saved-point:".length);
          const found = savedMountains.find(
            (m): m is Extract<SavedMountain, { kind: "point" }> =>
              m.kind === "point" && m.id === pointId,
          );
          if (found) {
            onSelectSavedMountain(found);
          }
          return;
        }
        onSelectResort(value);
      }}
      wrapperClassName={wrapperClassName}
      className="h-9 rounded-full border-border-strong/75 bg-surface-subtle/80 pr-8 pl-3.5 text-xs font-medium transition-colors duration-150 hover:bg-surface sm:text-sm lg:text-xs xl:text-sm dark:border-border dark:bg-surface-subtle/85 dark:hover:border-glacier/40 dark:hover:bg-surface-elevated"
    >
      {pointLocationName && !matchedSavedPoint && (
        <option value={POINT_SENTINEL} disabled>
          Point: {pointLocationName}
        </option>
      )}
      {savedMountains.length > 0 && (
        <optgroup label="Saved (this device)">
          {savedMountains.map((m) =>
            m.kind === "curated" ? (
              <option key={`saved-${m.slug}`} value={m.slug}>
                {m.name} ({m.country})
              </option>
            ) : (
              <option key={`saved-point-${m.id}`} value={`saved-point:${m.id}`}>
                {m.name}
                {m.country ? ` (${m.country})` : ""}
              </option>
            ),
          )}
        </optgroup>
      )}
      <optgroup label="Resorts">
        {resortOptions.map((r) => (
          <option key={r.slug} value={r.slug}>
            {r.name} ({r.country})
          </option>
        ))}
      </optgroup>
      {backcountryOptions.length > 0 && (
        <optgroup label="Backcountry">
          {backcountryOptions.map((r) => (
            <option key={r.slug} value={r.slug}>
              {r.name} ({r.country})
            </option>
          ))}
        </optgroup>
      )}
    </Select>
  );

  return (
    <header className="relative z-30 border-b border-border/70 bg-surface/80 backdrop-blur-2xl backdrop-saturate-150 shadow-[inset_0_1px_0_rgba(255,255,255,0.45)] dark:border-border dark:bg-surface/80 dark:shadow-[inset_0_1px_0_rgba(186,230,253,0.08),0_1px_12px_rgba(2,6,23,0.35)]">
      <div className="mx-auto max-w-6xl px-4 py-2 sm:px-6 lg:py-0">
        <div className="flex flex-col gap-2 lg:h-14 lg:flex-row lg:items-center lg:justify-between lg:gap-4">
          {/* Row 1 (<lg) / Left & Right Zones (lg+) */}
          <div className="flex items-center justify-between gap-2 lg:contents">
            {/* Zone 1 (Left): Logo + Cirque wordmark + Resort/Backcountry selector */}
            <div className="flex min-w-0 items-center gap-2.5 lg:order-1">
              <Link
                to="/"
                className="flex shrink-0 items-center gap-2 rounded-lg text-left transition-opacity duration-150 hover:opacity-90 cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-glacier"
              >
                <img
                  src="/cirque-icon.png"
                  alt="Cirque"
                  className="h-8 w-8 rounded-lg shadow-2xs ring-1 ring-black/15 dark:ring-white/15"
                />
                <span className="text-base font-semibold tracking-tight text-ink">
                  Cirque
                </span>
              </Link>

              {isOfflinePreview && (
                <span
                  className="inline-block h-2 w-2 shrink-0 rounded-full bg-amber"
                  title="Offline preview fixture active"
                  aria-label="Offline preview fixture active"
                />
              )}

              <div className="hidden lg:block lg:w-44 xl:w-52">
                {renderResortSelector("w-full")}
              </div>
            </div>

            {/* Zone 3 (Right): Spotlight search trigger + Utility pill */}
            <div className="flex shrink-0 items-center gap-2 lg:order-3">
              <div ref={searchContainerRef} className="relative">
                <button
                  ref={searchTriggerRef}
                  type="button"
                  onClick={() => setIsSearchOpen((prev) => !prev)}
                  aria-expanded={isSearchOpen}
                  aria-haspopup="dialog"
                  aria-label="Search mountains worldwide"
                  className="inline-flex h-9 items-center gap-2 rounded-full border border-border-strong/75 bg-surface-subtle/80 px-3 text-xs font-medium text-ink-secondary shadow-2xs transition-colors duration-150 hover:bg-surface hover:text-ink cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-glacier dark:border-border dark:bg-surface-subtle/85 dark:hover:border-glacier/40 dark:hover:bg-surface-elevated"
                >
                  <Search
                    className="h-3.5 w-3.5 shrink-0 text-ink-secondary"
                    aria-hidden="true"
                  />
                  <span>Search</span>
                  <kbd
                    aria-hidden="true"
                    className="hidden items-center rounded border border-border-strong bg-surface px-1.5 py-0.5 font-sans text-[11px] leading-none font-medium text-ink-muted sm:inline-flex dark:border-border-strong dark:bg-surface-elevated/90 dark:text-ink-secondary"
                  >
                    ⌘K
                  </kbd>
                </button>

                {isSearchOpen && (
                  <div
                    role="dialog"
                    aria-label="Mountain Spotlight Search"
                    className="cirque-glass absolute right-0 z-50 mt-2 w-[min(23rem,calc(100vw-2rem))] overflow-hidden rounded-2xl border border-border-strong bg-surface-elevated/95 shadow-xl dark:border-border-strong dark:bg-[rgba(12,26,48,0.92)] dark:shadow-[0_20px_50px_-12px_rgba(2,6,23,0.82)]"
                  >
                    <div className="relative flex items-center border-b border-border px-3">
                      <Search
                        className="h-4 w-4 shrink-0 text-ink-secondary"
                        aria-hidden="true"
                      />
                      <input
                        ref={searchInputRef}
                        type="search"
                        aria-label="Search mountains worldwide"
                        placeholder="Search any peak (Zermatt, Alta...)"
                        value={searchInput}
                        onChange={(e) => {
                          setSearchInput(e.target.value);
                          setHighlightIndex(-1);
                        }}
                        onKeyDown={handleSearchKeyDown}
                        className="h-11 w-full bg-transparent px-2.5 text-sm text-ink placeholder:text-ink-muted focus:outline-none"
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
                          className="rounded-full p-1 text-ink-secondary transition-colors hover:bg-surface-subtle hover:text-ink cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-glacier"
                        >
                          <X className="h-3.5 w-3.5" aria-hidden="true" />
                        </button>
                      ) : (
                        <kbd
                          aria-hidden="true"
                          className="shrink-0 rounded border border-border-strong bg-surface-subtle px-1.5 py-0.5 font-sans text-[11px] font-medium text-ink-muted dark:bg-surface-elevated dark:text-ink-secondary"
                        >
                          Esc
                        </kbd>
                      )}
                    </div>

                    <div className="max-h-72 overflow-y-auto p-1.5">
                      {!hasSearchQuery ? (
                        savedMountains.length > 0 ? (
                          <div className="space-y-2 px-2.5 py-2.5">
                            <p className="text-xs font-medium text-ink-muted">
                              Saved on this device
                            </p>
                            <div className="flex flex-wrap gap-1.5">
                              {savedMountains.map((m) => (
                                <button
                                  key={getSavedMountainId(m)}
                                  type="button"
                                  onClick={() => {
                                    onSelectSavedMountain(m);
                                    setSearchInput("");
                                    setDebouncedQuery("");
                                    closeSpotlight(false);
                                  }}
                                  className="inline-flex items-center gap-1.5 rounded-full border border-border-strong/75 bg-surface-subtle/80 px-2.5 py-1 text-xs font-medium text-ink transition-colors duration-150 hover:border-glacier/50 hover:bg-surface cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-glacier dark:border-border dark:hover:border-glacier/55 dark:hover:bg-surface-elevated"
                                >
                                  <Bookmark
                                    className="h-3 w-3 text-glacier"
                                    aria-hidden="true"
                                  />
                                  <span>{m.name}</span>
                                </button>
                              ))}
                            </div>
                            <p className="pt-1 text-xs text-ink-muted">
                              Type at least 2 characters to search curated resorts and global peaks.
                            </p>
                          </div>
                        ) : (
                          <div className="px-3 py-3 text-xs text-ink-muted">
                            Type at least 2 characters to search curated resorts and global peaks.
                          </div>
                        )
                      ) : searchInput.trim() !== debouncedQuery || searchQuery.isFetching ? (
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
                                "flex w-full items-center justify-between gap-2 rounded-xl px-2.5 py-2 text-left transition-colors duration-150 cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-glacier",
                                idx === highlightIndex
                                  ? "bg-glacier-soft text-ink ring-1 ring-inset ring-glacier/30"
                                  : "hover:bg-surface-subtle/80 dark:hover:bg-surface-elevated/70",
                              )}
                            >
                              <div className="flex min-w-0 items-start gap-2">
                                <MapPin
                                  className={cn(
                                    "mt-0.5 h-3.5 w-3.5 shrink-0",
                                    loc.isCurated ? "text-glacier" : "text-ink-muted",
                                  )}
                                  aria-hidden="true"
                                />
                                <div className="min-w-0">
                                  <p className="truncate text-xs font-semibold text-ink">
                                    {loc.name}
                                  </p>
                                  <p className="truncate text-[11px] text-ink-muted tabular-nums">
                                    {loc.region}
                                    {loc.country ? `, ${loc.country}` : ""} •{" "}
                                    {formatElevation(loc.elevationM, unit)}
                                  </p>
                                </div>
                              </div>
                              <Badge
                                variant={loc.isCurated ? "glacier" : "secondary"}
                                className="shrink-0 text-[11px]"
                              >
                                {loc.isCurated ? "Curated" : "Point"}
                              </Badge>
                            </button>
                          ))}
                        </div>
                      )}
                    </div>
                  </div>
                )}
              </div>

              <div
                role="group"
                aria-label="Display preferences"
                className="inline-flex h-9 items-center rounded-full border border-border-strong/75 bg-surface-subtle/80 p-0.5 shadow-2xs dark:border-border dark:bg-surface-subtle/85 dark:shadow-[inset_0_1px_0_rgba(186,230,253,0.1)]"
              >
                <button
                  type="button"
                  onClick={onToggleUnit}
                  aria-label="Toggle imperial or metric units"
                  className="inline-flex h-7 items-center rounded-full px-2.5 text-xs font-medium text-ink tabular-nums transition-colors duration-150 hover:bg-surface cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-glacier dark:hover:bg-surface-elevated"
                >
                  {unit === "imperial" ? "°F/in" : "°C/cm"}
                </button>
                <span aria-hidden="true" className="mx-0.5 h-4 w-px bg-border-strong" />
                <button
                  type="button"
                  onClick={onToggleTheme}
                  aria-label={
                    theme === "dark" ? "Switch to light mode" : "Switch to dark mode"
                  }
                  title={
                    theme === "dark" ? "Switch to light mode" : "Switch to dark mode"
                  }
                  className="inline-flex h-7 w-7 items-center justify-center rounded-full text-ink transition-colors duration-150 hover:bg-surface cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-glacier dark:hover:bg-surface-elevated"
                >
                  {theme === "dark" ? (
                    <Sun className="h-3.5 w-3.5 text-amber" aria-hidden="true" />
                  ) : (
                    <Moon className="h-3.5 w-3.5 text-ink-secondary" aria-hidden="true" />
                  )}
                </button>
              </div>
            </div>
          </div>

            {/* Row 2 (<lg): Selector + 5-tab pill / Zone 2 (Center) on lg+ */}
            <div className="flex flex-wrap items-center justify-between gap-2 lg:order-2 lg:contents">
              <div className="min-w-0 flex-1 sm:flex-none sm:w-52 lg:hidden">
                {renderResortSelector("w-full")}
              </div>

              <div
                role="tablist"
                aria-label="Cirque views"
                className="cirque-glass-pill glass-surface grid w-full grid-cols-5 items-center gap-0.5 rounded-full border border-border/75 bg-surface-subtle/80 p-0.5 sm:inline-flex sm:w-auto sm:gap-1 lg:order-2 lg:shrink-0 dark:border-border dark:bg-surface-subtle/85"
              >
                {NAV_TABS.map((tab) => {
                  const active = activeTab === tab.value;
                  const tabClassName = cn(
                    "inline-flex items-center justify-center gap-1 rounded-full px-1.5 py-1 text-[11px] font-medium transition-colors duration-150 cursor-pointer whitespace-nowrap focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-glacier sm:gap-1.5 sm:px-2.5 sm:text-xs lg:px-3",
                    active
                      ? "bg-surface-elevated text-ink shadow-xs dark:bg-glacier/18 dark:text-ink dark:ring-1 dark:ring-inset dark:ring-glacier/40 dark:shadow-[0_1px_6px_rgba(2,6,23,0.35),inset_0_1px_0_rgba(186,230,253,0.18)]"
                      : "text-ink-muted hover:text-ink hover:bg-surface/50 dark:text-ink-muted dark:hover:bg-surface-elevated/60 dark:hover:text-ink",
                  );

                if (tab.value === "forecast") {
                  return (
                    <Link
                      key={tab.value}
                      role="tab"
                      aria-selected={active}
                      to="/forecast/$slug"
                      params={{ slug: selectedSlug || "alta" }}
                      className={tabClassName}
                    >
                      {tab.label}
                    </Link>
                  );
                }

                return (
                  <Link
                    key={tab.value}
                    role="tab"
                    aria-selected={active}
                    to={`/${tab.value}`}
                    className={tabClassName}
                  >
                    {tab.label}
                  </Link>
                );
              })}
            </div>
          </div>
        </div>
      </div>
    </header>
  );
}
