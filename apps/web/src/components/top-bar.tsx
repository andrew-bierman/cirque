import { PrimaryNavPill } from "@/components/primary-nav-pill";
import { SettingsPopover } from "@/components/settings-popover";
import { Badge } from "@/components/ui/badge";
import { searchLocations } from "@/lib/api";
import type { AppTab } from "@/lib/search-params";
import { type SavedMountain, getSavedMountainId } from "@/lib/store";
import type { ThemeMode } from "@/lib/theme";
import { type UnitSystem, formatElevation } from "@/lib/units";
import { cn } from "@/lib/utils";
import type { SearchLocationResult } from "@cirque/contracts";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useVirtualizer } from "@tanstack/react-virtual";
import { Bookmark, Loader2, MapPin, Search, X } from "lucide-react";
import { type KeyboardEvent, useEffect, useRef, useState } from "react";

export type { AppTab };

export interface TopBarProps {
  selectedSlug: string;
  onSelectLocation: (loc: SearchLocationResult) => void;
  savedMountains: SavedMountain[];
  onSelectSavedMountain: (mountain: SavedMountain) => void;
  unit: UnitSystem;
  onToggleUnit: () => void;
  theme: ThemeMode;
  onToggleTheme: () => void;
  activeTab: AppTab;
  onChangeTab?: (tab: AppTab) => void;
  isOfflinePreview: boolean;
}

export function TopBar({
  selectedSlug,
  onSelectLocation,
  savedMountains,
  onSelectSavedMountain,
  unit,
  onToggleUnit,
  theme,
  onToggleTheme,
  activeTab,
  isOfflinePreview,
}: TopBarProps) {

  const [searchInput, setSearchInput] = useState("");
  const [debouncedQuery, setDebouncedQuery] = useState("");
  const [isSearchOpen, setIsSearchOpen] = useState(false);
  const [highlightIndex, setHighlightIndex] = useState(-1);
  const searchContainerRef = useRef<HTMLDivElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const searchTriggerRef = useRef<HTMLButtonElement | null>(null);
  const searchResultsScrollRef = useRef<HTMLDivElement | null>(null);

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

  const searchVirtualizer = useVirtualizer({
    count: searchResults.length,
    getScrollElement: () => searchResultsScrollRef.current,
    estimateSize: () => 56,
    overscan: 6,
    initialRect: { width: 340, height: 288 },
  });

  useEffect(() => {
    if (highlightIndex >= 0 && highlightIndex < searchResults.length) {
      searchVirtualizer.scrollToIndex(highlightIndex, { align: "auto" });
    }
  }, [highlightIndex, searchResults.length, searchVirtualizer]);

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

  return (
    <header className="relative z-30 border-b border-border/70 bg-surface/80 backdrop-blur-2xl backdrop-saturate-150 shadow-[inset_0_1px_0_rgba(255,255,255,0.45)] dark:border-border dark:bg-surface/80 dark:shadow-[inset_0_1px_0_rgba(186,230,253,0.08),0_1px_12px_rgba(2,6,23,0.35)]">
      <div className="mx-auto max-w-6xl px-3 sm:px-6">
        <div className="flex h-14 items-center justify-between gap-2 sm:grid sm:grid-cols-[1fr_auto_1fr] sm:gap-3 lg:gap-4">
          {/* Left: Logo + Cirque wordmark + offline indicator */}
          <div className="flex shrink-0 items-center gap-2 sm:justify-self-start">
            <Link
              to="/"
              className="flex shrink-0 items-center gap-2 rounded-lg text-left transition-opacity duration-150 hover:opacity-90 cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-glacier"
            >
              <img
                src="/cirque-icon.png"
                alt="Cirque"
                className="h-7 w-7 rounded-lg shadow-2xs ring-1 ring-black/15 sm:h-8 sm:w-8 dark:ring-white/15"
              />
              <span className="hidden text-base font-semibold tracking-tight text-ink sm:inline">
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
          </div>

          {/* Center: PrimaryNavPill */}
          <div className="flex min-w-0 flex-1 justify-center sm:flex-none sm:justify-self-center">
            <PrimaryNavPill
              activeTab={activeTab}
              forecastSlug={selectedSlug || "alta"}
              useTabSemantics
              ariaLabel="Cirque views"
            />
          </div>

          {/* Right: Spotlight search trigger + fixed-width Settings popover */}
          <div className="flex shrink-0 items-center gap-1.5 sm:gap-2 sm:justify-self-end">
            <div ref={searchContainerRef} className="relative">
              <button
                ref={searchTriggerRef}
                type="button"
                onClick={() => setIsSearchOpen((prev) => !prev)}
                aria-expanded={isSearchOpen}
                aria-haspopup="dialog"
                aria-label="Search mountains worldwide"
                className="inline-flex h-8 w-8 items-center justify-center gap-1.5 rounded-full border border-border-strong/75 bg-surface-subtle/80 text-xs font-medium text-ink-secondary shadow-2xs transition-colors duration-150 hover:bg-surface hover:text-ink cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-glacier md:h-9 md:w-auto md:px-3 dark:border-border dark:bg-surface-subtle/85 dark:hover:border-glacier/40 dark:hover:bg-surface-elevated"
              >
                <Search
                  className="h-3.5 w-3.5 shrink-0 text-ink-secondary"
                  aria-hidden="true"
                />
                <span className="hidden md:inline">Search</span>
                <kbd
                  aria-hidden="true"
                  className="hidden items-center rounded border border-border-strong bg-surface px-1.5 py-0.5 font-sans text-[11px] leading-none font-medium text-ink-muted xl:inline-flex dark:border-border-strong dark:bg-surface-elevated/90 dark:text-ink-secondary"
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

                    <div ref={searchResultsScrollRef} className="max-h-72 overflow-y-auto p-1.5">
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
                        <div
                          className="relative w-full"
                          style={{ height: `${searchVirtualizer.getTotalSize()}px` }}
                        >
                          {searchVirtualizer.getVirtualItems().map((virtualRow) => {
                            const loc = searchResults[virtualRow.index];
                            if (!loc) return null;
                            const idx = virtualRow.index;
                            return (
                              <button
                                key={`${loc.slug ?? loc.name}-${loc.latitude}-${loc.longitude}`}
                                ref={searchVirtualizer.measureElement}
                                data-index={idx}
                                type="button"
                                onClick={() => handleChooseResult(loc)}
                                style={{
                                  position: "absolute",
                                  top: 0,
                                  left: 0,
                                  width: "100%",
                                  transform: `translateY(${virtualRow.start}px)`,
                                }}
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
                            );
                          })}
                        </div>
                      )}
                    </div>
                  </div>
                )}
              </div>

              <SettingsPopover
                unit={unit}
                onChangeUnit={(next) => {
                  if (next !== unit) {
                    onToggleUnit();
                  }
                }}
                theme={theme}
                onChangeTheme={(next) => {
                  if (next !== theme) {
                    onToggleTheme();
                  }
                }}
              />
            </div>
          </div>
      </div>
    </header>
  );
}
