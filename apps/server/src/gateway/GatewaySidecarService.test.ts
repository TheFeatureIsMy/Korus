import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import {
  DEFAULT_SERVER_SETTINGS,
  ProviderDriverKind,
  ProviderInstanceId,
  type ServerProvider,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import { HttpClient, HttpClientResponse } from "effect/http";

import * as ServerConfig from "../config.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as GatewaySidecarService from "./GatewaySidecarService.ts";

const decodeStateKeys = Schema.decodeEffect(
  Schema.fromJsonString(Schema.Struct({ apiKey: Schema.String, managementKey: Schema.String })),
);

it.effect("initializes gateway state, presets, and handles missing binary cleanly", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const tempDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-gateway-test-" });

      const configLayer = ServerConfig.layerTest(tempDir, tempDir);

      const settingsLayer = Layer.succeed(ServerSettings.ServerSettingsService, {
        getSettings: Effect.succeed(DEFAULT_SERVER_SETTINGS),
        updateSettings: () => Effect.succeed(DEFAULT_SERVER_SETTINGS),
      } as unknown as ServerSettings.ServerSettingsService["Service"]);

      const httpLayer = Layer.succeed(
        HttpClient.HttpClient,
        HttpClient.make((request) =>
          Effect.succeed(HttpClientResponse.fromWeb(request, new Response("{}", { status: 200 }))),
        ),
      );

      const service = yield* GatewaySidecarService.make.pipe(
        Effect.provide(Layer.mergeAll(configLayer, settingsLayer, httpLayer, NodeCrypto.layer)),
      );

      // Update with disabled state and non-existent binary path so test never spawns external processes.
      const updated = yield* service.updateConfig({
        enabled: false,
        port: 18317,
        routingStrategy: "fill-first",
        binaryPath: path.join(tempDir, "non-existent-cliproxy"),
      });

      expect(updated.enabled).toBe(false);
      expect(updated.state).toBe("stopped");
      expect(updated.port).toBe(18317);
      expect(updated.routingStrategy).toBe("fill-first");
      expect(updated.apiKey.startsWith("sk-agentos-")).toBe(true);
      expect(updated.managementKey).toBe("");
      expect(updated.openaiBaseUrl).toBe("http://127.0.0.1:18317/v1");
      expect(updated.anthropicBaseUrl).toBe("http://127.0.0.1:18317");
      expect(updated.presets.map((preset) => preset.id)).toEqual([
        "claude",
        "codex",
        "cursor",
        "zed",
      ]);

      // Enabling without an external cliproxy binary falls back to the built-in gateway server.
      const runningStatus = yield* service.updateConfig({ enabled: true });
      expect(runningStatus.state).toBe("running");
      expect(runningStatus.binaryPath).toBe("builtin");
      expect(runningStatus.lastError).toBeNull();

      // Verify state.json persisted on disk.
      const rawState = yield* fs.readFileString(
        path.join(path.dirname(updated.configPath), "state.json"),
      );
      const parsed = yield* decodeStateKeys(rawState);
      expect(parsed.apiKey).toBe(updated.apiKey);
      expect(parsed.managementKey.startsWith("mgmt-")).toBe(true);
    }),
  ).pipe(Effect.provide(NodeServices.layer)),
);

const sharedSeatInstanceId = ProviderInstanceId.make("claude_work");

function sharedSeatProvider(): ServerProvider {
  return {
    instanceId: sharedSeatInstanceId,
    driver: ProviderDriverKind.make("claudeAgent"),
    displayName: "Claude Max",
    enabled: true,
    installed: true,
    auth: { status: "authenticated", email: "alex@example.com" },
    models: [],
  } as unknown as ServerProvider;
}

class GatewayProbeError extends Schema.TaggedError<
  GatewayProbeError,
  { readonly brand: unique symbol }
>()("GatewayProbeError", {
  detail: Schema.String,
}) {}

type ProbeResponse = { readonly status: number };

function headerFromInit(init: { readonly headers?: unknown } | undefined, name: string): string | null {
  const headers = init?.headers;
  if (!headers || typeof headers !== "object") return null;
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === name && typeof value === "string") return value;
  }
  return null;
}

