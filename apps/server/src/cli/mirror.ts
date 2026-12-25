import {
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  AuthTerminalOperateScope,
  AuthTerminalReadScope,
  CommandId,
  DEFAULT_PROVIDER_INTERACTION_MODE,
  DEFAULT_RUNTIME_MODE,
  DEFAULT_TERMINAL_ID,
  EnvironmentHttpApi,
  ORCHESTRATION_PROTOCOL_QUERY_PARAM,
  ORCHESTRATION_PROTOCOL_VERSION_TEXT,
  ORCHESTRATION_V2_WS_METHODS,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ThreadId,
  TrimmedNonEmptyString,
  WS_METHODS,
  WsRpcGroup,
  chunkTerminalWrite,
  type ModelSelection,
  type Project,
  type ServerConfig as ContractServerConfig,
  type TerminalAttachStreamEvent,
} from "@t3tools/contracts";
import * as NodeSocket from "@effect/platform-node/NodeSocket";
import * as Console from "effect/Console";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Redacted from "effect/Redacted";
import * as References from "effect/References";
import * as Runtime from "effect/Runtime";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { Argument, Command, Flag, GlobalFlag } from "effect/cli";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpApiClient from "effect/http-api/HttpApiClient";
import * as RpcClient from "effect/rpc/RpcClient";
import * as RpcSerialization from "effect/rpc/RpcSerialization";
import * as Socket from "effect/socket/Socket";

import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import * as ServerConfig from "../config.ts";
import { readLiveServerRuntimeState } from "../serverRuntimeState.ts";
import { baseDirFlag, resolveCliAuthConfig } from "./config.ts";

const MIRROR_SUBCOMMANDS = new Set(["claude", "codex", "mirror"]);
const VALUE_FLAGS_WITH_MAP: Readonly<Record<string, string>> = {
  "--base-dir": "--base-dir",
  "--home-dir": "--base-dir",
  "--project": "--project",
  "--thread": "--thread",
  "--title": "--title",
};

const safeWebSocketConstructor = Layer.effect(
  Socket.WebSocketConstructor,
  Effect.gen(function* () {
    const make = yield* Socket.WebSocketConstructor;
    return (url, options) => {
      const socket = make(url, options);
      socket.addEventListener("error", () => undefined);
      return socket;
    };
  }),
).pipe(Layer.provide(NodeSocket.layerWebSocketConstructor));

export class MirrorServerNotRunningError extends Schema.TaggedError<MirrorServerNotRunningError>()(
  "MirrorServerNotRunningError",
  { baseDir: Schema.String },
) {
  override readonly [Runtime.errorReported] = false;
  override get message(): string {
    return `No running Korus server uses ${this.baseDir}. Start Korus Desktop or run \`t3 serve\` first.`;
  }
}

export class MirrorSessionError extends Schema.TaggedError<MirrorSessionError>()(
  "MirrorSessionError",
  { detail: Schema.String, cause: Schema.optional(Schema.Defect()) },
) {
  override readonly [Runtime.errorReported] = false;
  override get message(): string {
    return this.detail;
  }
}

const isMirrorServerNotRunningError = Schema.is(MirrorServerNotRunningError);
const isMirrorSessionError = Schema.is(MirrorSessionError);

export interface MirrorLaunchSpec {
  readonly command: string;
  readonly args: ReadonlyArray<string>;
  readonly providerHint: ProviderDriverKind | null;
  readonly defaultTitle: string;
}

/**
 * Separates Korus CLI flags (`--project`, `--thread`, `--title`, `--base-dir`/`--home-dir`)
 * from unknown agent flags and places agent arguments after `--` so `xcode claude --resume` works
 * without forcing users to type `--`.
 */
