import { useEffect, useState } from "react";
import {
  type ThemeMode,
  applyThemeToDocument,
  loadThemePreference,
  saveThemePreference,
} from "./theme";

/** Syncs light/dark theme mode with localStorage and the document root class. */
export function useThemeMode() {
  const [theme, setTheme] = useState<ThemeMode>(() => loadThemePreference());

  useEffect(() => {
    saveThemePreference(theme);
    applyThemeToDocument(theme);
  }, [theme]);

  const toggleTheme = () => {
    setTheme((prev) => (prev === "dark" ? "light" : "dark"));
  };

  return { theme, toggleTheme };
}
