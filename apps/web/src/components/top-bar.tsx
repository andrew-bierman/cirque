import { PrimaryNavPill } from "@/components/primary-nav-pill";
import { SettingsPopover } from "@/components/settings-popover";
import { SpotlightSearch } from "@/components/spotlight-search";
import { useOnlineStatus } from "@/lib/query-persistence";
import type { AppTab } from "@/lib/search-params";
import type { SavedMountain } from "@/lib/store";
import type { ThemeMode } from "@/lib/theme";
import type { UnitSystem } from "@/lib/units";
import type { SearchLocationResult } from "@cirque/contracts";
import { Link } from "@tanstack/react-router";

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
  // isOfflinePreview covers two different situations: the browser is offline and real
  // cached data is on screen, or a request fell back to the bundled preview fixtures.
  const isOnline = useOnlineStatus();
  const offlineIndicatorLabel = isOnline
    ? "Preview data — live API unreachable, showing sample fixtures"
    : "Offline — showing cached data";

  return (
    <header className="relative z-30 border-b border-border/70 bg-surface/80 backdrop-blur-2xl backdrop-saturate-150 shadow-[inset_0_1px_0_rgba(255,255,255,0.45)] dark:border-border dark:bg-surface/80 dark:shadow-[inset_0_1px_0_rgba(186,230,253,0.08),0_1px_12px_rgba(2,6,23,0.35)]">
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-50 focus:rounded-lg focus:bg-surface-elevated focus:px-3 focus:py-2 focus:text-xs focus:font-semibold focus:text-ink focus:shadow-lg focus:ring-2 focus:ring-glacier"
      >
        Skip to main content
      </a>
      <div className="mx-auto max-w-6xl px-2.5 sm:px-6">
        <div className="flex h-14 items-center justify-between gap-1.5 sm:grid sm:grid-cols-[1fr_auto_1fr] sm:gap-3 lg:gap-4">
          {/* Left: Logo + Cirque wordmark + offline indicator */}
          <div className="relative flex shrink-0 items-center sm:justify-self-start sm:gap-2">
            <Link
              to="/"
              className="flex shrink-0 items-center gap-2 rounded-lg text-left transition-opacity duration-150 hover:opacity-90 cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-glacier"
            >
              <img
                src="/cirque-icon.png"
                alt=""
                aria-hidden="true"
                className="h-7 w-7 rounded-lg shadow-2xs ring-1 ring-black/15 sm:h-8 sm:w-8 dark:ring-white/15"
              />
              <span className="sr-only text-base font-semibold tracking-tight text-ink sm:not-sr-only">
                Cirque
              </span>
            </Link>

            {isOfflinePreview && (
              <span
                role="img"
                // Out of flow on mobile, where the nav is centered in the space left over, so the
                // dot appearing after load does not shift it.
                className="absolute left-full ml-1 h-1.5 w-1.5 rounded-full bg-amber sm:static sm:ml-0 sm:h-2 sm:w-2 sm:shrink-0"
                title={offlineIndicatorLabel}
                aria-label={offlineIndicatorLabel}
              />
            )}
          </div>

          {/* Center: PrimaryNavPill */}
          <div className="flex min-w-0 flex-1 justify-center sm:flex-none sm:justify-self-center">
            <PrimaryNavPill
              activeTab={activeTab}
              forecastSlug={selectedSlug || "alta"}
              ariaLabel="Cirque views"
            />
          </div>

          {/* Right: Spotlight search trigger + fixed-width Settings popover */}
          <div className="flex shrink-0 items-center gap-1.5 sm:gap-2 sm:justify-self-end">
            <SpotlightSearch
              onSelectLocation={onSelectLocation}
              savedMountains={savedMountains}
              onSelectSavedMountain={onSelectSavedMountain}
              unit={unit}
            />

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
