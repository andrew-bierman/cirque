const FOCUSABLE_SELECTOR = [
  "a[href]",
  "button:not([disabled])",
  "input:not([disabled])",
  "select:not([disabled])",
  "textarea:not([disabled])",
  '[tabindex]:not([tabindex="-1"])',
].join(", ");

export interface MinimalKeyEvent {
  key: string;
  shiftKey?: boolean;
  preventDefault?: () => void;
}

/** Returns true when the user has enabled `prefers-reduced-motion: reduce`. */
export function prefersReducedMotion(): boolean {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
    return false;
  }
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

/** Returns `"auto"` when reduced motion is preferred, otherwise `"smooth"`. */
export function preferredScrollBehavior(): ScrollBehavior {
  return prefersReducedMotion() ? "auto" : "smooth";
}

function isElementHidden(element: HTMLElement): boolean {
  if (element.hasAttribute("hidden") || element.getAttribute("aria-hidden") === "true") {
    return true;
  }
  if (typeof element.closest === "function" && element.closest("[hidden], [inert], [aria-hidden='true']")) {
    return true;
  }
  return false;
}

/** Collects visible, enabled focusable descendants within `container`. */
export function getFocusableElements(container: HTMLElement | null): HTMLElement[] {
  if (!container) return [];
  const candidates = Array.from(container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR));
  return candidates.filter((el) => !isElementHidden(el));
}

/**
 * Wraps `Tab` / `Shift+Tab` focus within `container` when focus is at either boundary
 * (or outside the container). Returns true if the event was intercepted.
 */
export function trapTabKey(event: MinimalKeyEvent, container: HTMLElement | null): boolean {
  if (event.key !== "Tab" || !container) return false;
  const focusable = getFocusableElements(container);
  if (focusable.length === 0) return false;

  const first = focusable[0]!;
  const last = focusable[focusable.length - 1]!;
  const active = typeof document !== "undefined" ? (document.activeElement as HTMLElement | null) : null;

  if (event.shiftKey) {
    if (!active || active === first || !container.contains(active)) {
      event.preventDefault?.();
      last.focus();
      return true;
    }
    return false;
  }

  if (!active || active === last || !container.contains(active)) {
    event.preventDefault?.();
    first.focus();
    return true;
  }
  return false;
}

/**
 * Computes the next tab index for WAI-ARIA horizontal tablist keyboard navigation
 * (`ArrowLeft`, `ArrowRight`, `Home`, `End`). Returns `null` for unrelated keys.
 */
export function resolveTabNavigationIndex(
  key: string,
  currentIndex: number,
  count: number,
): number | null {
  if (count <= 0) return null;
  switch (key) {
    case "ArrowRight":
      return currentIndex < 0 ? 0 : (currentIndex + 1) % count;
    case "ArrowLeft":
      return currentIndex < 0 ? count - 1 : (currentIndex - 1 + count) % count;
    case "Home":
      return 0;
    case "End":
      return count - 1;
    default:
      return null;
  }
}
