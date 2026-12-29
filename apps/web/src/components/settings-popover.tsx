import { getFocusableElements, trapTabKey } from "@/lib/a11y";
import { useDualSeasonEnabled } from "@/lib/season-mode";
import { defaultToDashboardAtom, seasonAtom, unitAtom } from "@/lib/store";
import type { ThemeMode } from "@/lib/theme";
import type { UnitSystem } from "@/lib/units";
import { useIsHydrated } from "@/lib/use-hydrated";
import { useThemeMode } from "@/lib/use-theme";
import { cn } from "@/lib/utils";
import type { SeasonMode } from "@cirque/contracts";
import { useAtom } from "jotai";
import { Moon, SlidersHorizontal, Snowflake, Sun } from "lucide-react";
import { useEffect, useRef, useState } from "react";

const SEGMENTED_BTN_BASE =
  "inline-flex h-7 items-center justify-center gap-1.5 rounded-full px-2.5 text-xs font-medium transition-colors duration-150 cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-glacier";
const SEGMENTED_BTN_ACTIVE =
  "bg-surface-elevated text-ink shadow-xs dark:bg-glacier/18 dark:text-ink dark:ring-1 dark:ring-inset dark:ring-glacier/40";
const SEGMENTED_BTN_INACTIVE =
  "text-ink-muted hover:text-ink dark:text-ink-muted dark:hover:text-ink";

function SeasonSettingSection({
  seasonProp,
  onChangeSeason,
}: {
  seasonProp?: SeasonMode;
  onChangeSeason?: (season: SeasonMode) => void;
}) {
  const [storedSeason, setStoredSeason] = useAtom(seasonAtom);
  const dualSeasonEnabled = useDualSeasonEnabled();
  if (!dualSeasonEnabled) {
    return null;
  }

  const effectiveSeason: SeasonMode = seasonProp ?? storedSeason;
  const selectSeason = (next: SeasonMode) => {
    if (next === effectiveSeason) return;
    if (onChangeSeason) onChangeSeason(next);
    else setStoredSeason(next);
  };

  return (
    <div className="space-y-1.5">
      <p className="text-xs font-medium text-ink-secondary">Season</p>
      <div
        role="group"
        aria-label="Season"
        className="grid grid-cols-2 rounded-full border border-border/75 bg-surface-subtle/80 p-0.5 dark:border-border dark:bg-surface-subtle/85"
      >
        <button
          type="button"
          aria-pressed={effectiveSeason === "winter"}
          onClick={() => selectSeason("winter")}
          className={cn(
            SEGMENTED_BTN_BASE,
            effectiveSeason === "winter"
              ? SEGMENTED_BTN_ACTIVE
              : SEGMENTED_BTN_INACTIVE,
          )}
        >
          <Snowflake className="h-3.5 w-3.5 text-glacier" aria-hidden="true" />
          <span>Winter</span>
        </button>
        <button
          type="button"
          aria-pressed={effectiveSeason === "summer"}
          onClick={() => selectSeason("summer")}
          className={cn(
            SEGMENTED_BTN_BASE,
            effectiveSeason === "summer"
              ? SEGMENTED_BTN_ACTIVE
              : SEGMENTED_BTN_INACTIVE,
          )}
        >
          <Sun className="h-3.5 w-3.5 text-amber" aria-hidden="true" />
          <span>Summer</span>
        </button>
      </div>
    </div>
  );
}

export interface SettingsPopoverProps {
  unit?: UnitSystem;
  onChangeUnit?: (unit: UnitSystem) => void;
  theme?: ThemeMode;
  onChangeTheme?: (theme: ThemeMode) => void;
  season?: SeasonMode;
  onChangeSeason?: (season: SeasonMode) => void;
}

