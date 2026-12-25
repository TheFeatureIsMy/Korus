import {
  type GatewayAccountSeat,
  type GatewayAccountStatus,
  type GatewayClientPreset,
  GatewayConfig,
  type GatewayConfigPatch,
  GatewayError,
  type GatewayOAuthProvider,
  type GatewayRemoveSeatInput,
  type GatewaySetClientBindingInput,
  type GatewayStartOAuthInput,
  type GatewayStartOAuthResult,
  type GatewayState,
  type GatewayStats,
  type GatewayStatus,
  type GatewayToggleSeatInput,
  UsageLimitSourceId,
} from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import { HttpClient } from "effect/http";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { exhaustedUsageWindow, providerRemainingQuotaPercent } from "@t3tools/shared/usageLimits";
import * as ServerConfig from "../config.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as ServerSettings from "../serverSettings.ts";
import { type BuiltinGatewaySeat, startBuiltinGatewayServer } from "./BuiltinGatewayServer.ts";
import {
  asNonEmptyString,
  asRecord,
  binaryFileName,
  buildClientPresets,
  buildCliproxyYaml,
  CODEX_BLOCK_END,
  CODEX_BLOCK_START,
  configHomeFromInstance,
  defaultUpstreamForProvider,
  extractTokenFromCredentialRecord,
  localCredentialCandidatePaths,
  normalizeProviderLabel,
  oauthFlagForProvider,
  oauthProviderForDriver,
  parseAccountSeatFromRecord,
  sharedCredentialPaths,
  stripCodexManagedBlock,
} from "./GatewaySidecarSupport.ts";
import {
  beginXaiDeviceFlow,
  completeXaiDeviceFlow,
  xaiCredentialDocument,
} from "@t3tools/provider-grok/server/xaiOAuth";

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
const UnknownJsonSchema = Schema.fromJsonString(Schema.Unknown);
const decodeUnknownJsonOption = Schema.decodeUnknownOption(UnknownJsonSchema);
const decodeUnknownJsonEffect = Schema.decodeUnknownEffect(UnknownJsonSchema);
const encodeUnknownJsonPretty = Schema.encodeSync(
  Schema.fromJsonString(Schema.Unknown, { space: 2 }),
);
const encodeJsonStringLiteral = Schema.encodeSync(Schema.fromJsonString(Schema.String));

interface RuntimeGatewayProcess {
  readonly state: GatewayState;
  readonly processScope: Scope.Closeable | null;
  readonly binaryPath: string | null;
  readonly lastError: string | null;
  readonly getStats?: (() => GatewayStats) | null;
}