export function partitionMirrorArgv(argv: ReadonlyArray<string>): ReadonlyArray<string> {
  const subcommand = argv[0];
  if (subcommand === undefined || !MIRROR_SUBCOMMANDS.has(subcommand)) {
    return argv;
  }
  const rest = argv.slice(1);
  if (rest.includes("--help") || rest.includes("-h")) {
    const doubleDash = rest.indexOf("--");
    if (doubleDash === -1 || rest.indexOf("--help") < doubleDash || rest.indexOf("-h") < doubleDash) {
      return argv;
    }
  }

  const xcodeFlags: string[] = [];
  const passthrough: string[] = [];
  let commandToken: string | null = subcommand === "mirror" ? null : subcommand;
  let seenDoubleDash = false;

  for (let index = 0; index < rest.length; index += 1) {
    const token = rest[index];
    if (token === undefined) continue;
    if (seenDoubleDash) {
      if (subcommand === "mirror" && commandToken === null && !token.startsWith("-")) {
        commandToken = token;
      } else {
        passthrough.push(token);
      }
      continue;
    }
    if (token === "--") {
      seenDoubleDash = true;
      continue;
    }

    const eqIndex = token.indexOf("=");
    if (eqIndex > 0) {
      const flagName = token.slice(0, eqIndex);
      const mapped = VALUE_FLAGS_WITH_MAP[flagName];
      if (mapped !== undefined) {
        xcodeFlags.push(`${mapped}${token.slice(eqIndex)}`);
        continue;
      }
    }

    const mapped = VALUE_FLAGS_WITH_MAP[token];
    if (mapped !== undefined) {
      const next = rest[index + 1];
      if (next !== undefined) {
        xcodeFlags.push(mapped, next);
        index += 1;
        continue;
      }
    }

    if (subcommand === "mirror" && commandToken === null && !token.startsWith("-")) {
      commandToken = token;
      continue;
    }

    passthrough.push(token);
  }

  const normalized: string[] = [subcommand, ...xcodeFlags];
  if (subcommand === "mirror" && commandToken !== null) {
    normalized.push(commandToken);
  }
  if (passthrough.length > 0) {
    normalized.push("--", ...passthrough);
  }
  return normalized;
}

function directoryDisplayName(cwd: string): string {
  const trimmed = cwd.replace(/[\\/]+$/, "");
  const segments = trimmed.split(/[\\/]/).filter(Boolean);
  return segments.at(-1) ?? trimmed;
}

export function buildMirrorLaunchSpec(input: {
  readonly agent: "claude" | "codex" | "custom";
  readonly command?: string | undefined;
  readonly passthroughArgs: ReadonlyArray<string>;
  readonly cwd: string;
}): MirrorLaunchSpec {
  const dir = directoryDisplayName(input.cwd);
  if (input.agent === "claude") {
    return {
      command: "claude",
      args: input.passthroughArgs,
      providerHint: ProviderDriverKind.make("claudeAgent"),
      defaultTitle: `CLI · Claude Code (${dir})`,
    };
  }
  if (input.agent === "codex") {
    return {
      command: "codex",
      args: input.passthroughArgs,
      providerHint: ProviderDriverKind.make("codex"),
      defaultTitle: `CLI · Codex (${dir})`,
    };
  }
  const command = input.command?.trim() || "claude";
  const baseCommand = directoryDisplayName(command);
  return {
    command,
    args: input.passthroughArgs,
    providerHint:
      baseCommand === "claude"
        ? ProviderDriverKind.make("claudeAgent")
        : baseCommand === "codex"
          ? ProviderDriverKind.make("codex")
          : null,
    defaultTitle: `CLI · ${baseCommand} (${dir})`,
  };
}

export function buildMirrorWsUrl(input: {
  readonly origin: string;
  readonly wsTicket: string;
}): string {
  const url = new URL(input.origin);
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  url.pathname = "/ws";
  url.search = "";
  url.searchParams.set("wsTicket", input.wsTicket);
  url.searchParams.set(ORCHESTRATION_PROTOCOL_QUERY_PARAM, ORCHESTRATION_PROTOCOL_VERSION_TEXT);
  return url.toString();
}

function normalizePosixLikePath(value: string): string {
  const stripped = value.replace(/[\\/]+$/, "");
  return stripped.length === 0 ? "/" : stripped;
}

function pathCoversTarget(candidateRoot: string, targetPath: string): number {
  const root = normalizePosixLikePath(candidateRoot);
  const target = normalizePosixLikePath(targetPath);
  if (root === target) return root.length + 1000;
  const prefix = root === "/" ? "/" : `${root}/`;
  return target.startsWith(prefix) ? root.length : -1;
}

