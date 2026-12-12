import { Link } from "@tanstack/react-router";
import type { AppTab } from "@/lib/search-params";
import { cn } from "@/lib/utils";

export const PRIMARY_NAV_ITEMS: ReadonlyArray<{ value: AppTab; label: string }> = [
  { value: "dashboard", label: "Dashboard" },
  { value: "forecast", label: "Forecast" },
  { value: "map", label: "Map" },
  { value: "compare", label: "Compare" },
];

export interface PrimaryNavPillProps {
  activeTab?: AppTab;
  forecastSlug?: string;
  useTabSemantics?: boolean;
  ariaLabel?: string;
  className?: string;
}

/** Shared 5-item primary navigation pill (Forecast, Dashboard, Map, Compare, Accuracy). */
export function PrimaryNavPill({
  activeTab,
  forecastSlug = "alta",
  useTabSemantics = false,
  ariaLabel = "Primary navigation",
  className,
}: PrimaryNavPillProps) {
  const pillClasses = cn(
    "cirque-glass-pill glass-surface inline-flex max-w-full items-center gap-0.5 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden rounded-full border border-border/75 bg-surface-subtle/80 p-0.5 sm:gap-1 sm:overflow-visible dark:border-border dark:bg-surface-subtle/85",
    className,
  );

  const items = PRIMARY_NAV_ITEMS.map((item) => {
    const active = activeTab === item.value;
    const itemClassName = cn(
      "inline-flex shrink-0 items-center justify-center rounded-full px-2 py-1 text-[11px] tracking-[-0.01em] font-medium transition-colors duration-150 cursor-pointer whitespace-nowrap focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-glacier sm:px-2.5 sm:text-xs sm:tracking-normal lg:px-3",
      active
        ? "bg-surface-elevated text-ink shadow-xs dark:bg-glacier/18 dark:text-ink dark:ring-1 dark:ring-inset dark:ring-glacier/40 dark:shadow-[0_1px_6px_rgba(2,6,23,0.35),inset_0_1px_0_rgba(186,230,253,0.18)]"
        : "text-ink-muted hover:text-ink hover:bg-surface/50 dark:text-ink-muted dark:hover:bg-surface-elevated/60 dark:hover:text-ink",
    );

    const roleProps = useTabSemantics
      ? { role: "tab" as const, "aria-selected": active }
      : { "aria-current": active ? ("page" as const) : undefined };

    if (item.value === "forecast") {
      return (
        <Link
          key={item.value}
          to="/forecast/$slug"
          params={{ slug: forecastSlug }}
          className={itemClassName}
          {...roleProps}
        >
          {item.label}
        </Link>
      );
    }

    return (
      <Link
        key={item.value}
        to={`/${item.value}`}
        className={itemClassName}
        {...roleProps}
      >
        {item.label}
      </Link>
    );
  });

  if (useTabSemantics) {
    return (
      <div role="tablist" aria-label={ariaLabel} className={pillClasses}>
        {items}
      </div>
    );
  }

  return (
    <nav aria-label={ariaLabel} className={pillClasses}>
      {items}
    </nav>
  );
}
