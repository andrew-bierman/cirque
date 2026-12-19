import { PrimaryNavPill } from "@/components/primary-nav-pill";
import { SettingsPopover } from "@/components/settings-popover";
import { SiteFooter } from "@/components/site-footer";
import { Link } from "@tanstack/react-router";
import type { ReactNode } from "react";

export interface EditorialChromeProps {
  children: ReactNode;
}

/** Shared calm header and footer shell for Cirque editorial pages (/about, /privacy, /). */
export function EditorialChrome({ children }: EditorialChromeProps) {
  return (
    <div className="min-h-screen bg-canvas text-ink alpine-sky-clear">
      <header className="relative z-30 border-b border-border/70 bg-surface/80 backdrop-blur-2xl backdrop-saturate-150 shadow-[inset_0_1px_0_rgba(255,255,255,0.45)] dark:bg-surface/75 dark:shadow-[inset_0_1px_0_rgba(255,255,255,0.06)]">
        <a
          href="#main-content"
          className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-50 focus:rounded-lg focus:bg-surface-elevated focus:px-3 focus:py-2 focus:text-xs focus:font-semibold focus:text-ink focus:shadow-lg focus:ring-2 focus:ring-glacier"
        >
          Skip to main content
        </a>
        <div className="mx-auto max-w-6xl px-3 sm:px-6">
          <div className="flex h-14 items-center justify-between gap-2 sm:grid sm:grid-cols-[1fr_auto_1fr] sm:gap-3 lg:gap-4">
            <div className="flex shrink-0 items-center sm:justify-self-start">
              <Link
                to="/"
                className="flex shrink-0 items-center gap-2 rounded-lg focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-glacier"
              >
                <img
                  src="/cirque-icon.png"
                  alt=""
                  aria-hidden="true"
                  className="h-7 w-7 rounded-lg shadow-2xs ring-1 ring-black/15 sm:h-8 sm:w-8 dark:ring-white/20"
                />
                <span className="sr-only text-base font-semibold tracking-tight text-ink sm:not-sr-only">
                  Cirque
                </span>
              </Link>
            </div>

            <div className="flex min-w-0 flex-1 justify-center sm:flex-none sm:justify-self-center">
              <PrimaryNavPill ariaLabel="Page navigation" />
            </div>

            <div className="flex shrink-0 items-center justify-end sm:justify-self-end">
              <SettingsPopover />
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
