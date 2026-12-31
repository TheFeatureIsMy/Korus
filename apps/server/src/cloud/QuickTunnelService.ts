import {
  type AliyunListInstancesInput,
  type AliyunListInstancesResult,
  KorusCloudConfig,
  type KorusCloudConnectInput,
  type KorusDeviceApprovalRequest,
  QuickTunnelError,
  type QuickTunnelProvider,
  type QuickTunnelProviderAvailability,
  type QuickTunnelStartInput,
  type QuickTunnelStatus,
  type RelayClientInstallProgressStage,
  SshRelayConfig,
  type SshRelayOneClickInput,
  type SshRelayOneClickResult,
  type SshRelayProbeInput,
  type SshRelayProbeResult,
  type SshRelayProvisionInput,
  type SshRelayProvisionResult,
  type SshRelaySaveConfigInput,
} from "@t3tools/contracts";
import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";
import { normalizeKorusCloudPublicUrl } from "@t3tools/shared/remote";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import * as HostProcess from "@t3tools/shared/HostProcess";
import * as RelayClient from "@t3tools/shared/relayClient";
import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ServerConfig from "../config.ts";
import {
  type AliyunCredentials,
  buildAuthorizePublicKeyScript,
  ensureLocalAliyunRelayKeypair,
  listAliyunInstances,
  maskAliyunAccessKeyId,
  runAliyunCloudAssistantScript,
} from "./AliyunCloudRelay.ts";
import {
  authenticateKorusCloud,
  decideKorusDeviceApproval,
  getKorusDeviceApproval,
  type KorusDeviceApprovalDetail,
  linkKorusCloudEnvironment,
  listKorusDeviceApprovals,
  mintKorusCloudTunnelToken,
  normalizeKorusCloudOrigin,
  postKorusCloudActivity,
  refreshKorusCloudSession,
  unlinkKorusCloudEnvironment,
} from "./KorusCloudClient.ts";
import { startKorusWssTunnel } from "./KorusWssTunnel.ts";
import {
  type RemoteScriptRunner,
  buildSshReverseTunnelArgs,
  probeSshRelayServer,
  provisionSshRelayProxy,
  resolveSshDestination,
  resolveSshRelayPublicUrl,
  validateAndNormalizeSshRelayConfig,
} from "./SshCloudRelay.ts";

const CLOUDFLARE_URL_PATTERN = /https:\/\/[a-z0-9-]+\.trycloudflare\.com\b/i;
const STARTUP_WAIT_TIMEOUT = "15 seconds";
const SSH_STARTUP_STABILITY_DELAY = Duration.millis(2200);
const SSH_RECONNECT_DELAYS_MS = [2000, 5000, 10000, 20000] as const;
const SSH_RELAY_CONFIG_FILENAME = "ssh-relay.json";
const KORUS_CLOUD_CONFIG_FILENAME = "korus-cloud.json";
const KORUS_CLOUD_REFRESH_SECRET_KEY = "quick-tunnel:korus-cloud-refresh:v1";
const KORUS_CLOUD_REFRESH_FALLBACK_FILENAME = "korus-cloud-refresh.json";
const KORUS_CLOUD_ACCESS_TOKEN_FRESH_MS = 12 * 60 * 1000;
const KORUS_CLOUD_BOOT_RESTORE_RETRY_DELAYS = [
  Duration.seconds(5),
  Duration.seconds(15),
  Duration.seconds(30),
  Duration.minutes(1),
] as const;
const ALIYUN_SECRET_STORE_KEY = "quick-tunnel:aliyun-ak-sk:v1";
const ALIYUN_SECRET_FALLBACK_FILENAME = "aliyun-relay-secret.json";
const decodeSshRelayConfigJson = Schema.decodeUnknownEffect(Schema.fromJsonString(SshRelayConfig));
const encodeSshRelayConfigJson = Schema.encodeEffect(Schema.fromJsonString(SshRelayConfig));
const decodeKorusCloudConfigJson = Schema.decodeUnknownEffect(
  Schema.fromJsonString(KorusCloudConfig),
);
const encodeKorusCloudConfigJson = Schema.encodeEffect(Schema.fromJsonString(KorusCloudConfig));
const KorusCloudRefreshSchema = Schema.Struct({
  refreshToken: Schema.String,
});
const decodeKorusCloudRefreshJson = Schema.decodeUnknownEffect(
  Schema.fromJsonString(KorusCloudRefreshSchema),
);
const encodeKorusCloudRefreshJson = Schema.encodeEffect(
  Schema.fromJsonString(KorusCloudRefreshSchema),
);
const AliyunCredentialsSchema = Schema.Struct({
  accessKeyId: Schema.String,
  accessKeySecret: Schema.String,
});
const decodeAliyunCredentialsJson = Schema.decodeUnknownEffect(
  Schema.fromJsonString(AliyunCredentialsSchema),
);
const encodeAliyunCredentialsJson = Schema.encodeEffect(
  Schema.fromJsonString(AliyunCredentialsSchema),
);

export const extractCloudflareQuickTunnelUrl = (text: string): string | null => {
  const match = text.match(CLOUDFLARE_URL_PATTERN);
  return match ? match[0] : null;
};

export const parseTailscaleFunnelPublicUrl = (statusJson: string): string | null => {
  try {
    const parsed = JSON.parse(statusJson) as {
      readonly Self?: { readonly DNSName?: unknown };
    };
    const rawDns = parsed?.Self?.DNSName;
    if (typeof rawDns !== "string") return null;
    const dnsName = rawDns.trim().replace(/\.+$/, "");
    if (!dnsName) return null;
    return `https://${dnsName}`;
  } catch {
    return null;
  }
};

export const tailscaleFunnelAlreadyActive = (statusOutput: string): boolean => {
  const normalized = statusOutput.toLowerCase();
  return normalized.includes("(funnel on)") || normalized.includes("funnel on");
};

const isKorusCloudAuthFailure = (error: QuickTunnelError): boolean => {
  const detail = error.detail.toLowerCase();
  return (
    detail.includes("expired access token") ||
    detail.includes("missing bearer") ||
    detail.includes("http 401")
  );
};

const isKorusCloudBootRestoreRetryable = (error: QuickTunnelError): boolean => {
  if (error.detail.startsWith("Korus Cloud session expired.")) return false;
  if (error.operation !== "korusCloudRefresh") return true;
  return (
    error.detail.startsWith("Could not reach Korus Cloud server") ||
    /Korus Cloud returned HTTP 5\d\d/.test(error.detail)
  );
};

interface CachedKorusCloudAccessToken {
  readonly token: string;
  readonly obtainedAt: number;
}

interface DeviceApprovalWatch {
  readonly epoch: number;
  readonly requests: ReadonlyArray<KorusDeviceApprovalRequest>;
}

export interface QuickTunnelServiceShape {
  readonly getStatus: Effect.Effect<QuickTunnelStatus, QuickTunnelError>;
  readonly start: (
    input: QuickTunnelStartInput,
  ) => Effect.Effect<QuickTunnelStatus, QuickTunnelError>;
  readonly stop: Effect.Effect<QuickTunnelStatus, QuickTunnelError>;
  readonly sshRelaySaveConfig: (
    input: SshRelaySaveConfigInput,
  ) => Effect.Effect<QuickTunnelStatus, QuickTunnelError>;
  readonly sshRelayProbe: (
    input: SshRelayProbeInput,
  ) => Effect.Effect<SshRelayProbeResult, QuickTunnelError>;
  readonly sshRelayProvision: (
    input: SshRelayProvisionInput,
  ) => Effect.Effect<SshRelayProvisionResult, QuickTunnelError>;
  readonly sshRelayOneClickEnable: (
    input: SshRelayOneClickInput,
  ) => Effect.Effect<SshRelayOneClickResult, QuickTunnelError>;
  readonly aliyunListInstances: (
    input: AliyunListInstancesInput,
  ) => Effect.Effect<AliyunListInstancesResult, QuickTunnelError>;
  readonly korusCloudConnect: (
    input: KorusCloudConnectInput,
  ) => Effect.Effect<QuickTunnelStatus, QuickTunnelError>;
  readonly korusCloudDisconnect: Effect.Effect<QuickTunnelStatus, QuickTunnelError>;
  readonly korusCloudPrepareDeviceApproval: (
    requestId: string,
  ) => Effect.Effect<KorusDeviceApprovalDetail, QuickTunnelError>;
  readonly korusCloudFinishDeviceApproval: (input: {
    readonly requestId: string;
    readonly decision: "approve" | "deny";
    readonly sealedCredential?: string;
  }) => Effect.Effect<QuickTunnelStatus, QuickTunnelError>;
  readonly reportKorusCloudActivity: (
    input: KorusCloudActivityReport,
  ) => Effect.Effect<void, QuickTunnelError>;
}

