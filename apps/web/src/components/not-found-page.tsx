import { EditorialChrome } from "@/components/editorial-chrome";
import { Link } from "@tanstack/react-router";

/** Default 404 Not Found view for unmatched top-level routes. */
export function DefaultNotFoundComponent() {
  return (
    <EditorialChrome>
      <main id="main-content" tabIndex={-1} className="mx-auto max-w-2xl px-4 py-16 sm:px-6">
        <div className="space-y-4">
          <p className="text-xs font-medium tracking-wide text-ink-muted uppercase">
            404 — Page Not Found
          </p>
          <h1 className="text-3xl font-semibold tracking-tight text-ink">
            Page not found
          </h1>
          <p className="text-sm leading-relaxed text-ink-secondary">
            The page you requested does not exist on Cirque. Browse all tracked mountains on
            the dashboard or head back to the homepage.
          </p>
          <div className="flex flex-wrap gap-3 pt-2 text-sm font-medium">
            <Link
              to="/dashboard"
              className="rounded-lg bg-ink px-4 py-2 text-surface hover:opacity-90 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-glacier"
            >
              Browse All Resorts
            </Link>
            <Link
              to="/"
              className="rounded-lg border border-border px-4 py-2 text-ink hover:bg-surface-subtle focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-glacier"
            >
              Back to Home
            </Link>
          </div>
        </div>
      </main>
    </EditorialChrome>
  );
}
