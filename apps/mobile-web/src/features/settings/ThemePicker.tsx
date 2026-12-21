import { Check, ChevronDown } from "lucide-react";
import { useRef, useState } from "react";
import { themes, type ThemeId } from "../../foundation/settings/themeColors.g";
import { ModalDialog } from "../../ui/overlays/ModalDialog";
import "./theme-picker.css";

interface ThemePickerProps {
  theme: ThemeId;
  setTheme: (theme: ThemeId) => void;
}

export function ThemePicker({ theme, setTheme }: ThemePickerProps) {
  const [open, setOpen] = useState(false);
  const selected = useRef<HTMLButtonElement>(null);
  const current = themes.find(({ id }) => id === theme) ?? themes[0];

  return (
    <div className="theme-picker">
      <span>Theme</span>
      <button
        type="button"
        aria-label={`Theme, ${current.name}`}
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => setOpen(true)}
      >
        <span data-swatch={theme} aria-hidden="true" />
        {current.name}
        <ChevronDown size={18} aria-hidden="true" />
      </button>
      <ModalDialog
        title="Theme"
        className="theme-dialog"
        isOpen={open}
        initialFocusRef={selected}
        dismissLabel="Cancel"
        onClose={() => setOpen(false)}
      >
        {themes.map(({ id, name }) => (
          <button
            key={id}
            type="button"
            ref={id === theme ? selected : undefined}
            aria-pressed={id === theme}
            onClick={() => {
              setTheme(id);
              setOpen(false);
            }}
          >
            <span data-swatch={id} aria-hidden="true" />
            {name}
            {id === theme && <Check size={18} aria-hidden="true" />}
          </button>
        ))}
      </ModalDialog>
    </div>
  );
}
