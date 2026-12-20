import { describe, expect, it } from "vitest";
import { readCustomScreenPreview } from "./CustomScreenBrowserPreviewRoot";

describe("Custom screen preview location", () => {
  const url = "https://air.test/?customScreenPreview=";
  const screenId = "screen.preview-1";

  it("accepts only bounded opaque custom-screen IDs", () => {
    expect(readCustomScreenPreview("invalid")).toBeNull();
    expect(readCustomScreenPreview("https://air.test/?controlDepth=true")).toBeNull();
    expect(readCustomScreenPreview(url + "../../private")).toBeNull();
    expect(readCustomScreenPreview(url + "a".repeat(65))).toBeNull();
    expect(readCustomScreenPreview(url + screenId)).toEqual({ screenId, controlDepth: false });
  });

  it("reads the selected device control-depth preference", () => {
    expect(readCustomScreenPreview(url + screenId + "&controlDepth=true")).toEqual({
      screenId,
      controlDepth: true,
    });
    expect(readCustomScreenPreview(url + screenId + "&controlDepth=false")).toEqual({
      screenId,
      controlDepth: false,
    });
  });
});
