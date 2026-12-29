import { afterEach, describe, expect, test } from "bun:test";
import {
  getFocusableElements,
  preferredScrollBehavior,
  prefersReducedMotion,
  resolveTabNavigationIndex,
  trapTabKey,
} from "../src/lib/a11y";

const originalWindow = globalThis.window;
const originalDocument = globalThis.document;

afterEach(() => {
  if (originalWindow === undefined) {
    delete (globalThis as { window?: unknown }).window;
  } else {
    (globalThis as { window: unknown }).window = originalWindow;
  }
  if (originalDocument === undefined) {
    delete (globalThis as { document?: unknown }).document;
  } else {
    (globalThis as { document: unknown }).document = originalDocument;
  }
});

function makeMockElement(options: { hidden?: boolean; ariaHidden?: boolean; inertAncestor?: boolean } = {}) {
  let focused = false;
  return {
    get focused() {
      return focused;
    },
    focus() {
      focused = true;
    },
    hasAttribute(name: string) {
      return name === "hidden" && Boolean(options.hidden);
    },
    getAttribute(name: string) {
      if (name === "aria-hidden" && options.ariaHidden) return "true";
      return null;
    },
    closest() {
      return options.inertAncestor ? {} : null;
    },
  } as unknown as HTMLElement & { readonly focused: boolean };
}

describe("prefersReducedMotion & preferredScrollBehavior", () => {
  test("defaults to false / smooth when window is unavailable", () => {
    delete (globalThis as { window?: unknown }).window;
    expect(prefersReducedMotion()).toBe(false);
    expect(preferredScrollBehavior()).toBe("smooth");
  });

  test("returns true / auto when matchMedia reports prefers-reduced-motion: reduce", () => {
    (globalThis as { window: unknown }).window = {
      matchMedia: (query: string) => ({
        matches: query === "(prefers-reduced-motion: reduce)",
      }),
    };
    expect(prefersReducedMotion()).toBe(true);
    expect(preferredScrollBehavior()).toBe("auto");
  });

  test("returns false / smooth when matchMedia reports no preference", () => {
    (globalThis as { window: unknown }).window = {
      matchMedia: () => ({ matches: false }),
    };
    expect(prefersReducedMotion()).toBe(false);
    expect(preferredScrollBehavior()).toBe("smooth");
  });
});

describe("getFocusableElements & trapTabKey", () => {
  test("filters out hidden, aria-hidden, and inert descendants", () => {
    const visibleA = makeMockElement();
    const hiddenEl = makeMockElement({ hidden: true });
    const ariaHiddenEl = makeMockElement({ ariaHidden: true });
    const inertEl = makeMockElement({ inertAncestor: true });
    const visibleB = makeMockElement();

    const container = {
      querySelectorAll: () => [visibleA, hiddenEl, ariaHiddenEl, inertEl, visibleB],
    } as unknown as HTMLElement;

    expect(getFocusableElements(container)).toEqual([visibleA, visibleB]);
    expect(getFocusableElements(null)).toEqual([]);
  });

  test("trapTabKey wraps forward Tab from last element to first", () => {
    const first = makeMockElement();
    const last = makeMockElement();
    const container = {
      querySelectorAll: () => [first, last],
      contains: (node: unknown) => node === first || node === last,
    } as unknown as HTMLElement;

    (globalThis as { document: unknown }).document = { activeElement: last };

    let prevented = false;
    const handled = trapTabKey(
      {
        key: "Tab",
        shiftKey: false,
        preventDefault: () => {
          prevented = true;
        },
      },
      container,
    );

    expect(handled).toBe(true);
    expect(prevented).toBe(true);
    expect(first.focused).toBe(true);
    expect(last.focused).toBe(false);
  });

  test("trapTabKey wraps Shift+Tab from first element to last", () => {
    const first = makeMockElement();
    const last = makeMockElement();
    const container = {
      querySelectorAll: () => [first, last],
      contains: (node: unknown) => node === first || node === last,
    } as unknown as HTMLElement;

    (globalThis as { document: unknown }).document = { activeElement: first };

    let prevented = false;
    const handled = trapTabKey(
      {
        key: "Tab",
        shiftKey: true,
        preventDefault: () => {
          prevented = true;
        },
      },
      container,
    );

    expect(handled).toBe(true);
    expect(prevented).toBe(true);
    expect(last.focused).toBe(true);
    expect(first.focused).toBe(false);
  });

  test("trapTabKey leaves middle-element Tab and non-Tab keys alone", () => {
    const first = makeMockElement();
    const middle = makeMockElement();
    const last = makeMockElement();
    const container = {
      querySelectorAll: () => [first, middle, last],
      contains: (node: unknown) => node === first || node === middle || node === last,
    } as unknown as HTMLElement;

    (globalThis as { document: unknown }).document = { activeElement: middle };

    let prevented = false;
    expect(
      trapTabKey(
        { key: "Tab", shiftKey: false, preventDefault: () => { prevented = true; } },
        container,
      ),
    ).toBe(false);
    expect(
      trapTabKey(
        { key: "Enter", shiftKey: false, preventDefault: () => { prevented = true; } },
        container,
      ),
    ).toBe(false);
    expect(prevented).toBe(false);
  });
});

describe("resolveTabNavigationIndex", () => {
  test("navigates horizontally with wrap-around and Home/End", () => {
    expect(resolveTabNavigationIndex("ArrowRight", 0, 3)).toBe(1);
    expect(resolveTabNavigationIndex("ArrowRight", 2, 3)).toBe(0);
    expect(resolveTabNavigationIndex("ArrowLeft", 0, 3)).toBe(2);
    expect(resolveTabNavigationIndex("ArrowLeft", 1, 3)).toBe(0);
    expect(resolveTabNavigationIndex("Home", 2, 3)).toBe(0);
    expect(resolveTabNavigationIndex("End", 0, 3)).toBe(2);
    expect(resolveTabNavigationIndex("Enter", 0, 3)).toBeNull();
    expect(resolveTabNavigationIndex("ArrowRight", 0, 0)).toBeNull();
  });
});
