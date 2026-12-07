import {
  type GatewayClientPreset,
  GatewayConfig,
  type GatewayConfigPatch,
  GatewayError,
  type GatewayOAuthProvider,
  type GatewayStartOAuthInput,
  type GatewayStartOAuthResult,
  type GatewayState,
  type GatewayStatus,
  UsageLimitSourceId,
} from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import { HttpClient } from "effect/http";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as ServerConfig from "../config.ts";
import * as ServerSettings from "../serverSettings.ts";

const LOCAL_GATEWAY_USAGE_SOURCE_ID = UsageLimitSourceId.make("local-gateway");

const PersistedGatewayState = Schema.Struct({
  config: GatewayConfig,
  apiKey: Schema.String,
  managementKey: Schema.String,
});
type PersistedGatewayState = typeof PersistedGatewayState.Type;

const decodeGatewayConfig = Schema.decodeUnknownSync(GatewayConfig);
const decodePersistedState = Schema.decodeUnknownOption(
  Schema.fromJsonString(PersistedGatewayState),
);
const encodePersistedState = Schema.encodeSync(Schema.fromJsonString(PersistedGatewayState));

interface RuntimeGatewayProcess {
  readonly state: GatewayState;
  readonly processScope: Scope.Closeable | null;
  readonly binaryPath: string | null;
  readonly lastError: string | null;
}

export interface GatewaySidecarServiceShape {
  readonly getStatus: Effect.Effect<GatewayStatus, GatewayError>;
  readonly updateConfig: (patch: GatewayConfigPatch) => Effect.Effect<GatewayStatus, GatewayError>;
  readonly restart: Effect.Effect<GatewayStatus, GatewayError>;
  readonly stop: Effect.Effect<GatewayStatus, GatewayError>;
  readonly startOAuth: (
    input: GatewayStartOAuthInput,
  ) => Effect.Effect<GatewayStartOAuthResult, GatewayError>;
}

const defaultUnavailableStatus = (): GatewayStatus => {
  const config = decodeGatewayConfig({});
  return {
    enabled: false,
    state: "stopped",
    binaryPath: null,
    configPath: "",
    authDir: "",
    host: "127.0.0.1",
    port: config.port,
    baseUrl: `http://127.0.0.1:${config.port}`,
    openaiBaseUrl: `http://127.0.0.1:${config.port}/v1`,
    anthropicBaseUrl: `http://127.0.0.1:${config.port}`,
    apiKey: "",
    managementKey: "",
    routingStrategy: config.routingStrategy,
    autoRegisterUsageSource: config.autoRegisterUsageSource,
    presets: [],
    lastError: null,
  };
};

export class GatewaySidecarService extends Context.Reference<GatewaySidecarServiceShape>(
  "t3/gateway/GatewaySidecarService",
  {
    defaultValue: () => ({
      getStatus: Effect.succeed(defaultUnavailableStatus()),
      updateConfig: () =>
        Effect.fail(new GatewayError({ detail: "Gateway sidecar service is not mounted." })),
      restart: Effect.fail(new GatewayError({ detail: "Gateway sidecar service is not mounted." })),
      stop: Effect.succeed(defaultUnavailableStatus()),
      startOAuth: () =>
        Effect.fail(new GatewayError({ detail: "Gateway sidecar service is not mounted." })),
    }),
  },
) {}

function binaryFileName(platform: string): string {
  return platform === "win32" ? "cli-proxy-api.exe" : "cli-proxy-api";
}

function buildCliproxyYaml(input: {
  readonly host: string;
  readonly port: number;
  readonly managementKey: string;
  readonly apiKey: string;
  readonly authDir: string;
  readonly routingStrategy: GatewayConfig["routingStrategy"];
}): string {
  const yamlString = (value: string) => JSON.stringify(value);
  return [
    "config-version: 8",
    "server:",
    `  host: ${yamlString(input.host)}`,
    `  port: ${input.port}`,
    "management:",
    "  allow-remote: false",
    `  secret-key: ${yamlString(input.managementKey)}`,
    "  disable-control-panel: false",
    "access:",
    "  api-keys:",
    `    - ${yamlString(input.apiKey)}`,
    "routing:",
    `  strategy: ${yamlString(input.routingStrategy)}`,
    "oauth:",
    `  auth-dir: ${yamlString(input.authDir)}`,
    "",
  ].join("\n");
}

