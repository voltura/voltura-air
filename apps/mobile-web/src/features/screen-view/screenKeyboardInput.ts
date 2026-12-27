import { isCompositionKey } from "../../ui/isCompositionKey";
import type {
  KeyboardSpecialMessage,
  KeyboardTextMessage,
} from "../../foundation/protocol/messages";

type ScreenKeyboardMessage = KeyboardSpecialMessage | KeyboardTextMessage;

const supportedSpecialKeys = new Set([
  "Backspace",
  "Tab",
  "Enter",
  "Escape",
  "ArrowLeft",
  "ArrowUp",
  "ArrowRight",
  "ArrowDown",
  "Insert",
  "Delete",
  "Home",
  "End",
  "PageUp",
  "PageDown",
  "ContextMenu",
  "BrowserBack",
  "BrowserForward",
  "MediaNextTrack",
  "MediaPreviousTrack",
  "MediaStop",
  "MediaPlayPause",
  "VolumeMute",
  "VolumeDown",
  "VolumeUp",
  ...Array.from({ length: 12 }, (_, index) => `F${index + 1}`),
  "Numpad0",
  "Numpad1",
  "Numpad2",
  "Numpad3",
  "Numpad4",
  "Numpad5",
  "Numpad6",
  "Numpad7",
  "Numpad8",
  "Numpad9",
  "NumpadMultiply",
  "NumpadAdd",
  "NumpadSubtract",
  "NumpadDecimal",
  "NumpadDivide",
]);
const browserMediaKeyAliases = new Map([
  ["MediaTrackNext", "MediaNextTrack"],
  ["MediaTrackPrevious", "MediaPreviousTrack"],
  ["AudioVolumeDown", "VolumeDown"],
  ["AudioVolumeUp", "VolumeUp"],
  ["AudioVolumeMute", "VolumeMute"],
]);
const shortcutPunctuation = ";+=,-./`[\\]'";

export function screenKeyboardMessage(
  event: Pick<
    KeyboardEvent,
    | "altKey"
    | "code"
    | "ctrlKey"
    | "getModifierState"
    | "isComposing"
    | "key"
    | "metaKey"
    | "shiftKey"
  > & { keyCode?: number },
): ScreenKeyboardMessage | null {
  if (
    isCompositionKey(event) ||
    event.key === "Dead" ||
    event.key === "Process" ||
    event.key === "Unidentified" ||
    isModifierKey(event.key)
  ) {
    return null;
  }

  const altGraph = event.getModifierState("AltGraph");
  const hasShortcutModifier = event.metaKey || (!altGraph && (event.ctrlKey || event.altKey));
  if (isPrintableText(event.key) && !hasShortcutModifier) {
    return { type: "keyboard.text", text: event.key };
  }

  const key = screenSpecialKey(
    browserMediaKeyAliases.get(event.key) ?? event.key,
    event.code,
    event.shiftKey,
  );
  if (!key) {
    return null;
  }
  const modifiers = keyboardModifiers(event, altGraph);
  return {
    type: "keyboard.special",
    key,
    ...(modifiers.length > 0 ? { modifiers } : {}),
  };
}

function isPrintableText(key: string) {
  return key.length === 1 || Array.from(key).some((character) => character.codePointAt(0)! > 0x7f);
}

const punctuationCodes = new Map([
  ["Semicolon", ";"],
  ["Equal", "="],
  ["Comma", ","],
  ["Minus", "-"],
  ["Period", "."],
  ["Slash", "/"],
  ["Backquote", "`"],
  ["BracketLeft", "["],
  ["Backslash", "\\"],
  ["BracketRight", "]"],
  ["Quote", "'"],
]);

function screenSpecialKey(key: string, code: string, shifted: boolean) {
  if (key === " ") {
    return "Space";
  }
  if (supportedSpecialKeys.has(key)) {
    return key;
  }
  if (code.startsWith("Numpad") && supportedSpecialKeys.has(code)) {
    return code;
  }
  if (shifted && key.length === 1) {
    if (/^Digit[0-9]$/.test(code)) {
      return code.slice(-1);
    }
    const base = punctuationCodes.get(code);
    if (base) {
      return base;
    }
  }
  return /^[A-Za-z0-9]$/.test(key) || (key.length === 1 && shortcutPunctuation.includes(key))
    ? key
    : null;
}

function keyboardModifiers(
  event: Pick<KeyboardEvent, "altKey" | "ctrlKey" | "metaKey" | "shiftKey">,
  altGraph: boolean,
) {
  const modifiers: string[] = [];
  if (altGraph) {
    modifiers.push("AltGr");
  } else {
    if (event.ctrlKey) {
      modifiers.push("Control");
    }
    if (event.altKey) {
      modifiers.push("Alt");
    }
  }
  if (event.shiftKey) {
    modifiers.push("Shift");
  }
  if (event.metaKey) {
    modifiers.push("Win");
  }
  return modifiers;
}

function isModifierKey(key: string) {
  return (
    key === "Alt" || key === "AltGraph" || key === "Control" || key === "Meta" || key === "Shift"
  );
}
