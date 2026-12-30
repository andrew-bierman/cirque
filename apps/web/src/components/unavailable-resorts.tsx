import type { Resort } from "@cirque/contracts";
import { Link } from "@tanstack/react-router";
import { memo } from "react";

/** Closes a ranking with the resorts that have no current forecast, so they never look like 0. */
export const UnavailableResorts = memo(function UnavailableResorts({
  resorts,
}: {
  resorts: readonly Resort[];
}) {
  if (resorts.length === 0) return null;
  return (
    <ul
      aria-label="Resorts with no current forecast"
      className="divide-y divide-border border-t border-border"
    >
      {resorts.map((resort) => (
        <li
          key={resort.slug}
          className="flex items-center justify-between gap-3 px-4 py-3 text-sm sm:px-6"
        >
          <div className="min-w-0">
            <Link
              to="/forecast/$slug"
              params={{ slug: resort.slug }}
              className="block truncate font-semibold text-ink hover:text-glacier focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-glacier"
            >
              {resort.name}
            </Link>
            <p className="truncate text-xs text-ink-muted">{resort.region}</p>
          </div>
          <span className="shrink-0 text-xs text-ink-secondary">No current forecast</span>
        </li>
      ))}
    </ul>
  );
});
