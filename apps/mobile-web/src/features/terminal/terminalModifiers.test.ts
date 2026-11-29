import { describe, expect, it } from "vitest";
import { applyTerminalModifier } from "./terminalModifiers";

describe("terminal modifiers", () => {
  it("turns the next printable key into a one-shot Ctrl combination", () => {
    expect(applyTerminalModifier("ctrl", "l")).toEqual({
      bytes: Uint8Array.of(12),
      consumed: true,
    });
  });

  it("prefixes the next printable Alt key with Escape", () => {
    const result = applyTerminalModifier("alt", "b");
    expect(Array.from(result.bytes)).toEqual([27, 98]);
    expect(result.consumed).toBe(true);
  });

  it.each([["3", 27], ["8", 127], ["_", 31], ["?", 127]])(
    "maps Ctrl+%s to the correct terminal control byte",
    (key, byte) => {
      expect(applyTerminalModifier("ctrl", key)).toEqual({
        bytes: Uint8Array.of(byte),
        consumed: true,
      });
    },
  );

  it("does not convert unsupported Ctrl keys into unrelated control bytes", () => {
    expect(applyTerminalModifier("ctrl", "1")).toEqual({
      bytes: new Uint8Array(),
      consumed: true,
    });
  });

  it("applies Alt to a single non-ASCII printable character", () => {
    expect(applyTerminalModifier("alt", "å")).toEqual({
      bytes: new TextEncoder().encode("\u001bå"),
      consumed: true,
    });
  });

  it("does not consume an armed modifier for focus or composition sequences", () => {
    const result = applyTerminalModifier("ctrl", "\u001b[I");
    expect(Array.from(result.bytes)).toEqual([27, 91, 73]);
    expect(result.consumed).toBe(false);
  });
});
