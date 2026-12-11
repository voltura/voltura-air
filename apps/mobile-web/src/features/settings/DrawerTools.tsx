import "./drawer-tools.css";
import { RequirementHint } from "../../ui/feedback/RequirementHint";
import { Fragment, useRef, useState } from "react";
import { AppWindow, Bot, Camera, MonitorUp, Orbit, Star, X } from "lucide-react";
import { readLocalStorage, writeLocalStorage } from "../../foundation/platform/browserStorage";
import type { SettingsDrawerProps, SettingsToolOption } from "./SettingsDrawerTypes";

const favoritesKey = "voltura-air.favoriteTools.v1";
const keywords: Record<string, string> = {
  trackpad: "move cursor pointer mouse click scroll scrolling",
  keyboard: "type typing keys shortcuts",
  remote: "media volume music video youtube kodi",
  ai: "assistant chat codex",
  apps: "launch windows switch",
  screen: "mirror display desktop screenshot record",
  webcam: "camera microphone",
  gyro: "motion pointer",
  presentation: "slides powerpoint pdf",
  dictation: "voice speech",
  "text-transfer": "paste clipboard",
  "clipboard-read": "copy clipboard",
  files: "upload download transfer photo",
  terminal: "powershell command",
};

function readFavorites(): string[] {
  const saved = readLocalStorage(favoritesKey);
  if (!saved || saved.length > 512) {
    return [];
  }
  try {
    const ids: unknown = JSON.parse(saved);
    return Array.isArray(ids) ? Object.keys(keywords).filter((id) => ids.includes(id)) : [];
  } catch {
    return [];
  }
}

interface Tool {
  id: string;
  label: string;
  Icon: SettingsToolOption["Icon"];
  open: (() => void) | undefined;
  needsSecureConnection?: boolean;
}

export function DrawerTools({
  settings,
  closeThen,
}: {
  settings: SettingsDrawerProps;
  closeThen: (action: (() => void) | undefined) => void;
}) {
  const [favorites, setFavorites] = useState(readFavorites);
  const [query, setQuery] = useState("");
  // Preserve the elements collected by the guided tour before the drawer opens.
  if (!settings.isOpen && query) {
    setQuery("");
  }
  const searchInput = useRef<HTMLInputElement>(null);
  const [temporary, setTemporary] = useState(false);
  const tools: Tool[] = [];
  if (settings.aiAssistantCapability?.canUse) {
    tools.push({ id: "ai", label: "AI Assistant", Icon: Bot, open: settings.onOpenAiAssistant });
  }
  if (settings.appsCapability) {
    tools.push({ id: "apps", label: "Apps", Icon: AppWindow, open: settings.onOpenApps });
  }
  if (settings.screenViewCapability) {
    tools.push({
      id: "screen",
      label: "View PC screen",
      Icon: MonitorUp,
      open: settings.onOpenScreenView,
    });
  }
  if (settings.phoneWebcamCapability) {
    tools.push({
      id: "webcam",
      label: "Phone webcam",
      Icon: Camera,
      open: settings.onOpenPhoneWebcam,
      needsSecureConnection: Boolean(settings.activePc && !settings.activePc.transportMode),
    });
  }
  tools.push({
    id: "gyro",
    label: "Gyro mouse",
    Icon: Orbit,
    open: settings.onOpenGyroMouse,
    needsSecureConnection: window.isSecureContext === false,
  });
  for (const option of settings.toolOptions) {
    if (option.id === "presentation" && !settings.presentationAvailable) {
      continue;
    }
    tools.push({ ...option, open: () => settings.onOpenMode?.(option.id) });
  }
  const search = query.trim().toLowerCase();
  const matches = tools
    .filter(({ id, label }) => (label + " " + (keywords[id] ?? "")).toLowerCase().includes(search))
    .sort((a, b) => Number(favorites.includes(b.id)) - Number(favorites.includes(a.id)));
  function toggle(id: string) {
    const next = favorites.includes(id)
      ? favorites.filter((item) => item !== id)
      : [...favorites, id];
    setFavorites(next);
    setTemporary(!writeLocalStorage(favoritesKey, JSON.stringify(next)));
  }
  return (
    <section className="drawer-group" aria-labelledby="drawer-tools-title">
      <h3 id="drawer-tools-title">Tools</h3>
      <div className="drawer-tool-search">
        <input
          ref={searchInput}
          type="search"
          aria-label="Find a tool"
          data-introduction-target="find"
          placeholder="Find a tool"
          autoComplete="off"
          maxLength={64}
          value={query}
          onChange={(event) => setQuery(event.currentTarget.value)}
        />
        {query.length > 0 && (
          <button
            type="button"
            className="icon-action"
            aria-label="Clear tool search"
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => {
              setQuery("");
              searchInput.current?.focus({ preventScroll: true });
            }}
          >
            <X aria-hidden="true" size={20} />
          </button>
        )}
      </div>
      {temporary && <span role="status">Favorites saved for this session only.</span>}
      {matches.length === 0 && (
        <span role="status">No matching tools. Try “typing” or “scrolling”.</span>
      )}
      <div className="drawer-tool-list drawer-tool-favorites">
        {matches.map(({ id, Icon, label, open, needsSecureConnection }) => {
          const pinned = favorites.includes(id);
          return (
            <Fragment key={id}>
              <RequirementHint
                label={label}
                reason={needsSecureConnection ? "Requires a secure connection." : undefined}
              >
                <button
                  type="button"
                  disabled={needsSecureConnection}
                  data-introduction-target={id === "ai" ? undefined : id}
                  onClick={() => closeThen(open)}
                >
                  <Icon aria-hidden="true" />
                  <span>{label}</span>
                </button>
              </RequirementHint>
              <button
                className="icon-button"
                type="button"
                aria-label={"Favorite " + label}
                aria-pressed={pinned}
                onClick={() => toggle(id)}
              >
                <Star aria-hidden="true" fill={pinned ? "currentColor" : "none"} />
              </button>
            </Fragment>
          );
        })}
      </div>
    </section>
  );
}
