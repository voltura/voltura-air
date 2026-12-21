import {
  readLocalStorage,
  removeLocalStorage,
  writeLocalStorage,
} from "../platform/browserStorage";
import { normalizeAccentColor } from "../protocol/accentColorProtocol";
import type { ThemeId } from "./themeColors.g";

export { normalizeAccentColor } from "../protocol/accentColorProtocol";

export type ResolvedTheme = "light" | "dark";

export interface AccentPalette {
  accent: string;
  accentStrong: string;
  action: string;
  onAccent: string;
  onAction: string;
  gradient: string;
}

interface CachedAccentPalette {
  skin: ThemeId;
  seed: string;
  dark: AccentPalette;
  light: AccentPalette;
}

const accentCacheKey = "voltura-air.accentPalette.v1";
const runtimeProperties = [
  "--accent",
  "--accent-strong",
  "--action",
  "--on-accent",
  "--on-action",
  "--accent-contrast",
  "--app-gradient-primary",
] as const;
let applyRevision = 0;
let generatedPalette: CachedAccentPalette | null = null;

export async function applyAccentColor(
  seed: string | null,
  theme: ResolvedTheme,
  signal?: AbortSignal,
  skin: ThemeId = "air",
): Promise<void> {
  if (signal?.aborted) {
    return;
  }
  const revision = ++applyRevision;
  if (!seed) {
    generatedPalette = null;
    clearRuntimePalette();
    removeLocalStorage(accentCacheKey);
    return;
  }

  const normalized = normalizeAccentColor(seed);
  if (!normalized) {
    return;
  }
  if (generatedPalette?.seed === normalized && generatedPalette.skin === skin) {
    applyPalette(generatedPalette[theme]);
    return;
  }

  const { createAccentPalette } = await import("./accentPalette");
  if (signal?.aborted || revision !== applyRevision) {
    return;
  }
  const cache: CachedAccentPalette = {
    skin,
    seed: normalized,
    dark: createAccentPalette(normalized, "dark", skin),
    light: createAccentPalette(normalized, "light", skin),
  };
  generatedPalette = cache;
  writeLocalStorage(accentCacheKey, JSON.stringify(cache));
  applyPalette(cache[theme]);
}

export async function applyCachedAccentColor(
  theme: ResolvedTheme,
  skin: ThemeId = "air",
  signal?: AbortSignal,
): Promise<string | null> {
  applyRevision += 1;
  const cached = readCachedPalette();
  if (!cached) {
    clearRuntimePalette();
    return null;
  }

  if (cached.skin === skin) {
    applyPalette(cached[theme]);
  } else {
    clearRuntimePalette();
    await applyAccentColor(cached.seed, theme, signal, skin);
  }
  return cached.seed;
}

function readCachedPalette(): CachedAccentPalette | null {
  const stored = readLocalStorage(accentCacheKey);
  if (!stored) {
    return null;
  }

  try {
    const candidate = JSON.parse(stored) as Partial<CachedAccentPalette>;
    const seed = normalizeAccentColor(candidate.seed);
    if (!seed || !isPalette(candidate.dark) || !isPalette(candidate.light)) {
      removeLocalStorage(accentCacheKey);
      return null;
    }
    return { seed, skin: candidate.skin ?? "air", dark: candidate.dark, light: candidate.light };
  } catch {
    removeLocalStorage(accentCacheKey);
    return null;
  }
}

function isPalette(value: unknown): value is AccentPalette {
  if (!value || typeof value !== "object") {
    return false;
  }
  const palette = value as Partial<AccentPalette>;
  return (
    [
      palette.accent,
      palette.accentStrong,
      palette.action,
      palette.onAccent,
      palette.onAction,
    ].every((color) => normalizeAccentColor(color) !== null) &&
    typeof palette.gradient === "string" &&
    /^#[0-9A-F]{8}$/.test(palette.gradient)
  );
}

function applyPalette(palette: AccentPalette): void {
  const root = document.documentElement.style;
  root.setProperty("--accent", palette.accent);
  root.setProperty("--accent-strong", palette.accentStrong);
  root.setProperty("--action", palette.action);
  root.setProperty("--on-accent", palette.onAccent);
  root.setProperty("--on-action", palette.onAction);
  root.setProperty("--accent-contrast", palette.onAccent);
  root.setProperty("--app-gradient-primary", palette.gradient);
}

function clearRuntimePalette(): void {
  for (const property of runtimeProperties) {
    document.documentElement.style.removeProperty(property);
  }
}
