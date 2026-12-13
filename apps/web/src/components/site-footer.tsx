import { cn } from "@/lib/utils";
import { Link } from "@tanstack/react-router";
import type { ReactNode } from "react";

export const CIRQUE_GITHUB_URL = "https://github.com/andrew-bierman/cirque";

export interface SiteFooterProps {
  metaLeft?: ReactNode;
  metaRight?: ReactNode;
  className?: string;
}

/** Shared minimal footer carrying secondary meta links (About, Privacy, GitHub). */
export function SiteFooter({ metaLeft, metaRight, className }: SiteFooterProps) {
  return (
    <footer className={cn("mt-10 border-t border-border pt-5 pb-10 text-xs text-ink-muted", className)}>
      <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
          <span>Cirque · Open Mountain Weather</span>
          {metaLeft}
        </div>

        <nav aria-label="Footer navigation" className="flex flex-wrap items-center gap-5">
          <Link
            to="/accuracy"
            className="transition-colors hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-glacier"
          >
            Accuracy
          </Link>
          <Link
            to="/research"
            className="transition-colors hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-glacier"
          >
            Research
          </Link>
          <Link
            to="/about"
            className="transition-colors hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-glacier"
          >
            About
          </Link>
          <Link
            to="/privacy"
            className="transition-colors hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-glacier"
          >
            Privacy
          </Link>
          <a
            href={CIRQUE_GITHUB_URL}
            target="_blank"
            rel="noreferrer"
            className="transition-colors hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-glacier"
          >
            GitHub
          </a>
        </nav>
      </div>

      {metaRight && (
        <div className="mt-2 flex flex-wrap items-center justify-between gap-2 text-[11px] text-ink-muted/85 tabular-nums">
          {metaRight}
        </div>
      )}
    </footer>
  );
}
