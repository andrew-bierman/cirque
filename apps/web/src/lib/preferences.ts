const FAVORITES_KEY = "cirque.favorite-resorts";
const SELECTED_RESORT_KEY = "cirque.selected-resort";

function safeStorage(): Storage | null {
  if (typeof window === "undefined") {
    return null;
  }
  try {
    return window.localStorage ?? null;
  } catch {
    return null;
  }
}

export function loadFavorites(): string[] {
  const storage = safeStorage();
  if (!storage) {
    return ["alta", "snowbird", "niseko"];
  }
  try {
    const raw = storage.getItem(FAVORITES_KEY);
    if (!raw) {
      return ["alta", "snowbird", "niseko"];
    }
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((v): v is string => typeof v === "string") : [];
  } catch {
    return ["alta", "snowbird", "niseko"];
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