export interface GatewaySidecarServiceShape {
  readonly getStatus: Effect.Effect<GatewayStatus, GatewayError>;
  readonly updateConfig: (patch: GatewayConfigPatch) => Effect.Effect<GatewayStatus, GatewayError>;
  readonly restart: Effect.Effect<GatewayStatus, GatewayError>;
  readonly stop: Effect.Effect<GatewayStatus, GatewayError>;
  readonly startOAuth: (
    input: GatewayStartOAuthInput,
  ) => Effect.Effect<GatewayStartOAuthResult, GatewayError>;
  readonly setClientBinding: (
    input: GatewaySetClientBindingInput,
  ) => Effect.Effect<GatewayStatus, GatewayError>;
  readonly probePool: Effect.Effect<GatewayStatus, GatewayError>;
  readonly toggleSeat: (
    input: GatewayToggleSeatInput,
  ) => Effect.Effect<GatewayStatus, GatewayError>;
  readonly removeSeat: (
    input: GatewayRemoveSeatInput,
  ) => Effect.Effect<GatewayStatus, GatewayError>;
  /** Capture ProviderRegistry from the caller. The gateway layer starts before that service exists. */
  readonly adoptCallerContext: Effect.Effect<void>;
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
    accounts: [],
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
      setClientBinding: () =>
        Effect.fail(new GatewayError({ detail: "Gateway sidecar service is not mounted." })),
      probePool: Effect.fail(new GatewayError({ detail: "Gateway sidecar service is not mounted." })),
      toggleSeat: () =>
        Effect.fail(new GatewayError({ detail: "Gateway sidecar service is not mounted." })),
      removeSeat: () =>
        Effect.fail(new GatewayError({ detail: "Gateway sidecar service is not mounted." })),
      adoptCallerContext: Effect.void,
    }),
  },
) {}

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
  const clientBackupPath = path.join(gatewayDir, "client-backups.json");
  const yamlPath = path.join(gatewayDir, "cliproxy.yaml");
  const authDir = path.join(gatewayDir, "auth");
  const logPath = path.join(serverConfig.logsDir, "gateway-sidecar.log");
  const homeDir = env.HOME?.trim() || env.USERPROFILE?.trim() || null;
  const claudeSettingsPath = homeDir ? path.join(homeDir, ".claude", "settings.json") : null;
  const codexConfigPath = homeDir ? path.join(homeDir, ".codex", "config.toml") : null;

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
  // The gateway layer is built before ProviderRegistry. A lookup here is empty in production,
  // so remember a registry seen later (status RPC or the post-boot adopt) and use that too.
  const seenRegistry = yield* Effect.serviceOption(ProviderRegistry.ProviderRegistry);
  const nativeRegistryRef = yield* Ref.make<ProviderRegistry.ProviderRegistry["Service"] | null>(
    Option.isSome(seenRegistry) ? seenRegistry.value : null,
  );
  const currentNativeRegistry = Effect.gen(function* () {
    const current = yield* Effect.serviceOption(ProviderRegistry.ProviderRegistry);
    if (Option.isSome(current)) {
      yield* Ref.set(nativeRegistryRef, current.value);
      return current;
    }
    return Option.fromNullOr(yield* Ref.get(nativeRegistryRef));
  });
  const latencyBySeatId = new Map<string, number | null>();
  const runtimeRef = yield* Ref.make<RuntimeGatewayProcess>({
    state: "stopped",
    processScope: null,
    binaryPath: initialBinary,
    lastError: null,
    getStats: null,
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

  const findSharedCliToken = Effect.fn("GatewaySidecarService.findSharedCliToken")(function* (
    driver: string,
    configHome: string | null,
  ) {
    for (const candidatePath of sharedCredentialPaths(driver, configHome, homeDir, path)) {
      const raw = yield* fs.readFileString(candidatePath).pipe(Effect.option);
      if (raw._tag === "None") continue;
      const decoded = decodeUnknownJsonOption(raw.value);
      const parsed = decoded._tag === "Some" ? asRecord(decoded.value) : null;
      if (!parsed) continue;
      const token = extractTokenFromCredentialRecord(parsed);
      if (token) return token;
    }
    return null;
  });

  const loadAccounts = Effect.fn("GatewaySidecarService.loadAccounts")(function* (
    persisted: PersistedGatewayState,
    runtime: RuntimeGatewayProcess,
  ) {
      const seats: GatewayAccountSeat[] = [];
      if (runtime.state === "running") {
        const mgmtUrl = `http://127.0.0.1:${persisted.config.port}/v0/management/auth-files`;
        const mgmtSeats = yield* http
          .get(mgmtUrl, {
            headers: { Authorization: `Bearer ${persisted.managementKey}` },
          })
          .pipe(
            Effect.flatMap((res) => (res.status >= 200 && res.status < 300 ? res.json : Effect.succeed(null))),
            Effect.timeout("500 millis"),
            Effect.map((payload) => {
              const items = Array.isArray(payload)
                ? payload
                : Array.isArray(asRecord(payload)?.files)
                  ? (asRecord(payload)?.files as ReadonlyArray<unknown>)
                  : Array.isArray(asRecord(payload)?.data)
                    ? (asRecord(payload)?.data as ReadonlyArray<unknown>)
                    : [];
              const discovered: GatewayAccountSeat[] = [];
              for (let i = 0; i < items.length; i += 1) {
                const rec = asRecord(items[i]);
                if (rec) discovered.push(parseAccountSeatFromRecord(rec, `seat-${i + 1}`));
              }
              return discovered;
            }),
            Effect.orElseSucceed(() => [] as GatewayAccountSeat[]),
          );
        if (mgmtSeats.length > 0) {
          seats.push(...mgmtSeats);
        }
      }

      if (seats.length === 0) {
        const entries = yield* fs.readDirectory(authDir).pipe(Effect.orElseSucceed(() => [] as string[]));
        for (const entry of entries) {
          if (!entry.endsWith(".json")) continue;
          const fullPath = path.join(authDir, entry);
          const content = yield* fs.readFileString(fullPath).pipe(Effect.option);
          if (content._tag === "None") continue;
          const decoded = decodeUnknownJsonOption(content.value);
          const parsed = decoded._tag === "Some" ? asRecord(decoded.value) : null;
          if (parsed) {
            const seat = parseAccountSeatFromRecord(parsed, entry);
            seats.push({
              ...seat,
              latencyMs: latencyBySeatId.get(seat.id) ?? null,
            });
          } else {
            seats.push({
              id: entry,
              label: entry.replace(/\.json$/i, ""),
              provider: normalizeProviderLabel(entry.split(/[-_.]/)[0] ?? "OAuth"),
              email: null,
              status: "unknown",
              detail: null,
              shared: true,
              latencyMs: latencyBySeatId.get(entry) ?? null,
            });
          }
        }
      }

      // Bridge authenticated native Korus accounts into the gateway view as a single source of truth.
      const providerRegistry = yield* currentNativeRegistry;
      if (Option.isSome(providerRegistry)) {
        const nativeProviders = yield* providerRegistry.value.getProviders.pipe(
          Effect.orElseSucceed(() => []),
        );
        const settings = yield* settingsService.getSettings.pipe(Effect.option);
        const instances = settings._tag === "Some" ? settings.value.providerInstances : {};
        const nowMs = DateTime.toEpochMillis(yield* DateTime.now);
        const seenEmails = new Set(
          seats
            .map((seat) => seat.email?.trim().toLowerCase())
            .filter((email): email is string => Boolean(email)),
        );
        for (const provider of nativeProviders) {
          if (provider.driver === "replay" || provider.auth.status === "unauthenticated") continue;
          if (
            provider.auth.status !== "authenticated" &&
            !(provider.enabled && provider.installed)
          ) {
            continue;
          }
          const email = provider.auth.email?.trim() || null;
          if (email && seenEmails.has(email.toLowerCase())) continue;
          if (email) seenEmails.add(email.toLowerCase());
          const exhausted = exhaustedUsageWindow(provider, nowMs) !== undefined;
          const status: GatewayAccountStatus = !provider.enabled
            ? "disabled"
            : provider.auth.status !== "authenticated"
              ? "unknown"
              : exhausted
                ? "cooling"
                : "healthy";
          const instance = instances[provider.instanceId];
          const shared = instance?.shareWithGateway !== false;
          const proxyReady =
            shared &&
            (yield* findSharedCliToken(
              provider.driver,
              configHomeFromInstance(instance, homeDir),
            )) !== null;
          seats.push({
            id: `native:${provider.instanceId}`,
            label: provider.displayName?.trim() || provider.instanceId,
            provider: normalizeProviderLabel(provider.driver),
            email,
            status,
            detail: !shared
              ? "Korus only"
              : proxyReady
                ? "Ready for external clients"
                : "Signed in. External clients can use this seat after its CLI credential is on this machine.",
            shared,
            proxyReady,
            latencyMs: null,
          });
        }
      }
      return seats;
  });

  const detectBoundClients = Effect.fn("GatewaySidecarService.detectBoundClients")(function* (
    baseUrl: string,
    apiKey: string,
  ) {
      const openaiBaseUrl = `${baseUrl}/v1`;
      let claudeBound = false;
      if (claudeSettingsPath) {
        const raw = yield* fs.readFileString(claudeSettingsPath).pipe(Effect.option);
        if (raw._tag === "Some") {
          const decoded = decodeUnknownJsonOption(raw.value);
          const parsed = decoded._tag === "Some" ? asRecord(decoded.value) : null;
          const envObj = asRecord(parsed?.env);
          claudeBound =
            envObj?.ANTHROPIC_BASE_URL === baseUrl && envObj?.ANTHROPIC_AUTH_TOKEN === apiKey;
        }
      }

      let codexBound = false;
      if (codexConfigPath) {
        const raw = yield* fs.readFileString(codexConfigPath).pipe(Effect.option);
        if (raw._tag === "Some") {
          codexBound =
            raw.value.includes(CODEX_BLOCK_START) && raw.value.includes(openaiBaseUrl);
        }
      }

      return {
        claude: { bound: claudeBound, configPath: claudeSettingsPath },
        codex: { bound: codexBound, configPath: codexConfigPath },
      };
  });

  const buildStatus = Effect.gen(function* () {
    const persisted = yield* Ref.get(persistedRef);
    const runtime = yield* Ref.get(runtimeRef);
    const host = persisted.config.allowRemote ? "0.0.0.0" : "127.0.0.1";
    const baseUrl = `http://127.0.0.1:${persisted.config.port}`;
    const [accounts, bindings] = yield* Effect.all([
      loadAccounts(persisted, runtime),
      detectBoundClients(baseUrl, persisted.apiKey),
    ]);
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
      // Keep the internal management secret on the server; clients never need it over RPC.
      managementKey: "",
      routingStrategy: persisted.config.routingStrategy,
      autoRegisterUsageSource: persisted.config.autoRegisterUsageSource,
      accounts,
      stats: runtime.getStats?.() ?? {
        totalRequests: 0,
        failovers: 0,
        avgLatencyMs: null,
      },
      presets: buildClientPresets(baseUrl, persisted.apiKey, bindings),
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

  const loadBuiltinSeatsEffect = Effect.fn("GatewaySidecarService.loadBuiltinSeats")(function* () {
    const entries = yield* fs.readDirectory(authDir).pipe(Effect.orElseSucceed(() => [] as string[]));
    const seats: BuiltinGatewaySeat[] = [];
    for (const entry of entries) {
      if (!entry.endsWith(".json")) continue;
      const fullPath = path.join(authDir, entry);
      const content = yield* fs.readFileString(fullPath).pipe(Effect.option);
      if (content._tag === "None") continue;
      const decoded = decodeUnknownJsonOption(content.value);
      const parsed = decoded._tag === "Some" ? asRecord(decoded.value) : null;
      if (!parsed) continue;
      const seatMeta = parseAccountSeatFromRecord(parsed, entry);
      const token = extractTokenFromCredentialRecord(parsed);
      if (!token) continue;
      const defaults = defaultUpstreamForProvider(seatMeta.provider);
      const isAnthropicProvider =
        seatMeta.provider.toLowerCase().includes("claude") ||
        seatMeta.provider.toLowerCase().includes("anthropic");
      const isClaudeOAuthToken = isAnthropicProvider && !token.startsWith("sk-ant-api");
      const upstreamUrl =
        asNonEmptyString(parsed.upstream_url) ??
        asNonEmptyString(parsed.base_url) ??
        defaults.upstreamUrl;
      seats.push({
        id: seatMeta.id,
        label: seatMeta.label,
        provider: seatMeta.provider,
        email: seatMeta.email,
        upstreamUrl,
        authHeaderName: isClaudeOAuthToken ? "authorization" : defaults.authHeaderName,
        authHeaderValue:
          isClaudeOAuthToken || defaults.bearerPrefix ? `Bearer ${token}` : token,
        accessToken: token,
        ...(isClaudeOAuthToken
          ? { extraHeaders: { "anthropic-beta": "oauth-2025-04-20" } }
          : {}),
        weight: typeof parsed.weight === "number" ? parsed.weight : 100,
        disabled: seatMeta.status === "disabled",
      });
    }

    const providerRegistry = yield* currentNativeRegistry;
    if (Option.isSome(providerRegistry)) {
      const nativeProviders = yield* providerRegistry.value.getProviders.pipe(
        Effect.orElseSucceed(() => []),
      );
      const settings = yield* settingsService.getSettings.pipe(Effect.option);
      const instances = settings._tag === "Some" ? settings.value.providerInstances : {};
      const nowMs = DateTime.toEpochMillis(yield* DateTime.now);
      const seenEmails = new Set(
        seats
          .map((seat) => seat.email?.trim().toLowerCase())
          .filter((email): email is string => Boolean(email)),
      );
      for (const provider of nativeProviders) {
        if (provider.driver === "replay" || provider.auth.status !== "authenticated" || !provider.enabled) {
          continue;
        }
        const instance = instances[provider.instanceId];
        if (instance?.shareWithGateway === false) continue;
        const email = provider.auth.email?.trim() || null;
        if (email && seenEmails.has(email.toLowerCase())) continue;
        const token = yield* findSharedCliToken(
          provider.driver,
          configHomeFromInstance(instance, homeDir),
        );
        if (!token) continue;
        if (email) seenEmails.add(email.toLowerCase());
        const exhausted = exhaustedUsageWindow(provider, nowMs) !== undefined;
        const remaining = providerRemainingQuotaPercent(provider, nowMs);
        const providerLabel = normalizeProviderLabel(provider.driver);
        const defaults = defaultUpstreamForProvider(providerLabel);
        const isClaudeOAuthToken =
          providerLabel === "Claude" && !token.startsWith("sk-ant-api");
        seats.push({
          id: `native:${provider.instanceId}`,
          label: provider.displayName?.trim() || provider.instanceId,
          provider: providerLabel,
          email,
          upstreamUrl: defaults.upstreamUrl,
          authHeaderName: isClaudeOAuthToken ? "authorization" : defaults.authHeaderName,
          authHeaderValue:
            isClaudeOAuthToken || defaults.bearerPrefix ? `Bearer ${token}` : token,
          accessToken: token,
          ...(isClaudeOAuthToken
            ? { extraHeaders: { "anthropic-beta": "oauth-2025-04-20" } }
            : {}),
          weight: remaining !== null && remaining > 0 ? remaining : 1,
          disabled: exhausted || remaining === 0,
        });
      }
    }
    return seats;
  });

  const startInternal = Effect.gen(function* () {
    yield* stopInternal;
    const persisted = yield* Ref.get(persistedRef);
    const resolvedBinary = yield* resolveBinaryPath(persisted.config.binaryPath);
    if (!persisted.config.enabled) {
      yield* Ref.set(runtimeRef, {
        state: "stopped",
        processScope: null,
        binaryPath: resolvedBinary ?? "builtin",
        lastError: null,
      });
      return;
    }

    const host = persisted.config.allowRemote ? "0.0.0.0" : "127.0.0.1";

    if (!resolvedBinary) {
      yield* Ref.set(runtimeRef, {
        state: "starting",
        processScope: null,
        binaryPath: "builtin",
        lastError: null,
      });
      const processScope = yield* Scope.make();
      const services = yield* Effect.context<never>();
      const runWithServices = Effect.runPromiseWith(services);
      const started = yield* Effect.tryPromise({
        try: () =>
          startBuiltinGatewayServer({
            host,
            port: persisted.config.port,
            apiKey: persisted.apiKey,
            managementKey: persisted.managementKey,
            routingStrategy: persisted.config.routingStrategy,
            loadSeats: () => runWithServices(loadBuiltinSeatsEffect()),
            onLog: (line) => {
              void runWithServices(appendLog(line));
            },
          }),
        catch: (cause) =>
          new GatewayError({
            detail: `Failed to start built-in local gateway on ${host}:${persisted.config.port}.`,
            cause,
          }),
      }).pipe(Effect.result);

      if (started._tag === "Failure") {
        yield* Scope.close(processScope, Exit.void);
        yield* Ref.set(runtimeRef, {
          state: "error",
          processScope: null,
          binaryPath: "builtin",
          lastError: started.failure.detail,
        });
        return;
      }

      const handle = started.success;
      yield* Scope.addFinalizer(
        processScope,
        Effect.promise(() => handle.close()).pipe(Effect.ignore),
      );

      yield* Ref.set(runtimeRef, {
        state: "running",
        processScope,
        binaryPath: "builtin",
        lastError: null,
        getStats: handle.getStats,
      });
      yield* syncUsageSource(persisted, true);
      return;
    }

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
    if (!resolvedBinary && input.provider === "xai") {
      const flow = yield* beginXaiDeviceFlow().pipe(
        Effect.provideService(HttpClient.HttpClient, http),
      );
      const accountId = `xai-${yield* randomHexToken}`;
      yield* completeXaiDeviceFlow(flow).pipe(
        Effect.provideService(HttpClient.HttpClient, http),
        Effect.flatMap((token) =>
          Effect.gen(function* () {
            const now = yield* DateTime.now;
            yield* writeAtomic(
              path.join(authDir, `${accountId}.json`),
              `${encodeUnknownJsonPretty(xaiCredentialDocument(accountId, token, DateTime.formatIso(now)))}\n`,
              "Failed to save the Grok OAuth credential.",
            );
          }),
        ),
        Effect.andThen(syncUsageSource(persisted, true)),
        Effect.tapError((error) => appendLog(`[xai-oauth] ${error.detail}\n`)),
        Effect.ignore,
        Effect.forkIn(serviceScope),
      );
      return {
        provider: input.provider,
        authUrl: flow.verificationUrl,
        deviceCode: flow.userCode,
        message:
          "Open the verification URL and enter the device code. Korus will finish Grok sign-in automatically.",
        outcome: "oauth_started",
      } satisfies GatewayStartOAuthResult;
    }
    if (!resolvedBinary) {
      const candidates = homeDir ? localCredentialCandidatePaths(homeDir, input.provider, path) : [];
      if (homeDir) {
        for (const candidatePath of candidates) {
          const raw = yield* fs.readFileString(candidatePath).pipe(Effect.option);
          if (raw._tag === "None") continue;
          const decoded = decodeUnknownJsonOption(raw.value);
          const parsed = decoded._tag === "Some" ? asRecord(decoded.value) : null;
          if (!parsed) continue;
          const token = extractTokenFromCredentialRecord(parsed);
          if (!token) continue;
          const providerLabel = normalizeProviderLabel(input.provider);
          const email =
            asNonEmptyString(parsed.email) ??
            asNonEmptyString(parsed.account) ??
            asNonEmptyString(asRecord(parsed.tokens)?.email) ??
            null;
          const targetFile = path.join(authDir, `${input.provider}-local.json`);
          const seatDoc = {
            id: `${input.provider}-local`,
            provider: providerLabel,
            label: email ? `${providerLabel} · ${email}` : `${providerLabel} · Local CLI`,
            email,
            access_token: token,
            status: "healthy",
            source_path: candidatePath,
          };
          yield* writeAtomic(
            targetFile,
            `${encodeUnknownJsonPretty(seatDoc)}\n`,
            `Failed to import ${providerLabel} credential into local pool.`,
          );
          return {
            provider: input.provider,
            authUrl: null,
            deviceCode: null,
            message: `Imported local ${providerLabel} credentials into your account pool.`,
            outcome: "imported",
          } satisfies GatewayStartOAuthResult;
        }
      }
      const displayCheckedPaths = candidates.map((candidatePath) =>
        homeDir && candidatePath.startsWith(homeDir)
          ? `~${candidatePath.slice(homeDir.length)}`
          : candidatePath,
      );
      return {
        provider: input.provider,
        authUrl: null,
        deviceCode: null,
        message: `Built-in gateway is active. Sign in with the ${normalizeProviderLabel(input.provider)} CLI on this machine first, then click Add account again to import it into your pool.`,
        outcome: "needs_local_login",
        checkedPaths: displayCheckedPaths,
      } satisfies GatewayStartOAuthResult;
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

    const MAX_OAUTH_OUTPUT_CHARS = 32_768;
    const outputRef = yield* Ref.make("");
    const readyDeferred = yield* Deferred.make<void>();

    yield* Stream.merge(child.stdout, child.stderr).pipe(
      Stream.decodeText(),
      Stream.runForEach((chunk) =>
        Ref.updateAndGet(outputRef, (prev) => {
          const combined = prev + chunk;
          return combined.length > MAX_OAUTH_OUTPUT_CHARS
            ? combined.slice(-MAX_OAUTH_OUTPUT_CHARS)
            : combined;
        }).pipe(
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
      outcome: "oauth_started",
    } satisfies GatewayStartOAuthResult;
  });

  const setClientBinding = Effect.fn("GatewaySidecarService.setClientBinding")(function* (
    input: GatewaySetClientBindingInput,
  ) {
    return yield* lifecycleLock.withPermits(1)(
      Effect.gen(function* () {
        const persisted = yield* Ref.get(persistedRef);
        const baseUrl = `http://127.0.0.1:${persisted.config.port}`;
        const openaiBaseUrl = `${baseUrl}/v1`;

        if (input.presetId === "claude") {
          if (!claudeSettingsPath) {
            return yield* new GatewayError({ detail: "Home directory unavailable for Claude Code." });
          }
          const claudeDir = path.dirname(claudeSettingsPath);
          yield* fs.makeDirectory(claudeDir, { recursive: true }).pipe(
            Effect.mapError((cause) => new GatewayError({ detail: "Failed to prepare ~/.claude.", cause })),
          );

          const rawText = yield* fs.readFileString(claudeSettingsPath).pipe(Effect.option);
          let settingsObj: Record<string, unknown> = {};
          if (rawText._tag === "Some" && rawText.value.trim().length > 0) {
            const decodedSettings = yield* decodeUnknownJsonEffect(rawText.value).pipe(
              Effect.mapError(
                (cause) =>
                  new GatewayError({
                    detail: "Existing ~/.claude/settings.json is not valid JSON.",
                    cause,
                  }),
              ),
            );
            settingsObj = asRecord(decodedSettings) ?? {};
          }
          const currentEnv: Record<string, unknown> = { ...asRecord(settingsObj.env) };

          const backupRaw = yield* fs.readFileString(clientBackupPath).pipe(Effect.option);
          let backups: Record<string, Record<string, string | null>> = {};
          if (backupRaw._tag === "Some") {
            const decodedBackup = decodeUnknownJsonOption(backupRaw.value);
            const parsed = decodedBackup._tag === "Some" ? asRecord(decodedBackup.value) : null;
            if (parsed) backups = parsed as Record<string, Record<string, string | null>>;
          }

          if (input.enabled) {
            if (!backups.claude) {
              backups.claude = {
                ANTHROPIC_BASE_URL:
                  typeof currentEnv.ANTHROPIC_BASE_URL === "string"
                    ? currentEnv.ANTHROPIC_BASE_URL
                    : null,
                ANTHROPIC_AUTH_TOKEN:
                  typeof currentEnv.ANTHROPIC_AUTH_TOKEN === "string"
                    ? currentEnv.ANTHROPIC_AUTH_TOKEN
                    : null,
              };
              yield* writeAtomic(
                clientBackupPath,
                encodeUnknownJsonPretty(backups),
                "Failed to save client backup.",
              );
            }
            currentEnv.ANTHROPIC_BASE_URL = baseUrl;
            currentEnv.ANTHROPIC_AUTH_TOKEN = persisted.apiKey;
            settingsObj.env = currentEnv;
          } else {
            const prev = backups.claude;
            if (prev?.ANTHROPIC_BASE_URL) {
              currentEnv.ANTHROPIC_BASE_URL = prev.ANTHROPIC_BASE_URL;
            } else {
              delete currentEnv.ANTHROPIC_BASE_URL;
            }
            if (prev?.ANTHROPIC_AUTH_TOKEN) {
              currentEnv.ANTHROPIC_AUTH_TOKEN = prev.ANTHROPIC_AUTH_TOKEN;
            } else {
              delete currentEnv.ANTHROPIC_AUTH_TOKEN;
            }
            if (Object.keys(currentEnv).length > 0) {
              settingsObj.env = currentEnv;
            } else {
              delete settingsObj.env;
            }
            delete backups.claude;
            yield* writeAtomic(
              clientBackupPath,
              encodeUnknownJsonPretty(backups),
              "Failed to update client backup.",
            );
          }

          yield* writeAtomic(
            claudeSettingsPath,
            `${encodeUnknownJsonPretty(settingsObj)}\n`,
            "Failed to update ~/.claude/settings.json.",
          );
          return yield* buildStatus;
        }

        if (input.presetId === "codex") {
          if (!codexConfigPath) {
            return yield* new GatewayError({ detail: "Home directory unavailable for Codex CLI." });
          }
          const codexDir = path.dirname(codexConfigPath);
          yield* fs.makeDirectory(codexDir, { recursive: true }).pipe(
            Effect.mapError((cause) => new GatewayError({ detail: "Failed to prepare ~/.codex.", cause })),
          );
          const rawText = yield* fs.readFileString(codexConfigPath).pipe(Effect.orElseSucceed(() => ""));
          const cleaned = stripCodexManagedBlock(rawText).trim();
          const nextContent = input.enabled
            ? [
                CODEX_BLOCK_START,
                `openai_base_url = ${encodeJsonStringLiteral(openaiBaseUrl)}`,
                CODEX_BLOCK_END,
                ...(cleaned.length > 0 ? ["", cleaned] : []),
                "",
              ].join("\n")
            : cleaned.length > 0
              ? `${cleaned}\n`
              : "";
          yield* writeAtomic(
            codexConfigPath,
            nextContent,
            "Failed to update ~/.codex/config.toml.",
          );
          return yield* buildStatus;
        }

        return yield* new GatewayError({
          detail: `Auto-binding is not supported for preset "${input.presetId}".`,
        });
      }),
    );
  });

  const probePool = Effect.fn("GatewaySidecarService.probePool")(function* () {
    const seats = yield* loadBuiltinSeatsEffect();
    yield* Effect.forEach(
      seats,
      (seat) => {
        if (seat.disabled) {
          latencyBySeatId.set(seat.id, null);
          return Effect.void;
        }
        const probeUrl = `${seat.upstreamUrl.replace(/\/$/, "")}/v1/models`;
        const startedAt = performance.now();
        return http
          .get(probeUrl, {
            headers: {
              [seat.authHeaderName]: seat.authHeaderValue,
              ...seat.extraHeaders,
            },
          })
          .pipe(
            Effect.timeout("4 seconds"),
            Effect.as(Math.max(1, Math.round(performance.now() - startedAt))),
            Effect.orElseSucceed(() => null),
            Effect.tap((latencyMs) =>
              Effect.sync(() => {
                latencyBySeatId.set(seat.id, latencyMs);
              }),
            ),
            Effect.asVoid,
          );
      },
      { concurrency: 4 },
    );
    return yield* buildStatus;
  });

  const toggleSeat = Effect.fn("GatewaySidecarService.toggleSeat")(function* (
    input: GatewayToggleSeatInput,
  ) {
    const safeId = path.basename(input.seatId);
    const targetPath = path.join(authDir, safeId);
    const content = yield* fs.readFileString(targetPath).pipe(
      Effect.mapError(
        (cause) =>
          new GatewayError({
            detail: `Account seat "${safeId}" not found.`,
            cause,
          }),
      ),
    );
    const decoded = yield* decodeUnknownJsonEffect(content).pipe(
      Effect.mapError(
        (cause) =>
          new GatewayError({
            detail: `Account seat "${safeId}" has invalid JSON.`,
            cause,
          }),
      ),
    );
    const record = asRecord(decoded) ?? {};
    yield* writeAtomic(
      targetPath,
      encodeUnknownJsonPretty({
        ...record,
        disabled: input.disabled,
      }),
      `Failed to update account seat "${safeId}".`,
    );
    return yield* buildStatus;
  });

  const removeSeat = Effect.fn("GatewaySidecarService.removeSeat")(function* (
    input: GatewayRemoveSeatInput,
  ) {
    const safeId = path.basename(input.seatId);
    const targetPath = path.join(authDir, safeId);
    yield* fs.remove(targetPath).pipe(Effect.ignore);
    latencyBySeatId.delete(safeId);
    return yield* buildStatus;
  });

  return {
    getStatus,
    updateConfig,
    restart,
    stop,
    startOAuth,
    setClientBinding,
    probePool: probePool(),
    toggleSeat,
    removeSeat,
    adoptCallerContext: currentNativeRegistry.pipe(Effect.asVoid),
  } satisfies GatewaySidecarServiceShape;
});

export const layer = Layer.effect(GatewaySidecarService, make).pipe(
  Layer.provide(NodeCrypto.layer),
);
