import { describe, expect, it } from "vitest";
import { screenKeyboardMessage } from "./screenKeyboardInput";

function keyEvent(key: string, overrides: Partial<KeyboardEvent> = {}) {
  return {
    altKey: false,
    code: key,
    ctrlKey: false,
    getModifierState: () => false,
    isComposing: false,
    key,
    metaKey: false,
    shiftKey: false,
    ...overrides,
  } as Pick<
    KeyboardEvent,
    | "altKey"
    | "code"
    | "ctrlKey"
    | "getModifierState"
    | "isComposing"
    | "key"
    | "metaKey"
    | "shiftKey"
  >;
}

describe("screen keyboard input", () => {
  it("forwards resolved printable text without duplicating Shift", () => {
    expect(screenKeyboardMessage(keyEvent("A", { code: "KeyA", shiftKey: true }))).toEqual({
      type: "keyboard.text",
      text: "A",
    });
    expect(screenKeyboardMessage(keyEvent("å", { code: "BracketLeft" }))).toEqual({
      type: "keyboard.text",
      text: "å",
    });
    expect(screenKeyboardMessage(keyEvent("😀", { code: "" }))).toEqual({
      type: "keyboard.text",
      text: "😀",
    });
    expect(
      screenKeyboardMessage(
        keyEvent("@", {
          altKey: true,
          code: "Digit2",
          ctrlKey: true,
          getModifierState: (modifier) => modifier === "AltGraph",
        }),
      ),
    ).toEqual({ type: "keyboard.text", text: "@" });
  });

  it("forwards Escape, navigation keys, and shortcut chords", () => {
    expect(screenKeyboardMessage(keyEvent("Escape"))).toEqual({
      type: "keyboard.special",
      key: "Escape",
    });
    expect(screenKeyboardMessage(keyEvent("ArrowLeft"))).toEqual({
      type: "keyboard.special",
      key: "ArrowLeft",
    });
    expect(screenKeyboardMessage(keyEvent("c", { code: "KeyC", ctrlKey: true }))).toEqual({
      type: "keyboard.special",
      key: "c",
      modifiers: ["Control"],
    });
    expect(screenKeyboardMessage(keyEvent("ContextMenu"))).toEqual({
      type: "keyboard.special",
      key: "ContextMenu",
    });
  });

  it.each([
    ["MediaTrackNext", "MediaNextTrack"],
    ["MediaTrackPrevious", "MediaPreviousTrack"],
    ["AudioVolumeDown", "VolumeDown"],
    ["AudioVolumeUp", "VolumeUp"],
    ["AudioVolumeMute", "VolumeMute"],
  ])("maps browser media key %s to the existing %s command", (browserKey, pcKey) => {
    expect(screenKeyboardMessage(keyEvent(browserKey))).toEqual({
      type: "keyboard.special",
      key: pcKey,
    });
  });

  it("sends only supported character shortcuts and keeps punctuation typing available", () => {
    expect(screenKeyboardMessage(keyEvent("/", { ctrlKey: true }))).toEqual({
      type: "keyboard.special",
      key: "/",
      modifiers: ["Control"],
    });
    expect(screenKeyboardMessage(keyEvent("?", { ctrlKey: true }))).toBeNull();
    expect(screenKeyboardMessage(keyEvent("å", { ctrlKey: true }))).toBeNull();
    expect(screenKeyboardMessage(keyEvent("?"))).toEqual({ type: "keyboard.text", text: "?" });
  });

  it("ignores composition and standalone modifier events", () => {
    expect(screenKeyboardMessage(keyEvent("Dead"))).toBeNull();
    expect(screenKeyboardMessage(keyEvent("a", { isComposing: true }))).toBeNull();
    expect(screenKeyboardMessage(keyEvent("Shift", { shiftKey: true }))).toBeNull();
  });
});

it("leaves the IME commit on a browser that clears isComposing early to the editor", () => {
  expect(screenKeyboardMessage(keyEvent("Enter", { keyCode: 229 }))).toBeNull();
});
it.each([
  ["!", "Digit1", "1"],
  ["?", "Slash", "/"],
  [":", "Semicolon", ";"],
  ["~", "Backquote", "`"],
])("sends a shifted shortcut using its PC base key for %s", (key, code, base) => {
  expect(screenKeyboardMessage(keyEvent(key, { code, ctrlKey: true, shiftKey: true }))).toEqual({
    type: "keyboard.special",
    key: base,
    modifiers: ["Control", "Shift"],
  });
});
it.each([
  ["End", "Numpad1"],
  ["Delete", "NumpadDecimal"],
  ["ArrowUp", "Numpad8"],
])("keeps navigation %s when Num Lock is off", (key, code) => {
  expect(screenKeyboardMessage(keyEvent(key, { code }))).toEqual({ type: "keyboard.special", key });
});
