import {
  QuickTunnelError,
  type QuickTunnelProvider,
  type QuickTunnelProviderAvailability,
  type QuickTunnelStartInput,
  type QuickTunnelStatus,
  type RelayClientInstallProgressStage,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Ref from "effect/Ref";
import * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import * as HostProcess from "@t3tools/shared/HostProcess";
import * as RelayClient from "@t3tools/shared/relayClient";
import * as ServerConfig from "../config.ts";

const CLOUDFLARE_URL_PATTERN = /https:\/\/[a-z0-9-]+\.trycloudflare\.com\b/i;
const STARTUP_WAIT_TIMEOUT = "15 seconds";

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

export interface QuickTunnelServiceShape {
  readonly getStatus: Effect.Effect<QuickTunnelStatus, QuickTunnelError>;
  readonly start: (
    input: QuickTunnelStartInput,
  ) => Effect.Effect<QuickTunnelStatus, QuickTunnelError>;
  readonly stop: Effect.Effect<QuickTunnelStatus, QuickTunnelError>;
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

export const make = Effect.gen(function* () {
  const serverConfig = yield* ServerConfig.ServerConfig;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const platform = yield* HostProcess.Platform;
  const hostEnv = yield* HostProcess.Environment;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const relayClient = Option.getOrUndefined(yield* Effect.serviceOption(RelayClient.RelayClient));
  const lock = yield* Semaphore.make(1);
  const stateRef = yield* Ref.make<RuntimeTunnelState>(EMPTY_RUNTIME_STATE);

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

    const providers: ReadonlyArray<QuickTunnelProviderAvailability> = [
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
    ];

    return { cloudflaredPath, cloudflaredAutoInstallSupported, tailscalePath, providers };
  });

  const buildStatus = Effect.fn("QuickTunnel.buildStatus")(function* () {
    const runtime = yield* Ref.get(stateRef);
    const { providers } = yield* probeProviders();
    return {
      state: runtime.state,
      activeProvider: runtime.activeProvider,
      publicUrl: runtime.publicUrl,
      targetUrl: runtime.targetUrl,
      startedAt: runtime.startedAt,
      lastError: runtime.lastError,
      installStage: runtime.installStage,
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

    yield* child.exitCode.pipe(
      Effect.flatMap((code) =>
        Effect.gen(function* () {
          const tail = (yield* Ref.get(logTailRef)).join("").trim();
          const detail =
            code === 0
              ? null
              : tail
                ? `cloudflared exited (${code}): ${tail.slice(-240)}`
                : `cloudflared exited with code ${code}.`;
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
        }),
      ),
      Effect.ignore,
      Effect.forkIn(tunnelScope),
    );

    yield* Deferred.await(urlDeferred).pipe(Effect.timeoutOption(STARTUP_WAIT_TIMEOUT));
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

  return {
    getStatus: buildStatus(),
    start: Effect.fn("QuickTunnelService.start")(function* (input: QuickTunnelStartInput) {
      return yield* lock.withPermit(
        Effect.gen(function* () {
          yield* stopInternal(null);
          const { cloudflaredPath, cloudflaredAutoInstallSupported, tailscalePath } =
            yield* probeProviders();
          const defaultTarget = `http://127.0.0.1:${serverConfig.port}`;
          const targetUrl = input.targetUrl ?? defaultTarget;

          if (input.provider === "cloudflared") {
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
          } else {
            if (!tailscalePath) {
              return yield* new QuickTunnelError({
                operation: "start",
                detail: "`tailscale` CLI was not found on this machine.",
              });
            }
            yield* startTailscaleFunnel(tailscalePath, targetUrl);
          }

          return yield* buildStatus();
        }),
      );
    }),
    stop: lock.withPermit(
      Effect.gen(function* () {
        yield* stopInternal(null);
        return yield* buildStatus();
      }),
    ),
  } satisfies QuickTunnelServiceShape;
});

export const layer = Layer.effect(QuickTunnelService, make);
