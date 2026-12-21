import { useEffect, useLayoutEffect, useState } from "react";
import {
  loadTheme,
  loadThemeMode,
  resolveTheme,
  saveTheme,
  saveThemeMode,
  type ThemeMode,
} from "../foundation/settings/appStorage";
import { themeSurfaceColors } from "../foundation/settings/themeColors.g";

export function useAppTheme(hostAccentColor?: string | null, hostAccentColorSupported = false) {
  const [theme, setTheme] = useState(loadTheme);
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

  useLayoutEffect(() => {
    document.documentElement.dataset.theme = resolvedTheme;
    document.documentElement.dataset.skin = theme;
    document
      .querySelector('meta[name="theme-color"]')
      ?.setAttribute("content", themeSurfaceColors[theme][resolvedTheme].background);
  }, [theme, resolvedTheme]);

  useEffect(() => {
    saveThemeMode(themeMode);
    saveTheme(theme);
  }, [themeMode, theme]);

  useEffect(() => {
    const controller = new AbortController();
    void import("../foundation/settings/accentColor")
      .then(async ({ applyAccentColor, applyCachedAccentColor }) => {
        if (controller.signal.aborted) {
          return;
        }
        if (hostAccentColorSupported) {
          await applyAccentColor(accentColor, resolvedTheme, controller.signal, theme);
        } else {
          await applyCachedAccentColor(resolvedTheme, theme, controller.signal);
        }
      })
      .catch(() => {
        // Keep the existing colors if an optional palette chunk is unavailable.
      });
    return () => controller.abort();
  }, [accentColor, hostAccentColorSupported, resolvedTheme, theme]);

  return { accentColor, setTheme, setThemeMode, theme, themeMode };
}
