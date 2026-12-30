import { describe, expect, it } from "vite-plus/test";
import {
  isServerNetworkAccessible,
  mergeQuickTunnelAdvertisedEndpoint,
  parsePairingUrlFields,
  quickTunnelToAdvertisedEndpoint,
  resolveAdvertisedEndpointPairingUrl,
  resolveCurrentOriginPairingUrl,
  selectQrEndpointOption,
  togglePairingScopeSelection,
} from "./ConnectionsSettings.logic";

describe("togglePairingScopeSelection", () => {
  it.each([
    {
      label: "adds terminal:read when terminal:operate is selected",
      current: ["orchestration:read"],
      scope: "terminal:operate",
      checked: true,
      expected: ["orchestration:read", "terminal:operate", "terminal:read"],
    },
    {
      label: "drops terminal:operate when terminal:read is cleared",
      current: ["terminal:read", "terminal:operate", "relay:read"],
      scope: "terminal:read",
      checked: false,
      expected: ["relay:read"],
    },
    {
      label: "toggles unrelated scopes on their own",
      current: ["terminal:read"],
      scope: "filesystem:read",
      checked: true,
      expected: ["terminal:read", "filesystem:read"],
    },
  ] as const)("$label", ({ current, scope, checked, expected }) => {
    expect(togglePairingScopeSelection(current, scope, checked)).toEqual(expected);
  });
});

describe("resolveCurrentOriginPairingUrl", () => {
  it.each([
    ["t3code://app/settings/connections", null],
    ["http://127.0.0.1:3774/settings", null],
    ["https://host.example.ts.net/settings", "https://host.example.ts.net/pair#token=abc"],
  ])("from %s", (href, expected) => {
    expect(resolveCurrentOriginPairingUrl("abc", href)).toBe(expected);
  });
});

describe("selectQrEndpointOption", () => {
  const options = [
    {
      id: "desktop-loopback:4780",
      preferenceKey: "desktop-core:loopback:http",
      qrShareable: false,
    },
    {
      id: "tailscale-ip:http://100.84.12.7:4780",
      preferenceKey: "tailscale:ip:http",
      qrShareable: true,
    },
    {
      id: "tailscale-ip:http://100.84.12.8:4780",
      preferenceKey: "tailscale:ip:http",
      qrShareable: true,
    },
    {
      id: "desktop-lan:http://192.168.1.42:4780",
      preferenceKey: "desktop-core:lan:http",
      qrShareable: true,
    },
  ];

  it("skips non-QR-shareable options in the fallback so the panel never opens on loopback", () => {
    expect(selectQrEndpointOption(options, "tailscale-ip:gone", "nope")?.id).toBe(
      "tailscale-ip:http://100.84.12.7:4780",
    );
  });
});

describe("isServerNetworkAccessible", () => {
  const served = [{ kind: "tailnet", httpBaseUrl: "https://host.example.ts.net:8443/" }] as const;
  it.each([
    { authPolicy: "remote-reachable", directEndpoints: undefined, expected: true },
    { authPolicy: "loopback-browser", directEndpoints: undefined, expected: false },
    { authPolicy: "loopback-browser", directEndpoints: served, expected: true },
  ] as const)("$authPolicy with $directEndpoints.length endpoints", (row) => {
    expect(isServerNetworkAccessible(row)).toBe(row.expected);
  });
});

