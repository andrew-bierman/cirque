/**
 * Keyboard "scrubbing" index math for charts (arrow keys walk the data points).
 * ←/→ step by one, PageUp/PageDown by `pageStep`, Home/End jump to the ends.
 * `current` is -1 while nothing is selected: → enters at the first point, ← at the last.
 * Returns null when the key is not a scrub key (so the event is left alone).
 */
export const SCRUB_PAGE_STEP = 6;

export function nextScrubIndex(
  current: number,
  key: string,
  count: number,
  pageStep: number = SCRUB_PAGE_STEP,
): number | null {
  if (count <= 0) return null;
  const last = count - 1;
  const clamp = (n: number) => Math.max(0, Math.min(last, n));
  switch (key) {
    case "ArrowRight":
      return current < 0 ? 0 : clamp(current + 1);
    case "ArrowLeft":
      return current < 0 ? last : clamp(current - 1);
    case "PageDown":
      return current < 0 ? clamp(pageStep - 1) : clamp(current + pageStep);
    case "PageUp":
      return current < 0 ? last : clamp(current - pageStep);
    case "Home":
      return 0;
    case "End":
      return last;
    default:
      return null;
  }
}
