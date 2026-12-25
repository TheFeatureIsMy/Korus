import { ProviderDriverKind, ProviderInstanceId, type ServerProvider } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { nativeSeatFromProvider } from "./GatewaySettingsHelpers";

function makeProvider(overrides: Partial<ServerProvider> = {}): ServerProvider {
  return {
    instanceId: ProviderInstanceId.make("codex"),
    driver: ProviderDriverKind.make("codex"),
    enabled: true,
    installed: true,
    version: "1.0.0",
    status: "ready",
    auth: { status: "authenticated", email: "dev@example.com" },
    checkedAt: "2026-12-25T00:00:00.000Z",
    models: [],
    slashCommands: [],
    ...overrides,
  } as ServerProvider;
}

describe("nativeSeatFromProvider", () => {
  it("maps disabled, unauthenticated, healthy, and reported statuses accurately", () => {
    expect(nativeSeatFromProvider(makeProvider({ enabled: false }), true, undefined, 0).status).toBe(
      "disabled",
    );
    expect(
      nativeSeatFromProvider(
        makeProvider({ auth: { status: "unauthenticated" } }),
        false,
        undefined,
        0,
      ).status,
    ).toBe("unknown");
    const healthy = nativeSeatFromProvider(makeProvider(), true, undefined, 0);
    expect(healthy.status).toBe("healthy");
    expect(healthy.id).toBe("native:codex");
    expect(healthy.email).toBe("dev@example.com");

    const overridden = nativeSeatFromProvider(
      makeProvider(),
      true,
      {
        id: "native:codex",
        label: "Codex",
        provider: "Codex",
        email: "dev@example.com",
        status: "cooling",
        detail: "Rate limited",
        proxyReady: true,
        latencyMs: 120,
      },
      0,
    );
    expect(overridden.status).toBe("cooling");
    expect(overridden.proxyReady).toBe(true);
    expect(overridden.latencyMs).toBe(120);
  });
});
