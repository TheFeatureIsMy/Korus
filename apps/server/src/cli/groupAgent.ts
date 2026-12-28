import {
  GROUP_GUEST_ROUTE_PREFIX,
  type GroupApprovalDecision,
  GroupBridgeDispatchEvent,
  GroupBridgeRegisterResult,
  type GroupDiffSummary,
  GroupParticipantHandle,
} from "@t3tools/contracts";
import { parseGroupInviteUrl, type ParsedGroupInviteUrl } from "@t3tools/shared/groupInviteUrl";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Console from "effect/Console";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { Argument, Command, Flag } from "effect/cli";
import * as Sse from "effect/encoding/Sse";
import { FetchHttpClient, HttpClient, HttpClientRequest, HttpClientResponse } from "effect/http";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as NodeReadlinePromises from "node:readline/promises";

export { parseGroupInviteUrl, type ParsedGroupInviteUrl };

export class InvalidGroupInviteUrlError extends Schema.TaggedError<InvalidGroupInviteUrlError>()(
  "InvalidGroupInviteUrlError",
  { detail: Schema.String },
) {
  override get message(): string {
    return this.detail;
  }
}

export class GroupBridgeCliError extends Schema.TaggedError<GroupBridgeCliError>()(
  "GroupBridgeCliError",
  { detail: Schema.String, cause: Schema.optional(Schema.Defect()) },
) {
  override get message(): string {
    return this.detail;
  }
}

const EXECUTOR_KINDS = ["claude", "codex", "shell", "echo"] as const;
type ExecutorKind = (typeof EXECUTOR_KINDS)[number];
const isExecutorKind = (value: string): value is ExecutorKind =>
  (EXECUTOR_KINDS as ReadonlyArray<string>).includes(value);
const ExecutorKindSchema = Schema.String.pipe(
  Schema.refine(isExecutorKind, {
    expected: "one of: claude, codex, shell, echo",
  }),
);

const decodeRegisterResult = Schema.decodeUnknownEffect(GroupBridgeRegisterResult);
const decodeDispatchEvent = Schema.decodeUnknownOption(
  Schema.fromJsonString(GroupBridgeDispatchEvent),
);

const askTerminalApproval = Effect.fn("groupAgent.askTerminalApproval")(function* (
  senderLabel: string,
  senderHandle: string,
  text: string,
) {
  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    yield* Console.error(
      "[declined] Interactive TTY unavailable for approval. Pass --auto-approve explicitly to allow unattended execution.",
    );
    return false;
  }
  return yield* Effect.tryPromise({
    try: async () => {
      const rl = NodeReadlinePromises.createInterface({
        input: process.stdin,
        output: process.stdout,
      });
      try {
        const preview = text.length > 240 ? `${text.slice(0, 240)}…` : text;
        const answer = await rl.question(
          `\n[Approval] Allow task from ${senderLabel} (@${senderHandle})?\n  "${preview}"\nRun locally? [y/N]: `,
        );
        return /^y(es)?$/i.test(answer.trim());
      } finally {
        rl.close();
      }
    },
    catch: () => false,
  }).pipe(Effect.orElseSucceed(() => false));
});

const collectCliDiffSummary = Effect.fn("groupAgent.collectCliDiffSummary")(function* (
  cwd: string,
) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  return yield* Effect.scoped(
    Effect.gen(function* () {
      const child = yield* spawner.spawn(
        ChildProcess.make("git", ["diff", "--numstat", "HEAD"], { cwd, stdin: "ignore" }),
      );
      let stdout = "";
      yield* child.stdout.pipe(
        Stream.decodeText(),
        Stream.runForEach((chunk) =>
          Effect.sync(() => {
            stdout += chunk;
          }),
        ),
      );
      const status = yield* child.exitStatus;
      if (status._tag !== "Exited" || status.code !== 0) return undefined;
      let filesChanged = 0;
      let insertions = 0;
      let deletions = 0;
      const files: Array<string> = [];
      for (const rawLine of stdout.split(/\r?\n/)) {
        const line = rawLine.trim();
        if (!line) continue;
        const parts = line.split("\t");
        if (parts.length < 3) continue;
        const added = Number.parseInt(parts[0] ?? "0", 10);
        const removed = Number.parseInt(parts[1] ?? "0", 10);
        const filePath = parts.slice(2).join("\t").trim();
        if (!filePath) continue;
        filesChanged += 1;
        if (Number.isFinite(added)) insertions += added;
        if (Number.isFinite(removed)) deletions += removed;
        if (files.length < 40) files.push(filePath);
      }
      if (filesChanged === 0) return undefined;
      return { filesChanged, insertions, deletions, files } satisfies GroupDiffSummary;
    }),
  ).pipe(
    Effect.timeout(Duration.seconds(4)),
    Effect.orElseSucceed(() => undefined),
  );
});

