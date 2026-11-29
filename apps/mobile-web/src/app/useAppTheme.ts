import { useEffect, useState } from "react";
import {
  loadThemeMode,
  resolveTheme,
  saveThemeMode,
  type ThemeMode,
} from "../foundation/settings/appStorage";
import { uiThemeColors } from "../ui/tokens.g";

export function useAppTheme(hostAccentColor?: string | null, hostAccentColorSupported = false) {
  const [themeMode, setThemeMode] = useState<ThemeMode>(() => loadThemeMode());
  const [systemPrefersDark, setSystemPrefersDark] = useState(
    () => window.matchMedia("(prefers-color-scheme: dark)").matches,
  );

  useEffect(() => {
    const mediaQuery = window.matchMedia("(prefers-color-scheme: dark)");
    const onChange = () => {
      setSystemPrefersDark(mediaQuery.matches);
    };
    mediaQuery.addEventListener("change", onChange);
    return () => {
      mediaQuery.removeEventListener("change", onChange);
    };
  }, []);

  const accentColor = hostAccentColorSupported ? (hostAccentColor ?? null) : null;
  const resolvedTheme = resolveTheme(themeMode, systemPrefersDark);

  useEffect(() => {
    saveThemeMode(themeMode);
    if (themeMode === "system") {
      document.documentElement.removeAttribute("data-theme");
    } else {
      document.documentElement.dataset.theme = themeMode;
    }
  }, [themeMode]);

  useEffect(() => {
    const controller = new AbortController();
    void import("../foundation/settings/accentColor")
      .then(({ applyAccentColor, applyCachedAccentColor }) => {
        if (controller.signal.aborted) {
          return undefined;
        }
        if (hostAccentColorSupported) {
          return applyAccentColor(accentColor, resolvedTheme, controller.signal);
        }
        applyCachedAccentColor(resolvedTheme);
        return undefined;
      })
      .catch(() => {
        // Keep the existing colors if an optional palette chunk is unavailable.
      });
    document
      .querySelector('meta[name="theme-color"]')
      ?.setAttribute("content", uiThemeColors[resolvedTheme].background);
    return () => controller.abort();
  }, [accentColor, hostAccentColorSupported, resolvedTheme]);

  return { accentColor, setThemeMode, themeMode };
}
