import { Badge } from "@/components/ui/badge";
import { trapTabKey } from "@/lib/a11y";
import { searchLocations } from "@/lib/api";
import { OPEN_SEARCH_EVENT } from "@/lib/keyboard-shortcuts";
import { getPopularSpotlightLocations } from "@/lib/model-comparison-export";
import { usePrefetchResort } from "@/lib/prefetch-resort";
import { mergeSearchResults, searchCuratedLocal } from "@/lib/spotlight-match";
import { type SavedMountain, getSavedMountainId } from "@/lib/store";
import { type UnitSystem, formatElevation } from "@/lib/units";
import { cn } from "@/lib/utils";
import type { SearchLocationResult } from "@cirque/contracts";
import { useQuery } from "@tanstack/react-query";
import { useVirtualizer } from "@tanstack/react-virtual";
import { Bookmark, Loader2, MapPin, RefreshCw, Search, X } from "lucide-react";
import {
  type KeyboardEvent,
  type RefObject,
  memo,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";

export interface SpotlightSearchProps {
  onSelectLocation: (loc: SearchLocationResult) => void;
  savedMountains: SavedMountain[];
  onSelectSavedMountain: (mountain: SavedMountain) => void;
  unit: UnitSystem;
}

function getSpotlightStatusMessage({
  hasSearchQuery,
  isSearchLoading,
  isError,
  error,
  debouncedQuery,
  resultCount,
}: {
  hasSearchQuery: boolean;
  isSearchLoading: boolean;
  isError: boolean;
  error: unknown;
  debouncedQuery: string;
  resultCount: number;
}): string {
  if (!hasSearchQuery) return "";
  if (isSearchLoading) return "Searching global mountains…";
  if (isError) return error instanceof Error ? error.message : "Search failed";
  if (resultCount === 0) return `No peaks found for "${debouncedQuery}"`;
  return `${resultCount} ${resultCount === 1 ? "peak" : "peaks"} found`;
}

function nextSpotlightHighlightIndex(
  currentIndex: number,
  key: string,
  count: number,
): number | null {
  if (count <= 0) return null;
  if (key === "ArrowDown") return (currentIndex + 1) % count;
  if (key === "ArrowUp") return currentIndex <= 0 ? count - 1 : currentIndex - 1;
  if (key === "Home") return 0;
  if (key === "End") return count - 1;
  return null;
}

function resolveEnterSelection(
  results: SearchLocationResult[],
  highlightIndex: number,
): SearchLocationResult | undefined {
  if (results.length === 0) return undefined;
  return highlightIndex >= 0 && results[highlightIndex]
    ? results[highlightIndex]
    : results[0];
}

function SpotlightRetryRow({ message, onRetry }: { message: string; onRetry: () => void }) {
  return (
    <div className="flex items-center justify-between gap-3 px-3 py-2.5 text-xs">
      <span className="min-w-0 text-rose">{message}</span>
      <button
        type="button"
        aria-label="Retry search"
        onClick={onRetry}
        className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-border-strong bg-surface px-2.5 py-1 text-xs font-medium text-ink transition-colors hover:bg-surface-subtle cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-glacier"
      >
        <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
        Retry
      </button>
    </div>
  );
}

const SpotlightResultsBody = memo(function SpotlightResultsBody({
  listboxId,
  optionIdPrefix,
  hasSearchQuery,
  savedMountains,
  debouncedQuery,
  isLoading,
  isError,
  error,
  searchResults,
  highlightIndex,
  unit,
  scrollRef,
  virtualizer,
  onSelectSaved,
  onChooseResult,
  onPrefetchResort,
  onRetry,
}: {
  listboxId: string;
  optionIdPrefix: string;
  hasSearchQuery: boolean;
  savedMountains: SavedMountain[];
  debouncedQuery: string;
  isLoading: boolean;
  isError: boolean;
  error: unknown;
  searchResults: SearchLocationResult[];
  highlightIndex: number;
  unit: UnitSystem;
  scrollRef: RefObject<HTMLDivElement | null>;
  virtualizer: ReturnType<typeof useVirtualizer<HTMLDivElement, Element>>;
  onSelectSaved: (m: SavedMountain) => void;
  onChooseResult: (loc: SearchLocationResult) => void;
  onPrefetchResort: (slug: string) => void;
  onRetry: () => void;
}) {
  if (!hasSearchQuery) {
    const savedCuratedSlugs = new Set<string>();
    for (let i = 0; i < savedMountains.length; i += 1) {
      const m = savedMountains[i]!;
      if (m.kind === "curated") savedCuratedSlugs.add(m.slug);
    }
    const popularLocations = getPopularSpotlightLocations(savedCuratedSlugs);

    return (
      <div ref={scrollRef} className="max-h-72 overflow-y-auto p-1.5">
        <div className="space-y-3 px-2.5 py-2.5">
          {savedMountains.length > 0 && (
            <div className="space-y-2">
              <p className="text-xs font-medium text-ink-muted">Saved on this device</p>
              <div className="flex flex-wrap gap-1.5">
                {savedMountains.map((m) => (
                  <button
                    key={getSavedMountainId(m)}
                    type="button"
                    onClick={() => onSelectSaved(m)}
                    onMouseEnter={() => {
                      if (m.kind === "curated") onPrefetchResort(m.slug);
                    }}
                    onFocus={() => {
                      if (m.kind === "curated") onPrefetchResort(m.slug);
                    }}
                    className="inline-flex items-center gap-1.5 rounded-full border border-border-strong/75 bg-surface-subtle/80 px-2.5 py-1 text-xs font-medium text-ink transition-colors duration-150 hover:border-glacier/50 hover:bg-surface cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-glacier dark:border-border dark:hover:border-glacier/55 dark:hover:bg-surface-elevated"
                  >
                    <Bookmark className="h-3 w-3 text-glacier" aria-hidden="true" />
                    <span>{m.name}</span>
                  </button>
                ))}
              </div>
            </div>
          )}

          {popularLocations.length > 0 && (
            <div className="space-y-2" data-testid="spotlight-popular-peaks">
              <p className="text-xs font-medium text-ink-muted">Popular peaks</p>
              <div className="flex flex-wrap gap-1.5">
                {popularLocations.map((loc) => (
                  <button
                    key={loc.slug ?? loc.name}
                    type="button"
                    onClick={() => onChooseResult(loc)}
                    onMouseEnter={() => {
                      if (loc.slug) onPrefetchResort(loc.slug);
                    }}
                    onFocus={() => {
                      if (loc.slug) onPrefetchResort(loc.slug);
                    }}
                    className="inline-flex items-center gap-1.5 rounded-full border border-border/80 bg-surface-subtle/60 px-2.5 py-1 text-xs font-medium text-ink-secondary transition-colors duration-150 hover:border-glacier/45 hover:bg-surface hover:text-ink cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-glacier dark:border-border dark:hover:border-glacier/50 dark:hover:bg-surface-elevated"
                  >
                    <MapPin className="h-3 w-3 text-glacier" aria-hidden="true" />
                    <span>{loc.name}</span>
                  </button>
                ))}
              </div>
            </div>
          )}

          <p className="pt-0.5 text-xs text-ink-muted">
            Type at least 2 characters to search curated resorts and global peaks.
          </p>
        </div>
      </div>
    );
  }

  if (isLoading) {
    return (
      <div ref={scrollRef} className="max-h-72 overflow-y-auto p-1.5">
        <div className="flex items-center gap-2 px-3 py-3 text-xs text-ink-muted">
          <Loader2 className="h-3.5 w-3.5 animate-spin text-glacier" aria-hidden="true" />
          Searching global mountains…
        </div>
      </div>
    );
  }

  const errorMessage = error instanceof Error ? error.message : "Search failed";
  if (isError && searchResults.length === 0) {
    return (
      <div ref={scrollRef} className="max-h-72 overflow-y-auto p-1.5">
        <SpotlightRetryRow message={errorMessage} onRetry={onRetry} />
      </div>
    );
  }

  if (searchResults.length === 0) {
    return (
      <div ref={scrollRef} className="max-h-72 overflow-y-auto p-1.5">
        <div className="px-3 py-3 text-xs text-ink-muted">
          No peaks found for “{debouncedQuery}”
        </div>
      </div>
    );
  }

  return (
    <div ref={scrollRef} className="max-h-72 overflow-y-auto p-1.5">
      <div
        id={listboxId}
        role="listbox"
        aria-label="Mountain search results"
        className="relative w-full"
        style={{ height: `${virtualizer.getTotalSize()}px` }}
      >
        {virtualizer.getVirtualItems().map((virtualRow) => {
          const loc = searchResults[virtualRow.index];
          if (!loc) return null;
          const idx = virtualRow.index;
          const isHighlighted = idx === highlightIndex;
          return (
            <button
              key={`${loc.slug ?? loc.name}-${loc.latitude}-${loc.longitude}`}
              id={`${optionIdPrefix}-${idx}`}
              role="option"
              aria-selected={isHighlighted}
              tabIndex={-1}
              ref={virtualizer.measureElement}
              data-index={idx}
              type="button"
              onClick={() => onChooseResult(loc)}
              onMouseEnter={() => {
                if (loc.isCurated && loc.slug) onPrefetchResort(loc.slug);
              }}
              style={{
                position: "absolute",
                top: 0,
                left: 0,
                width: "100%",
                transform: `translateY(${virtualRow.start}px)`,
              }}
              className={cn(
                "flex w-full items-center justify-between gap-2 rounded-xl px-2.5 py-2 text-left transition-colors duration-150 cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-glacier",
                isHighlighted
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
                  <p className="truncate text-xs font-semibold text-ink">{loc.name}</p>
                  <p className="truncate text-[11px] text-ink-muted tabular-nums">
                    {loc.region}
                    {loc.country ? `, ${loc.country}` : ""} • {formatElevation(loc.elevationM, unit)}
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
      {isError && (
        <SpotlightRetryRow message={`Live search unavailable: ${errorMessage}`} onRetry={onRetry} />
      )}
    </div>
  );
});

function SpotlightSearchTrigger({
  triggerRef,
  isOpen,
  onToggle,
}: {
  triggerRef: RefObject<HTMLButtonElement | null>;
  isOpen: boolean;
  onToggle: () => void;
}) {
  return (
    <button
      ref={triggerRef}
      type="button"
      onClick={onToggle}
      aria-expanded={isOpen}
      aria-haspopup="dialog"
      className="inline-flex h-8 w-8 items-center justify-center gap-1.5 rounded-full border border-border-strong/75 bg-surface-subtle/80 text-xs font-medium text-ink-secondary shadow-2xs transition-colors duration-150 hover:bg-surface hover:text-ink cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-glacier md:h-9 md:w-auto md:px-3 dark:border-border dark:bg-surface-subtle/85 dark:hover:border-glacier/40 dark:hover:bg-surface-elevated"
    >
      <Search className="h-3.5 w-3.5 shrink-0 text-ink-secondary" aria-hidden="true" />
      <span aria-hidden="true" className="hidden md:inline">
        Search
      </span>
      <span className="sr-only">Search mountains worldwide</span>
      <kbd
        aria-hidden="true"
        className="hidden items-center rounded border border-border-strong bg-surface px-1.5 py-0.5 font-sans text-[11px] leading-none font-medium text-ink-muted xl:inline-flex dark:border-border-strong dark:bg-surface-elevated/90 dark:text-ink-secondary"
      >
        ⌘K
      </kbd>
    </button>
  );
}

function SpotlightSearchInputRow({
  inputRef,
  searchInput,
  hasVisibleResultsList,
  listboxId,
  activeOptionId,
  onChange,
  onKeyDown,
  onClear,
}: {
  inputRef: RefObject<HTMLInputElement | null>;
  searchInput: string;
  hasVisibleResultsList: boolean;
  listboxId: string;
  activeOptionId: string | undefined;
  onChange: (value: string) => void;
  onKeyDown: (event: KeyboardEvent<HTMLInputElement>) => void;
  onClear: () => void;
}) {
  return (
    <div className="relative flex items-center border-b border-border px-3">
      <Search className="h-4 w-4 shrink-0 text-ink-secondary" aria-hidden="true" />
      <input
        ref={inputRef}
        type="search"
        role="combobox"
        aria-autocomplete="list"
        aria-expanded={hasVisibleResultsList}
        aria-controls={hasVisibleResultsList ? listboxId : undefined}
        aria-activedescendant={activeOptionId}
        aria-label="Search mountains worldwide"
        placeholder="Search any peak (Zermatt, Alta...)"
        value={searchInput}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={onKeyDown}
        className="h-11 w-full bg-transparent px-2.5 text-sm text-ink placeholder:text-ink-muted focus:outline-none"
      />
      {searchInput ? (
        <button
          type="button"
          aria-label="Clear mountain search"
          onClick={onClear}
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
  );
}

export const SpotlightSearch = memo(function SpotlightSearch({
  onSelectLocation,
  savedMountains,
  onSelectSavedMountain,
  unit,
}: SpotlightSearchProps) {
  const baseId = useId();
  const listboxId = `${baseId}-listbox`;
  const optionIdPrefix = `${baseId}-option`;
  const prefetchResort = usePrefetchResort();
  const [searchInput, setSearchInput] = useState("");
  const [debouncedQuery, setDebouncedQuery] = useState("");
  const [isSearchOpen, setIsSearchOpen] = useState(false);
  const [highlightIndex, setHighlightIndex] = useState(-1);
  const searchContainerRef = useRef<HTMLDivElement | null>(null);
  const searchDialogRef = useRef<HTMLDialogElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const searchTriggerRef = useRef<HTMLButtonElement | null>(null);
  const searchResultsScrollRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const trimmed = searchInput.trim();
    if (trimmed.length < 2) {
      setDebouncedQuery("");
      return;
    }
    const timer = window.setTimeout(() => setDebouncedQuery(trimmed), 250);
    return () => window.clearTimeout(timer);
  }, [searchInput]);

  useEffect(() => {
    if (!isSearchOpen) return;
    const raf = window.requestAnimationFrame(() => {
      searchInputRef.current?.focus();
      searchInputRef.current?.select();
    });
    return () => window.cancelAnimationFrame(raf);
  }, [isSearchOpen]);

  useEffect(() => {
    if (!isSearchOpen) return;

    const handlePointerDown = (event: MouseEvent) => {
      if (
        searchContainerRef.current &&
        !searchContainerRef.current.contains(event.target as Node)
      ) {
        setIsSearchOpen(false);
        setHighlightIndex(-1);
      }
    };

    const handleDocumentKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        setIsSearchOpen(false);
        setHighlightIndex(-1);
        searchTriggerRef.current?.focus();
        return;
      }
      trapTabKey(event, searchDialogRef.current);
    };

    document.addEventListener("mousedown", handlePointerDown);
    document.addEventListener("keydown", handleDocumentKeyDown);
    return () => {
      document.removeEventListener("mousedown", handlePointerDown);
      document.removeEventListener("keydown", handleDocumentKeyDown);
    };
  }, [isSearchOpen]);

  useEffect(() => {
    const openAndFocus = () => {
      setIsSearchOpen(true);
      window.requestAnimationFrame(() => {
        searchInputRef.current?.focus();
        searchInputRef.current?.select();
      });
    };
    const handleGlobalKeyDown = (event: globalThis.KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        openAndFocus();
      }
    };
    window.addEventListener("keydown", handleGlobalKeyDown);
    window.addEventListener(OPEN_SEARCH_EVENT, openAndFocus);
    return () => {
      window.removeEventListener("keydown", handleGlobalKeyDown);
      window.removeEventListener(OPEN_SEARCH_EVENT, openAndFocus);
    };
  }, []);

  const searchQuery = useQuery({
    queryKey: ["search-locations", debouncedQuery],
    queryFn: ({ signal }) => searchLocations(debouncedQuery, { signal }),
    enabled: isSearchOpen && debouncedQuery.length >= 2,
    staleTime: 1000 * 60 * 5,
  });

  const trimmedInput = searchInput.trim();
  const hasSearchQuery = trimmedInput.length >= 2;
  // Curated resorts resolve instantly from the bundled catalog on every keystroke; the (debounced)
  // network results are appended once they arrive for the *current* query, so rows never jump.
  const localResults = useMemo(
    () => (hasSearchQuery ? searchCuratedLocal(trimmedInput) : []),
    [hasSearchQuery, trimmedInput],
  );
  const remoteSettled = trimmedInput === debouncedQuery && !searchQuery.isFetching;
  const searchResults = useMemo(
    () => mergeSearchResults(localResults, remoteSettled ? searchQuery.data : undefined),
    [localResults, remoteSettled, searchQuery.data],
  );
  // Only block on the spinner when there is nothing to show yet.
  const isSearchLoading = hasSearchQuery && !remoteSettled && searchResults.length === 0;
  const hasVisibleResultsList =
    isSearchOpen && hasSearchQuery && !isSearchLoading && searchResults.length > 0;
  const activeOptionId =
    hasVisibleResultsList && highlightIndex >= 0 && highlightIndex < searchResults.length
      ? `${optionIdPrefix}-${highlightIndex}`
      : undefined;

  const liveStatusMessage = getSpotlightStatusMessage({
    hasSearchQuery,
    isSearchLoading,
    isError: searchQuery.isError && searchResults.length === 0,
    error: searchQuery.error,
    debouncedQuery,
    resultCount: searchResults.length,
  });

  const searchVirtualizer = useVirtualizer({
    count: searchResults.length,
    getScrollElement: () => searchResultsScrollRef.current,
    estimateSize: () => 56,
    overscan: 6,
    initialRect: { width: 340, height: 288 },
  });

  useEffect(() => {
    if (highlightIndex < 0 || highlightIndex >= searchResults.length) return;
    searchVirtualizer.scrollToIndex(highlightIndex, { align: "auto" });
    const highlighted = searchResults[highlightIndex];
    if (highlighted?.isCurated && highlighted.slug) {
      prefetchResort(highlighted.slug);
    }
  }, [highlightIndex, searchResults, searchVirtualizer, prefetchResort]);

  const closeSpotlight = useCallback((restoreFocus = false) => {
    setIsSearchOpen(false);
    setHighlightIndex(-1);
    if (restoreFocus) {
      searchTriggerRef.current?.focus();
    }
  }, []);

  const handleChooseResult = useCallback(
    (loc: SearchLocationResult) => {
      onSelectLocation(loc);
      setSearchInput("");
      setDebouncedQuery("");
      closeSpotlight(false);
    },
    [onSelectLocation, closeSpotlight],
  );

  const handleSelectSaved = useCallback(
    (m: SavedMountain) => {
      onSelectSavedMountain(m);
      setSearchInput("");
      setDebouncedQuery("");
      closeSpotlight(false);
    },
    [onSelectSavedMountain, closeSpotlight],
  );

  const handleRetry = useCallback(() => {
    void searchQuery.refetch();
    // The Retry button unmounts while the request is in flight; keep focus in
    // the combobox so keyboard users are not dropped to <body>.
    searchInputRef.current?.focus();
  }, [searchQuery]);

  const handleSearchKeyDown = useCallback(
    (event: KeyboardEvent<HTMLInputElement>) => {
      if (event.key === "Escape") {
        event.preventDefault();
        closeSpotlight(true);
        return;
      }
      if (!hasVisibleResultsList) return;
      const nextIndex = nextSpotlightHighlightIndex(highlightIndex, event.key, searchResults.length);
      if (nextIndex !== null) {
        event.preventDefault();
        setHighlightIndex(nextIndex);
        return;
      }
      if (event.key === "Enter") {
        const selected = resolveEnterSelection(searchResults, highlightIndex);
        if (selected) {
          event.preventDefault();
          handleChooseResult(selected);
        }
      }
    },
    [closeSpotlight, hasVisibleResultsList, highlightIndex, searchResults, handleChooseResult],
  );

  const handleInputChange = useCallback((value: string) => {
    setSearchInput(value);
    setHighlightIndex(-1);
  }, []);

  const handleClearInput = useCallback(() => {
    setSearchInput("");
    setDebouncedQuery("");
    setHighlightIndex(-1);
    searchInputRef.current?.focus();
  }, []);

  const handleToggleOpen = useCallback(() => {
    setIsSearchOpen((prev) => !prev);
  }, []);

  return (
    <div ref={searchContainerRef} className="relative">
      <SpotlightSearchTrigger
        triggerRef={searchTriggerRef}
        isOpen={isSearchOpen}
        onToggle={handleToggleOpen}
      />

      {isSearchOpen && (
        <dialog
          ref={searchDialogRef}
          open
          aria-label="Mountain Spotlight Search"
          className="fixed inset-x-3 top-16 z-50 mx-auto my-0 w-[min(23rem,calc(100vw-1.5rem))] max-w-none overflow-hidden rounded-2xl border border-border-strong bg-surface-elevated/98 p-0 text-ink shadow-2xl backdrop-blur-xl sm:absolute sm:inset-x-auto sm:top-auto sm:right-0 sm:mx-0 sm:mt-2 sm:w-[23rem] dark:border-border-strong dark:bg-[#0c1a30]/98 dark:shadow-[0_20px_50px_-12px_rgba(2,6,23,0.92)]"
        >
          <SpotlightSearchInputRow
            inputRef={searchInputRef}
            searchInput={searchInput}
            hasVisibleResultsList={hasVisibleResultsList}
            listboxId={listboxId}
            activeOptionId={activeOptionId}
            onChange={handleInputChange}
            onKeyDown={handleSearchKeyDown}
            onClear={handleClearInput}
          />

          <div role="status" aria-live="polite" className="sr-only">
            {liveStatusMessage}
          </div>

          <SpotlightResultsBody
            listboxId={listboxId}
            optionIdPrefix={optionIdPrefix}
            hasSearchQuery={hasSearchQuery}
            savedMountains={savedMountains}
            debouncedQuery={debouncedQuery}
            isLoading={isSearchLoading}
            isError={searchQuery.isError}
            error={searchQuery.error}
            searchResults={searchResults}
            highlightIndex={highlightIndex}
            unit={unit}
            scrollRef={searchResultsScrollRef}
            virtualizer={searchVirtualizer}
            onSelectSaved={handleSelectSaved}
            onChooseResult={handleChooseResult}
            onPrefetchResort={prefetchResort}
            onRetry={handleRetry}
          />
          {hasVisibleResultsList && (
            <div className="flex items-center justify-between border-t border-border/70 bg-surface-subtle/40 px-3 py-1.5 text-[11px] text-ink-muted tabular-nums">
              <span>
                {searchResults.length} {searchResults.length === 1 ? "peak" : "peaks"}
              </span>
              <span className="hidden sm:inline">↑↓ navigate · ↵ open · Esc close</span>
            </div>
          )}
        </dialog>
      )}
    </div>
  );
});