export function selectProjectForCwd(
  projects: ReadonlyArray<Project>,
  cwd: string,
  explicitProject?: string | undefined,
): Project | null {
  const active = projects.filter(
    (project) => project.deletedAt === null && (project.archivedAt ?? null) === null,
  );
  const explicit = explicitProject?.trim();
  if (explicit) {
    const byId = active.find((project) => project.id === explicit);
    if (byId) return byId;
    const normalizedExplicit = normalizePosixLikePath(explicit);
    const byRoot = active.find(
      (project) => normalizePosixLikePath(project.workspaceRoot) === normalizedExplicit,
    );
    if (byRoot) return byRoot;
    return null;
  }

  let bestProject: Project | null = null;
  let bestScore = -1;
  for (const project of active) {
    const roots = [
      project.workspaceRoot,
      ...(project.trackedFolders?.map((folder) => folder.path) ?? []),
    ];
    for (const candidate of roots) {
      const score = pathCoversTarget(candidate, cwd);
      if (score > bestScore) {
        bestScore = score;
        bestProject = project;
      }
    }
  }
  return bestProject;
}

export function selectMirrorModelSelection(
  serverConfig: Pick<ContractServerConfig, "providers">,
  providerHint: ProviderDriverKind | null,
): ModelSelection {
  const enabledProviders = serverConfig.providers.filter((provider) => provider.enabled);
  const preferred =
    (providerHint
      ? enabledProviders.find(
          (provider) => provider.driver === providerHint && provider.models.length > 0,
        )
      : undefined) ??
    (providerHint
      ? enabledProviders.find((provider) => provider.driver === providerHint)
      : undefined) ??
    enabledProviders.find((provider) => provider.models.length > 0) ??
    enabledProviders[0] ??
    serverConfig.providers.find((provider) => provider.models.length > 0) ??
    serverConfig.providers[0];

  if (preferred) {
    const model =
      preferred.models.find((entry) => entry.isDefault) ??
      preferred.models[0];
    if (model) {
      return {
        instanceId: preferred.instanceId,
        model: model.slug,
      };
    }
    return {
      instanceId: preferred.instanceId,
      model: TrimmedNonEmptyString.make(
        preferred.driver === "claudeAgent" ? "claude-sonnet-4-6" : "gpt-5.4",
      ),
    };
  }

  return {
    instanceId: ProviderInstanceId.make(providerHint ?? "codex"),
    model: TrimmedNonEmptyString.make(
      providerHint === "claudeAgent" ? "claude-sonnet-4-6" : "gpt-5.4",
    ),
  };
}

function getTerminalDimensions(): { readonly cols: number; readonly rows: number } {
  const cols =
    typeof process.stdout.columns === "number" && Number.isFinite(process.stdout.columns)
      ? Math.min(1000, Math.max(20, Math.floor(process.stdout.columns)))
      : 120;
  const rows =
    typeof process.stdout.rows === "number" && Number.isFinite(process.stdout.rows)
      ? Math.min(500, Math.max(8, Math.floor(process.stdout.rows)))
      : 36;
  return { cols, rows };
}

const nextUuid = SecureRandom.SecureRandom.pipe(Effect.flatMap((random) => random.uuidV4()));

const projectFlag = Flag.String("project").pipe(
  Flag.withDescription("Project id or workspace root path (defaults to matching current directory)."),
  Flag.optional,
);
const threadFlag = Flag.String("thread").pipe(
  Flag.withDescription("Existing Korus thread id to attach or host the mirrored terminal."),
  Flag.optional,
);
const titleFlag = Flag.String("title").pipe(
  Flag.withDescription("Custom thread title when creating a new mirrored thread."),
  Flag.optional,
);