describe("quickTunnelToAdvertisedEndpoint", () => {
  it("returns null unless running with a valid http(s) publicUrl", () => {
    expect(quickTunnelToAdvertisedEndpoint(null)).toBeNull();
    expect(
      quickTunnelToAdvertisedEndpoint({
        state: "idle",
        activeProvider: null,
        publicUrl: "https://demo.trycloudflare.com",
        targetUrl: null,
        startedAt: null,
        lastError: null,
        providers: [],
      }),
    ).toBeNull();
    expect(
      quickTunnelToAdvertisedEndpoint({
        state: "running",
        activeProvider: "cloudflared",
        publicUrl: "ftp://demo.example.com",
        targetUrl: null,
        startedAt: null,
        lastError: null,
        providers: [],
      }),
    ).toBeNull();
  });

  it("synthesizes a direct pairing URL for running quick tunnel endpoints", () => {
    const endpoint = quickTunnelToAdvertisedEndpoint({
      state: "running",
      activeProvider: "cloudflared",
      publicUrl: "https://demo-name.trycloudflare.com/",
      targetUrl: "http://127.0.0.1:3773",
      startedAt: "2026-12-21T03:00:00.000Z",
      lastError: null,
      providers: [],
    });
    expect(endpoint).not.toBeNull();
    expect(endpoint?.httpBaseUrl).toBe("https://demo-name.trycloudflare.com");
    expect(endpoint?.wsBaseUrl).toBe("wss://demo-name.trycloudflare.com");
    expect(resolveAdvertisedEndpointPairingUrl(endpoint!, "PAIR123")).toBe(
      "https://demo-name.trycloudflare.com/pair#token=PAIR123",
    );
  });

  it("deduplicates tailscale-funnel against an existing endpoint with the same origin", () => {
    const existing = [
      {
        id: "tailscale-magicdns:https://my-mac.tailnet.ts.net",
        label: "Tailscale HTTPS",
        provider: {
          id: "tailscale",
          label: "Tailscale",
          kind: "private-network" as const,
          isAddon: true,
        },
        httpBaseUrl: "https://my-mac.tailnet.ts.net",
        wsBaseUrl: "wss://my-mac.tailnet.ts.net",
        reachability: "private-network" as const,
        compatibility: { hostedHttpsApp: "compatible" as const, desktopApp: "compatible" as const },
        source: "desktop-addon" as const,
        status: "available" as const,
      },
    ];
    const merged = mergeQuickTunnelAdvertisedEndpoint(existing, {
      state: "running",
      activeProvider: "tailscale-funnel",
      publicUrl: "https://my-mac.tailnet.ts.net/",
      targetUrl: "http://127.0.0.1:3773",
      startedAt: "2026-12-21T03:00:00.000Z",
      lastError: null,
      providers: [],
    });
    expect(merged).toHaveLength(1);
    expect(merged[0]?.id).toBe(existing[0]!.id);
  });

  it("keeps /k/<slug> subpaths when merging Korus Cloud endpoints and parsing pasted links", () => {
    const existing = [
      {
        id: "other-subpath",
        label: "Other",
        provider: {
          id: "custom",
          label: "Other",
          kind: "tunnel" as const,
          isAddon: true,
        },
        httpBaseUrl: "https://korus.novspaceai.xyz/k/other-slug",
        wsBaseUrl: "wss://korus.novspaceai.xyz/k/other-slug",
        reachability: "public" as const,
        compatibility: { hostedHttpsApp: "compatible" as const, desktopApp: "compatible" as const },
        source: "server" as const,
        status: "available" as const,
      },
    ];
    const merged = mergeQuickTunnelAdvertisedEndpoint(existing, {
      state: "running",
      activeProvider: "korus-cloud",
      publicUrl: "https://korus.novspaceai.xyz/k/mac-a1b2",
      targetUrl: "http://127.0.0.1:3773",
      startedAt: "2026-12-30T00:00:00.000Z",
      lastError: null,
      providers: [],
    });
    expect(merged).toHaveLength(2);
    expect(merged[1]?.httpBaseUrl).toBe("https://korus.novspaceai.xyz/k/mac-a1b2");
    expect(merged[1] && resolveAdvertisedEndpointPairingUrl(merged[1], "CODE7")).toBe(
      "https://korus.novspaceai.xyz/k/mac-a1b2/pair#token=CODE7",
    );
    expect(
      parsePairingUrlFields("https://korus.novspaceai.xyz/k/mac-a1b2/pair#token=CODE7"),
    ).toEqual({
      host: "https://korus.novspaceai.xyz/k/mac-a1b2",
      pairingCode: "CODE7",
    });
  });
});
