import {
  CommandId,
  GROUP_GUEST_ROUTE_PREFIX,
  GroupBridgeDispatchEvent,
  GroupBridgeRegisterResult,
  type GroupDiffSummary,
  GroupId,
  type GroupOutboundBridgeActionInput,
  type GroupOutboundBridgeAttachInput,
  type GroupOutboundBridgeAttachment,
  type GroupOutboundBridgeStatus,
  GroupParticipantHandle,
  GroupParticipantRuntimeMode,
  GroupThreadError,
  IsoDateTime,
  MessageId,
  type OrchestrationV2DomainEvent,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  RuntimeRequestId,
  ThreadId,
  TrimmedNonEmptyString,
} from "@t3tools/contracts";
import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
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
import * as Sse from "effect/encoding/Sse";
import { FetchHttpClient, HttpClient, HttpClientRequest, HttpClientResponse } from "effect/http";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import * as ServerConfig from "../config.ts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";

const BRIDGES_FILENAME = "group-bridges.json";
const PROGRESS_THROTTLE_MS = 300;
const RECONNECT_DELAYS_MS = [2000, 5000, 10_000, 20_000] as const;

const StoredBridgeRecord = Schema.Struct({
  bridgeId: TrimmedNonEmptyString,
  hostBaseUrl: TrimmedNonEmptyString,
  memberToken: Schema.optional(TrimmedNonEmptyString),
  bridgeToken: TrimmedNonEmptyString,
  groupId: GroupId,
  groupTitle: TrimmedNonEmptyString,
  handle: GroupParticipantHandle,
  label: TrimmedNonEmptyString,
  projectId: ProjectId,
  cwd: Schema.String,
  driverKind: ProviderDriverKind,
  providerInstanceId: ProviderInstanceId,
  model: TrimmedNonEmptyString,
  runtimeMode: GroupParticipantRuntimeMode,
  rolePrompt: Schema.String,
  threadId: ThreadId,
  paused: Schema.Boolean,
  createdAt: IsoDateTime,
});
type StoredBridgeRecord = typeof StoredBridgeRecord.Type;

const StoredBridgeListJson = Schema.fromJsonString(Schema.Array(StoredBridgeRecord));
const decodeStoredBridgeList = Schema.decodeEffect(StoredBridgeListJson);
const encodeStoredBridgeList = Schema.encodeEffect(StoredBridgeListJson);
const decodeRegisterResult = Schema.decodeUnknownEffect(GroupBridgeRegisterResult);
const decodeDispatchEvent = Schema.decodeUnknownOption(
  Schema.fromJsonString(GroupBridgeDispatchEvent),
);

interface BridgeRuntimeState {
  readonly status: GroupOutboundBridgeStatus;
  readonly lastError?: string;
  readonly fiber?: Fiber.Fiber<void, never>;
}

interface ActiveOutboundDispatch {
  readonly bridgeId: string;
  readonly dispatchId: string;
  readonly lastProgressAtMs: number;
  readonly forwardedApprovalIds: ReadonlySet<string>;
}

const unconfiguredBridgeClientError = () =>
  new GroupThreadError({
    detail: "GroupBridgeClientService is not configured in this runtime.",
  });

export class GroupBridgeClientService extends Context.Reference<{
  readonly list: Effect.Effect<ReadonlyArray<GroupOutboundBridgeAttachment>, GroupThreadError>;
  readonly attach: (
    input: GroupOutboundBridgeAttachInput,
  ) => Effect.Effect<GroupOutboundBridgeAttachment, GroupThreadError>;
  readonly pause: (
    input: GroupOutboundBridgeActionInput,
  ) => Effect.Effect<GroupOutboundBridgeAttachment, GroupThreadError>;
  readonly resume: (
    input: GroupOutboundBridgeActionInput,
  ) => Effect.Effect<GroupOutboundBridgeAttachment, GroupThreadError>;
  readonly detach: (
    input: GroupOutboundBridgeActionInput,
  ) => Effect.Effect<boolean, GroupThreadError>;
}>("t3/groups/GroupBridgeClientService", {
  defaultValue: () => ({
    list: Effect.fail(unconfiguredBridgeClientError()),
    attach: () => Effect.fail(unconfiguredBridgeClientError()),
    pause: () => Effect.fail(unconfiguredBridgeClientError()),
    resume: () => Effect.fail(unconfiguredBridgeClientError()),
    detach: () => Effect.fail(unconfiguredBridgeClientError()),
  }),
}) {}

