import { beforeEach, describe, expect, it, vi } from "vitest";
import { themes, themeSurfaceColors } from "./themeColors.g";
import { applyAccentColor, applyCachedAccentColor, normalizeAccentColor } from "./accentColor";
import { contrastRatio, createAccentPalette } from "./accentPalette";

describe("accent color", () => {
  beforeEach(async () => {
    window.localStorage.clear();
    document.documentElement.removeAttribute("style");
    await applyAccentColor(null, "dark");
  });

  it("accepts only canonical uppercase wire colors", () => {
    expect(normalizeAccentColor("#5FC8B4")).toBe("#5FC8B4");
    expect(normalizeAccentColor("#5fc8b4")).toBeNull();
    expect(normalizeAccentColor("5FC8B4")).toBeNull();
    expect(normalizeAccentColor("#FFFF")).toBeNull();
  });

  it.each(["#000000", "#FFFFFF", "#808080", "#FFFF00", "#FF0000", "#00FF00", "#0000FF"])(
    "derives readable roles for %s across all palettes",
    (seed) => {
      for (const { id } of themes) {
        for (const theme of ["light", "dark"] as const) {
          const palette = createAccentPalette(seed, theme, id);
          for (const surface of Object.values(themeSurfaceColors[id][theme])) {
            expect(contrastRatio(palette.accent, surface)).toBeGreaterThanOrEqual(4.5);
            expect(contrastRatio(palette.accentStrong, surface)).toBeGreaterThanOrEqual(4.5);
          }
          expect(contrastRatio(palette.accent, palette.onAccent)).toBeGreaterThanOrEqual(4.5);
          expect(contrastRatio(palette.action, palette.onAction)).toBeGreaterThanOrEqual(4.5);
        }
      }
    },
  );

  it("recalculates a cached custom accent on a new theme even offline", async () => {
    await applyAccentColor("#222222", "dark");
    await applyCachedAccentColor("dark", "golden-god");
    const accent = document.documentElement.style.getPropertyValue("--accent");
    expect(accent).toBe(createAccentPalette("#222222", "dark", "golden-god").accent);
    expect(document.documentElement.style.getPropertyValue("--action")).toBe("#222222");
  });

  it("persists the effective palette and removes it on reset", async () => {
    await applyAccentColor("#5FC8B4", "dark");

    expect(document.documentElement.style.getPropertyValue("--action")).toBe("#5FC8B4");
    expect(await applyCachedAccentColor("dark")).toBe("#5FC8B4");

    await applyAccentColor(null, "dark");
    expect(window.localStorage.getItem("voltura-air.accentPalette.v1")).toBeNull();
    expect(document.documentElement.style.getPropertyValue("--action")).toBe("");
  });

  it("drops malformed cached palettes", async () => {
    window.localStorage.setItem("voltura-air.accentPalette.v1", "{not-json");
    expect(await applyCachedAccentColor("dark")).toBeNull();
    expect(window.localStorage.getItem("voltura-air.accentPalette.v1")).toBeNull();
  });

  it("does not let a pending host palette override a newer cache fallback", async () => {
    const pending = applyAccentColor("#000000", "dark");
    await applyCachedAccentColor("dark");
    await pending;

    expect(window.localStorage.getItem("voltura-air.accentPalette.v1")).toBeNull();
    expect(document.documentElement.style.getPropertyValue("--action")).toBe("");
  });

  it("uses the existing palette without rewriting it when the same seed changes theme", async () => {
    await applyAccentColor("#000000", "light");
    const darkPalette = createAccentPalette("#000000", "dark");
    const setItem = vi.spyOn(Storage.prototype, "setItem");
    try {
      await applyAccentColor("#000000", "dark");
      expect(setItem).not.toHaveBeenCalled();
      expect(document.documentElement.style.getPropertyValue("--accent")).toBe(darkPalette.accent);
    } finally {
      setItem.mockRestore();
    }
  });

  it("regenerates a stored prior-build palette when its host seed is confirmed", async () => {
    const palette = { ...createAccentPalette("#5FC8B4", "dark"), accent: "#000000" };
    window.localStorage.setItem(
      "voltura-air.accentPalette.v1",
      JSON.stringify({ seed: "#5FC8B4", light: palette, dark: palette }),
    );
    expect(await applyCachedAccentColor("dark")).toBe("#5FC8B4");
    expect(document.documentElement.style.getPropertyValue("--accent")).toBe("#000000");

    await applyAccentColor("#5FC8B4", "dark");
    expect(document.documentElement.style.getPropertyValue("--accent")).toBe(
      createAccentPalette("#5FC8B4", "dark").accent,
    );
  });

  it("discards a generated palette if its app effect was canceled while it loaded", async () => {
    const controller = new AbortController();
    const pending = applyAccentColor("#000000", "dark", controller.signal);
    controller.abort();
    await pending;

    expect(window.localStorage.getItem("voltura-air.accentPalette.v1")).toBeNull();
    expect(document.documentElement.style.getPropertyValue("--accent")).toBe("");
  });
});