function installFetchSpy(seen: Array<{ url: string; authorization: string | null; beta: string | null }>) {
  const original = globalThis.fetch;
  const call = original as unknown as (input: unknown, init?: unknown) => Promise<ProbeResponse>;
  globalThis.fetch = (async (input: unknown, init?: { readonly headers?: unknown }) => {
    const url = String(input);
    if (url.startsWith("http://127.0.0.1:") || url.startsWith("http://localhost:")) {
      return call(input, init);
    }
    seen.push({
      url,
      authorization: headerFromInit(init, "authorization"),
      beta: headerFromInit(init, "anthropic-beta"),
    });
    return new Response(JSON.stringify({ ok: true }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  }) as typeof fetch;
  return {
    restore: original,
    send: (input: string, init: { method: string; headers: Record<string, string>; body: string }) =>
      call(input, init),
  };
}

function probeLocalGateway(
  send: (input: string, init: { method: string; headers: Record<string, string>; body: string }) => Promise<ProbeResponse>,
  port: number,
  apiKey: string,
) {
  return Effect.tryPromise({
    try: () =>
      send(`http://127.0.0.1:${port}/v1/messages`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${apiKey}`,
          "content-type": "application/json",
        },
        body: "{}",
      }),
    catch: (cause) =>
      new GatewayProbeError({
        detail: cause instanceof Error ? cause.message : "Local gateway request failed.",
      }),
  });
}

it.effect("forwards a shared sign-in with the CLI credential, and skips it when sharing is off", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const httpLayer = Layer.succeed(
        HttpClient.HttpClient,
        HttpClient.make((request) =>
          Effect.succeed(HttpClientResponse.fromWeb(request, new Response("{}", { status: 200 }))),
        ),
      );
      const registryLayer = Layer.succeed(ProviderRegistry.ProviderRegistry, {
        getProviders: Effect.succeed([sharedSeatProvider()]),
      } as unknown as ProviderRegistry.ProviderRegistry["Service"]);

      const runCase = (shared: boolean, port: number) =>
        Effect.gen(function* () {
          const tempDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-gateway-share-" });
          const configHome = path.join(tempDir, "claude-work");
          yield* fs.makeDirectory(configHome, { recursive: true });
          yield* fs.writeFileString(
            path.join(configHome, ".credentials.json"),
            JSON.stringify({ claudeAiOauth: { accessToken: "oat-shared-seat" } }),
          );
          const settingsLayer = Layer.succeed(ServerSettings.ServerSettingsService, {
            getSettings: Effect.succeed({
              ...DEFAULT_SERVER_SETTINGS,
              providerInstances: {
                ...DEFAULT_SERVER_SETTINGS.providerInstances,
                [sharedSeatInstanceId]: {
                  driver: ProviderDriverKind.make("claudeAgent"),
                  shareWithGateway: shared,
                  config: { homePath: configHome },
                },
              },
            }),
            updateSettings: () => Effect.succeed(DEFAULT_SERVER_SETTINGS),
          } as unknown as ServerSettings.ServerSettingsService["Service"]);
          const service = yield* GatewaySidecarService.make.pipe(
            Effect.provide(
              Layer.mergeAll(
                ServerConfig.layerTest(tempDir, tempDir),
                settingsLayer,
                httpLayer,
                registryLayer,
                NodeCrypto.layer,
              ),
            ),
          );
          const running = yield* service.updateConfig({
            enabled: true,
            port,
            binaryPath: path.join(tempDir, "missing-cliproxy"),
          });
          return { service, running };
        });

      const shared = yield* runCase(true, 18341);
      const native = (shared.running.accounts ?? []).find(
        (account) => account.id === `native:${sharedSeatInstanceId}`,
      );
      expect(native?.shared).toBe(true);
      expect(native?.proxyReady).toBe(true);
      expect(native?.provider).toBe("Claude");

      const seen: Array<{ url: string; authorization: string | null; beta: string | null }> = [];
      const probed = installFetchSpy(seen);
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => {
          globalThis.fetch = probed.restore;
        }),
      );
      const response = yield* probeLocalGateway(probed.send, 18341, shared.running.apiKey);
      expect(response.status).toBe(200);
      expect(seen).toEqual([
        {
          url: "https://api.anthropic.com/v1/messages",
          authorization: "Bearer oat-shared-seat",
          beta: "oauth-2025-04-20",
        },
      ]);
      yield* shared.service.stop;

      const hidden = yield* runCase(false, 18342);
      const hiddenSeat = (hidden.running.accounts ?? []).find(
        (account) => account.id === `native:${sharedSeatInstanceId}`,
      );
      expect(hiddenSeat?.shared).toBe(false);
      expect(hiddenSeat?.proxyReady).toBe(false);
      const blocked = yield* probeLocalGateway(probed.send, 18342, hidden.running.apiKey);
      expect(blocked.status).toBe(503);
      expect(seen).toHaveLength(1);
      yield* hidden.service.stop;
    }),
  ).pipe(Effect.provide(NodeServices.layer)),
);

it.effect("lists a signed-in seat when the account registry arrives after gateway startup", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const tempDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-gateway-late-registry-" });
      const httpLayer = Layer.succeed(
        HttpClient.HttpClient,
        HttpClient.make((request) =>
          Effect.succeed(HttpClientResponse.fromWeb(request, new Response("{}", { status: 200 }))),
        ),
      );
      const settingsLayer = Layer.succeed(ServerSettings.ServerSettingsService, {
        getSettings: Effect.succeed(DEFAULT_SERVER_SETTINGS),
        updateSettings: () => Effect.succeed(DEFAULT_SERVER_SETTINGS),
      } as unknown as ServerSettings.ServerSettingsService["Service"]);
      const service = yield* GatewaySidecarService.make.pipe(
        Effect.provide(
          Layer.mergeAll(
            ServerConfig.layerTest(tempDir, tempDir),
            settingsLayer,
            httpLayer,
            NodeCrypto.layer,
          ),
        ),
      );
      const withoutRegistry = yield* service.getStatus;
      expect(
        withoutRegistry.accounts.some((account) => account.id === `native:${sharedSeatInstanceId}`),
      ).toBe(false);

      const registryLayer = Layer.succeed(ProviderRegistry.ProviderRegistry, {
        getProviders: Effect.succeed([sharedSeatProvider()]),
      } as unknown as ProviderRegistry.ProviderRegistry["Service"]);
      const status = yield* service.getStatus.pipe(Effect.provide(registryLayer));
      const native = status.accounts?.find(
        (account) => account.id === `native:${sharedSeatInstanceId}`,
      );
      expect(native?.shared).toBe(true);
      expect(native?.provider).toBe("Claude");
      expect(native?.email).toBe("alex@example.com");
    }),
  ).pipe(Effect.provide(NodeServices.layer)),
);

it.effect("includes a signed-in seat when the gateway layer is built on top of the registry", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const tempDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-gateway-layer-" });
      const gatewayDir = path.join(tempDir, "gateway");
      yield* fs.makeDirectory(gatewayDir, { recursive: true });
      yield* fs.writeFileString(
        path.join(gatewayDir, "state.json"),
        JSON.stringify({
          config: {
            enabled: false,
            port: 18343,
            allowRemote: false,
            routingStrategy: "round-robin",
            binaryPath: "",
            autoRegisterUsageSource: false,
          },
          apiKey: "sk-agentos-test",
          managementKey: "mgmt-test",
        }),
      );
      const httpLayer = Layer.succeed(
        HttpClient.HttpClient,
        HttpClient.make((request) =>
          Effect.succeed(HttpClientResponse.fromWeb(request, new Response("{}", { status: 200 }))),
        ),
      );
      const settingsLayer = Layer.succeed(ServerSettings.ServerSettingsService, {
        getSettings: Effect.succeed(DEFAULT_SERVER_SETTINGS),
        updateSettings: () => Effect.succeed(DEFAULT_SERVER_SETTINGS),
      } as unknown as ServerSettings.ServerSettingsService["Service"]);
      const registryLayer = Layer.succeed(ProviderRegistry.ProviderRegistry, {
        getProviders: Effect.succeed([sharedSeatProvider()]),
      } as unknown as ProviderRegistry.ProviderRegistry["Service"]);
      const built = yield* Layer.build(
        GatewaySidecarService.layer.pipe(
          Layer.provideMerge(
            Layer.mergeAll(
              ServerConfig.layerTest(tempDir, tempDir),
              settingsLayer,
              httpLayer,
              registryLayer,
            ),
          ),
        ),
      );
      const service = Context.get(built, GatewaySidecarService.GatewaySidecarService);
      const status = yield* service.getStatus;
      const native = status.accounts?.find(
        (account) => account.id === `native:${sharedSeatInstanceId}`,
      );
      expect(native?.shared).toBe(true);
      expect(native?.provider).toBe("Claude");
      yield* service.stop;
    }),
  ).pipe(Effect.provide(NodeServices.layer)),
);