const runMirrorCommand = Effect.fn("cli.mirror")(function* (input: {
  readonly agent: "claude" | "codex" | "custom";
  readonly command?: string | undefined;
  readonly args: ReadonlyArray<string>;
  readonly baseDir: Option.Option<string>;
  readonly project: Option.Option<string>;
  readonly thread: Option.Option<string>;
  readonly title: Option.Option<string>;
}) {
  const path = yield* Path.Path;
  const cwd = path.resolve(process.cwd());
  const spec = buildMirrorLaunchSpec({
    agent: input.agent,
    command: input.command,
    passthroughArgs: input.args,
    cwd,
  });

  const logLevel = yield* GlobalFlag.LogLevel;
  const config = yield* resolveCliAuthConfig({ baseDir: input.baseDir }, logLevel, {
    quietLogs: true,
  });

  return yield* Effect.gen(function* () {
    const runtimeState = yield* readLiveServerRuntimeState(config.serverRuntimeStatePath);
    if (Option.isNone(runtimeState)) {
      return yield* new MirrorServerNotRunningError({ baseDir: config.baseDir });
    }
    const origin = runtimeState.value.origin;

    const environmentAuth = yield* EnvironmentAuth.EnvironmentAuth;
    const issued = yield* Effect.acquireRelease(
      environmentAuth.issueSession({
        scopes: [
          AuthOrchestrationReadScope,
          AuthOrchestrationOperateScope,
          AuthTerminalReadScope,
          AuthTerminalOperateScope,
        ],
        subject: "cli-mirror",
        label: `xcode ${spec.command}`,
        ttl: Duration.hours(24),
      }),
      (session) =>
        environmentAuth.revokeSession(session.sessionId).pipe(Effect.ignore({ log: true })),
    );

    const ticketResult = yield* environmentAuth.issueWebSocketTicket(
      { sessionId: issued.sessionId },
      { use: "rpc" },
    );
    const wsUrl = buildMirrorWsUrl({
      origin,
      wsTicket: Redacted.value(ticketResult.ticket),
    });

    const httpClient = yield* HttpApiClient.make(EnvironmentHttpApi, {
      baseUrl: origin,
      transformClient: HttpClient.mapRequest(HttpClientRequest.bearerToken(issued.token)),
    });

    const projectSnapshot = yield* httpClient.projects
      .snapshot({ headers: {} })
      .pipe(
        Effect.mapError(
          (cause) =>
            new MirrorSessionError({
              detail: `Could not fetch Korus projects from ${origin}.`,
              cause,
            }),
        ),
      );

    let project = selectProjectForCwd(
      projectSnapshot.projects,
      cwd,
      Option.getOrUndefined(input.project),
    );
    if (project === null && Option.isSome(input.project)) {
      return yield* new MirrorSessionError({
        detail: `No active Korus project matches '${input.project.value}'.`,
      });
    }
    if (project === null) {
      const projectTitle = TrimmedNonEmptyString.make(directoryDisplayName(cwd) || cwd);
      const commandUuid = yield* nextUuid;
      const projectUuid = yield* nextUuid;
      project = yield* httpClient.projects
        .mutate({
          headers: {},
          payload: {
            type: "project.create",
            commandId: CommandId.make(commandUuid),
            projectId: ProjectId.make(projectUuid),
            title: projectTitle,
            workspaceRoot: TrimmedNonEmptyString.make(cwd),
          },
        })
        .pipe(
          Effect.mapError(
            (cause) =>
              new MirrorSessionError({
                detail: `Could not register project for ${cwd}.`,
                cause,
              }),
          ),
        );
    }

    const layerRpcProtocol = Layer.effect(
      RpcClient.Protocol,
      RpcClient.makeProtocolSocket({
        pingInterval: Duration.seconds(10),
        pingTimeout: Duration.seconds(30),
        retryTransientErrors: false,
        retryPolicy: Schedule.recurs(0),
      }),
    ).pipe(
      Layer.provide(Layer.mergeAll(Socket.layerWebSocket(wsUrl), RpcSerialization.layerJson)),
      Layer.provide(safeWebSocketConstructor),
    );

    const rpcProgram = Effect.gen(function* () {
      const rpcClient = yield* RpcClient.make(WsRpcGroup);
      const serverConfig = yield* rpcClient[WS_METHODS.serverGetConfig]({});

      const threadTitle = TrimmedNonEmptyString.make(
        Option.getOrUndefined(input.title)?.trim() || spec.defaultTitle,
      );
      const threadId = Option.isSome(input.thread)
        ? ThreadId.make(input.thread.value)
        : ThreadId.make(yield* nextUuid);

      if (Option.isNone(input.thread)) {
        const modelSelection = selectMirrorModelSelection(serverConfig, spec.providerHint);
        const createCommandUuid = yield* nextUuid;
        yield* rpcClient[ORCHESTRATION_V2_WS_METHODS.dispatchCommand]({
          type: "thread.create",
          createdBy: "user",
          creationSource: "server",
          commandId: CommandId.make(createCommandUuid),
          threadId,
          projectId: project.id,
          title: threadTitle,
          modelSelection,
          runtimeMode: DEFAULT_RUNTIME_MODE,
          interactionMode: DEFAULT_PROVIDER_INTERACTION_MODE,
          branch: null,
          worktreePath: null,
        });
      }

      const initialSize = getTerminalDimensions();
      const context = yield* Effect.context<never>();
      const runFork = Effect.runForkWith(context);
      const doneDeferred = yield* Deferred.make<void>();
      let detachedByUser = false;

      process.stderr.write(
        `[xcode] Mirroring \`${spec.command}\` in "${threadTitle}" (thread ${threadId}). Open Korus Desktop/Web/Mobile to interact live. Press Ctrl+] to detach.\n`,
      );

      yield* Effect.acquireRelease(
        Effect.sync(() => {
          const stdin = process.stdin;
          const wasRaw = Boolean(stdin.isTTY && stdin.isRaw);
          if (stdin.isTTY) {
            stdin.setRawMode(true);
            stdin.resume();
          }

          const writeChunk = (data: string) => {
            for (const chunk of chunkTerminalWrite(data)) {
              runFork(
                rpcClient[WS_METHODS.terminalWrite]({
                  threadId,
                  terminalId: DEFAULT_TERMINAL_ID,
                  data: chunk,
                }).pipe(Effect.ignore),
              );
            }
          };

          const onStdinData = (chunk: Buffer | string) => {
            const text = typeof chunk === "string" ? chunk : chunk.toString("utf8");
            const detachIndex = text.indexOf("\x1d");
            if (detachIndex !== -1) {
              const before = text.slice(0, detachIndex);
              if (before.length > 0) writeChunk(before);
              detachedByUser = true;
              runFork(Deferred.succeed(doneDeferred, undefined).pipe(Effect.asVoid));
              return;
            }
            if (text.length > 0) {
              writeChunk(text);
            }
          };

          const onStdoutResize = () => {
            const size = getTerminalDimensions();
            runFork(
              rpcClient[WS_METHODS.terminalResize]({
                threadId,
                terminalId: DEFAULT_TERMINAL_ID,
                cols: size.cols,
                rows: size.rows,
              }).pipe(Effect.ignore),
            );
          };

          const onSigInt = () => {
            writeChunk("\x03");
          };
          const onSigTerm = () => {
            runFork(Deferred.succeed(doneDeferred, undefined).pipe(Effect.asVoid));
          };

          stdin.on("data", onStdinData);
          process.stdout.on("resize", onStdoutResize);
          process.on("SIGINT", onSigInt);
          process.on("SIGTERM", onSigTerm);

          return () => {
            stdin.off("data", onStdinData);
            process.stdout.off("resize", onStdoutResize);
            process.off("SIGINT", onSigInt);
            process.off("SIGTERM", onSigTerm);
            if (stdin.isTTY) {
              stdin.setRawMode(wasRaw);
              stdin.pause();
            }
          };
        }),
        (cleanup) => Effect.sync(cleanup),
      );

      const handleStreamEvent = (event: TerminalAttachStreamEvent) =>
        Effect.sync(() => {
          switch (event.type) {
            case "snapshot":
              if (event.snapshot.history.length > 0) {
                process.stdout.write(event.snapshot.history);
              }
              return false;
            case "output":
              if (event.data.length > 0) {
                process.stdout.write(event.data);
              }
              return false;
            case "exited":
              process.exitCode = event.exitCode ?? 0;
              return true;
            case "closed":
              return true;
            case "error":
              process.stderr.write(`\n[xcode] Terminal error: ${event.message}\n`);
              process.exitCode = 1;
              return true;
            case "cleared":
            case "restarted":
            case "activity":
              return false;
          }
        });

      const streamFiber = yield* rpcClient[WS_METHODS.terminalAttach]({
        threadId,
        terminalId: DEFAULT_TERMINAL_ID,
        cwd,
        cols: initialSize.cols,
        rows: initialSize.rows,
        command: spec.command,
        ...(spec.args.length > 0 ? { args: [...spec.args] } : {}),
        restartIfNotRunning: true,
      }).pipe(
        Stream.takeUntilEffect(handleStreamEvent),
        Stream.runDrain,
        Effect.ensuring(Deferred.succeed(doneDeferred, undefined).pipe(Effect.ignore)),
        Effect.forkScoped,
      );

      yield* Deferred.await(doneDeferred);
      yield* Fiber.interrupt(streamFiber).pipe(Effect.ignore);
      if (detachedByUser) {
        yield* Console.error(
          `\n[xcode] Detached from terminal. Session stays running in Korus thread ${threadId}.`,
        );
      }
    }).pipe(
      Effect.scoped,
      Effect.provide(layerRpcProtocol),
      Effect.mapError((cause) =>
        isMirrorSessionError(cause) || isMirrorServerNotRunningError(cause)
          ? cause
          : new MirrorSessionError({
              detail: `Terminal mirror session failed: ${String(cause)}`,
              cause,
            }),
      ),
    );

    return yield* rpcProgram;
  }).pipe(
    Effect.scoped,
    Effect.provideService(References.MinimumLogLevel, "Error"),
    Effect.provide(
      Layer.mergeAll(EnvironmentAuth.layerRuntime, FetchHttpClient.layer).pipe(
        Layer.provideMerge(ServerConfig.layer(config)),
        Layer.provide(Layer.succeed(References.MinimumLogLevel, "Error")),
      ),
    ),
  );
});

