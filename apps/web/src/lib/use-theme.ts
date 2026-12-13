import { useAtom } from "jotai";
import { useEffect } from "react";
import { themeAtom } from "./store";
import { type ThemeMode, applyThemeToDocument } from "./theme";
import { useIsHydrated } from "./use-hydrated";

/** Syncs light/dark theme mode with Jotai localStorage state and the document root class. */
export function useThemeMode() {
  const [theme, setTheme] = useAtom(themeAtom);
  const isHydrated = useIsHydrated();

  useEffect(() => {
    if (isHydrated) {
      applyThemeToDocument(theme);
    }
  }, [isHydrated, theme]);

  const toggleTheme = () => {
    setTheme((prev) => (prev === "dark" ? "light" : "dark"));
  };

  return {
    theme: isHydrated ? theme : ("light" as ThemeMode),
    toggleTheme,
  };
}
