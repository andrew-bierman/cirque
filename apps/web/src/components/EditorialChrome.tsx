import { useThemeMode } from "@/lib/use-theme";
import { Link } from "@tanstack/react-router";
import { Moon, Sun } from "lucide-react";
import type { ReactNode } from "react";

export type EditorialRoutePath = "/" | "/dashboard" | "/about" | "/privacy" | "/compare" | "/map" | "/accuracy";

export type EditorialFooterLink =
  | { label: string; to: EditorialRoutePath; external?: false }
  | {
      label: string;
      to: "/forecast/$slug";
      params: { slug: string };
      external?: false;
    }
  | { label: string; href: string; external: true };

export interface EditorialNavLink {
  label: string;
  to: EditorialRoutePath;
}

export interface EditorialChromeProps {
  children: ReactNode;
  secondaryNavLink?: EditorialNavLink;
  footerLinks: ReadonlyArray<EditorialFooterLink>;
}

/** Shared minimal non-sticky header and footer shell for Cirque editorial pages. */
export function EditorialChrome({
  children,
  secondaryNavLink,
  footerLinks,
}: EditorialChromeProps) {
  const { theme, toggleTheme } = useThemeMode();

  return (
    <div className="min-h-screen bg-canvas text-ink alpine-sky-clear">
      <header className="relative z-30 border-b border-border/70 bg-surface/80 backdrop-blur-2xl backdrop-saturate-150 shadow-[inset_0_1px_0_rgba(255,255,255,0.45)] dark:bg-surface/75 dark:shadow-[inset_0_1px_0_rgba(255,255,255,0.06)]">
        <div className="mx-auto flex h-14 max-w-6xl items-center justify-between gap-4 px-4 sm:px-6">
          <Link
            to="/"
            className="flex shrink-0 items-center gap-2 rounded-lg focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-glacier"
          >
            <img
              src="/cirque-icon.png"
              alt="Cirque"
              className="h-8 w-8 rounded-lg shadow-2xs ring-1 ring-black/15 dark:ring-white/20"
            />
            <span className="text-base font-semibold tracking-tight text-ink">Cirque</span>
          </Link>

          <nav aria-label="Page navigation" className="flex shrink-0 items-center gap-2.5 sm:gap-3">
            <Link
              to="/dashboard"
              className="rounded-lg px-2 py-1 text-xs font-medium text-ink-secondary transition-colors hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-glacier sm:text-sm"
            >
              Dashboard
            </Link>

            {secondaryNavLink && (
              <Link
                to={secondaryNavLink.to}
                className="rounded-lg px-2 py-1 text-xs font-medium text-ink-secondary transition-colors hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-glacier sm:text-sm"
              >
                {secondaryNavLink.label}
              </Link>
            )}

            <button
              type="button"
              onClick={toggleTheme}
              aria-label={theme === "dark" ? "Switch to light mode" : "Switch to dark mode"}
              title={theme === "dark" ? "Switch to light mode" : "Switch to dark mode"}
              className="inline-flex h-9 w-9 items-center justify-center rounded-full border border-border-strong/75 bg-surface-subtle/80 text-ink shadow-2xs transition-colors hover:bg-surface cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-glacier"
            >
              {theme === "dark" ? (
                <Sun className="h-4 w-4 text-amber" aria-hidden="true" />
              ) : (
                <Moon className="h-4 w-4 text-ink-secondary" aria-hidden="true" />
              )}
            </button>

            <Link
              to="/forecast/$slug"
              params={{ slug: "alta" }}
              className="inline-flex h-9 items-center rounded-full bg-ink px-4 text-xs font-medium text-surface shadow-xs transition-opacity hover:opacity-90 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-glacier sm:text-sm"
            >
              Open App
            </Link>
          </nav>
        </div>
      </header>

      {children}

      <footer className="mx-auto max-w-6xl px-4 pb-10 sm:px-6">
        <div className="flex flex-wrap items-center justify-between gap-4 border-t border-border pt-6 text-xs text-ink-muted">
          <span>Cirque · Open Mountain Weather</span>
          <div className="flex flex-wrap items-center gap-5">
            {footerLinks.map((item) =>
              item.external ? (
                <a
                  key={item.label}
                  href={item.href}
                  target="_blank"
                  rel="noreferrer"
                  className="transition-colors hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-glacier"
                >
                  {item.label}
                </a>
              ) : "params" in item ? (
                <Link
                  key={item.label}
                  to={item.to}
                  params={item.params}
                  className="transition-colors hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-glacier"
                >
                  {item.label}
                </Link>
              ) : (
                <Link
                  key={item.label}
                  to={item.to}
                  className="transition-colors hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-glacier"
                >
                  {item.label}
                </Link>
              ),
            )}
          </div>
        </div>
      </footer>
    </div>
  );
}