export interface KorusCloudActivityReport {
  readonly title: string;
  readonly body: string;
  readonly encryptedPayload: string;
  readonly localEnvironmentId: string;
  readonly threadId: string;
  readonly deepLink: string;
}

const unconfiguredTunnelError = () =>
  new QuickTunnelError({
    operation: "status",
    detail: "QuickTunnelService is not configured in this runtime.",
  });

export class QuickTunnelService extends Context.Reference<QuickTunnelServiceShape>(
  "t3/cloud/QuickTunnelService",
  {
    defaultValue: () => ({
      getStatus: Effect.fail(unconfiguredTunnelError()),
      start: () => Effect.fail(unconfiguredTunnelError()),
      stop: Effect.fail(unconfiguredTunnelError()),
      sshRelaySaveConfig: () => Effect.fail(unconfiguredTunnelError()),
      sshRelayProbe: () => Effect.fail(unconfiguredTunnelError()),
      sshRelayProvision: () => Effect.fail(unconfiguredTunnelError()),
      sshRelayOneClickEnable: () => Effect.fail(unconfiguredTunnelError()),
      aliyunListInstances: () => Effect.fail(unconfiguredTunnelError()),
      korusCloudConnect: () => Effect.fail(unconfiguredTunnelError()),
      korusCloudDisconnect: Effect.fail(unconfiguredTunnelError()),
      korusCloudPrepareDeviceApproval: () => Effect.fail(unconfiguredTunnelError()),
      korusCloudFinishDeviceApproval: () => Effect.fail(unconfiguredTunnelError()),
      reportKorusCloudActivity: () => Effect.fail(unconfiguredTunnelError()),
    }),
  },
) {}

interface RuntimeTunnelState {
  readonly state: QuickTunnelStatus["state"];
  readonly activeProvider: QuickTunnelProvider | null;
  readonly publicUrl: string | null;
  readonly targetUrl: string | null;
  readonly startedAt: string | null;
  readonly lastError: string | null;
  readonly installStage: RelayClientInstallProgressStage | null;
  readonly ownsTailscaleFunnel: boolean;
  readonly tunnelScope: Scope.Closeable | null;
}

const EMPTY_RUNTIME_STATE: RuntimeTunnelState = {
  state: "idle",
  activeProvider: null,
  publicUrl: null,
  targetUrl: null,
  startedAt: null,
  lastError: null,
  installStage: null,
  ownsTailscaleFunnel: false,
  tunnelScope: null,
};

const findBinary = Effect.fn("QuickTunnel.findBinary")(function* (
  fs: FileSystem.FileSystem,
  path: Path.Path,
  platform: NodeJS.Platform,
  env: NodeJS.ProcessEnv,
  names: ReadonlyArray<string>,
  extraDirs: ReadonlyArray<string>,
) {
  const envPath = env.PATH ?? "";
  const separator = platform === "win32" ? ";" : ":";
  const candidateDirs = [
    ...envPath.split(separator).filter((dir) => dir.trim().length > 0),
    ...extraDirs,
  ];
  const suffixes = platform === "win32" ? [".exe", ".cmd", ""] : [""];

  for (const dir of candidateDirs) {
    for (const name of names) {
      for (const suffix of suffixes) {
        const candidate = path.join(dir, `${name}${suffix}`);
        const stat = yield* fs.stat(candidate).pipe(Effect.orElseSucceed(() => null));
        if (stat && stat.type === "File") {
          return candidate;
        }
      }
    }
  }
  return null;
});

const runCommandText = Effect.fn("QuickTunnel.runCommandText")(function* (
  spawner: ChildProcessSpawner.ChildProcessSpawner["Service"],
  command: string,
  args: ReadonlyArray<string>,
) {
  return yield* Effect.scoped(
    Effect.gen(function* () {
      const child = yield* spawner.spawn(ChildProcess.make(command, args, { stdin: "ignore" }));
      let stdout = "";
      let stderr = "";
      yield* child.stdout.pipe(
        Stream.decodeText(),
        Stream.runForEach((chunk) =>
          Effect.sync(() => {
            stdout += chunk;
          }),
        ),
      );
      yield* child.stderr.pipe(
        Stream.decodeText(),
        Stream.runForEach((chunk) =>
          Effect.sync(() => {
            stderr += chunk;
          }),
        ),
      );
      const code = yield* child.exitCode;
      return { code, stdout, stderr };
    }),
  ).pipe(Effect.orElseSucceed(() => null));
});

function parseTargetLoopbackPort(targetUrl: string, fallbackPort: number): number {
  try {
    const parsedTarget = new URL(targetUrl);
    const parsedPort = Number(parsedTarget.port);
    if (Number.isInteger(parsedPort) && parsedPort > 0 && parsedPort <= 65535) {
      return parsedPort;
    }
  } catch {
    // Keep fallback port.
  }
  return fallbackPort;
}

