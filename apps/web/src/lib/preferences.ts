const FAVORITES_KEY = "cirque.favorite-resorts";
const SELECTED_RESORT_KEY = "cirque.selected-resort";
export const DEFAULT_DASHBOARD_STORAGE_KEY = "cirque:default-dashboard";

function safeStorage(override?: Storage): Storage | null {
  if (override) {
    return override;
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

export function loadDefaultToDashboard(override?: Storage): boolean {
  const storage = safeStorage(override);
  if (!storage) {
    return false;
  }
  try {
    return storage.getItem(DEFAULT_DASHBOARD_STORAGE_KEY) === "true";
  } catch {
    return false;
  }
}

export function saveDefaultToDashboard(enabled: boolean, override?: Storage): void {
  const storage = safeStorage(override);
  if (!storage) {
    return;
  }
  try {
    if (enabled) {
      storage.setItem(DEFAULT_DASHBOARD_STORAGE_KEY, "true");
    } else {
      storage.removeItem(DEFAULT_DASHBOARD_STORAGE_KEY);
    }
  } catch {
    // Ignore storage quota or private-mode restrictions.
  }
}

export function loadFavorites(): string[] {
  const storage = safeStorage();
  if (!storage) {
    return [];
  }
  try {
    const raw = storage.getItem(FAVORITES_KEY);
    if (!raw) {
      return [];
    }
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((v): v is string => typeof v === "string") : [];
  } catch {
    return [];
  }
}

export function saveFavorites(slugs: string[]): void {
  const storage = safeStorage();
  if (!storage) {
    return;
  }
  try {
    storage.setItem(FAVORITES_KEY, JSON.stringify(slugs));
  } catch {
    // Ignore storage quota errors.
  }
}

export function loadSelectedResort(): string {
  const storage = safeStorage();
  if (!storage) {
    return "alta";
  }
  try {
    return storage.getItem(SELECTED_RESORT_KEY) || "alta";
  } catch {
    return "alta";
  }
}

export function saveSelectedResort(slug: string): void {
  const storage = safeStorage();
  if (!storage) {
    return;
  }
  try {
    storage.setItem(SELECTED_RESORT_KEY, slug);
  } catch {
    // Ignore storage quota errors.
  }
}
