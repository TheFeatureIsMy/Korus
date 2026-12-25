import { expect, it, vi } from "@effect/vitest";

import { startBuiltinGatewayServer } from "./BuiltinGatewayServer.ts";

it("serves compatible account metadata and injects credentials only into management upstream calls", async () => {
  const originalFetch = globalThis.fetch;
  const upstream = vi.fn(async (_input: string | URL | Request, _init?: RequestInit) =>
    Response.json({ subscriptionTier: "SuperGrok Lite", config: {} }),
  );
  vi.stubGlobal("fetch", (input: string | URL | Request, init?: RequestInit) => {
    if (String(input).startsWith("https://cli-chat-proxy.grok.com/")) {
      return upstream(input, init);
    }
    // @effect-diagnostics-next-line globalFetch:off -- test delegates localhost gateway calls to native fetch
    return originalFetch(input, init);
  });
  const handle = await startBuiltinGatewayServer({
    host: "127.0.0.1",
    port: 18779,
    apiKey: "api-secret",
    managementKey: "management-secret",
    routingStrategy: "round-robin",
    loadSeats: async () => [
      {
        id: "xai-1",
        label: "Grok account",
        provider: "Grok (xAI)",
        email: "user@example.com",
        upstreamUrl: "https://api.x.ai",
        authHeaderName: "authorization",
        authHeaderValue: "Bearer access-secret",
        accessToken: "access-secret",
        weight: 100,
        disabled: false,
      },
    ],
  });
  try {
    // @effect-diagnostics-next-line globalFetch:off -- test hits local HTTP server directly
    const accounts = (await originalFetch("http://127.0.0.1:18779/v0/management/auth-files", {
      headers: { authorization: "Bearer management-secret" },
    }).then((response) => response.json())) as {
      readonly files: ReadonlyArray<Record<string, unknown>>;
    };
    expect(accounts.files[0]).toMatchObject({
      id: "xai-1",
      auth_index: "xai-1",
      provider: "xai",
    });

    // @effect-diagnostics-next-line globalFetch:off -- test hits local HTTP server directly
    const result = (await originalFetch("http://127.0.0.1:18779/v0/management/api-call", {
      method: "POST",
      headers: {
        authorization: "Bearer management-secret",
        "content-type": "application/json",
      },
      body: JSON.stringify({
        auth_index: "xai-1",
        method: "GET",
        url: "https://cli-chat-proxy.grok.com/v1/billing?format=credits",
        header: { authorization: "Bearer $TOKEN$" },
      }),
    }).then((response) => response.json())) as {
      readonly status_code: number;
      readonly body: string;
    };
    expect(result.status_code).toBe(200);
    expect(JSON.parse(result.body)).toMatchObject({ subscriptionTier: "SuperGrok Lite" });
    expect(upstream).toHaveBeenCalledOnce();
    expect(upstream.mock.calls[0]?.[1]?.headers).toMatchObject({
      authorization: "Bearer access-secret",
    });
  } finally {
    await handle.close();
    vi.unstubAllGlobals();
  }
});

it("rotates weighted-round-robin seats and rejects protocol-mismatched /anthropic requests", async () => {
  const originalFetch = globalThis.fetch;
  const hitSeats: string[] = [];
  vi.stubGlobal("fetch", (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    if (url.startsWith("https://api.openai.com/")) {
      const auth = (init?.headers as Record<string, string> | undefined)?.authorization ?? "";
      hitSeats.push(auth);
      return Promise.resolve(Response.json({ ok: true }));
    }
    // @effect-diagnostics-next-line globalFetch:off -- test delegates localhost gateway calls to native fetch
    return originalFetch(input, init);
  });
  const handle = await startBuiltinGatewayServer({
    host: "127.0.0.1",
    port: 18781,
    apiKey: "api-secret",
    managementKey: "management-secret",
    routingStrategy: "weighted-round-robin",
    loadSeats: async () => [
      {
        id: "openai-1",
        label: "OpenAI 1",
        provider: "codex",
        email: "seat1@example.com",
        upstreamUrl: "https://api.openai.com",
        authHeaderName: "authorization",
        authHeaderValue: "Bearer seat-1",
        accessToken: "seat-1",
        weight: 2,
        disabled: false,
      },
      {
        id: "openai-2",
        label: "OpenAI 2",
        provider: "codex",
        email: "seat2@example.com",
        upstreamUrl: "https://api.openai.com",
        authHeaderName: "authorization",
        authHeaderValue: "Bearer seat-2",
        accessToken: "seat-2",
        weight: 1,
        disabled: false,
      },
    ],
  });
  try {
    for (let i = 0; i < 3; i += 1) {
      // @effect-diagnostics-next-line globalFetch:off -- test hits local HTTP server directly
      const res = await originalFetch("http://127.0.0.1:18781/v1/responses", {
        method: "POST",
        headers: { authorization: "Bearer api-secret", "content-type": "application/json" },
        body: "{}",
      });
      expect(res.status).toBe(200);
    }
    expect(hitSeats).toEqual(["Bearer seat-1", "Bearer seat-1", "Bearer seat-2"]);

    // @effect-diagnostics-next-line globalFetch:off -- test hits local HTTP server directly
    const mismatch = await originalFetch("http://127.0.0.1:18781/anthropic/v1/messages", {
      method: "POST",
      headers: { authorization: "Bearer api-secret", "content-type": "application/json" },
      body: "{}",
    });
    expect(mismatch.status).toBe(503);
  } finally {
    await handle.close();
    vi.unstubAllGlobals();
  }
});