export const make = Effect.gen(function* () {
  const serverConfig = yield* ServerConfig.ServerConfig;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const platform = yield* HostProcess.Platform;
  const hostEnv = yield* HostProcess.Environment;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const random = Option.getOrUndefined(yield* Effect.serviceOption(SecureRandom.SecureRandom));
  const relayClient = Option.getOrUndefined(yield* Effect.serviceOption(RelayClient.RelayClient));
  const secretStore = Option.getOrUndefined(
    yield* Effect.serviceOption(ServerSecretStore.ServerSecretStore),
  );
  const lock = yield* Semaphore.make(1);
  const refreshLock = yield* Semaphore.make(1);
  const stateRef = yield* Ref.make<RuntimeTunnelState>(EMPTY_RUNTIME_STATE);
  const accessTokenRef = yield* Ref.make<CachedKorusCloudAccessToken | null>(null);
  const approvalWatchRef = yield* Ref.make<DeviceApprovalWatch>({ epoch: 0, requests: [] });
  // Once the user drives the tunnel in this process, boot auto-restore must not override them.
  const manualControlRef = yield* Ref.make(false);
  const sshRelayConfigPath = serverConfig.stateDir
    ? path.join(serverConfig.stateDir, SSH_RELAY_CONFIG_FILENAME)
    : null;
  const korusCloudConfigPath = serverConfig.stateDir
    ? path.join(serverConfig.stateDir, KORUS_CLOUD_CONFIG_FILENAME)
    : null;
  const korusCloudRefreshFallbackPath = serverConfig.stateDir
    ? path.join(serverConfig.stateDir, KORUS_CLOUD_REFRESH_FALLBACK_FILENAME)
    : null;
  const aliyunSecretFallbackPath = serverConfig.stateDir
    ? path.join(serverConfig.stateDir, ALIYUN_SECRET_FALLBACK_FILENAME)
    : null;

  const loadKorusCloudConfig = Effect.fn("QuickTunnel.loadKorusCloudConfig")(function* () {
    if (!korusCloudConfigPath) return null;
    const raw = yield* fs
      .readFileString(korusCloudConfigPath)
      .pipe(Effect.orElseSucceed(() => null));
    if (!raw) return null;
    const config = yield* decodeKorusCloudConfigJson(raw).pipe(Effect.orElseSucceed(() => null));
    if (!config) return null;
    return { ...config, publicUrl: normalizeKorusCloudPublicUrl(config.publicUrl) };
  });

  const saveKorusCloudConfig = Effect.fn("QuickTunnel.saveKorusCloudConfig")(function* (
    config: KorusCloudConfig | null,
  ) {
    if (!korusCloudConfigPath) return;
    if (config === null) {
      yield* fs.remove(korusCloudConfigPath, { force: true }).pipe(Effect.ignore);
      return;
    }
    const serialized = yield* encodeKorusCloudConfigJson(config).pipe(
      Effect.mapError(
        (cause) =>
          new QuickTunnelError({
            operation: "korusCloudConnect",
            detail: "Failed to encode Korus Cloud configuration.",
            cause,
          }),
      ),
    );
    yield* fs
      .makeDirectory(path.dirname(korusCloudConfigPath), { recursive: true })
      .pipe(Effect.ignore);
    yield* writeFileStringAtomically({
      filePath: korusCloudConfigPath,
      contents: `${serialized}\n`,
    }).pipe(
      Effect.provideService(FileSystem.FileSystem, fs),
      Effect.provideService(Path.Path, path),
      Effect.mapError(
        (cause) =>
          new QuickTunnelError({
            operation: "korusCloudConnect",
            detail: "Failed to persist Korus Cloud configuration.",
            cause,
          }),
      ),
    );
  });

  const loadKorusCloudRefreshToken = Effect.fn("QuickTunnel.loadKorusCloudRefreshToken")(
    function* () {
      if (secretStore) {
        const stored = yield* secretStore
          .get(KORUS_CLOUD_REFRESH_SECRET_KEY)
          .pipe(Effect.orElseSucceed(() => Option.none<Uint8Array>()));
        if (Option.isSome(stored)) {
          const text = Buffer.from(stored.value).toString("utf8");
          const decoded = yield* decodeKorusCloudRefreshJson(text).pipe(
            Effect.orElseSucceed(() => null),
          );
          if (decoded) return decoded.refreshToken;
        }
      }
      if (!korusCloudRefreshFallbackPath) return null;
      const raw = yield* fs
        .readFileString(korusCloudRefreshFallbackPath)
        .pipe(Effect.orElseSucceed(() => null));
      if (!raw) return null;
      const decoded = yield* decodeKorusCloudRefreshJson(raw).pipe(
        Effect.orElseSucceed(() => null),
      );
      return decoded?.refreshToken ?? null;
    },
  );

  const saveKorusCloudRefreshToken = Effect.fn("QuickTunnel.saveKorusCloudRefreshToken")(function* (
    refreshToken: string | null,
  ) {
    if (refreshToken === null) {
      if (secretStore) {
        yield* secretStore.remove(KORUS_CLOUD_REFRESH_SECRET_KEY).pipe(Effect.ignore);
      }
      if (korusCloudRefreshFallbackPath) {
        yield* fs.remove(korusCloudRefreshFallbackPath, { force: true }).pipe(Effect.ignore);
      }
      return;
    }
    const serialized = yield* encodeKorusCloudRefreshJson({ refreshToken }).pipe(
      Effect.mapError(
        (cause) =>
          new QuickTunnelError({
            operation: "korusCloudConnect",
            detail: "Failed to encode Korus Cloud refresh token.",
            cause,
          }),
      ),
    );
    if (secretStore) {
      const stored = yield* secretStore
        .set(KORUS_CLOUD_REFRESH_SECRET_KEY, Buffer.from(serialized, "utf8"))
        .pipe(
          Effect.as(true),
          Effect.orElseSucceed(() => false),
        );
      if (stored) {
        if (korusCloudRefreshFallbackPath) {
          yield* fs.remove(korusCloudRefreshFallbackPath, { force: true }).pipe(Effect.ignore);
        }
        return;
      }
    }
    if (korusCloudRefreshFallbackPath) {
      yield* fs
        .makeDirectory(path.dirname(korusCloudRefreshFallbackPath), { recursive: true })
        .pipe(Effect.ignore);
      yield* writeFileStringAtomically({
        filePath: korusCloudRefreshFallbackPath,
        contents: `${serialized}\n`,
      }).pipe(
        Effect.provideService(FileSystem.FileSystem, fs),
        Effect.provideService(Path.Path, path),
        Effect.ignore,
      );
      if (platform !== "win32") {
        yield* fs.chmod(korusCloudRefreshFallbackPath, 0o600).pipe(Effect.ignore);
      }
    }
  });

  const loadAliyunCredentials = Effect.fn("QuickTunnel.loadAliyunCredentials")(function* () {
    if (secretStore) {
      const stored = yield* secretStore
        .get(ALIYUN_SECRET_STORE_KEY)
        .pipe(Effect.orElseSucceed(() => Option.none<Uint8Array>()));
      if (Option.isSome(stored)) {
        const text = new TextDecoder().decode(stored.value);
        const parsed = yield* decodeAliyunCredentialsJson(text).pipe(
          Effect.orElseSucceed(() => null),
        );
        if (parsed) return parsed;
      }
    }
    if (!aliyunSecretFallbackPath || typeof fs.readFileString !== "function") return null;
    const raw = yield* fs
      .readFileString(aliyunSecretFallbackPath)
      .pipe(Effect.orElseSucceed(() => null));
    if (!raw) return null;
    return yield* decodeAliyunCredentialsJson(raw).pipe(Effect.orElseSucceed(() => null));
  });

  const saveAliyunCredentials = Effect.fn("QuickTunnel.saveAliyunCredentials")(function* (
    credentials: AliyunCredentials,
  ) {
    const encoded = yield* encodeAliyunCredentialsJson(credentials).pipe(
      Effect.mapError(
        (cause) =>
          new QuickTunnelError({
            operation: "aliyunCredentials",
            detail: "Failed to encode Aliyun credentials.",
            cause,
          }),
      ),
    );
    if (secretStore) {
      const saved = yield* secretStore
        .set(ALIYUN_SECRET_STORE_KEY, new TextEncoder().encode(encoded))
        .pipe(
          Effect.as(true),
          Effect.orElseSucceed(() => false),
        );
      if (saved) return;
    }
    if (!aliyunSecretFallbackPath || !serverConfig.stateDir) return;
    yield* fs.makeDirectory(serverConfig.stateDir, { recursive: true }).pipe(Effect.ignore);
    yield* writeFileStringAtomically({
      filePath: aliyunSecretFallbackPath,
      contents: `${encoded}\n`,
    }).pipe(
      Effect.provideService(FileSystem.FileSystem, fs),
      Effect.provideService(Path.Path, path),
      Effect.ignore,
    );
    yield* fs.chmod(aliyunSecretFallbackPath, 0o600).pipe(Effect.ignore);
  });

  const resolveAliyunCredentials = Effect.fn("QuickTunnel.resolveAliyunCredentials")(function* (
    input: {
      readonly accessKeyId?: string | undefined;
      readonly accessKeySecret?: string | undefined;
    },
    operation: string,
  ) {
    const ak = input.accessKeyId?.trim();
    const sk = input.accessKeySecret?.trim();
    if (ak && sk) {
      const creds: AliyunCredentials = { accessKeyId: ak, accessKeySecret: sk };
      yield* saveAliyunCredentials(creds);
      return creds;
    }
    const existing = yield* loadAliyunCredentials();
    if (existing) return existing;
    return yield* new QuickTunnelError({
      operation,
      detail: "Enter your Aliyun AccessKey ID and AccessKey Secret first.",
    });
  });

  const buildAliyunRemoteRunner = (input: {
    readonly credentials: AliyunCredentials;
    readonly config: SshRelayConfig;
  }): RemoteScriptRunner | undefined => {
    if (
      input.config.authMode !== "aliyun-ak" ||
      !input.config.aliyunRegionId ||
      !input.config.aliyunInstanceId
    ) {
      return undefined;
    }
    const regionId = input.config.aliyunRegionId;
    const instanceId = input.config.aliyunInstanceId;
    const product = input.config.aliyunProduct ?? "ecs";
    return ({ remoteScript, operation }) =>
      runAliyunCloudAssistantScript({
        credentials: input.credentials,
        product,
        regionId,
        instanceId,
        script: remoteScript,
        operation,
      });
  };

  const loadSavedSshRelayConfig = Effect.fn("QuickTunnel.loadSavedSshRelayConfig")(function* () {
    if (!sshRelayConfigPath || typeof fs.readFileString !== "function") return null;
    const raw = yield* fs.readFileString(sshRelayConfigPath).pipe(Effect.orElseSucceed(() => null));
    if (!raw) return null;
    return yield* decodeSshRelayConfigJson(raw).pipe(Effect.orElseSucceed(() => null));
  });

  const saveSshRelayConfigToDisk = Effect.fn("QuickTunnel.saveSshRelayConfigToDisk")(function* (
    config: SshRelayConfig | null,
  ) {
    if (!sshRelayConfigPath || !serverConfig.stateDir) return;
    if (!config) {
      if (typeof fs.remove === "function") {
        yield* fs.remove(sshRelayConfigPath).pipe(Effect.ignore);
      }
      return;
    }
    yield* validateAndNormalizeSshRelayConfig(config, "sshRelaySaveConfig");
    const encoded = yield* encodeSshRelayConfigJson(config).pipe(
      Effect.mapError(
        (cause) =>
          new QuickTunnelError({
            operation: "sshRelaySaveConfig",
            detail: "Failed to serialize SSH relay config.",
            cause,
          }),
      ),
    );
    yield* fs.makeDirectory(serverConfig.stateDir, { recursive: true }).pipe(Effect.ignore);
    yield* writeFileStringAtomically({
      filePath: sshRelayConfigPath,
      contents: `${encoded}\n`,
    }).pipe(
      Effect.provideService(FileSystem.FileSystem, fs),
      Effect.provideService(Path.Path, path),
      Effect.mapError(
        (cause) =>
          new QuickTunnelError({
            operation: "sshRelaySaveConfig",
            detail: "Failed to persist SSH relay config.",
            cause,
          }),
      ),
    );
    yield* fs.chmod(sshRelayConfigPath, 0o600).pipe(Effect.ignore);
  });

  const isWebStaticReady = Effect.fn("QuickTunnel.isWebStaticReady")(function* () {
    const staticDir =
      serverConfig.staticDir ??
      (serverConfig.devUrl
        ? yield* ServerConfig.resolveStaticDir().pipe(
            Effect.provideService(FileSystem.FileSystem, fs),
            Effect.provideService(Path.Path, path),
          )
        : undefined);
    if (!staticDir) return false;
    const indexStat = yield* fs
      .stat(path.join(staticDir, "index.html"))
      .pipe(Effect.orElseSucceed(() => null));
    return indexStat?.type === "File";
  });

  const probeProviders = Effect.fn("QuickTunnel.probeProviders")(function* () {
    const localCloudflaredPath = yield* findBinary(
      fs,
      path,
      platform,
      hostEnv,
      ["cloudflared"],
      ["/opt/homebrew/bin", "/usr/local/bin", "/usr/bin"],
    );
    const managedStatus =
      localCloudflaredPath === null && relayClient
        ? yield* relayClient.resolve.pipe(Effect.orElseSucceed(() => null))
        : null;
    const cloudflaredPath =
      localCloudflaredPath ??
      (managedStatus?.status === "available" ? managedStatus.executablePath : null);
    const cloudflaredAutoInstallSupported =
      cloudflaredPath === null && managedStatus?.status === "missing";
    const tailscalePath = yield* findBinary(
      fs,
      path,
      platform,
      hostEnv,
      ["tailscale"],
      [
        "/opt/homebrew/bin",
        "/usr/local/bin",
        "/usr/bin",
        "/Applications/Tailscale.app/Contents/MacOS",
      ],
    );
    const sshPath = yield* findBinary(
      fs,
      path,
      platform,
      hostEnv,
      ["ssh"],
      ["/usr/bin", "/opt/homebrew/bin", "/usr/local/bin"],
    );

    const providers: ReadonlyArray<QuickTunnelProviderAvailability> = [
      {
        provider: "korus-cloud",
        installed: true,
        binaryPath: null,
        detail: null,
      },
      {
        provider: "cloudflared",
        installed: cloudflaredPath !== null,
        binaryPath: cloudflaredPath,
        detail: cloudflaredPath
          ? null
          : cloudflaredAutoInstallSupported
            ? "cloudflared is not installed yet. Starting will download and verify it automatically."
            : "Install `cloudflared` (e.g. `brew install cloudflared`) for instant accountless HTTPS URLs.",
        autoInstallSupported: cloudflaredAutoInstallSupported,
      },
      {
        provider: "tailscale-funnel",
        installed: tailscalePath !== null,
        binaryPath: tailscalePath,
        detail: tailscalePath
          ? null
          : "Install Tailscale and enable Funnel in your tailnet to publish via `tailscale funnel`.",
      },
      {
        provider: "ssh-relay",
        installed: sshPath !== null,
        binaryPath: sshPath,
        detail: sshPath
          ? null
          : "OpenSSH (`ssh`) was not found on this machine. Install OpenSSH to use a cloud server relay.",
      },
    ];

    return { cloudflaredPath, cloudflaredAutoInstallSupported, tailscalePath, sshPath, providers };
  });

  const buildStatus = Effect.fn("QuickTunnel.buildStatus")(function* () {
    const runtime = yield* Ref.get(stateRef);
    const { providers } = yield* probeProviders();
    const korusCloudConfig = yield* loadKorusCloudConfig();
    const sshRelayConfig = yield* loadSavedSshRelayConfig();
    const aliyunCreds = yield* loadAliyunCredentials();
    const pendingDeviceApprovals = (yield* Ref.get(approvalWatchRef)).requests;
    return {
      state: runtime.state,
      activeProvider: runtime.activeProvider,
      publicUrl: runtime.publicUrl,
      targetUrl: runtime.targetUrl,
      startedAt: runtime.startedAt,
      lastError: runtime.lastError,
      installStage: runtime.installStage,
      korusCloudConfig,
      pendingDeviceApprovals,
      sshRelayConfig,
      hasAliyunCredentials: aliyunCreds !== null,
      maskedAliyunAccessKeyId: aliyunCreds ? maskAliyunAccessKeyId(aliyunCreds.accessKeyId) : null,
      providers,
    } satisfies QuickTunnelStatus;
  });

  const stopInternal = Effect.fn("QuickTunnel.stopInternal")(function* (nextError: string | null) {
    const current = yield* Ref.get(stateRef);
    if (current.tunnelScope) {
      yield* Scope.close(current.tunnelScope, Exit.void).pipe(Effect.ignore);
    }
    if (current.activeProvider === "tailscale-funnel" && current.ownsTailscaleFunnel) {
      const { tailscalePath } = yield* probeProviders();
      if (tailscalePath) {
        yield* runCommandText(spawner, tailscalePath, ["funnel", "--https=443", "off"]).pipe(
          Effect.ignore,
        );
      }
    }
    yield* Ref.update(approvalWatchRef, (current) => ({
      epoch: current.epoch + 1,
      requests: [],
    }));
    yield* Ref.set(stateRef, {
      ...EMPTY_RUNTIME_STATE,
      state: (nextError ? "error" : "idle") as RuntimeTunnelState["state"],
      lastError: nextError,
    });
  });

  yield* Effect.addFinalizer(() => stopInternal(null).pipe(Effect.ignore));

  const startCloudflare = Effect.fn("QuickTunnel.startCloudflare")(function* (
    cloudflaredPath: string,
    targetUrl: string,
  ) {
    const tunnelScope = yield* Scope.make();
    const urlDeferred = yield* Deferred.make<string, QuickTunnelError>();
    const startedAt = DateTime.formatIso(yield* DateTime.now);
    const logTailRef = yield* Ref.make<Array<string>>([]);

    yield* Ref.set(stateRef, {
      state: "starting" as const,
      activeProvider: "cloudflared",
      publicUrl: null,
      targetUrl,
      startedAt,
      lastError: null,
      installStage: null,
      ownsTailscaleFunnel: false,
      tunnelScope,
    });

    const child = yield* spawner
      .spawn(
        ChildProcess.make(cloudflaredPath, ["tunnel", "--no-autoupdate", "--url", targetUrl], {
          stdin: "ignore",
        }),
      )
      .pipe(
        Effect.provideService(Scope.Scope, tunnelScope),
        Effect.mapError(
          (cause) =>
            new QuickTunnelError({
              operation: "start",
              detail: "Could not launch `cloudflared` process.",
              cause,
            }),
        ),
      );

    const inspectChunk = Effect.fn("QuickTunnel.inspectCloudflaredChunk")(function* (
      chunk: string,
    ) {
      yield* Ref.update(logTailRef, (lines) => {
        const next = [...lines, chunk];
        return next.length > 30 ? next.slice(-30) : next;
      });
      const url = extractCloudflareQuickTunnelUrl(chunk);
      if (url) {
        yield* Ref.update(stateRef, (current) =>
          current.tunnelScope === tunnelScope
            ? { ...current, state: "running" as const, publicUrl: url, lastError: null }
            : current,
        );
        yield* Deferred.succeed(urlDeferred, url).pipe(Effect.ignore);
      }
    });

    yield* child.stdout.pipe(
      Stream.decodeText(),
      Stream.runForEach(inspectChunk),
      Effect.ignore,
      Effect.forkIn(tunnelScope),
    );
    yield* child.stderr.pipe(
      Stream.decodeText(),
      Stream.runForEach(inspectChunk),
      Effect.ignore,
      Effect.forkIn(tunnelScope),
    );

    const handleProcessTermination = Effect.fn("QuickTunnel.handleCloudflaredExit")(function* (
      detail: string | null,
    ) {
      yield* Ref.update(stateRef, (current) =>
        current.tunnelScope === tunnelScope
          ? {
              ...EMPTY_RUNTIME_STATE,
              state: (detail ? "error" : "idle") as RuntimeTunnelState["state"],
              lastError: detail,
            }
          : current,
      );
      yield* Deferred.fail(
        urlDeferred,
        new QuickTunnelError({
          operation: "start",
          detail: detail ?? "cloudflared stopped before returning a tunnel URL.",
        }),
      ).pipe(Effect.ignore);
    });

    yield* child.exitStatus.pipe(
      Effect.flatMap((status) =>
        Effect.gen(function* () {
          const tail = (yield* Ref.get(logTailRef)).join("").trim();
          const detail =
            status._tag === "Signaled"
              ? status.signal === "SIGKILL"
                ? tail
                  ? `cloudflared was killed by SIGKILL (may be blocked by local security/EDR policy): ${tail.slice(-240)}`
                  : "cloudflared was killed by SIGKILL (may be blocked by local security/EDR policy)."
                : tail
                  ? `cloudflared was terminated by signal ${status.signal}: ${tail.slice(-240)}`
                  : `cloudflared was terminated by signal ${status.signal}.`
              : status.code === 0
                ? null
                : tail
                  ? `cloudflared exited (${status.code}): ${tail.slice(-240)}`
                  : `cloudflared exited with code ${status.code}.`;
          yield* handleProcessTermination(detail);
        }),
      ),
      Effect.catch((cause) =>
        handleProcessTermination(
          `cloudflared terminated unexpectedly: ${cause instanceof Error ? cause.message : String(cause)}`,
        ),
      ),
      Effect.forkIn(tunnelScope),
    );

    const waited = yield* Deferred.await(urlDeferred).pipe(
      Effect.timeoutOption(STARTUP_WAIT_TIMEOUT),
      Effect.tapError((error) => stopInternal(error.detail)),
    );
    if (Option.isNone(waited)) {
      const tail = (yield* Ref.get(logTailRef)).join("").trim();
      const detail = tail
        ? `Timed out waiting for cloudflared tunnel URL: ${tail.slice(-240)}`
        : "Timed out waiting for cloudflared tunnel URL.";
      yield* stopInternal(detail);
      return yield* new QuickTunnelError({
        operation: "start",
        detail,
      });
    }
  });

  const startTailscaleFunnel = Effect.fn("QuickTunnel.startTailscaleFunnel")(function* (
    tailscalePath: string,
    targetUrl: string,
  ) {
    const parsedTarget = yield* Effect.try({
      try: () => new URL(targetUrl),
      catch: (cause) =>
        new QuickTunnelError({
          operation: "start",
          detail: "Invalid target URL.",
          cause,
        }),
    });
    const portArg = parsedTarget.port || (parsedTarget.protocol === "https:" ? "443" : "80");
    const existingFunnel = yield* runCommandText(spawner, tailscalePath, ["funnel", "status"]);
    const alreadyActive =
      existingFunnel !== null &&
      existingFunnel.code === 0 &&
      tailscaleFunnelAlreadyActive(`${existingFunnel.stdout}\n${existingFunnel.stderr}`);
    const result = yield* runCommandText(spawner, tailscalePath, ["funnel", "--bg", portArg]);
    if (!result || result.code !== 0) {
      const detail =
        result?.stderr.trim() || result?.stdout.trim() || "Failed to enable Tailscale Funnel.";
      return yield* new QuickTunnelError({
        operation: "start",
        detail,
      });
    }

    const statusResult = yield* runCommandText(spawner, tailscalePath, ["status", "--json"]);
    const publicUrl = statusResult ? parseTailscaleFunnelPublicUrl(statusResult.stdout) : null;
    const startedAt = DateTime.formatIso(yield* DateTime.now);
    yield* Ref.set(stateRef, {
      state: publicUrl ? "running" : "error",
      activeProvider: publicUrl ? "tailscale-funnel" : null,
      publicUrl,
      targetUrl,
      startedAt: publicUrl ? startedAt : null,
      lastError: publicUrl
        ? null
        : "Tailscale Funnel started, but could not resolve this node's HTTPS DNS name.",
      installStage: null,
      ownsTailscaleFunnel: publicUrl ? !alreadyActive : false,
      tunnelScope: null,
    });
  });

  const startSshRelay = Effect.fn("QuickTunnel.startSshRelay")(function* (
    sshPath: string,
    rawConfig: SshRelayConfig,
    targetUrl: string,
  ) {
    const normalized = yield* validateAndNormalizeSshRelayConfig(rawConfig, "start");
    const parsedTarget = yield* Effect.try({
      try: () => new URL(targetUrl),
      catch: (cause) =>
        new QuickTunnelError({
          operation: "start",
          detail: "Invalid target URL.",
          cause,
        }),
    });
    const localPort = parsedTarget.port
      ? Number.parseInt(parsedTarget.port, 10)
      : parsedTarget.protocol === "https:"
        ? 443
        : 80;
    const publicUrl = resolveSshRelayPublicUrl(normalized);
    const sshArgs = buildSshReverseTunnelArgs(normalized, localPort, hostEnv.HOME);
    const tunnelScope = yield* Scope.make();
    const startedAt = DateTime.formatIso(yield* DateTime.now);
    const initialFailure = yield* Deferred.make<QuickTunnelError>();

    yield* Ref.set(stateRef, {
      state: "starting" as const,
      activeProvider: "ssh-relay",
      publicUrl: null,
      targetUrl,
      startedAt,
      lastError: null,
      installStage: null,
      ownsTailscaleFunnel: false,
      tunnelScope,
    });

    const spawnAndMonitorOnce = Effect.fn("QuickTunnel.sshRelayRunOnce")(function* (
      isInitial: boolean,
    ) {
      const logTailRef = yield* Ref.make<Array<string>>([]);
      const attemptScope = yield* Scope.make();
      const child = yield* spawner
        .spawn(ChildProcess.make(sshPath, sshArgs, { stdin: "ignore" }))
        .pipe(
          Effect.provideService(Scope.Scope, attemptScope),
          Effect.mapError(
            (cause) =>
              new QuickTunnelError({
                operation: "start",
                detail: `Could not launch ssh tunnel to ${resolveSshDestination(normalized)}.`,
                cause,
              }),
          ),
        );

      const collect = (chunk: string) =>
        Ref.update(logTailRef, (lines) => {
          const next = [...lines, chunk];
          return next.length > 30 ? next.slice(-30) : next;
        });

      const stdoutFiber = yield* child.stdout.pipe(
        Stream.decodeText(),
        Stream.runForEach(collect),
        Effect.ignore,
        Effect.forkIn(attemptScope),
      );
      const stderrFiber = yield* child.stderr.pipe(
        Stream.decodeText(),
        Stream.runForEach(collect),
        Effect.ignore,
        Effect.forkIn(attemptScope),
      );

      const exitStatus = yield* child.exitStatus;
      yield* Effect.all([Fiber.await(stdoutFiber), Fiber.await(stderrFiber)], {
        concurrency: "unbounded",
      }).pipe(Effect.timeoutOption(Duration.millis(250)), Effect.ignore);
      yield* Scope.close(attemptScope, Exit.void).pipe(Effect.ignore);
      const tail = (yield* Ref.get(logTailRef)).join("").trim();
      const detail =
        exitStatus._tag === "Signaled"
          ? `SSH relay terminated by signal ${exitStatus.signal}${tail ? `: ${tail.slice(-240)}` : "."}`
          : tail
            ? `SSH relay exited (${exitStatus.code}): ${tail.slice(-240)}`
            : `SSH relay exited with code ${exitStatus.code}. Check key-based SSH login to ${resolveSshDestination(normalized)}.`;

      if (isInitial) {
        yield* Deferred.succeed(
          initialFailure,
          new QuickTunnelError({ operation: "start", detail }),
        ).pipe(Effect.ignore);
      }
      return detail;
    });

    const supervisor = Effect.gen(function* () {
      let attempt = 0;
      const keepRunningRef = yield* Ref.make(true);
      while (yield* Ref.get(keepRunningRef)) {
        const isInitial = attempt === 0;
        const result = yield* Effect.exit(spawnAndMonitorOnce(isInitial));
        const active = (yield* Ref.get(stateRef)).tunnelScope === tunnelScope;
        if (!active) {
          yield* Ref.set(keepRunningRef, false);
          break;
        }
        if (result._tag === "Failure") {
          const detail = `SSH relay failed: ${String(result.cause)}`;
          if (isInitial) {
            yield* Deferred.succeed(
              initialFailure,
              new QuickTunnelError({ operation: "start", detail }),
            ).pipe(Effect.ignore);
            yield* Ref.set(keepRunningRef, false);
            break;
          }
          yield* Ref.update(stateRef, (current) =>
            current.tunnelScope === tunnelScope
              ? { ...current, state: "starting" as const, lastError: detail }
              : current,
          );
        } else {
          if (isInitial) {
            yield* Ref.set(keepRunningRef, false);
            break;
          }
          yield* Ref.update(stateRef, (current) =>
            current.tunnelScope === tunnelScope
              ? {
                  ...current,
                  state: "starting" as const,
                  lastError: `${result.value} Reconnecting...`,
                }
              : current,
          );
        }
        const delayMs =
          SSH_RECONNECT_DELAYS_MS[Math.min(attempt, SSH_RECONNECT_DELAYS_MS.length - 1)] ?? 20000;
        attempt += 1;
        yield* Effect.sleep(Duration.millis(delayMs));
        yield* Ref.update(stateRef, (current) =>
          current.tunnelScope === tunnelScope
            ? { ...current, state: "running" as const, publicUrl, lastError: null }
            : current,
        );
      }
    }).pipe(Effect.ignore);

    yield* Effect.forkIn(supervisor, tunnelScope);

    const earlyFailure = yield* Deferred.await(initialFailure).pipe(
      Effect.timeoutOption(SSH_STARTUP_STABILITY_DELAY),
    );
    if (Option.isSome(earlyFailure)) {
      yield* stopInternal(earlyFailure.value.detail);
      return yield* earlyFailure.value;
    }

    yield* Ref.update(stateRef, (current) =>
      current.tunnelScope === tunnelScope
        ? { ...current, state: "running" as const, publicUrl, lastError: null }
        : current,
    );
  });

  const freshKorusCloudAccessToken = Effect.fn("QuickTunnel.freshKorusCloudAccessToken")(function* (
    config: KorusCloudConfig,
  ) {
    return yield* refreshLock.withPermit(
      Effect.gen(function* () {
        const now = DateTime.toEpochMillis(yield* DateTime.now);
        const cached = yield* Ref.get(accessTokenRef);
        if (cached && now - cached.obtainedAt < KORUS_CLOUD_ACCESS_TOKEN_FRESH_MS) {
          return cached.token;
        }
        const refreshToken = yield* loadKorusCloudRefreshToken();
        if (!refreshToken) {
          return yield* new QuickTunnelError({
            operation: "korusCloudRefresh",
            detail: "Korus Cloud session expired. Sign in again in Korus Cloud settings.",
          });
        }
        const refreshed = yield* refreshKorusCloudSession({
          cloudOrigin: config.cloudUrl,
          refreshToken,
        });
        yield* saveKorusCloudRefreshToken(refreshed.refreshToken);
        yield* Ref.set(accessTokenRef, { token: refreshed.accessToken, obtainedAt: now });
        return refreshed.accessToken;
      }),
    );
  });

  const withFreshKorusCloudAccess = Effect.fn("QuickTunnel.withFreshKorusCloudAccess")(function* <
    A,
  >(
    config: KorusCloudConfig,
    useToken: (accessToken: string) => Effect.Effect<A, QuickTunnelError>,
  ) {
    const accessToken = yield* freshKorusCloudAccessToken(config);
    return yield* useToken(accessToken).pipe(
      Effect.catchIf(isKorusCloudAuthFailure, () =>
        Effect.gen(function* () {
          yield* refreshLock.withPermit(
            Ref.get(accessTokenRef).pipe(
              Effect.flatMap((current) =>
                current?.token === accessToken ? Ref.set(accessTokenRef, null) : Effect.void,
              ),
            ),
          );
          const retried = yield* freshKorusCloudAccessToken(config);
          return yield* useToken(retried);
        }),
      ),
    );
  });

  const mintFreshKorusCloudTunnelToken = Effect.fn("QuickTunnel.mintFreshKorusCloudTunnelToken")(
    function* (config: KorusCloudConfig) {
      const minted = yield* withFreshKorusCloudAccess(config, (accessToken) =>
        mintKorusCloudTunnelToken({
          cloudOrigin: config.cloudUrl,
          accessToken,
          environmentId: config.environmentId,
        }),
      );
      const updatedConfig: KorusCloudConfig = {
        ...config,
        publicUrl: normalizeKorusCloudPublicUrl(minted.publicUrl),
        tunnelWsUrl: minted.tunnelWsUrl,
      };
      yield* saveKorusCloudConfig(updatedConfig);
      return { config: updatedConfig, tunnelToken: minted.tunnelToken };
    },
  );

  const startKorusCloud = Effect.fn("QuickTunnel.startKorusCloud")(function* (
    initialConfig: KorusCloudConfig,
    initialTunnelToken: string | null,
    targetUrl: string,
  ) {
    const localPort = parseTargetLoopbackPort(targetUrl, serverConfig.port);
    const services = yield* Effect.context<never>();
    const runWithServices = Effect.runPromiseWith(services);

    const normalizedInitialConfig: KorusCloudConfig = {
      ...initialConfig,
      publicUrl: normalizeKorusCloudPublicUrl(initialConfig.publicUrl),
    };
    const { config: effectiveConfig, tunnelToken: firstToken } = initialTunnelToken
      ? { config: normalizedInitialConfig, tunnelToken: initialTunnelToken }
      : yield* mintFreshKorusCloudTunnelToken(normalizedInitialConfig);

    const startedAt = DateTime.formatIso(yield* DateTime.now);
    const tunnelScope = yield* Scope.make();
    yield* Ref.set(stateRef, {
      state: "starting",
      activeProvider: "korus-cloud",
      publicUrl: null,
      targetUrl,
      startedAt,
      lastError: null,
      installStage: null,
      ownsTailscaleFunnel: false,
      tunnelScope,
    });

    let pendingFirstToken: string | null = firstToken;
    const tunnel = startKorusWssTunnel({
      tunnelWsUrl: effectiveConfig.tunnelWsUrl,
      localPort,
      getTunnelToken: async () => {
        if (pendingFirstToken !== null) {
          const token = pendingFirstToken;
          pendingFirstToken = null;
          return token;
        }
        const refreshed = await runWithServices(mintFreshKorusCloudTunnelToken(effectiveConfig));
        return refreshed.tunnelToken;
      },
      onStateChange: (nextState) => {
        if (nextState === "reconnecting") {
          void runWithServices(
            Ref.update(stateRef, (current) =>
              current.tunnelScope === tunnelScope
                ? {
                    ...current,
                    state: "starting" as const,
                    lastError: "Korus Cloud tunnel disconnected. Reconnecting...",
                  }
                : current,
            ),
          );
        } else if (nextState === "connected") {
          void runWithServices(
            Ref.update(stateRef, (current) =>
              current.tunnelScope === tunnelScope
                ? {
                    ...current,
                    state: "running" as const,
                    publicUrl: effectiveConfig.publicUrl,
                    lastError: null,
                  }
                : current,
            ),
          );
        }
      },
    });

    yield* Scope.addFinalizer(
      tunnelScope,
      Effect.promise(() => tunnel.close()).pipe(Effect.ignore),
    );

    const connectResult = yield* Effect.tryPromise({
      try: () => tunnel.waitForConnected(10_000),
      catch: (cause) =>
        new QuickTunnelError({
          operation: "start",
          detail:
            cause instanceof Error ? cause.message : "Could not establish Korus Cloud WSS tunnel.",
          cause,
        }),
    }).pipe(Effect.result);

    if (connectResult._tag === "Failure") {
      yield* stopInternal(connectResult.failure.detail);
      return yield* connectResult.failure;
    }

    yield* Ref.update(stateRef, (current) =>
      current.tunnelScope === tunnelScope
        ? {
            ...current,
            state: "running" as const,
            publicUrl: effectiveConfig.publicUrl,
            lastError: null,
          }
        : current,
    );

    yield* Effect.forkIn(
      Effect.forever(
        Effect.gen(function* () {
          const runtime = yield* Ref.get(stateRef);
          if (runtime.tunnelScope === tunnelScope && runtime.activeProvider === "korus-cloud") {
            const config = (yield* loadKorusCloudConfig()) ?? effectiveConfig;
            const epoch = (yield* Ref.get(approvalWatchRef)).epoch;
            const requests = yield* withFreshKorusCloudAccess(config, (accessToken) =>
              listKorusDeviceApprovals({
                cloudOrigin: config.cloudUrl,
                accessToken,
                environmentId: config.environmentId,
              }),
            );
            const stillRunning = (yield* Ref.get(stateRef)).tunnelScope === tunnelScope;
            yield* Ref.update(approvalWatchRef, (current) =>
              stillRunning && current.epoch === epoch ? { epoch, requests } : current,
            );
          }
          yield* Effect.sleep("3 seconds");
        }).pipe(Effect.catch(() => Effect.sleep("3 seconds"))),
      ),
      tunnelScope,
    );
  });

  const restoreKorusCloudOnBoot = Effect.gen(function* () {
    yield* Effect.sleep("1 second");
    let attempt = 0;
    while (!(yield* Ref.get(manualControlRef))) {
      const step = yield* lock
        .withPermit(
          Effect.gen(function* () {
            if (yield* Ref.get(manualControlRef)) return { _tag: "Done" } as const;
            const current = yield* Ref.get(stateRef);
            if (
              current.tunnelScope !== null ||
              current.state === "starting" ||
              current.state === "running"
            ) {
              return { _tag: "Done" } as const;
            }
            const config = yield* loadKorusCloudConfig();
            if (!config || !(yield* loadKorusCloudRefreshToken())) {
              return { _tag: "Done" } as const;
            }
            yield* startKorusCloud(config, null, `http://127.0.0.1:${serverConfig.port}`);
            return { _tag: "Done" } as const;
          }),
        )
        .pipe(
          Effect.catch((error: QuickTunnelError) =>
            Effect.gen(function* () {
              if (!(yield* Ref.get(manualControlRef))) {
                yield* Ref.update(stateRef, (current) =>
                  current.tunnelScope === null &&
                  current.state !== "running" &&
                  current.state !== "starting"
                    ? {
                        ...current,
                        state: "error" as const,
                        activeProvider: "korus-cloud" as const,
                        lastError: error.detail,
                      }
                    : current,
                );
              }
              return { _tag: "Failed" as const, error };
            }),
          ),
        );

      if (step._tag === "Done") return;
      if (!isKorusCloudBootRestoreRetryable(step.error)) {
        yield* Effect.logWarning(
          "Korus Cloud session is no longer valid; sign in again to reconnect",
          {
            detail: step.error.detail,
          },
        );
        return;
      }
      const delay =
        KORUS_CLOUD_BOOT_RESTORE_RETRY_DELAYS[
          Math.min(attempt, KORUS_CLOUD_BOOT_RESTORE_RETRY_DELAYS.length - 1)
        ] ?? Duration.minutes(1);
      attempt += 1;
      yield* Effect.logWarning("Korus Cloud tunnel auto-start failed; retrying", {
        detail: step.error.detail,
        attempt,
      });
      yield* Effect.sleep(delay);
    }
  });

  yield* restoreKorusCloudOnBoot.pipe(Effect.forkScoped);

  return {
    getStatus: buildStatus(),
    start: Effect.fn("QuickTunnelService.start")(function* (input: QuickTunnelStartInput) {
      yield* Ref.set(manualControlRef, true);
      return yield* lock.withPermit(
        Effect.gen(function* () {
          yield* stopInternal(null);
          const { cloudflaredPath, cloudflaredAutoInstallSupported, tailscalePath, sshPath } =
            yield* probeProviders();
          const defaultTarget = `http://127.0.0.1:${serverConfig.port}`;
          const targetUrl = input.targetUrl ?? defaultTarget;

          if (input.provider === "korus-cloud") {
            const savedConfig = yield* loadKorusCloudConfig();
            if (!savedConfig) {
              return yield* new QuickTunnelError({
                operation: "start",
                detail: "Korus Cloud is not configured yet. Connect your Korus Cloud server first.",
              });
            }
            yield* startKorusCloud(savedConfig, null, targetUrl);
          } else if (input.provider === "cloudflared") {
            let executablePath = cloudflaredPath;
            if (!executablePath && cloudflaredAutoInstallSupported && relayClient) {
              yield* Ref.set(stateRef, {
                state: "starting",
                activeProvider: "cloudflared",
                publicUrl: null,
                targetUrl,
                startedAt: null,
                lastError: null,
                installStage: "checking",
                ownsTailscaleFunnel: false,
                tunnelScope: null,
              });
              const installed = yield* relayClient
                .installWithProgress((event) => {
                  if (event.type !== "progress") return Effect.void;
                  return Ref.update(stateRef, (current) => ({
                    ...current,
                    installStage: event.stage,
                  }));
                })
                .pipe(
                  Effect.mapError(
                    (cause) =>
                      new QuickTunnelError({
                        operation: "start",
                        detail: cause.message,
                        cause,
                      }),
                  ),
                  Effect.tapError((error) =>
                    Ref.set(stateRef, {
                      ...EMPTY_RUNTIME_STATE,
                      state: "error",
                      lastError: error.detail,
                    }),
                  ),
                );
              executablePath = installed.executablePath;
            }
            if (!executablePath) {
              return yield* new QuickTunnelError({
                operation: "start",
                detail: "`cloudflared` CLI was not found on this machine.",
              });
            }
            yield* startCloudflare(executablePath, targetUrl);
          } else if (input.provider === "tailscale-funnel") {
            if (!tailscalePath) {
              return yield* new QuickTunnelError({
                operation: "start",
                detail: "`tailscale` CLI was not found on this machine.",
              });
            }
            yield* startTailscaleFunnel(tailscalePath, targetUrl);
          } else {
            if (!sshPath) {
              return yield* new QuickTunnelError({
                operation: "start",
                detail: "`ssh` CLI was not found on this machine.",
              });
            }
            const relayConfig = input.sshRelay ?? (yield* loadSavedSshRelayConfig());
            if (!relayConfig) {
              return yield* new QuickTunnelError({
                operation: "start",
                detail: "Configure your cloud server (Aliyun / VPS) SSH relay first.",
              });
            }
            if (input.sshRelay) {
              yield* saveSshRelayConfigToDisk(input.sshRelay);
            }
            yield* startSshRelay(sshPath, relayConfig, targetUrl);
          }

          return yield* buildStatus();
        }),
      );
    }),
    stop: Effect.gen(function* () {
      yield* Ref.set(manualControlRef, true);
      return yield* lock.withPermit(
        Effect.gen(function* () {
          yield* stopInternal(null);
          return yield* buildStatus();
        }),
      );
    }),
    sshRelaySaveConfig: Effect.fn("QuickTunnelService.sshRelaySaveConfig")(function* (
      input: SshRelaySaveConfigInput,
    ) {
      return yield* lock.withPermit(
        Effect.gen(function* () {
          yield* saveSshRelayConfigToDisk(input.config);
          return yield* buildStatus();
        }),
      );
    }),
    sshRelayProbe: Effect.fn("QuickTunnelService.sshRelayProbe")(function* (
      input: SshRelayProbeInput,
    ) {
      const { sshPath } = yield* probeProviders();
      if (!sshPath) {
        return yield* new QuickTunnelError({
          operation: "sshRelayProbe",
          detail: "`ssh` CLI was not found on this machine.",
        });
      }
      const webStaticReady = yield* isWebStaticReady();
      const aliyunCreds =
        input.config.authMode === "aliyun-ak" ? yield* loadAliyunCredentials() : null;
      const remoteRunner = aliyunCreds
        ? buildAliyunRemoteRunner({ credentials: aliyunCreds, config: input.config })
        : undefined;
      return yield* probeSshRelayServer({
        spawner,
        sshPath,
        config: input.config,
        homeDir: hostEnv.HOME,
        webStaticReady,
        ...(remoteRunner ? { remoteRunner } : {}),
      });
    }),
    sshRelayProvision: Effect.fn("QuickTunnelService.sshRelayProvision")(function* (
      input: SshRelayProvisionInput,
    ) {
      const { sshPath } = yield* probeProviders();
      if (!sshPath) {
        return yield* new QuickTunnelError({
          operation: "sshRelayProvision",
          detail: "`ssh` CLI was not found on this machine.",
        });
      }
      yield* saveSshRelayConfigToDisk(input.config);
      const webStaticReady = yield* isWebStaticReady();
      const aliyunCreds =
        input.config.authMode === "aliyun-ak" ? yield* loadAliyunCredentials() : null;
      const remoteRunner = aliyunCreds
        ? buildAliyunRemoteRunner({ credentials: aliyunCreds, config: input.config })
        : undefined;
      return yield* provisionSshRelayProxy({
        spawner,
        sshPath,
        request: input,
        homeDir: hostEnv.HOME,
        webStaticReady,
        ...(remoteRunner ? { remoteRunner } : {}),
      });
    }),
    aliyunListInstances: Effect.fn("QuickTunnelService.aliyunListInstances")(function* (
      input: AliyunListInstancesInput,
    ) {
      const credentials = yield* resolveAliyunCredentials(input, "aliyunListInstances");
      return yield* listAliyunInstances({
        credentials,
        ...(input.regionId ? { regionId: input.regionId } : {}),
      });
    }),
    sshRelayOneClickEnable: Effect.fn("QuickTunnelService.sshRelayOneClickEnable")(function* (
      input: SshRelayOneClickInput,
    ) {
      return yield* lock.withPermit(
        Effect.gen(function* () {
          const { sshPath } = yield* probeProviders();
          if (!sshPath) {
            return yield* new QuickTunnelError({
              operation: "sshRelayOneClickEnable",
              detail: "`ssh` CLI was not found on this machine.",
            });
          }

          let effectiveConfig: SshRelayConfig = input.config;
          let remoteRunner: RemoteScriptRunner | undefined = undefined;
          let sshKeyAuthorized = false;

          if (input.config.authMode === "aliyun-ak") {
            const credentials = yield* resolveAliyunCredentials(
              {
                accessKeyId: input.aliyunAccessKeyId,
                accessKeySecret: input.aliyunAccessKeySecret,
              },
              "sshRelayOneClickEnable",
            );
            if (!input.config.aliyunRegionId || !input.config.aliyunInstanceId) {
              return yield* new QuickTunnelError({
                operation: "sshRelayOneClickEnable",
                detail: "Select an Aliyun instance first (Load instances -> select your server).",
              });
            }
            remoteRunner = buildAliyunRemoteRunner({ credentials, config: input.config });
            if (remoteRunner && serverConfig.stateDir) {
              const sshKeygenPath = yield* findBinary(
                fs,
                path,
                platform,
                hostEnv,
                ["ssh-keygen"],
                ["/usr/bin", "/opt/homebrew/bin", "/usr/local/bin"],
              );
              if (!sshKeygenPath) {
                return yield* new QuickTunnelError({
                  operation: "sshRelayOneClickEnable",
                  detail: "`ssh-keygen` was not found on this machine.",
                });
              }
              const keypair = yield* ensureLocalAliyunRelayKeypair({
                fs,
                path,
                spawner,
                stateDir: serverConfig.stateDir,
                sshKeygenPath,
              });
              const normalizedForKey = yield* validateAndNormalizeSshRelayConfig(
                input.config,
                "sshRelayOneClickEnable",
              );
              const sshUser = normalizedForKey.user ?? "root";
              const authRes = yield* remoteRunner({
                remoteScript: buildAuthorizePublicKeyScript(keypair.publicKey, sshUser),
                timeout: "15 seconds",
                operation: "sshRelayOneClickEnable",
              });
              if (authRes.code !== 0) {
                return yield* new QuickTunnelError({
                  operation: "sshRelayOneClickEnable",
                  detail:
                    authRes.stderr.trim() ||
                    "Failed to authorize dedicated SSH relay key on Aliyun instance via Cloud Assistant.",
                });
              }
              sshKeyAuthorized = true;
              effectiveConfig = {
                ...input.config,
                user: sshUser,
                identityFile: keypair.privateKeyPath,
              };
            }
          }

          yield* saveSshRelayConfigToDisk(effectiveConfig);
          const webStaticReady = yield* isWebStaticReady();

          const probe = yield* probeSshRelayServer({
            spawner,
            sshPath,
            config: effectiveConfig,
            homeDir: hostEnv.HOME,
            webStaticReady,
            ...(remoteRunner ? { remoteRunner } : {}),
          });

          const provision = yield* provisionSshRelayProxy({
            spawner,
            sshPath,
            request: {
              config: effectiveConfig,
              ...(input.sslCertPath ? { sslCertPath: input.sslCertPath } : {}),
              ...(input.sslKeyPath ? { sslKeyPath: input.sslKeyPath } : {}),
            },
            homeDir: hostEnv.HOME,
            webStaticReady,
            ...(remoteRunner ? { remoteRunner } : {}),
            existingProbe: probe,
          });

          yield* stopInternal(null);
          const defaultTarget = `http://127.0.0.1:${serverConfig.port}`;
          yield* startSshRelay(sshPath, effectiveConfig, defaultTarget);
          const status = yield* buildStatus();

          return {
            probe,
            provision,
            status,
            sshKeyAuthorized,
          } satisfies SshRelayOneClickResult;
        }),
      );
    }),
    korusCloudConnect: Effect.fn("QuickTunnelService.korusCloudConnect")(function* (
      input: KorusCloudConnectInput,
    ) {
      yield* Ref.set(manualControlRef, true);
      return yield* lock.withPermit(
        Effect.gen(function* () {
          const cloudOrigin = normalizeKorusCloudOrigin(input.cloudUrl);
          if (!cloudOrigin) {
            return yield* new QuickTunnelError({
              operation: "korusCloudConnect",
              detail:
                "Korus Cloud URL must be a valid HTTPS origin (or loopback HTTP for local testing).",
            });
          }

          const session = yield* authenticateKorusCloud({
            cloudOrigin,
            mode: input.mode ?? "login",
            email: input.email,
            password: input.password,
            ...(input.displayName ? { displayName: input.displayName } : {}),
            ...(input.inviteCode ? { inviteCode: input.inviteCode } : {}),
          });

          const previousConfig = yield* loadKorusCloudConfig();
          const nowMillis = DateTime.toEpochMillis(yield* DateTime.now);
          yield* Ref.set(accessTokenRef, { token: session.accessToken, obtainedAt: nowMillis });
          const generatedId = random
            ? yield* random.uuidV4().pipe(Effect.orElseSucceed(() => `env-${nowMillis}`))
            : `env-${nowMillis}`;
          const environmentId =
            previousConfig?.cloudUrl === cloudOrigin
              ? previousConfig.environmentId
              : `env_${generatedId.replace(/-/g, "")}`;
          const label = input.label?.trim() || previousConfig?.label || "Korus Desktop";

          const linked = yield* linkKorusCloudEnvironment({
            cloudOrigin,
            accessToken: session.accessToken,
            environmentId,
            label,
            publicKey: `korus-env:${environmentId}`,
          });

          const savedConfig: KorusCloudConfig = {
            cloudUrl: cloudOrigin,
            email: session.email,
            environmentId: linked.environmentId,
            label: linked.label,
            slug: linked.slug,
            publicUrl: linked.publicUrl,
            tunnelWsUrl: linked.tunnelWsUrl,
          };
          yield* saveKorusCloudConfig(savedConfig);
          yield* saveKorusCloudRefreshToken(session.refreshToken);

          if (input.autoStart !== false) {
            yield* stopInternal(null);
            const defaultTarget = `http://127.0.0.1:${serverConfig.port}`;
            yield* startKorusCloud(savedConfig, linked.tunnelToken, defaultTarget);
          }

          return yield* buildStatus();
        }),
      );
    }),
    korusCloudDisconnect: Effect.gen(function* () {
      yield* Ref.set(manualControlRef, true);
      return yield* lock.withPermit(
        Effect.gen(function* () {
          const current = yield* Ref.get(stateRef);
          if (current.activeProvider === "korus-cloud") {
            yield* stopInternal(null);
          }
          const savedConfig = yield* loadKorusCloudConfig();
          if (savedConfig) {
            yield* withFreshKorusCloudAccess(savedConfig, (accessToken) =>
              unlinkKorusCloudEnvironment({
                cloudOrigin: savedConfig.cloudUrl,
                accessToken,
                environmentId: savedConfig.environmentId,
              }),
            ).pipe(Effect.ignore);
          }
          yield* Ref.set(accessTokenRef, null);
          yield* Ref.update(approvalWatchRef, (current) => ({
            epoch: current.epoch + 1,
            requests: [],
          }));
          yield* saveKorusCloudConfig(null);
          yield* saveKorusCloudRefreshToken(null);
          return yield* buildStatus();
        }),
      );
    }).pipe(Effect.withSpan("QuickTunnelService.korusCloudDisconnect")),
    korusCloudPrepareDeviceApproval: Effect.fn(
      "QuickTunnelService.korusCloudPrepareDeviceApproval",
    )(function* (requestId: string) {
      const config = yield* loadKorusCloudConfig();
      if (!config) {
        return yield* new QuickTunnelError({
          operation: "korusDeviceApprovals",
          detail: "Korus Cloud is not configured yet. Connect your Korus Cloud server first.",
        });
      }
      const detail = yield* withFreshKorusCloudAccess(config, (accessToken) =>
        getKorusDeviceApproval({
          cloudOrigin: config.cloudUrl,
          accessToken,
          environmentId: config.environmentId,
          requestId,
        }),
      );
      if (detail.status !== "pending") {
        return yield* new QuickTunnelError({
          operation: "korusDeviceApprovals",
          detail: "That device approval is no longer pending.",
        });
      }
      return detail;
    }),
    korusCloudFinishDeviceApproval: Effect.fn("QuickTunnelService.korusCloudFinishDeviceApproval")(
      function* (input: {
        readonly requestId: string;
        readonly decision: "approve" | "deny";
        readonly sealedCredential?: string;
      }) {
        const config = yield* loadKorusCloudConfig();
        if (!config) {
          return yield* new QuickTunnelError({
            operation: "korusDeviceApprovals",
            detail: "Korus Cloud is not configured yet. Connect your Korus Cloud server first.",
          });
        }
        yield* withFreshKorusCloudAccess(config, (accessToken) =>
          decideKorusDeviceApproval({
            cloudOrigin: config.cloudUrl,
            accessToken,
            environmentId: config.environmentId,
            requestId: input.requestId,
            decision: input.decision,
            ...(input.sealedCredential ? { sealedCredential: input.sealedCredential } : {}),
          }),
        );
        yield* Ref.update(approvalWatchRef, (current) => ({
          epoch: current.epoch,
          requests: current.requests.filter((request) => request.requestId !== input.requestId),
        }));
        return yield* buildStatus();
      },
    ),
    reportKorusCloudActivity: Effect.fn("QuickTunnelService.reportKorusCloudActivity")(function* (
      input: KorusCloudActivityReport,
    ) {
      const config = yield* loadKorusCloudConfig();
      if (!config) return;
      yield* withFreshKorusCloudAccess(config, (accessToken) =>
        postKorusCloudActivity({
          cloudOrigin: config.cloudUrl,
          accessToken,
          environmentId: config.environmentId,
          encryptedPayload: input.encryptedPayload,
          title: input.title,
          body: input.body,
          localEnvironmentId: input.localEnvironmentId,
          threadId: input.threadId,
          deepLink: input.deepLink,
        }),
      );
    }),
  } satisfies QuickTunnelServiceShape;
});

export const layer = Layer.effect(QuickTunnelService, make);