export const claudeCommand = Command.make("claude", {
  baseDir: baseDirFlag,
  project: projectFlag,
  thread: threadFlag,
  title: titleFlag,
  args: Argument.String("args").pipe(
    Argument.withDescription("Arguments forwarded to Claude Code CLI."),
    Argument.variadic(),
  ),
}).pipe(
  Command.withDescription(
    "Run Claude Code in this terminal while mirroring it live to Korus Desktop, Web, and Mobile.",
  ),
  Command.withHandler((flags) =>
    runMirrorCommand({
      agent: "claude",
      args: flags.args,
      baseDir: flags.baseDir,
      project: flags.project,
      thread: flags.thread,
      title: flags.title,
    }),
  ),
);

export const codexCommand = Command.make("codex", {
  baseDir: baseDirFlag,
  project: projectFlag,
  thread: threadFlag,
  title: titleFlag,
  args: Argument.String("args").pipe(
    Argument.withDescription("Arguments forwarded to Codex CLI."),
    Argument.variadic(),
  ),
}).pipe(
  Command.withDescription(
    "Run Codex CLI in this terminal while mirroring it live to Korus Desktop, Web, and Mobile.",
  ),
  Command.withHandler((flags) =>
    runMirrorCommand({
      agent: "codex",
      args: flags.args,
      baseDir: flags.baseDir,
      project: flags.project,
      thread: flags.thread,
      title: flags.title,
    }),
  ),
);

export const mirrorCommand = Command.make("mirror", {
  baseDir: baseDirFlag,
  project: projectFlag,
  thread: threadFlag,
  title: titleFlag,
  command: Argument.String("command").pipe(
    Argument.withDescription("Interactive CLI executable to spawn and mirror in Korus."),
  ),
  args: Argument.String("args").pipe(
    Argument.withDescription("Arguments forwarded to the spawned CLI."),
    Argument.variadic(),
  ),
}).pipe(
  Command.withDescription(
    "Run any interactive CLI agent in this terminal while mirroring it live to Korus.",
  ),
  Command.withHandler((flags) =>
    runMirrorCommand({
      agent: "custom",
      command: flags.command,
      args: flags.args,
      baseDir: flags.baseDir,
      project: flags.project,
      thread: flags.thread,
      title: flags.title,
    }),
  ),
);
