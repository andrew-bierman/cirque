import { useAtom } from "jotai";
import { useEffect } from "react";
import { themeAtom } from "./store";
import { applyThemeToDocument } from "./theme";

/** Syncs light/dark theme mode with Jotai localStorage state and the document root class. */
export function useThemeMode() {
  const [theme, setTheme] = useAtom(themeAtom);

  useEffect(() => {
    applyThemeToDocument(theme);
  }, [theme]);

  const toggleTheme = () => {
    setTheme((prev) => (prev === "dark" ? "light" : "dark"));
  };

  return { theme, toggleTheme };
}
