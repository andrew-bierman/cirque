export type ThemeMode = "light" | "dark";

const THEME_STORAGE_KEY = "cirque.theme";

function safeStorage(storage?: Storage): Storage | null {
  if (storage) {
    return storage;
  }
  if (typeof window === "undefined") {
    return null;
  }
  try {
    return window.localStorage ?? null;
  } catch {
    return null;
  }
}

export function getSystemTheme(): ThemeMode {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
    return "light";
  }
  try {
    return window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
  } catch {
    return "light";
  }
}

export function loadThemePreference(storage?: Storage): ThemeMode {
  const target = safeStorage(storage);
  if (!target) {
    return getSystemTheme();
  }
  try {
    const saved = target.getItem(THEME_STORAGE_KEY);
    if (saved === "light" || saved === "dark") {
      return saved;
    }
    return getSystemTheme();
  } catch {
    return getSystemTheme();
  }
}

export function saveThemePreference(theme: ThemeMode, storage?: Storage): void {
  const target = safeStorage(storage);
  if (!target) {
    return;
  }
  try {
    target.setItem(THEME_STORAGE_KEY, theme);
  } catch {
    // Ignore storage quota or private-mode restrictions.
  }
}

export function applyThemeToDocument(theme: ThemeMode, root?: HTMLElement): void {
  const target = root ?? (typeof document !== "undefined" ? document.documentElement : null);
  if (!target) {
    return;
  }
  if (theme === "dark") {
    target.classList.add("dark");
    target.classList.remove("light");
    target.dataset.theme = "dark";
  } else {
    target.classList.remove("dark");
    target.classList.add("light");
    target.dataset.theme = "light";
  }
}
