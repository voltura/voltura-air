export type TerminalModifier = "ctrl" | "alt";

const encoder = new TextEncoder();
const ctrlKeyCodes = new Map([
  [" ", 0],
  ["@", 0],
  ["[", 27],
  ["\\", 28],
  ["]", 29],
  ["^", 30],
  ["_", 31],
  ["?", 127],
  ["3", 27],
  ["4", 28],
  ["5", 29],
  ["6", 30],
  ["7", 31],
  ["8", 127],
]);

export function applyTerminalModifier(
  modifier: TerminalModifier | null,
  data: string,
): { bytes: Uint8Array; consumed: boolean } {
  const code = data.length === 1 ? data.charCodeAt(0) : -1;
  const appliesModifier = code >= 0x20 && code <= 0x7e;
  if (modifier === "ctrl" && appliesModifier) {
    const upper = data.toUpperCase().charCodeAt(0);
    const control = upper >= 65 && upper <= 90 ? upper - 64 : ctrlKeyCodes.get(data);
    return {
      bytes: control === undefined ? new Uint8Array() : Uint8Array.of(control),
      consumed: true,
    };
  }
  const codePoint = data.codePointAt(0);
  if (
    modifier === "alt" &&
    codePoint !== undefined &&
    data.length === (codePoint > 0xffff ? 2 : 1) &&
    codePoint >= 0x20 &&
    (codePoint < 0x7f || codePoint >= 0xa0)
  ) {
    return { bytes: encoder.encode(`\u001b${data}`), consumed: true };
  }
  return { bytes: encoder.encode(data), consumed: false };
}
