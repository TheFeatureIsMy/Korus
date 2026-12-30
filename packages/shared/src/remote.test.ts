import { describe, expect, it } from "vite-plus/test";

import {
  buildDirectPairingUrl,
  buildPairingAppLink,
  httpBaseUrlMatchesKorusCloudMachine,
  normalizeKorusCloudPublicUrl,
  normalizeRemotePathname,
  readPairingAppLink,
  resolveRemotePairingTarget,
} from "./remote.ts";

describe("remote", () => {
  it("derives backend urls and token from a pairing url", () => {
    expect(
      resolveRemotePairingTarget({
        pairingUrl: "https://remote.example.com/pair#token=pairing-token",
      }),
    ).toEqual({
      credential: "pairing-token",
      httpBaseUrl: "https://remote.example.com/",
      wsBaseUrl: "wss://remote.example.com/",
    });
  });

  it("accepts pairing urls that still use a query token", () => {
    expect(
      resolveRemotePairingTarget({
        pairingUrl: "https://remote.example.com/pair?token=pairing-token",
      }),
    ).toEqual({
      credential: "pairing-token",
      httpBaseUrl: "https://remote.example.com/",
      wsBaseUrl: "wss://remote.example.com/",
    });
  });

  it("derives backend urls from hosted app pairing links", () => {
    expect(
      resolveRemotePairingTarget({
        pairingUrl:
          "https://app.t3.codes/pair?host=https%3A%2F%2Fdesktop.tailnet.ts.net%3A44342%2F#token=pairing-token",
      }),
    ).toEqual({
      credential: "pairing-token",
      httpBaseUrl: "https://desktop.tailnet.ts.net:44342/",
      wsBaseUrl: "wss://desktop.tailnet.ts.net:44342/",
    });
  });

  it("derives backend urls from a host and pairing code", () => {
    expect(
      resolveRemotePairingTarget({
        host: "https://remote.example.com",
        pairingCode: "pairing-token",
      }),
    ).toEqual({
      credential: "pairing-token",
      httpBaseUrl: "https://remote.example.com/",
      wsBaseUrl: "wss://remote.example.com/",
    });
  });

  it("preserves host ports when normalizing a bare host input", () => {
    expect(
      resolveRemotePairingTarget({
        host: "myserver.com:3000",
        pairingCode: "pairing-token",
      }),
    ).toEqual({
      credential: "pairing-token",
      httpBaseUrl: "https://myserver.com:3000/",
      wsBaseUrl: "wss://myserver.com:3000/",
    });
  });

  it("round-trips pairing urls through app links on every channel scheme", () => {
    const pairingUrl = "https://vps.example.com/pair#token=ABC123";
    const appLink = buildPairingAppLink(pairingUrl);
    expect(appLink.startsWith("t3code://pair?")).toBe(true);
    expect(readPairingAppLink(appLink)).toBe(pairingUrl);
    expect(readPairingAppLink(appLink.replace("t3code:", "t3code-dev:"))).toBe(pairingUrl);
    expect(readPairingAppLink(appLink.replace("t3code:", "korus:"))).toBe(pairingUrl);
    expect(readPairingAppLink(appLink.replace("t3code:", "korus-dev:"))).toBe(pairingUrl);
    expect(readPairingAppLink("t3code://pair")).toBeNull();
    expect(readPairingAppLink(appLink.replace("//pair?", "//pair/other?"))).toBeNull();
    expect(
      readPairingAppLink(`t3code://threads?pairingUrl=${encodeURIComponent(pairingUrl)}`),
    ).toBeNull();
    expect(
      readPairingAppLink(`https://pair?pairingUrl=${encodeURIComponent(pairingUrl)}`),
    ).toBeNull();
  });

  it("preserves Korus Cloud /e/<slug> path prefixes across http and ws base urls", () => {
    expect(
      resolveRemotePairingTarget({
        pairingUrl: "https://cloud.korus.example/e/macbook-a1b2c3d4/pair#token=pairing-token",
      }),
    ).toEqual({
      credential: "pairing-token",
      httpBaseUrl: "https://cloud.korus.example/e/macbook-a1b2c3d4/",
      wsBaseUrl: "wss://cloud.korus.example/e/macbook-a1b2c3d4/",
    });
    expect(
      resolveRemotePairingTarget({
        host: "https://cloud.korus.example/e/macbook-a1b2c3d4",
        pairingCode: "pairing-token",
      }),
    ).toEqual({
      credential: "pairing-token",
      httpBaseUrl: "https://cloud.korus.example/e/macbook-a1b2c3d4/",
      wsBaseUrl: "wss://cloud.korus.example/e/macbook-a1b2c3d4/",
    });
  });

  it("preserves Korus Cloud /k/<slug> prefixes from built and pasted pairing urls", () => {
    const built = buildDirectPairingUrl("https://korus.novspaceai.xyz/k/mac-a1b2/", "PAIR9");
    expect(built).toBe("https://korus.novspaceai.xyz/k/mac-a1b2/pair#token=PAIR9");
    expect(resolveRemotePairingTarget({ pairingUrl: built })).toEqual({
      credential: "PAIR9",
      httpBaseUrl: "https://korus.novspaceai.xyz/k/mac-a1b2/",
      wsBaseUrl: "wss://korus.novspaceai.xyz/k/mac-a1b2/",
    });
    expect(normalizeRemotePathname("/k/mac-a1b2/pair")).toBe("/k/mac-a1b2/");
    expect(buildDirectPairingUrl("http://192.168.1.5:3773", "LAN1")).toBe(
      "http://192.168.1.5:3773/pair#token=LAN1",
    );
  });

  it("rewrites legacy /e/<slug> public urls to /k/<slug>", () => {
    expect(normalizeKorusCloudPublicUrl("https://korus.novspaceai.xyz/e/mac-a1b2")).toBe(
      "https://korus.novspaceai.xyz/k/mac-a1b2",
    );
    expect(normalizeKorusCloudPublicUrl("https://korus.novspaceai.xyz/k/mac-a1b2")).toBe(
      "https://korus.novspaceai.xyz/k/mac-a1b2",
    );
    expect(normalizeKorusCloudPublicUrl("https://demo.trycloudflare.com/")).toBe(
      "https://demo.trycloudflare.com",
    );
  });

  it("resolves sealed Korus Cloud URLs whose path is /k/<slug> without a /pair segment", () => {
    expect(
      resolveRemotePairingTarget({
        pairingUrl: "https://korus.novspaceai.xyz/k/mac-a1b2#token=sealed-credential",
      }),
    ).toEqual({
      credential: "sealed-credential",
      httpBaseUrl: "https://korus.novspaceai.xyz/k/mac-a1b2/",
      wsBaseUrl: "wss://korus.novspaceai.xyz/k/mac-a1b2/",
    });
  });

  it("matches saved tunnel URLs to Korus Cloud machines by origin and slug", () => {
    const machine = {
      slug: "mac-a1b2",
      publicUrl: "https://korus.novspaceai.xyz/e/mac-a1b2",
    };
    expect(
      httpBaseUrlMatchesKorusCloudMachine("https://korus.novspaceai.xyz/k/mac-a1b2/", machine),
    ).toBe(true);
    expect(
      httpBaseUrlMatchesKorusCloudMachine("https://korus.novspaceai.xyz/e/mac-a1b2/", machine),
    ).toBe(true);
    expect(
      httpBaseUrlMatchesKorusCloudMachine("https://korus.novspaceai.xyz/k/other-1234/", machine),
    ).toBe(false);
    expect(
      httpBaseUrlMatchesKorusCloudMachine("https://other.example.com/k/mac-a1b2/", machine),
    ).toBe(false);
    expect(httpBaseUrlMatchesKorusCloudMachine("http://192.168.1.5:3773/", machine)).toBe(false);
    expect(httpBaseUrlMatchesKorusCloudMachine("not-a-url", machine)).toBe(false);
  });
});
