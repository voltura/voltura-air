// Generated from assets/ui-tokens.json. Do not edit directly.
export const themes = [
  { id: "air", name: "Air" },
  { id: "forest", name: "Forest" },
  { id: "retro-wood", name: "Retro Wood" },
  { id: "modern-metallic", name: "Modern Metallic" },
  { id: "modern-black", name: "Modern Black" },
  { id: "midnight", name: "Midnight" },
  { id: "matrix", name: "Matrix" },
  { id: "blood-red", name: "Blood Red" },
  { id: "burnt-orange", name: "Burnt Orange" },
  { id: "golden-god", name: "Golden God" },
  { id: "pink-panther", name: "Pink Panther" },
] as const;

export type ThemeId = (typeof themes)[number]["id"];

export const themeSurfaceColors = {
  "air": {
    light: { background: "#F6F8FA", surface: "#FFFFFF", surfaceRaised: "#EDF2F5" },
    dark: { background: "#101418", surface: "#171D21", surfaceRaised: "#20282E" },
  },
  "forest": {
    light: { background: "#F5F7F4", surface: "#FFFFFF", surfaceRaised: "#EDF2EC" },
    dark: { background: "#0B1915", surface: "#142720", surfaceRaised: "#20392F" },
  },
  "retro-wood": {
    light: { background: "#F3EADB", surface: "#FFFAF1", surfaceRaised: "#E9DDC9" },
    dark: { background: "#211B16", surface: "#30261E", surfaceRaised: "#413327" },
  },
  "modern-metallic": {
    light: { background: "#E6EBF0", surface: "#F7FAFC", surfaceRaised: "#DCE4EB" },
    dark: { background: "#191F27", surface: "#252E39", surfaceRaised: "#324150" },
  },
  "modern-black": {
    light: { background: "#F0F0F1", surface: "#FFFFFF", surfaceRaised: "#E4E4E7" },
    dark: { background: "#111113", surface: "#1C1C20", surfaceRaised: "#2B2B31" },
  },
  "midnight": {
    light: { background: "#EEF3FA", surface: "#F9FCFF", surfaceRaised: "#DEE8F4" },
    dark: { background: "#0B1019", surface: "#141F30", surfaceRaised: "#203149" },
  },
  "matrix": {
    light: { background: "#EEF6EE", surface: "#F9FFF9", surfaceRaised: "#DCECDC" },
    dark: { background: "#030805", surface: "#0D1B11", surfaceRaised: "#192D1E" },
  },
  "blood-red": {
    light: { background: "#F8F0EF", surface: "#FFF9F8", surfaceRaised: "#F2DEDC" },
    dark: { background: "#16090B", surface: "#281215", surfaceRaised: "#3B1C21" },
  },
  "burnt-orange": {
    light: { background: "#F8F1EA", surface: "#FFFAF5", surfaceRaised: "#F1E2D4" },
    dark: { background: "#271005", surface: "#411B08", surfaceRaised: "#5A2B10" },
  },
  "golden-god": {
    light: { background: "#FAF2D7", surface: "#FFFCEF", surfaceRaised: "#F1E3BB" },
    dark: { background: "#302200", surface: "#402D00", surfaceRaised: "#624700" },
  },
  "pink-panther": {
    light: { background: "#FCF0F6", surface: "#FFF8FC", surfaceRaised: "#F4DDEA" },
    dark: { background: "#2B0D20", surface: "#44132F", surfaceRaised: "#5C1B42" },
  },
} as const;