function buildClientPresets(baseUrl: string, apiKey: string): ReadonlyArray<GatewayClientPreset> {
  const openaiBaseUrl = `${baseUrl}/v1`;
  return [
    {
      id: "claude",
      name: "Claude Code / Claude Desktop",
      description: "Route Anthropic-compatible clients through the local gateway.",
      baseUrl,
      envVars: {
        ANTHROPIC_BASE_URL: baseUrl,
        ANTHROPIC_AUTH_TOKEN: apiKey,
      },
    },
    {
      id: "codex",
      name: "Codex CLI / Codex App",
      description: "Route OpenAI / Codex clients through the local gateway.",
      baseUrl: openaiBaseUrl,
      envVars: {
        OPENAI_BASE_URL: openaiBaseUrl,
        OPENAI_API_KEY: apiKey,
      },
    },
    {
      id: "qoder",
      name: "Qoder / Generic OpenAI Client",
      description: "Configure Qoder or OpenAI-compatible tools against the local gateway.",
      baseUrl: openaiBaseUrl,
      envVars: {
        OPENAI_API_BASE: openaiBaseUrl,
        OPENAI_API_KEY: apiKey,
      },
    },
  ];
}

function oauthFlagForProvider(provider: GatewayOAuthProvider): string {
  switch (provider) {
    case "claude":
      return "-claude-login";
    case "codex":
      return "-codex-login";
    case "codex-device":
      return "-codex-device-login";
    case "xai":
      return "-xai-login";
    case "antigravity":
      return "-antigravity-login";
    case "copilot":
      return "-copilot-login";
    case "kimi":
      return "-kimi-login";
    case "kimi-ai":
      return "-kimi-ai-login";
    case "devin":
      return "-devin-login";
    case "meta":
      return "-meta-login";
  }
}

