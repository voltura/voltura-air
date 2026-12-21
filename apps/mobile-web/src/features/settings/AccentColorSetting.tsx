import { lazy, Suspense, useState } from "react";

const AccentColorPickerDialog = lazy(() =>
  import("./AccentColorPickerDialog").then((module) => ({
    default: module.AccentColorPickerDialog,
  })),
);

interface AccentColorSettingProps {
  accentColor: string | null | undefined;
  accentColorOverridden: boolean;
  setHostAccentColor: ((accentColor: string | null) => void) | undefined;
}

export function AccentColorSetting({
  accentColor,
  accentColorOverridden,
  setHostAccentColor,
}: AccentColorSettingProps) {
  const [pickerColor, setPickerColor] = useState<string | null>(null);

  return (
    <div className="accent-setting">
      <span>Accent color</span>
      <div className="accent-setting-actions">
        <button
          className="accent-setting-button"
          type="button"
          onClick={() => {
            const themeAccent = getComputedStyle(document.documentElement)
              .getPropertyValue("--accent")
              .trim()
              .toUpperCase();
            setPickerColor(accentColor ?? (themeAccent || "#12A894"));
          }}
        >
          <span
            className="accent-setting-swatch"
            style={{ background: accentColor ?? "var(--accent)" }}
            aria-hidden="true"
          />
          <span>{accentColor ?? "Theme default"}</span>
        </button>
        {accentColorOverridden && (
          <button type="button" onClick={() => setHostAccentColor?.(null)}>
            Use PC default
          </button>
        )}
      </div>
      {pickerColor && (
        <Suspense fallback={null}>
          <AccentColorPickerDialog
            initialColor={pickerColor}
            isOpen
            onApply={(color) => {
              setHostAccentColor?.(color);
              setPickerColor(null);
            }}
            onCancel={() => setPickerColor(null)}
          />
        </Suspense>
      )}
    </div>
  );
}