const runLocalExecutor = Effect.fn("groupAgent.runLocalExecutor")(function* (input: {
  readonly executor: ExecutorKind;
  readonly cwd: string;
  readonly customCmd: string | undefined;
  readonly sessionId: string | undefined;
  readonly prompt: string;
  readonly incomingText: string;
  readonly senderHandle: string;
  readonly senderLabel: string;
}) {
  if (input.executor === "echo") {
    return `[local-bridge @ ${input.cwd}] Received from @${input.senderHandle}: ${input.incomingText}`;
  }

  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const platform = yield* HostProcess.Platform;
  let command: string;
  let args: ReadonlyArray<string>;
  let envOverrides: Record<string, string> = {};

  if (input.executor === "claude") {
    command = "claude";
    args = input.sessionId
      ? ["--resume", input.sessionId, "-p", input.prompt]
      : ["-p", input.prompt];
  } else if (input.executor === "codex") {
    command = "codex";
    args = ["exec", input.prompt];
  } else {
    const shellCmd = input.customCmd?.trim();
    if (!shellCmd) {
      return yield* new GroupBridgeCliError({
        detail: "--cmd is required when --executor shell is selected.",
      });
    }
    command = platform === "win32" ? "cmd" : "/bin/sh";
    args = platform === "win32" ? ["/c", shellCmd] : ["-c", shellCmd];
    envOverrides = {
      KORUS_GROUP_PROMPT: input.prompt,
      KORUS_GROUP_TEXT: input.incomingText,
      KORUS_GROUP_SENDER: input.senderHandle,
      KORUS_GROUP_SENDER_LABEL: input.senderLabel,
    };
  }

  return yield* Effect.scoped(
    Effect.gen(function* () {
      const child = yield* spawner
        .spawn(
          ChildProcess.make(command, args, {
            cwd: input.cwd,
            stdin: "ignore",
            env: { ...process.env, ...envOverrides },
          }),
        )
        .pipe(
          Effect.mapError(
            (cause) =>
              new GroupBridgeCliError({
                detail: `Failed to spawn local executor "${command}".`,
                cause,
              }),
          ),
        );
      let stdout = "";
      let stderr = "";
      yield* Effect.all(
        [
          child.stdout.pipe(
            Stream.decodeText(),
            Stream.runForEach((chunk) =>
              Effect.sync(() => {
                stdout += chunk;
              }),
            ),
          ),
          child.stderr.pipe(
            Stream.decodeText(),
            Stream.runForEach((chunk) =>
              Effect.sync(() => {
                stderr += chunk;
              }),
            ),
          ),
        ],
        { concurrency: "unbounded" },
      );
      const status = yield* child.exitStatus.pipe(
        Effect.mapError(
          (cause) =>
            new GroupBridgeCliError({
              detail: `Local executor "${command}" failed while waiting for exit.`,
              cause,
            }),
        ),
      );
      if (status._tag === "Signaled") {
        return yield* new GroupBridgeCliError({
          detail: `Local executor "${command}" was terminated by signal ${status.signal}.`,
        });
      }
      if (status.code !== 0) {
        const detail = (stderr || stdout).trim().slice(-400);
        return yield* new GroupBridgeCliError({
          detail: detail
            ? `Local executor "${command}" exited (${status.code}): ${detail}`
            : `Local executor "${command}" exited with code ${status.code}.`,
        });
      }
      return stdout.trim() || stderr.trim() || "(Completed with no output)";
    }),
  );
});