export const make = Effect.gen(function* () {
  const serviceScope = yield* Effect.scope;
  const serverConfig = yield* ServerConfig.ServerConfig;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const http = yield* HttpClient.HttpClient;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const random = yield* SecureRandom.SecureRandom;
  const platform = yield* HostProcess.Platform;
  const env = yield* HostProcess.Environment;
  const settingsService = yield* ServerSettings.ServerSettingsService;

  const gatewayDir = path.join(serverConfig.stateDir, "gateway");
  const statePath = path.join(gatewayDir, "state.json");
  const yamlPath = path.join(gatewayDir, "cliproxy.yaml");
  const authDir = path.join(gatewayDir, "auth");
  const logPath = path.join(serverConfig.logsDir, "gateway-sidecar.log");

  const lifecycleLock = yield* Semaphore.make(1);

  const provideFs = <A, E>(effect: Effect.Effect<A, E, FileSystem.FileSystem | Path.Path>) =>
    effect.pipe(
      Effect.provideService(FileSystem.FileSystem, fs),
      Effect.provideService(Path.Path, path),
    );

  const randomHexToken = Effect.map(random.randomBytes(16), (bytes) =>
    Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join(""),
  );

  const resolveBinaryPath = Effect.fn("GatewaySidecarService.resolveBinaryPath")(function* (
    configuredPath: string,
  ) {
    const binName = binaryFileName(platform);
    const trimmed = configuredPath.trim();
    if (trimmed.length > 0) {
      const info = yield* fs.stat(trimmed).pipe(Effect.option);
      return info._tag === "Some" && info.value.type === "File" ? trimmed : null;
    }
    const candidates: string[] = [];
    if (env.T3CODE_CLIPROXY_BIN?.trim()) {
      candidates.push(env.T3CODE_CLIPROXY_BIN.trim());
    }
    candidates.push(path.join(serverConfig.stateDir, "sidecars", binName));
    candidates.push(path.join(serverConfig.stateDir, "sidecars", "cliproxyapi", binName));
    if (typeof import.meta.dirname === "string") {
      candidates.push(
        path.resolve(import.meta.dirname, "../../../../../.sidecars/cliproxyapi", binName),
      );
      candidates.push(
        path.resolve(import.meta.dirname, "../../../../.sidecars/cliproxyapi", binName),
      );
    }
    const delimiter = platform === "win32" ? ";" : ":";
    for (const dir of (env.PATH ?? "").split(delimiter)) {
      if (dir.trim().length > 0) {
        candidates.push(path.join(dir.trim(), binName));
      }
    }
    for (const candidate of candidates) {
      const info = yield* fs.stat(candidate).pipe(Effect.option);
      if (info._tag === "Some" && info.value.type === "File") {
        return candidate;
      }
    }
    return null;
  });

  const writeAtomic = (filePath: string, contents: string, detail: string) =>
    provideFs(writeFileStringAtomically({ filePath, contents })).pipe(
      Effect.mapError((cause) => new GatewayError({ detail, cause })),
    );

  const loadOrInitPersisted = Effect.gen(function* () {
    yield* fs.makeDirectory(gatewayDir, { recursive: true });
    yield* fs.makeDirectory(authDir, { recursive: true });
    yield* fs.makeDirectory(serverConfig.logsDir, { recursive: true });

    const existingText = yield* fs.readFileString(statePath).pipe(Effect.option);
    if (existingText._tag === "Some") {
      const decoded = decodePersistedState(existingText.value);
      if (decoded._tag === "Some") {
        return decoded.value;
      }
    }
    const created: PersistedGatewayState = {
      config: decodeGatewayConfig({}),
      apiKey: `sk-agentos-${yield* randomHexToken}`,
      managementKey: `mgmt-${yield* randomHexToken}`,
    };
    yield* writeAtomic(
      statePath,
      encodePersistedState(created),
      "Failed to persist gateway config.",
    );
    return created;
  });

  const initialPersisted = yield* loadOrInitPersisted.pipe(
    Effect.catch((error) =>
      Effect.logWarning("Failed to initialize gateway sidecar state", { error }).pipe(
        Effect.andThen(
          Effect.gen(function* () {
            return {
              config: decodeGatewayConfig({}),
              apiKey: `sk-agentos-${yield* randomHexToken}`,
              managementKey: `mgmt-${yield* randomHexToken}`,
            } satisfies PersistedGatewayState;
          }),
        ),
      ),
    ),
  );

  const initialBinary = yield* resolveBinaryPath(initialPersisted.config.binaryPath);
  const persistedRef = yield* Ref.make(initialPersisted);
  const runtimeRef = yield* Ref.make<RuntimeGatewayProcess>({
    state: "stopped",
    processScope: null,
    binaryPath: initialBinary,
    lastError: null,
  });

  const syncUsageSource = Effect.fn("GatewaySidecarService.syncUsageSource")(function* (
    persisted: PersistedGatewayState,
    running: boolean,
  ) {
    if (!persisted.config.autoRegisterUsageSource || !running) {
      return;
    }
    const localUrl = `http://127.0.0.1:${persisted.config.port}`;
    const currentSettings = yield* settingsService.getSettings.pipe(Effect.option);
    if (currentSettings._tag === "None") return;
    const existing = currentSettings.value.usageLimitSources[LOCAL_GATEWAY_USAGE_SOURCE_ID];
    if (
      existing?.kind === "cliproxy" &&
      existing.url === localUrl &&
      existing.enabled &&
      existing.managementKey === persisted.managementKey
    ) {
      return;
    }
    yield* settingsService
      .updateSettings({
        usageLimitSources: {
          [LOCAL_GATEWAY_USAGE_SOURCE_ID]: {
            kind: "cliproxy",
            label: "Local Gateway (CLIProxyAPI)",
            url: localUrl,
            managementKey: persisted.managementKey,
            enabled: true,
          },
        },
      })
      .pipe(Effect.ignoreCause({ log: true }));
  });

  const buildStatus = Effect.gen(function* () {
    const persisted = yield* Ref.get(persistedRef);
    const runtime = yield* Ref.get(runtimeRef);
    const host = persisted.config.allowRemote ? "0.0.0.0" : "127.0.0.1";
    const baseUrl = `http://127.0.0.1:${persisted.config.port}`;
    return {
      enabled: persisted.config.enabled,
      state: runtime.state,
      binaryPath: runtime.binaryPath,
      configPath: yamlPath,
      authDir,
      host,
      port: persisted.config.port,
      baseUrl,
      openaiBaseUrl: `${baseUrl}/v1`,
      anthropicBaseUrl: baseUrl,
      apiKey: persisted.apiKey,
      managementKey: persisted.managementKey,
      routingStrategy: persisted.config.routingStrategy,
      autoRegisterUsageSource: persisted.config.autoRegisterUsageSource,
      presets: buildClientPresets(baseUrl, persisted.apiKey),
      lastError: runtime.lastError,
    } satisfies GatewayStatus;
  });

  const stopInternal = Effect.gen(function* () {
    const runtime = yield* Ref.get(runtimeRef);
    if (runtime.processScope) {
      yield* Scope.close(runtime.processScope, Exit.void);
    }
    yield* Ref.update(runtimeRef, (current) => ({
      ...current,
      processScope: null,
      state: "stopped" as const,
    }));
  });

  const appendLog = (text: string) =>
    fs.writeFileString(logPath, text, { flag: "a" }).pipe(Effect.ignore);

  const startInternal = Effect.gen(function* () {
    yield* stopInternal;
    const persisted = yield* Ref.get(persistedRef);
    const resolvedBinary = yield* resolveBinaryPath(persisted.config.binaryPath);
    if (!persisted.config.enabled) {
      yield* Ref.set(runtimeRef, {
        state: "stopped",
        processScope: null,
        binaryPath: resolvedBinary,
        lastError: null,
      });
      return;
    }
    if (!resolvedBinary) {
      yield* Ref.set(runtimeRef, {
        state: "missing_binary",
        processScope: null,
        binaryPath: null,
        lastError:
          "cli-proxy-api binary not found. Place it in ~/.t3/sidecars/ or configure binaryPath.",
      });
      return;
    }

    const host = persisted.config.allowRemote ? "0.0.0.0" : "127.0.0.1";
    yield* writeAtomic(
      yamlPath,
      buildCliproxyYaml({
        host,
        port: persisted.config.port,
        managementKey: persisted.managementKey,
        apiKey: persisted.apiKey,
        authDir,
        routingStrategy: persisted.config.routingStrategy,
      }),
      "Failed to write cliproxy.yaml.",
    );

    yield* Ref.set(runtimeRef, {
      state: "starting",
      processScope: null,
      binaryPath: resolvedBinary,
      lastError: null,
    });

    const processScope = yield* Scope.make();
    const spawnResult = yield* spawner
      .spawn(
        ChildProcess.make(resolvedBinary, ["-config", yamlPath], {
          cwd: gatewayDir,
          forceKillAfter: "3 seconds",
        }),
      )
      .pipe(
        Scope.provide(processScope),
        Effect.mapError(
          (cause) =>
            new GatewayError({
              detail: `Failed to spawn cli-proxy-api at ${resolvedBinary}.`,
              cause,
            }),
        ),
        Effect.result,
      );

    if (spawnResult._tag === "Failure") {
      yield* Scope.close(processScope, Exit.void);
      yield* Ref.set(runtimeRef, {
        state: "error",
        processScope: null,
        binaryPath: resolvedBinary,
        lastError: spawnResult.failure.detail,
      });
      return;
    }

    const child = spawnResult.success;
    const exitedEarlyRef = yield* Ref.make<string | null>(null);

    // Pipe stdout/stderr into gateway-sidecar.log under the process scope.
    yield* Stream.merge(child.stdout, child.stderr).pipe(
      Stream.decodeText(),
      Stream.runForEach((chunk) => appendLog(chunk)),
      Effect.ignore,
      Effect.forkIn(processScope),
    );

    yield* child.exitCode.pipe(
      Effect.flatMap((code) => {
        const message = `cli-proxy-api exited (${code})`;
        return Ref.set(exitedEarlyRef, message).pipe(
          Effect.andThen(appendLog(`[gateway-sidecar] ${message}\n`)),
          Effect.andThen(
            Ref.update(runtimeRef, (current) =>
              current.processScope === processScope
                ? {
                    ...current,
                    processScope: null,
                    state: "error" as const,
                    lastError: message,
                  }
                : current,
            ),
          ),
        );
      }),
      Effect.ignore,
      Effect.forkIn(processScope),
    );

    const healthUrl = `http://127.0.0.1:${persisted.config.port}/v0/management/auth-files`;
    let healthy = false;
    for (let attempt = 0; attempt < 20; attempt += 1) {
      if ((yield* Ref.get(exitedEarlyRef)) !== null) break;
      const check = yield* http
        .get(healthUrl, {
          headers: { Authorization: `Bearer ${persisted.managementKey}` },
        })
        .pipe(
          Effect.map((response) => response.status >= 200 && response.status < 500),
          Effect.timeout("500 millis"),
          Effect.orElseSucceed(() => false),
        );
      if (check) {
        healthy = true;
        break;
      }
      yield* Effect.sleep("250 millis");
    }

    if (!healthy) {
      const exitReason = yield* Ref.get(exitedEarlyRef);
      yield* Scope.close(processScope, Exit.void);
      yield* Ref.set(runtimeRef, {
        state: "error",
        processScope: null,
        binaryPath: resolvedBinary,
        lastError: exitReason ?? "cli-proxy-api did not become ready in time.",
      });
      return;
    }

    yield* Ref.set(runtimeRef, {
      state: "running",
      processScope,
      binaryPath: resolvedBinary,
      lastError: null,
    });

    yield* syncUsageSource(persisted, true);
  });

  // Ensure the sidecar process terminates when the server scope closes.
  yield* Effect.addFinalizer(() => lifecycleLock.withPermits(1)(stopInternal));

  // Start non-blockingly in the background on boot so startup latency stays zero.
  yield* lifecycleLock
    .withPermits(1)(startInternal)
    .pipe(Effect.ignoreCause({ log: true }), Effect.forkScoped);

  const getStatus = buildStatus;

  const updateConfig = Effect.fn("GatewaySidecarService.updateConfig")(function* (
    patch: GatewayConfigPatch,
  ) {
    return yield* lifecycleLock.withPermits(1)(
      Effect.gen(function* () {
        const previous = yield* Ref.get(persistedRef);
        const nextConfig = decodeGatewayConfig({
          ...previous.config,
          ...patch,
        });
        const nextPersisted: PersistedGatewayState = {
          ...previous,
          config: nextConfig,
        };
        yield* writeAtomic(
          statePath,
          encodePersistedState(nextPersisted),
          "Failed to save gateway config.",
        );
        yield* Ref.set(persistedRef, nextPersisted);
        yield* startInternal;
        return yield* buildStatus;
      }),
    );
  });

  const restart = lifecycleLock.withPermits(1)(
    Effect.gen(function* () {
      yield* startInternal;
      return yield* buildStatus;
    }),
  );

  const stop = lifecycleLock.withPermits(1)(
    Effect.gen(function* () {
      yield* stopInternal;
      return yield* buildStatus;
    }),
  );

  const startOAuth = Effect.fn("GatewaySidecarService.startOAuth")(function* (
    input: GatewayStartOAuthInput,
  ) {
    const persisted = yield* Ref.get(persistedRef);
    const resolvedBinary = yield* resolveBinaryPath(persisted.config.binaryPath);
    if (!resolvedBinary) {
      return yield* new GatewayError({
        detail: "cli-proxy-api binary not found.",
      });
    }

    const host = persisted.config.allowRemote ? "0.0.0.0" : "127.0.0.1";
    yield* writeAtomic(
      yamlPath,
      buildCliproxyYaml({
        host,
        port: persisted.config.port,
        managementKey: persisted.managementKey,
        apiKey: persisted.apiKey,
        authDir,
        routingStrategy: persisted.config.routingStrategy,
      }),
      "Failed to write cliproxy.yaml.",
    );

    const args = ["-config", yamlPath, oauthFlagForProvider(input.provider)];
    if (input.noBrowser !== false) {
      args.push("-no-browser");
    }

    const oauthScope = yield* Scope.make();
    const child = yield* spawner
      .spawn(ChildProcess.make(resolvedBinary, args, { cwd: gatewayDir }))
      .pipe(
        Scope.provide(oauthScope),
        Effect.mapError(
          (cause) =>
            new GatewayError({
              detail: `Failed to launch OAuth flow for ${input.provider}.`,
              cause,
            }),
        ),
      );

    const outputRef = yield* Ref.make("");
    const readyDeferred = yield* Deferred.make<void>();

    yield* Stream.merge(child.stdout, child.stderr).pipe(
      Stream.decodeText(),
      Stream.runForEach((chunk) =>
        Ref.updateAndGet(outputRef, (prev) => prev + chunk).pipe(
          Effect.flatMap((combined) =>
            /https?:\/\/[^\s"'<>]+/.test(combined)
              ? Effect.sleep("350 millis").pipe(
                  Effect.andThen(Deferred.succeed(readyDeferred, undefined)),
                )
              : Effect.void,
          ),
        ),
      ),
      Effect.ignore,
      Effect.forkIn(oauthScope),
    );

    // Keep the OAuth listener alive in background until completion or 3m timeout so callback succeeds.
    yield* child.exitCode.pipe(
      Effect.timeout("180 seconds"),
      Effect.andThen(Deferred.succeed(readyDeferred, undefined)),
      Effect.ignore,
      Effect.andThen(Scope.close(oauthScope, Exit.void)),
      Effect.forkIn(serviceScope),
    );

    yield* Deferred.await(readyDeferred).pipe(Effect.timeout("5 seconds"), Effect.ignore);

    const text = yield* Ref.get(outputRef);
    const urlMatch = text.match(/https?:\/\/[^\s"'<>]+/);
    const codeMatch = text.match(/\b([A-Z0-9]{4}-[A-Z0-9]{4,6})\b/);
    return {
      provider: input.provider,
      authUrl: urlMatch?.[0] ?? null,
      deviceCode: codeMatch?.[1] ?? null,
      message:
        text.trim().slice(-500) ||
        `Started OAuth login flow for ${input.provider}. Complete authentication in your browser.`,
    } satisfies GatewayStartOAuthResult;
  });

  return {
    getStatus,
    updateConfig,
    restart,
    stop,
    startOAuth,
  } satisfies GatewaySidecarServiceShape;
});

export const layer = Layer.effect(GatewaySidecarService, make).pipe(
  Layer.provide(NodeCrypto.layer),
);