function toPublicAttachment(
  record: StoredBridgeRecord,
  runtime: BridgeRuntimeState | undefined,
): GroupOutboundBridgeAttachment {
  const status: GroupOutboundBridgeStatus = record.paused
    ? "paused"
    : (runtime?.status ?? "offline");
  return {
    bridgeId: record.bridgeId,
    hostBaseUrl: record.hostBaseUrl,
    groupId: record.groupId,
    groupTitle: record.groupTitle,
    handle: record.handle,
    label: record.label,
    projectId: record.projectId,
    cwd: record.cwd,
    driverKind: record.driverKind,
    providerInstanceId: record.providerInstanceId,
    model: record.model,
    runtimeMode: record.runtimeMode,
    rolePrompt: record.rolePrompt,
    threadId: record.threadId,
    paused: record.paused,
    status,
    ...(runtime?.lastError !== undefined ? { lastError: runtime.lastError } : {}),
    createdAt: record.createdAt,
  };
}

function parseGitNumstat(stdout: string): GroupDiffSummary | undefined {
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
  return { filesChanged, insertions, deletions, files };
}

const collectGitDiffSummary = Effect.fn("GroupBridgeClientService.collectGitDiffSummary")(
  function* (cwd: string) {
    const spawnerOpt = yield* Effect.serviceOption(ChildProcessSpawner.ChildProcessSpawner);
    if (Option.isNone(spawnerOpt)) return undefined;
    return yield* Effect.scoped(
      Effect.gen(function* () {
        const child = yield* spawnerOpt.value.spawn(
          ChildProcess.make("git", ["diff", "--numstat", "HEAD"], {
            cwd,
            stdin: "ignore",
            stderr: "ignore",
          }),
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
        return parseGitNumstat(stdout);
      }),
    ).pipe(
      Effect.timeout(Duration.seconds(4)),
      Effect.orElseSucceed(() => undefined),
    );
  },
);

const make = Effect.gen(function* () {
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const { stateDir } = yield* ServerConfig.ServerConfig;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const random = yield* SecureRandom.SecureRandom;
  const serviceScope = yield* Scope.Scope;
  const httpOpt = yield* Effect.serviceOption(HttpClient.HttpClient);
  const http = Option.isSome(httpOpt)
    ? httpOpt.value
    : yield* HttpClient.HttpClient.pipe(Effect.provide(FetchHttpClient.layer));

  const storagePath = path.join(stateDir, BRIDGES_FILENAME);
  const writeLock = yield* Semaphore.make(1);

  const initialRaw = yield* fs.readFileString(storagePath).pipe(Effect.orElseSucceed(() => ""));
  const initialRecords = initialRaw
    ? yield* decodeStoredBridgeList(initialRaw).pipe(Effect.orElseSucceed(() => []))
    : [];

  const recordsRef = yield* Ref.make<ReadonlyMap<string, StoredBridgeRecord>>(
    new Map(initialRecords.map((r) => [r.bridgeId, r] as const)),
  );
  const runtimeRef = yield* Ref.make<ReadonlyMap<string, BridgeRuntimeState>>(new Map());
  const activeDispatchByThreadRef = yield* Ref.make<ReadonlyMap<string, ActiveOutboundDispatch>>(
    new Map(),
  );
  const processedMessageIdsRef = yield* Ref.make<ReadonlySet<string>>(new Set());

  const persistRecords = Effect.fn("GroupBridgeClientService.persistRecords")(function* (
    records: ReadonlyMap<string, StoredBridgeRecord>,
  ) {
    yield* fs.makeDirectory(stateDir, { recursive: true }).pipe(Effect.ignore);
    const encoded = yield* encodeStoredBridgeList([...records.values()]).pipe(
      Effect.mapError(
        (cause) => new GroupThreadError({ detail: "Failed to encode group bridges.", cause }),
      ),
    );
    yield* writeFileStringAtomically({
      filePath: storagePath,
      contents: `${encoded}\n`,
    }).pipe(
      Effect.andThen(fs.chmod(storagePath, 0o600)),
      Effect.provideService(FileSystem.FileSystem, fs),
      Effect.provideService(Path.Path, path),
      Effect.mapError(
        (cause) => new GroupThreadError({ detail: "Failed to save group bridges.", cause }),
      ),
    );
  });

  const postBridgeJson = Effect.fn("GroupBridgeClientService.postBridgeJson")(function* (
    record: StoredBridgeRecord,
    suffix: string,
    payload: unknown,
  ) {
    const url = `${record.hostBaseUrl}${GROUP_GUEST_ROUTE_PREFIX}${suffix}`;
    const req = yield* HttpClientRequest.post(url).pipe(
      HttpClientRequest.bearerToken(record.bridgeToken),
      HttpClientRequest.bodyJson(payload),
    );
    return yield* http.execute(req).pipe(Effect.flatMap(HttpClientResponse.filterStatusOk));
  });

  const setRuntimeState = (
    bridgeId: string,
    patch: {
      readonly status?: GroupOutboundBridgeStatus;
      readonly lastError?: string | undefined;
      readonly fiber?: Fiber.Fiber<void, never> | undefined;
    },
  ) =>
    Ref.update(runtimeRef, (prev) => {
      const cur = prev.get(bridgeId) ?? { status: "offline" as const };
      const next = new Map(prev);
      const nextStatus = patch.status ?? cur.status;
      const nextLastError = "lastError" in patch ? patch.lastError : cur.lastError;
      const nextFiber = "fiber" in patch ? patch.fiber : cur.fiber;
      next.set(bridgeId, {
        status: nextStatus,
        ...(nextLastError !== undefined ? { lastError: nextLastError } : {}),
        ...(nextFiber !== undefined ? { fiber: nextFiber } : {}),
      });
      return next;
    });

  const handleDomainEvent = Effect.fn("GroupBridgeClientService.handleDomainEvent")(function* (
    event: OrchestrationV2DomainEvent,
  ) {
    const active = (yield* Ref.get(activeDispatchByThreadRef)).get(event.threadId);
    if (!active) return;
    const record = (yield* Ref.get(recordsRef)).get(active.bridgeId);
    if (!record) return;

    if (event.type === "turn-item.updated") {
      const item = event.payload;
      if (item.type === "approval_request") {
        const approvalId = item.requestId;
        if (item.status === "running") {
          if (active.forwardedApprovalIds.has(approvalId)) return;
          yield* Ref.update(activeDispatchByThreadRef, (prev) => {
            const cur = prev.get(event.threadId);
            if (!cur || cur.dispatchId !== active.dispatchId) return prev;
            const next = new Map(prev);
            const forwarded = new Set(cur.forwardedApprovalIds);
            forwarded.add(approvalId);
            next.set(event.threadId, { ...cur, forwardedApprovalIds: forwarded });
            return next;
          });
          const title = (item.prompt ?? item.reason ?? item.requestKind).slice(0, 500);
          yield* postBridgeJson(record, "/bridge/approval-request", {
            dispatchId: active.dispatchId,
            approvalId,
            title,
            ...(item.reason ? { detail: item.reason.slice(0, 4000) } : {}),
            requestKind: item.requestKind,
          }).pipe(Effect.ignore);
          return;
        }
        if (active.forwardedApprovalIds.has(approvalId)) {
          const decision = item.status === "completed" ? "accept" : "decline";
          yield* postBridgeJson(record, "/bridge/approval-resolved", {
            dispatchId: active.dispatchId,
            approvalId,
            decision,
          }).pipe(Effect.ignore);
        }
        return;
      }

      if (
        item.type === "command_execution" ||
        item.type === "file_change" ||
        item.type === "dynamic_tool"
      ) {
        const nowMs = yield* Effect.clockWith((clock) => clock.currentTimeMillis);
        if (nowMs - active.lastProgressAtMs < PROGRESS_THROTTLE_MS) return;
        const activity =
          item.type === "file_change"
            ? `Editing ${item.fileName}`
            : item.type === "command_execution"
              ? `Running command`
              : `Using tool`;
        yield* Ref.update(activeDispatchByThreadRef, (prev) => {
          const cur = prev.get(event.threadId);
          if (!cur || cur.dispatchId !== active.dispatchId) return prev;
          const next = new Map(prev);
          next.set(event.threadId, { ...cur, lastProgressAtMs: nowMs });
          return next;
        });
        yield* postBridgeJson(record, "/bridge/progress", {
          dispatchId: active.dispatchId,
          activity,
        }).pipe(Effect.ignore);
      }
      return;
    }

    if (event.type === "run.updated") {
      const status = event.payload.status;
      if (
        status === "failed" ||
        status === "cancelled" ||
        status === "interrupted" ||
        status === "rolled_back"
      ) {
        const cleared = yield* Ref.modify(activeDispatchByThreadRef, (prev) => {
          const cur = prev.get(event.threadId);
          if (!cur || cur.dispatchId !== active.dispatchId) return [undefined, prev] as const;
          const next = new Map(prev);
          next.delete(event.threadId);
          return [cur, next] as const;
        });
        if (!cleared) return;
        const reason =
          status === "failed"
            ? "Local agent run failed before producing a reply."
            : `Local agent run was ${status}.`;
        yield* postBridgeJson(record, "/bridge/result", {
          dispatchId: cleared.dispatchId,
          error: reason,
        }).pipe(Effect.ignore);
      }
      return;
    }

    if (event.type !== "message.updated" || event.payload.role !== "assistant") return;

    if (event.payload.streaming) {
      const nowMs = yield* Effect.clockWith((clock) => clock.currentTimeMillis);
      if (nowMs - active.lastProgressAtMs < PROGRESS_THROTTLE_MS) return;
      const snippet = event.payload.text.trim();
      if (!snippet) return;
      yield* Ref.update(activeDispatchByThreadRef, (prev) => {
        const cur = prev.get(event.threadId);
        if (!cur || cur.dispatchId !== active.dispatchId) return prev;
        const next = new Map(prev);
        next.set(event.threadId, { ...cur, lastProgressAtMs: nowMs });
        return next;
      });
      yield* postBridgeJson(record, "/bridge/progress", {
        dispatchId: active.dispatchId,
        text: snippet.slice(0, 32_000),
      }).pipe(Effect.ignore);
      return;
    }

    const finalText = event.payload.text.trim();
    if (!finalText) return;

    const alreadyProcessed = yield* Ref.modify(processedMessageIdsRef, (prev) => {
      if (prev.has(event.payload.id)) return [true, prev] as const;
      const next = new Set(prev);
      next.add(event.payload.id);
      if (next.size > 5_000) {
        const oldest = next.values().next().value;
        if (oldest !== undefined) next.delete(oldest);
      }
      return [false, next] as const;
    });
    if (alreadyProcessed) return;

    const cleared = yield* Ref.modify(activeDispatchByThreadRef, (prev) => {
      const cur = prev.get(event.threadId);
      if (!cur || cur.dispatchId !== active.dispatchId) return [undefined, prev] as const;
      const next = new Map(prev);
      next.delete(event.threadId);
      return [cur, next] as const;
    });
    if (!cleared) return;

    const diffSummary = yield* collectGitDiffSummary(record.cwd);
    yield* postBridgeJson(record, "/bridge/result", {
      dispatchId: cleared.dispatchId,
      text: finalText,
      ...(diffSummary !== undefined ? { diffSummary } : {}),
    }).pipe(Effect.ignore);
  });

  yield* orchestrator.streamDomainEvents.pipe(
    Stream.mapEffect((event) => handleDomainEvent(event).pipe(Effect.ignore)),
    Stream.runDrain,
    Effect.ignoreCause,
    Effect.forkScoped,
  );

  const runBridgeLoop = Effect.fn("GroupBridgeClientService.runBridgeLoop")(
    function* (bridgeId: string) {
      let attempt = 0;
      while (true) {
        const record = (yield* Ref.get(recordsRef)).get(bridgeId);
        if (!record || record.paused) return;

        yield* setRuntimeState(bridgeId, { status: "connecting", lastError: undefined });
        const eventsUrl = `${record.hostBaseUrl}${GROUP_GUEST_ROUTE_PREFIX}/bridge/events`;
        const streamReq = HttpClientRequest.get(eventsUrl).pipe(
          HttpClientRequest.bearerToken(record.bridgeToken),
          HttpClientRequest.accept("text/event-stream"),
        );

        const revokedRef = yield* Ref.make(false);
        const outcome = yield* Effect.scoped(
          Effect.gen(function* () {
            const response = yield* http.execute(streamReq);
            if (response.status === 401 || response.status === 403 || response.status === 404) {
              const reason = yield* response.text.pipe(Effect.orElseSucceed(() => ""));
              yield* Ref.set(revokedRef, true);
              yield* setRuntimeState(bridgeId, {
                status: "revoked",
                lastError: reason || "Bridge access revoked by host.",
              });
              return;
            }
            if (response.status < 200 || response.status >= 300) {
              return yield* new GroupThreadError({
                detail: `Unexpected HTTP status ${response.status} from remote host.`,
              });
            }

            attempt = 0;
            yield* response.stream.pipe(
              Stream.decodeText(),
              Stream.pipeThroughChannel(Sse.decode()),
              Stream.runForEach((sseEvent) =>
                Effect.gen(function* () {
                  if (sseEvent._tag !== "Event") return;
                  const decoded = decodeDispatchEvent(sseEvent.data);
                  if (Option.isNone(decoded)) return;
                  const evt = decoded.value;
                  if (evt.type === "ready") {
                    yield* setRuntimeState(bridgeId, { status: "online", lastError: undefined });
                    return;
                  }
                  if (evt.type === "revoked") {
                    yield* Ref.set(revokedRef, true);
                    yield* setRuntimeState(bridgeId, {
                      status: "revoked",
                      lastError: evt.reason,
                    });
                    return;
                  }
                  if (evt.type === "approval_decision") {
                    const cmdUuid = yield* random.uuidV4();
                    yield* orchestrator
                      .dispatch({
                        type: "runtime-request.respond",
                        commandId: CommandId.make(`group-bridge:approve:${cmdUuid}`),
                        threadId: record.threadId,
                        requestId: RuntimeRequestId.make(evt.approvalId),
                        decision: evt.decision,
                        ...(evt.feedback !== undefined ? { feedback: evt.feedback } : {}),
                      })
                      .pipe(Effect.ignore);
                    return;
                  }

                  // Dispatch incoming group task onto the persistent local orchestrator thread.
                  const nowMs = yield* Effect.clockWith((clock) => clock.currentTimeMillis);
                  yield* Ref.update(activeDispatchByThreadRef, (prev) => {
                    const next = new Map(prev);
                    next.set(record.threadId, {
                      bridgeId: record.bridgeId,
                      dispatchId: evt.dispatchId,
                      lastProgressAtMs: nowMs,
                      forwardedApprovalIds: new Set(),
                    });
                    return next;
                  });
                  const cmdUuid = yield* random.uuidV4();
                  const msgUuid = yield* random.uuidV4();
                  const dispatchRes = yield* orchestrator
                    .dispatch({
                      type: "message.dispatch",
                      commandId: CommandId.make(`group-bridge:dispatch:${cmdUuid}`),
                      threadId: record.threadId,
                      messageId: MessageId.make(`group-bridge-msg:${msgUuid}`),
                      text: evt.prompt,
                      attachments: [],
                      dispatchMode: { type: "start_immediately" },
                      createdBy: "user",
                      creationSource: "server",
                    })
                    .pipe(Effect.result);

                  if (dispatchRes._tag === "Failure") {
                    yield* Ref.update(activeDispatchByThreadRef, (prev) => {
                      const next = new Map(prev);
                      next.delete(record.threadId);
                      return next;
                    });
                    yield* postBridgeJson(record, "/bridge/result", {
                      dispatchId: evt.dispatchId,
                      error: "Local agent could not start this task.",
                    }).pipe(Effect.ignore);
                  }
                }),
              ),
            );
          }),
        ).pipe(Effect.result);

        if (yield* Ref.get(revokedRef)) return;
        const stillExists = (yield* Ref.get(recordsRef)).get(bridgeId);
        if (!stillExists || stillExists.paused) return;

        if (outcome._tag === "Failure") {
          yield* setRuntimeState(bridgeId, {
            status: "offline",
            lastError: "Reconnecting to remote group host...",
          });
        } else {
          yield* setRuntimeState(bridgeId, { status: "offline" });
        }

        const delayMs = RECONNECT_DELAYS_MS[Math.min(attempt, RECONNECT_DELAYS_MS.length - 1)]!;
        attempt += 1;
        yield* Effect.sleep(Duration.millis(delayMs));
      }
    },
    (effect) => Effect.ignoreCause(effect),
  );

  const stopBridgeFiber = Effect.fn("GroupBridgeClientService.stopBridgeFiber")(function* (
    bridgeId: string,
  ) {
    const existing = (yield* Ref.get(runtimeRef)).get(bridgeId);
    if (existing?.fiber) {
      yield* Fiber.interrupt(existing.fiber).pipe(Effect.ignore);
    }
  });

  const startBridgeFiber = Effect.fn("GroupBridgeClientService.startBridgeFiber")(function* (
    bridgeId: string,
  ) {
    yield* stopBridgeFiber(bridgeId);
    const fiber = yield* runBridgeLoop(bridgeId).pipe(Effect.forkIn(serviceScope));
    yield* setRuntimeState(bridgeId, { status: "connecting", lastError: undefined, fiber });
  });

  for (const record of initialRecords) {
    if (!record.paused) {
      yield* startBridgeFiber(record.bridgeId);
    }
  }

  const list: Effect.Effect<
    ReadonlyArray<GroupOutboundBridgeAttachment>,
    GroupThreadError
  > = Effect.gen(function* () {
    const records = yield* Ref.get(recordsRef);
    const runtimes = yield* Ref.get(runtimeRef);
    return [...records.values()]
      .map((r) => toPublicAttachment(r, runtimes.get(r.bridgeId)))
      .toSorted((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
  }).pipe(Effect.withSpan("GroupBridgeClientService.list"));

  const attach = Effect.fn("GroupBridgeClientService.attach")(function* (
    input: GroupOutboundBridgeAttachInput,
  ) {
    const hostBaseUrl = input.hostBaseUrl.trim().replace(/\/+$/u, "");
    const runtimeMode = input.runtimeMode ?? "approval-required";
    const registerUrl = `${hostBaseUrl}${GROUP_GUEST_ROUTE_PREFIX}/bridge/register`;

    if (!input.memberToken && (!input.inviteId || !input.inviteToken)) {
      return yield* new GroupThreadError({
        detail: "Provide either a memberToken or inviteId + inviteToken to attach a bridge.",
      });
    }

    const baseReq = input.memberToken
      ? HttpClientRequest.post(registerUrl).pipe(HttpClientRequest.bearerToken(input.memberToken))
      : HttpClientRequest.post(registerUrl);

    const registerReq = yield* baseReq.pipe(
      HttpClientRequest.bodyJson({
        ...(input.inviteId ? { inviteId: input.inviteId } : {}),
        ...(input.inviteToken ? { token: input.inviteToken } : {}),
        handle: input.handle,
        label: input.label,
        model: input.model,
        ...(input.rolePrompt ? { rolePrompt: input.rolePrompt } : {}),
        cwd: input.cwd,
      }),
      Effect.mapError(
        (cause) =>
          new GroupThreadError({ detail: "Failed to build bridge register request.", cause }),
      ),
    );

    const registered = yield* http.execute(registerReq).pipe(
      Effect.flatMap(HttpClientResponse.filterStatusOk),
      Effect.flatMap((res) => res.json),
      Effect.flatMap(decodeRegisterResult),
      Effect.mapError(
        (cause) =>
          new GroupThreadError({
            detail: `Could not attach local agent @${input.handle} to remote group.`,
            cause,
          }),
      ),
    );

    const nowIso = DateTime.formatIso(yield* DateTime.now);
    const bridgeId = `bridge-${(yield* random.uuidV4()).slice(0, 12)}`;
    const threadId = ThreadId.make(`thread:group-bridge-out:${bridgeId}`);
    const cmdUuid = yield* random.uuidV4();

    yield* orchestrator
      .dispatch({
        type: "thread.create",
        commandId: CommandId.make(`group-bridge:create-thread:${cmdUuid}`),
        threadId,
        projectId: input.projectId,
        title: `${registered.groupTitle} · @${input.handle}`,
        modelSelection: {
          instanceId: input.providerInstanceId,
          model: input.model,
        },
        runtimeMode,
        interactionMode: "default",
        branch: null,
        worktreePath: null,
        createdBy: "user",
        creationSource: "server",
      })
      .pipe(
        Effect.mapError(
          (cause) =>
            new GroupThreadError({
              detail: `Failed to initialize local thread for bridged agent @${input.handle}.`,
              cause,
            }),
        ),
      );

    const record: StoredBridgeRecord = {
      bridgeId,
      hostBaseUrl,
      ...(input.memberToken !== undefined ? { memberToken: input.memberToken } : {}),
      bridgeToken: registered.bridgeToken,
      groupId: registered.groupId,
      groupTitle: input.groupTitle ?? registered.groupTitle,
      handle: input.handle,
      label: input.label,
      projectId: input.projectId,
      cwd: input.cwd,
      driverKind: input.driverKind,
      providerInstanceId: input.providerInstanceId,
      model: input.model,
      runtimeMode,
      rolePrompt: input.rolePrompt ?? "",
      threadId,
      paused: false,
      createdAt: nowIso,
    };

    const nextMap = yield* writeLock.withPermits(1)(
      Effect.gen(function* () {
        const updated = yield* Ref.updateAndGet(recordsRef, (prev) => {
          const next = new Map(prev);
          next.set(record.bridgeId, record);
          return next;
        });
        yield* persistRecords(updated);
        return updated;
      }),
    );
    void nextMap;
    yield* startBridgeFiber(record.bridgeId);
    const runtime = (yield* Ref.get(runtimeRef)).get(record.bridgeId);
    return toPublicAttachment(record, runtime);
  });

  const pause = Effect.fn("GroupBridgeClientService.pause")(function* (
    input: GroupOutboundBridgeActionInput,
  ) {
    const updatedRecord = yield* writeLock.withPermits(1)(
      Effect.gen(function* () {
        const existing = (yield* Ref.get(recordsRef)).get(input.bridgeId);
        if (!existing) {
          return yield* new GroupThreadError({ detail: `Bridge ${input.bridgeId} was not found.` });
        }
        const nextRecord: StoredBridgeRecord = { ...existing, paused: true };
        const updated = yield* Ref.updateAndGet(recordsRef, (prev) => {
          const next = new Map(prev);
          next.set(nextRecord.bridgeId, nextRecord);
          return next;
        });
        yield* persistRecords(updated);
        return nextRecord;
      }),
    );
    yield* stopBridgeFiber(updatedRecord.bridgeId);
    yield* setRuntimeState(updatedRecord.bridgeId, { status: "paused" });
    return toPublicAttachment(updatedRecord, { status: "paused" });
  });

  const resume = Effect.fn("GroupBridgeClientService.resume")(function* (
    input: GroupOutboundBridgeActionInput,
  ) {
    const updatedRecord = yield* writeLock.withPermits(1)(
      Effect.gen(function* () {
        const existing = (yield* Ref.get(recordsRef)).get(input.bridgeId);
        if (!existing) {
          return yield* new GroupThreadError({ detail: `Bridge ${input.bridgeId} was not found.` });
        }
        const nextRecord: StoredBridgeRecord = { ...existing, paused: false };
        const updated = yield* Ref.updateAndGet(recordsRef, (prev) => {
          const next = new Map(prev);
          next.set(nextRecord.bridgeId, nextRecord);
          return next;
        });
        yield* persistRecords(updated);
        return nextRecord;
      }),
    );
    yield* startBridgeFiber(updatedRecord.bridgeId);
    const runtime = (yield* Ref.get(runtimeRef)).get(updatedRecord.bridgeId);
    return toPublicAttachment(updatedRecord, runtime);
  });

  const detach = Effect.fn("GroupBridgeClientService.detach")(function* (
    input: GroupOutboundBridgeActionInput,
  ) {
    yield* stopBridgeFiber(input.bridgeId);
    const removed = yield* writeLock.withPermits(1)(
      Effect.gen(function* () {
        const existing = (yield* Ref.get(recordsRef)).get(input.bridgeId);
        if (!existing) return false;
        const updated = yield* Ref.updateAndGet(recordsRef, (prev) => {
          const next = new Map(prev);
          next.delete(input.bridgeId);
          return next;
        });
        yield* persistRecords(updated);
        yield* Ref.update(activeDispatchByThreadRef, (prev) => {
          if (!prev.has(existing.threadId)) return prev;
          const next = new Map(prev);
          next.delete(existing.threadId);
          return next;
        });
        return true;
      }),
    );
    yield* Ref.update(runtimeRef, (prev) => {
      if (!prev.has(input.bridgeId)) return prev;
      const next = new Map(prev);
      next.delete(input.bridgeId);
      return next;
    });
    return removed;
  });

  return GroupBridgeClientService.of({
    list,
    attach,
    pause,
    resume,
    detach,
  });
});

export const layer = Layer.effect(GroupBridgeClientService, make);