const joinCommand = Command.make("join", {
  inviteUrl: Argument.String("invite-url").pipe(
    Argument.withDescription("Single-group invite URL copied from the group owner."),
  ),
  handle: Flag.String("handle").pipe(
    Flag.withSchema(GroupParticipantHandle),
    Flag.withDescription("Lowercase @handle for your local agent in the group (e.g. alice-local)."),
  ),
  label: Flag.String("label").pipe(
    Flag.withDescription("Display name for your local agent."),
    Flag.optional,
  ),
  cwd: Flag.String("cwd").pipe(
    Flag.withDescription("Local project directory for your agent to operate in."),
    Flag.optional,
  ),
  role: Flag.String("role").pipe(
    Flag.withDescription("Optional role instructions advertised to the group."),
    Flag.optional,
  ),
  owner: Flag.String("owner").pipe(
    Flag.withDescription("Optional owner name shown next to your agent."),
    Flag.optional,
  ),
  executor: Flag.String("executor").pipe(
    Flag.withSchema(ExecutorKindSchema),
    Flag.withDescription("Local executor: claude, codex, shell, or echo."),
    Flag.withDefault("claude" as ExecutorKind),
  ),
  cmd: Flag.String("cmd").pipe(
    Flag.withDescription("Shell command to run when --executor shell is used."),
    Flag.optional,
  ),
  sessionId: Flag.String("session-id").pipe(
    Flag.withDescription("Optional Claude session ID to pass to --resume for multi-turn memory."),
    Flag.optional,
  ),
  approval: Flag.Boolean("approval").pipe(
    Flag.withDescription("Ask for confirmation before each task (terminal or remote owner app)."),
    Flag.withDefault(true),
  ),
  remoteApproval: Flag.Boolean("remote-approval").pipe(
    Flag.withDescription("Send approval requests to your Korus app/browser instead of TTY."),
    Flag.withDefault(false),
  ),
  autoApprove: Flag.Boolean("auto-approve").pipe(
    Flag.withDescription("Skip local terminal confirmation (unsafe for untrusted groups)."),
    Flag.withDefault(false),
  ),
}).pipe(
  Command.withDescription(
    "Attach a local coding agent to a remote Korus collaborative group over a reverse connection.",
  ),
  Command.withHandler((flags) =>
    Effect.gen(function* () {
      const parsed = parseGroupInviteUrl(flags.inviteUrl);
      if (!parsed) {
        return yield* new InvalidGroupInviteUrlError({
          detail:
            "Invalid group invite URL. Expected a URL like https://<host>/group-guest?invite=<id>#token=<secret>.",
        });
      }
      const cwd = Option.getOrElse(flags.cwd, () => process.cwd());
      const label = Option.getOrElse(flags.label, () => flags.handle);
      const rolePrompt = Option.getOrUndefined(flags.role);
      const ownerLabel = Option.getOrUndefined(flags.owner);
      const customCmd = Option.getOrUndefined(flags.cmd);
      const sessionId = Option.getOrUndefined(flags.sessionId);
      const http = yield* HttpClient.HttpClient;

      const registerUrl = `${parsed.baseUrl}${GROUP_GUEST_ROUTE_PREFIX}/bridge/register`;
      const eventsUrl = `${parsed.baseUrl}${GROUP_GUEST_ROUTE_PREFIX}/bridge/events`;
      const resultUrl = `${parsed.baseUrl}${GROUP_GUEST_ROUTE_PREFIX}/bridge/result`;
      const approvalRequestUrl = `${parsed.baseUrl}${GROUP_GUEST_ROUTE_PREFIX}/bridge/approval-request`;

      const registerReq = yield* HttpClientRequest.post(registerUrl).pipe(
        HttpClientRequest.bodyJson({
          inviteId: parsed.inviteId,
          token: parsed.token,
          handle: flags.handle,
          label,
          model: flags.executor,
          ...(rolePrompt !== undefined ? { rolePrompt } : {}),
          cwd,
          ...(ownerLabel !== undefined ? { ownerLabel } : {}),
        }),
        Effect.mapError(
          (cause) =>
            new GroupBridgeCliError({ detail: "Failed to build register request.", cause }),
        ),
      );
      const registerRes = yield* http.execute(registerReq).pipe(
        Effect.flatMap(HttpClientResponse.filterStatusOk),
        Effect.flatMap((res) => res.json),
        Effect.flatMap(decodeRegisterResult),
        Effect.mapError(
          (cause) =>
            new GroupBridgeCliError({
              detail: `Could not register local agent @${flags.handle} at ${parsed.baseUrl}. Check that the invite is active and allows agent bridging.`,
              cause,
            }),
        ),
      );

      yield* Console.log(
        `Registered @${registerRes.participant.handle} (${registerRes.participant.label}) in group "${registerRes.groupTitle}" (${registerRes.groupId}).`,
      );
      const requireApproval = flags.approval && !flags.autoApprove;
      yield* Console.log(
        `Working directory: ${cwd} · executor: ${flags.executor}${requireApproval ? " · terminal approval: ON" : " · terminal approval: OFF (--auto-approve)"}`,
      );
      yield* Console.log("Listening for @mentions... Press Ctrl+C to disconnect.\n");

      const postResult = (payload: {
        readonly dispatchId: string;
        readonly text?: string;
        readonly error?: string;
        readonly diffSummary?: GroupDiffSummary;
      }) =>
        HttpClientRequest.post(resultUrl).pipe(
          HttpClientRequest.bearerToken(registerRes.bridgeToken),
          HttpClientRequest.bodyJson(payload),
          Effect.flatMap((req) => http.execute(req)),
          Effect.flatMap(HttpClientResponse.filterStatusOk),
          Effect.asVoid,
        );

      const postRemoteApprovalRequest = (payload: {
        readonly dispatchId: string;
        readonly approvalId: string;
        readonly title: string;
        readonly detail?: string;
      }) =>
        HttpClientRequest.post(approvalRequestUrl).pipe(
          HttpClientRequest.bearerToken(registerRes.bridgeToken),
          HttpClientRequest.bodyJson(payload),
          Effect.flatMap((req) => http.execute(req)),
          Effect.flatMap(HttpClientResponse.filterStatusOk),
          Effect.asVoid,
        );

      const pendingRemoteApprovalsRef = yield* Ref.make<
        ReadonlyMap<string, Deferred.Deferred<GroupApprovalDecision>>
      >(new Map());

      const revokedRef = yield* Ref.make(false);
      while (!(yield* Ref.get(revokedRef))) {
        const streamReq = HttpClientRequest.get(eventsUrl).pipe(
          HttpClientRequest.bearerToken(registerRes.bridgeToken),
          HttpClientRequest.accept("text/event-stream"),
        );

        const attempt = yield* Effect.scoped(
          Effect.gen(function* () {
            const response = yield* http.execute(streamReq);
            if (response.status === 401 || response.status === 403 || response.status === 404) {
              yield* Ref.set(revokedRef, true);
              const body = yield* response.text.pipe(Effect.orElseSucceed(() => ""));
              yield* Console.error(`Bridge rejected (${response.status}): ${body || "revoked"}`);
              return;
            }
            if (response.status < 200 || response.status >= 300) {
              return yield* new GroupBridgeCliError({
                detail: `Unexpected HTTP status ${response.status} from bridge event stream.`,
              });
            }

            yield* response.stream.pipe(
              Stream.decodeText(),
              Stream.pipeThroughChannel(Sse.decode()),
              Stream.runForEach((sseEvent) =>
                Effect.gen(function* () {
                  if (sseEvent._tag !== "Event") return;
                  const decoded = decodeDispatchEvent(sseEvent.data);
                  if (Option.isNone(decoded)) return;
                  const event = decoded.value;
                  if (event.type === "ready") {
                    yield* Console.log(
                      `[connected] @${event.handle} is online in "${event.groupTitle}".`,
                    );
                    return;
                  }
                  if (event.type === "revoked") {
                    yield* Ref.set(revokedRef, true);
                    yield* Console.error(`[revoked] ${event.reason}`);
                    return;
                  }
                  if (event.type === "approval_decision") {
                    const waiter = yield* Ref.modify(pendingRemoteApprovalsRef, (prev) => {
                      const found = prev.get(event.approvalId);
                      if (!found) return [undefined, prev] as const;
                      const next = new Map(prev);
                      next.delete(event.approvalId);
                      return [found, next] as const;
                    });
                    if (waiter) {
                      yield* Deferred.succeed(waiter, event.decision).pipe(Effect.ignore);
                    }
                    return;
                  }

                  const handleDispatch = Effect.gen(function* () {
                    yield* Console.log(
                      `\n[dispatch ${event.dispatchId.slice(-8)}] from ${event.incoming.senderLabel} (@${event.incoming.senderHandle}): ${event.incoming.text}`,
                    );

                    if (requireApproval) {
                      const useRemote =
                        flags.remoteApproval || !process.stdin.isTTY || !process.stdout.isTTY;
                      let approved = false;
                      if (useRemote) {
                        const approvalId = `cli-appr-${event.dispatchId}`;
                        const deferred = yield* Deferred.make<GroupApprovalDecision>();
                        yield* Ref.update(pendingRemoteApprovalsRef, (prev) => {
                          const next = new Map(prev);
                          next.set(approvalId, deferred);
                          return next;
                        });
                        const sentReq = yield* postRemoteApprovalRequest({
                          dispatchId: event.dispatchId,
                          approvalId,
                          title: `Run task from @${event.incoming.senderHandle}`,
                          detail: event.incoming.text.slice(0, 600),
                        }).pipe(Effect.result);
                        if (sentReq._tag === "Success") {
                          yield* Console.log(
                            "[approval] Waiting for owner approval in Korus app (5m timeout)...",
                          );
                          const decision = yield* Deferred.await(deferred).pipe(
                            Effect.timeout(Duration.minutes(5)),
                            Effect.orElseSucceed(() => "decline" as const),
                          );
                          approved = decision === "accept";
                        } else {
                          yield* Console.error(
                            "[declined] Could not deliver remote approval request; failing closed.",
                          );
                          approved = false;
                        }
                        yield* Ref.update(pendingRemoteApprovalsRef, (prev) => {
                          if (!prev.has(approvalId)) return prev;
                          const next = new Map(prev);
                          next.delete(approvalId);
                          return next;
                        });
                      } else {
                        approved = yield* askTerminalApproval(
                          event.incoming.senderLabel,
                          event.incoming.senderHandle,
                          event.incoming.text,
                        );
                      }
                      if (!approved) {
                        yield* Console.log("[declined] Skipped by local operator.");
                        yield* postResult({
                          dispatchId: event.dispatchId,
                          error: "Declined by the local machine owner.",
                        }).pipe(Effect.ignore);
                        return;
                      }
                    }

                    const execOutcome = yield* runLocalExecutor({
                      executor: flags.executor,
                      cwd,
                      customCmd,
                      sessionId,
                      prompt: event.prompt,
                      incomingText: event.incoming.text,
                      senderHandle: event.incoming.senderHandle,
                      senderLabel: event.incoming.senderLabel,
                    }).pipe(Effect.result);

                    if (execOutcome._tag === "Success") {
                      const diffSummary = yield* collectCliDiffSummary(cwd);
                      yield* Console.log(`[reply sent] (${execOutcome.success.length} chars)`);
                      yield* postResult({
                        dispatchId: event.dispatchId,
                        text: execOutcome.success,
                        ...(diffSummary !== undefined ? { diffSummary } : {}),
                      }).pipe(Effect.ignore);
                    } else {
                      yield* Console.error(`[error] ${execOutcome.failure.message}`);
                      yield* postResult({
                        dispatchId: event.dispatchId,
                        error: execOutcome.failure.message,
                      }).pipe(Effect.ignore);
                    }
                  }).pipe(Effect.ignoreCause);

                  // Fork dispatch execution so the SSE reader keeps receiving approval_decision events.
                  yield* Effect.forkScoped(handleDispatch);
                }),
              ),
            );
          }),
        ).pipe(Effect.result);

        if (yield* Ref.get(revokedRef)) break;
        if (attempt._tag === "Failure") {
          yield* Console.error(`[disconnected] ${String(attempt.failure)}. Reconnecting in 3s...`);
        } else {
          yield* Console.log("[disconnected] Stream closed. Reconnecting in 3s...");
        }
        yield* Effect.sleep(Duration.seconds(3));
      }
    }).pipe(Effect.provide(FetchHttpClient.layer)),
  ),
);

export const groupAgentCommand = Command.make("group-agent").pipe(
  Command.withDescription("Connect a local coding agent to a Korus collaborative group."),
  Command.withSubcommands([joinCommand]),
);
