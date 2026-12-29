import { nextScrubIndex } from "@/lib/chart-scrub";
import { type KeyboardEvent, type ReactNode, useState } from "react";

export interface ScrubPoint {
  /** Must match the chart's category-axis value for this point (used to place the cursor line). */
  label: string;
  /** Plain-language readout announced to screen readers and shown on screen. */
  readout: string;
}

/**
 * Makes a pointer-only chart keyboard-explorable: focus it, then ←/→ (PageUp/PageDown, Home/End)
 * walk the data points. The active point is announced via a polite live region, shown in a
 * readout pill, and passed to `children` so the chart can draw a cursor line. Esc clears.
 */
export function ChartScrub({
  summary,
  points,
  className = "h-full w-full",
  children,
}: {
  summary: string;
  points: readonly ScrubPoint[];
  className?: string;
  children: (activeLabel: string | null) => ReactNode;
}) {
  const [index, setIndex] = useState(-1);
  const active = index >= 0 && index < points.length ? points[index] : null;

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    if (event.key === "Escape") {
      if (active) {
        setIndex(-1);
        event.preventDefault();
      }
      return;
    }
    const next = nextScrubIndex(active ? index : -1, event.key, points.length);
    if (next === null) return;
    event.preventDefault();
    setIndex(next);
  };

  return (
    <div
      // biome-ignore lint/a11y/noNoninteractiveTabindex: keyboard-explorable chart region
      tabIndex={points.length > 0 ? 0 : undefined}
      role="group"
      aria-roledescription="interactive chart"
      aria-label={`${summary} Focus and use the arrow keys to inspect each point.`}
      onKeyDown={onKeyDown}
      onBlur={() => setIndex(-1)}
      className={`${className} relative rounded-xl focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-glacier`}
    >
      {children(active?.label ?? null)}
      <div
        role="status"
        aria-live="polite"
        className={
          active
            ? "pointer-events-none absolute left-2 top-1 max-w-[calc(100%-1rem)] rounded-lg border border-border-strong bg-surface-elevated px-2 py-1 text-[11px] tabular-nums text-ink shadow-sm"
            : "sr-only"
        }
      >
        {active?.readout ?? ""}
      </div>
    </div>
  );
}
