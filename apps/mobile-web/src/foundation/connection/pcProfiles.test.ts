import { describe, expect, it } from "vitest";
import {
  createPcProfile,
  forgetPcProfile,
  normalizePcProfile,
  renamePcProfile,
  selectPcProfile,
  upsertPcProfile,
  getWebSocketUrl,
} from "./pcProfiles";

describe("pcProfiles", () => {
  it("normalizes a URL into an origin-based profile", () => {
    expect(createPcProfile("http://192.168.1.50:51395/path?x=1")).toEqual({
      customName: false,
      id: "http://192.168.1.50:51395",
      name: "PC",
      url: "http://192.168.1.50:51395",
    });
  });

  it("normalizes stored profiles and preserves custom names", () => {
    expect(
      normalizePcProfile({
        customName: true,
        name: "Living room PC",
        url: "http://192.168.1.50:51395/ws",
      }),
    ).toEqual({
      customName: true,
      id: "http://192.168.1.50:51395",
      name: "Living room PC",
      url: "http://192.168.1.50:51395",
    });
  });

  it("creates an official relay profile and outbound WebSocket URL", () => {
    const route = "r".repeat(22);
    const profile = createPcProfile(`https://voltura.se/a/${route}`);

    expect(profile).toMatchObject({
      id: `relay:voltura-cloud-v1:${route}`,
      transportMode: "relay",
      relayRouteId: route,
      relayServiceId: "voltura-cloud-v1",
    });
    expect(getWebSocketUrl(profile)).toBe(
      `wss://voltura-air-relay.voltura-air.workers.dev/v1/device/${route}`,
    );
  });

  it("shares the hosted identity while preserving explicit Secure Direct transport", () => {
    const route = "r".repeat(22);
    const relay = createPcProfile(`https://voltura.se/a/${route}`);
    const secure = createPcProfile(`https://voltura.se/s/${route}`);

    expect(secure.id).toBe(relay.id);
    expect(secure.transportMode).toBe("secure-direct");
    expect(secure.url).toBe(`https://voltura.se/s/${route}`);
    expect(secure.relayEndpoint).toBeUndefined();
  });

  it("keeps the hosted host pin when an explicit path changes transport", () => {
    const route = "r".repeat(22);
    const relay = {
      ...createPcProfile(`https://voltura.se/a/${route}`),
      hostIdentityFingerprint: "f".repeat(22),
      hostIdentityPublicKey: "p".repeat(87),
    };

    const [secure] = upsertPcProfile([relay], createPcProfile(`https://voltura.se/s/${route}`));

    expect(secure?.transportMode).toBe("secure-direct");
    expect(secure?.hostIdentityFingerprint).toBe(relay.hostIdentityFingerprint);
    expect(secure?.hostIdentityPublicKey).toBe(relay.hostIdentityPublicKey);
  });

  it("preserves a validated custom relay endpoint", () => {
    const route = "r".repeat(22);
    const encoded = btoa("https://relay.example").replace(/=+$/u, "");
    const profile = createPcProfile(`https://voltura.se/a/${route}?e=${encoded}`);

    expect(profile).toMatchObject({
      relayServiceId: "custom-v1",
      relayEndpoint: "https://relay.example",
    });
    expect(getWebSocketUrl(profile)).toBe(`wss://relay.example/v1/device/${route}`);
  });

  it.each([
    "javascript:alert(1)",
    "data:text/plain,hello",
    "file:///C:/Windows/System32",
    "ftp://pc.local:51395",
    "http://user:password@pc.local:51395",
  ])("rejects an unsafe stored profile URL %s", (url) => {
    expect(normalizePcProfile({ customName: false, name: "PC", url })).toBeNull();
    expect(() => createPcProfile(url)).toThrow(TypeError);
  });

  it("falls back to PC for non-custom IP-like stored names", () => {
    expect(
      normalizePcProfile({
        customName: false,
        name: "192.168.1.50",
        url: "http://192.168.1.50:51395",
      })?.name,
    ).toBe("PC");
  });

  it("adds a manually entered PC profile", () => {
    const profiles = upsertPcProfile([], createPcProfile("http://192.168.1.50:51395"));

    expect(profiles).toHaveLength(1);
    expect(profiles.at(0)!.id).toBe("http://192.168.1.50:51395");
  });

  it("upserts an existing PC without overwriting its custom name", () => {
    const existing = {
      ...createPcProfile("http://192.168.1.50:51395"),
      customName: true,
      name: "Sofa PC",
    };

    const profiles = upsertPcProfile([existing], createPcProfile("http://192.168.1.50:51395/new"));

    expect(profiles).toHaveLength(1);
    expect(profiles.at(0)!.customName).toBe(true);
    expect(profiles.at(0)!.name).toBe("Sofa PC");
    expect(profiles.at(0)!.url).toBe("http://192.168.1.50:51395");
  });

  it("selects an existing PC profile", () => {
    const profile = createPcProfile("http://192.168.1.50:51395");

    expect(selectPcProfile([profile], profile.id)).toBe(profile);
    expect(selectPcProfile([profile], "missing")).toBeNull();
  });

  it("renames a saved PC profile", () => {
    const profile = createPcProfile("http://192.168.1.50:51395");
    const profiles = renamePcProfile([profile], profile.id, "TV PC");

    expect(profiles[0]).toMatchObject({
      customName: true,
      name: "TV PC",
    });
  });

  it("forgets a non-active saved PC profile and keeps the active profile", () => {
    const active = createPcProfile("http://192.168.1.50:51395");
    const other = createPcProfile("http://192.168.1.51:51395");

    const result = forgetPcProfile([active, other], active.id, other.id);

    expect(result.profiles).toEqual([active]);
    expect(result.activePcId).toBe(active.id);
  });

  it("clears active profile when deleting the active saved PC", () => {
    const active = createPcProfile("http://192.168.1.50:51395");
    const other = createPcProfile("http://192.168.1.51:51395");

    const result = forgetPcProfile([active, other], active.id, active.id);

    expect(result.profiles).toEqual([other]);
    expect(result.activePcId).toBeNull();
  });
});
