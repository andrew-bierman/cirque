import { PrimaryNavPill } from "@/components/PrimaryNavPill";
import { SiteFooter } from "@/components/SiteFooter";
import { useThemeMode } from "@/lib/use-theme";
import { Link } from "@tanstack/react-router";
import { Moon, Sun } from "lucide-react";
import type { ReactNode } from "react";

export interface EditorialChromeProps {
  children: ReactNode;
}

/** Shared calm header and footer shell for Cirque editorial pages (/about, /privacy, /). */
export function EditorialChrome({ children }: EditorialChromeProps) {
  const { theme, toggleTheme } = useThemeMode();

  return (
    <div className="min-h-screen bg-canvas text-ink alpine-sky-clear">
      <header className="relative z-30 border-b border-border/70 bg-surface/80 backdrop-blur-2xl backdrop-saturate-150 shadow-[inset_0_1px_0_rgba(255,255,255,0.45)] dark:bg-surface/75 dark:shadow-[inset_0_1px_0_rgba(255,255,255,0.06)]">
        <div className="mx-auto max-w-6xl px-4 py-2 sm:px-6 lg:py-0">
          <div className="flex flex-col gap-2 lg:h-14 lg:flex-row lg:items-center lg:justify-between lg:gap-4">
            <div className="flex items-center justify-between gap-3 lg:contents">
              <Link
                to="/"
                className="flex shrink-0 items-center gap-2 rounded-lg focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-glacier lg:order-1"
              >
                <img
                  src="/cirque-icon.png"
                  alt="Cirque"
                  className="h-8 w-8 rounded-lg shadow-2xs ring-1 ring-black/15 dark:ring-white/20"
                />
                <span className="text-base font-semibold tracking-tight text-ink">Cirque</span>
              </Link>

              <button
                type="button"
                onClick={toggleTheme}
                aria-label={theme === "dark" ? "Switch to light mode" : "Switch to dark mode"}
                title={theme === "dark" ? "Switch to light mode" : "Switch to dark mode"}
                className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-full border border-border-strong/75 bg-surface-subtle/80 text-ink shadow-2xs transition-colors hover:bg-surface cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-glacier lg:order-3"
              >
                {theme === "dark" ? (
                  <Sun className="h-4 w-4 text-amber" aria-hidden="true" />
                ) : (
                  <Moon className="h-4 w-4 text-ink-secondary" aria-hidden="true" />
                )}
              </button>
            </div>

            <div className="flex justify-center lg:order-2">
              <PrimaryNavPill ariaLabel="Page navigation" />
            </div>
          </div>
        </div>
      </header>

      {children}

      <div className="mx-auto max-w-6xl px-4 sm:px-6">
        <SiteFooter className="mt-0" />
      </div>
    </div>
  );
}