export function SettingsPopover({
  unit: unitProp,
  onChangeUnit,
  theme: themeProp,
  onChangeTheme,
  season: seasonProp,
  onChangeSeason,
}: SettingsPopoverProps) {
  const [storedUnit, setStoredUnit] = useAtom(unitAtom);
  const { theme: hookTheme, toggleTheme: hookToggleTheme } = useThemeMode();
  const isHydrated = useIsHydrated();
  const [isOpen, setIsOpen] = useState(false);
  const [defaultToDashboard, setDefaultToDashboard] = useAtom(defaultToDashboardAtom);

  const containerRef = useRef<HTMLDivElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const dialogRef = useRef<HTMLDialogElement | null>(null);

  useEffect(() => {
    if (!isOpen) {
      return;
    }

    const raf = window.requestAnimationFrame(() => {
      const firstFocusable = getFocusableElements(dialogRef.current)[0];
      firstFocusable?.focus();
    });

    const handlePointerDown = (event: MouseEvent) => {
      if (
        containerRef.current &&
        !containerRef.current.contains(event.target as Node)
      ) {
        setIsOpen(false);
      }
    };

    const handleKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        setIsOpen(false);
        triggerRef.current?.focus();
        return;
      }
      trapTabKey(event, dialogRef.current);
    };

    document.addEventListener("mousedown", handlePointerDown);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      window.cancelAnimationFrame(raf);
      document.removeEventListener("mousedown", handlePointerDown);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [isOpen]);

  const effectiveUnit: UnitSystem =
    unitProp ?? (isHydrated ? storedUnit : "imperial");
  const effectiveTheme: ThemeMode = themeProp ?? hookTheme;

  const handleSelectUnit = (next: UnitSystem) => {
    if (next === effectiveUnit) {
      return;
    }
    if (onChangeUnit) {
      onChangeUnit(next);
    } else {
      setStoredUnit(next);
    }
  };

  const handleSelectTheme = (next: ThemeMode) => {
    if (next === effectiveTheme) {
      return;
    }
    if (onChangeTheme) {
      onChangeTheme(next);
    } else {
      hookToggleTheme();
    }
  };

  const effectiveDefaultToDashboard = isHydrated ? defaultToDashboard : false;

  const handleToggleDefaultToDashboard = () => {
    setDefaultToDashboard(!effectiveDefaultToDashboard);
  };

  const segmentedBtnBase =
    "inline-flex h-7 items-center justify-center gap-1.5 rounded-full px-2.5 text-xs font-medium transition-colors duration-150 cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-glacier";
  const segmentedBtnActive =
    "bg-surface-elevated text-ink shadow-xs dark:bg-glacier/18 dark:text-ink dark:ring-1 dark:ring-inset dark:ring-glacier/40";
  const segmentedBtnInactive =
    "text-ink-muted hover:text-ink dark:text-ink-muted dark:hover:text-ink";

  return (
    <div ref={containerRef} className="relative">
      <button
        ref={triggerRef}
        type="button"
        onClick={() => setIsOpen((prev) => !prev)}
        aria-expanded={isOpen}
        aria-haspopup="dialog"
        aria-label="Settings"
        title="Settings"
        className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-border-strong/75 bg-surface-subtle/80 text-ink shadow-2xs transition-colors duration-150 hover:bg-surface cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-glacier sm:h-9 sm:w-9 dark:border-border dark:bg-surface-subtle/85 dark:hover:border-glacier/40 dark:hover:bg-surface-elevated"
      >
        <SlidersHorizontal
          className="h-4 w-4 text-ink-secondary"
          aria-hidden="true"
        />
      </button>

      {isOpen && (
        <dialog
          ref={dialogRef}
          open
          aria-label="Settings"
          className="absolute right-0 left-auto z-50 m-0 mt-2 w-72 overflow-hidden rounded-2xl border border-border-strong bg-surface-elevated/98 p-3.5 text-ink shadow-2xl backdrop-blur-xl dark:border-border-strong dark:bg-[#0c1a30]/98 dark:shadow-[0_20px_50px_-12px_rgba(2,6,23,0.92)]"
        >
          <div className="space-y-3.5">
            <div className="space-y-1.5">
              <p className="text-xs font-medium text-ink-secondary">Units</p>
              <div
                role="group"
                aria-label="Units"
                className="grid grid-cols-2 rounded-full border border-border/75 bg-surface-subtle/80 p-0.5 dark:border-border dark:bg-surface-subtle/85"
              >
                <button
                  type="button"
                  aria-pressed={effectiveUnit === "imperial"}
                  onClick={() => handleSelectUnit("imperial")}
                  className={cn(
                    segmentedBtnBase,
                    "tabular-nums",
                    effectiveUnit === "imperial"
                      ? segmentedBtnActive
                      : segmentedBtnInactive,
                  )}
                >
                  °F / in
                </button>
                <button
                  type="button"
                  aria-pressed={effectiveUnit === "metric"}
                  onClick={() => handleSelectUnit("metric")}
                  className={cn(
                    segmentedBtnBase,
                    "tabular-nums",
                    effectiveUnit === "metric"
                      ? segmentedBtnActive
                      : segmentedBtnInactive,
                  )}
                >
                  °C / cm
                </button>
              </div>
            </div>

            <div className="space-y-1.5">
              <p className="text-xs font-medium text-ink-secondary">
                Appearance
              </p>
              <div
                role="group"
                aria-label="Appearance"
                className="grid grid-cols-2 rounded-full border border-border/75 bg-surface-subtle/80 p-0.5 dark:border-border dark:bg-surface-subtle/85"
              >
                <button
                  type="button"
                  aria-pressed={effectiveTheme === "light"}
                  onClick={() => handleSelectTheme("light")}
                  className={cn(
                    segmentedBtnBase,
                    effectiveTheme === "light"
                      ? segmentedBtnActive
                      : segmentedBtnInactive,
                  )}
                >
                  <Sun className="h-3.5 w-3.5 text-amber" aria-hidden="true" />
                  <span>Light</span>
                </button>
                <button
                  type="button"
                  aria-pressed={effectiveTheme === "dark"}
                  onClick={() => handleSelectTheme("dark")}
                  className={cn(
                    segmentedBtnBase,
                    effectiveTheme === "dark"
                      ? segmentedBtnActive
                      : segmentedBtnInactive,
                  )}
                >
                  <Moon
                    className="h-3.5 w-3.5 text-ink-secondary"
                    aria-hidden="true"
                  />
                  <span>Dark</span>
                </button>
              </div>
            </div>

            <SeasonSettingSection
              seasonProp={seasonProp}
              onChangeSeason={onChangeSeason}
            />

            <div className="flex items-center justify-between gap-3 border-t border-border/70 pt-3">
              <div className="min-w-0">
                <p className="text-xs font-medium text-ink">
                  Start on Dashboard
                </p>
                <p className="text-[11px] text-ink-muted">
                  Open /dashboard on launch
                </p>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={effectiveDefaultToDashboard}
                aria-label="Start on Dashboard"
                onClick={handleToggleDefaultToDashboard}
                className={cn(
                  "relative inline-flex h-6 w-10 shrink-0 items-center rounded-full border p-0.5 transition-colors duration-150 cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-glacier",
                  effectiveDefaultToDashboard
                    ? "border-glacier/60 bg-glacier"
                    : "border-border-strong/75 bg-surface-subtle",
                )}
              >
                <span
                  aria-hidden="true"
                  className={cn(
                    "inline-block h-4.5 w-4.5 rounded-full bg-white shadow-xs transition-transform duration-150",
                    effectiveDefaultToDashboard ? "translate-x-4" : "translate-x-0",
                  )}
                />
              </button>
            </div>
          </div>
        </dialog>
      )}
    </div>
  );
}
