import {
  CommandId,
  GroupId,
  GroupThread,
  type GroupThreadCreateInput,
  type GroupThreadDeleteInput,
  GroupThreadError,
  type GroupThreadGetInput,
  type GroupThreadSendInput,
  type GroupThreadSendResult,
  type GroupThreadSubscribeEvent,
  type GroupMessage,
  type GroupParticipant,
  MessageId,
  type OrchestrationV2DomainEvent,
  ThreadId,
} from "@t3tools/contracts";
import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";
import { resolveGroupMentionTargets } from "@t3tools/shared/groupMentionRouter";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as PubSub from "effect/PubSub";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";

import * as ServerConfig from "../config.ts";
import * as Orchestrator from "./Orchestrator.ts";

export interface GroupTurnCoordinatorShape {
  readonly list: Effect.Effect<ReadonlyArray<GroupThread>, GroupThreadError>;
  readonly get: (input: GroupThreadGetInput) => Effect.Effect<GroupThread, GroupThreadError>;
  readonly create: (input: GroupThreadCreateInput) => Effect.Effect<GroupThread, GroupThreadError>;
  readonly send: (
    input: GroupThreadSendInput,
  ) => Effect.Effect<GroupThreadSendResult, GroupThreadError>;
  readonly delete: (input: GroupThreadDeleteInput) => Effect.Effect<boolean, GroupThreadError>;
  readonly subscribe: Stream.Stream<GroupThreadSubscribeEvent>;
}

const unconfiguredGroupCoordinatorError = () =>
  new GroupThreadError({
    detail: "GroupTurnCoordinator is not configured in this test runtime.",
  });

export class GroupTurnCoordinator extends Context.Reference<GroupTurnCoordinatorShape>(
  "t3/orchestration-v2/GroupTurnCoordinator",
  {
    defaultValue: () => ({
      list: Effect.fail(unconfiguredGroupCoordinatorError()),
      get: () => Effect.fail(unconfiguredGroupCoordinatorError()),
      create: () => Effect.fail(unconfiguredGroupCoordinatorError()),
      send: () => Effect.fail(unconfiguredGroupCoordinatorError()),
      delete: () => Effect.fail(unconfiguredGroupCoordinatorError()),
      subscribe: Stream.empty,
    }),
  },
) {}

interface ThreadBinding {
  readonly groupId: GroupId;
  readonly participantHandle: string;
  readonly activeHopDepth: number;
  readonly pendingDispatches: number;
}

const MAX_GROUP_MESSAGES = 200;
const MAX_PROCESSED_MESSAGE_IDS = 10_000;

const GroupThreadJson = Schema.fromJsonString(GroupThread);
const decodeGroupThreadJson = Schema.decodeEffect(GroupThreadJson);
const encodeGroupThreadJson = Schema.encodeEffect(GroupThreadJson);

function formatAgentGroupPrompt(
  group: GroupThread,
  target: GroupParticipant,
  incoming: GroupMessage,
): string {
  const roster = group.participants
    .map((p) => `- @${p.handle} (${p.label}, model: ${p.model})`)
    .join("\n");
  const recentHistory = group.messages
    .slice(-10)
    .map((m) => `[${m.senderLabel} (@${m.senderHandle})]: ${m.text}`)
    .join("\n\n");

  const parts = [
    `[Multi-Agent Group "${group.title}"]`,
    `You are @${target.handle} (${target.label}).`,
    target.rolePrompt.trim().length > 0 ? `Your role: ${target.rolePrompt.trim()}` : null,
    `Participants:\n${roster}`,
    group.allowPeerMentions
      ? `Mention another participant as @handle in your reply if you want them to respond next (remaining hop budget controlled by host).`
      : `Reply directly to the user; peer @mentions are disabled in this group.`,
    recentHistory.length > 0 ? `Recent group messages:\n${recentHistory}` : null,
    `Latest trigger from ${incoming.senderLabel} (@${incoming.senderHandle}):\n${incoming.text}`,
  ];
  return parts.filter((part): part is string => part !== null).join("\n\n");
}

export const make = Effect.gen(function* () {
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const { stateDir } = yield* ServerConfig.ServerConfig;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const random = yield* SecureRandom.SecureRandom;

  const groupsDir = path.join(stateDir, "group-threads");
  yield* fs.makeDirectory(groupsDir, { recursive: true }).pipe(Effect.ignore);

  const loadInitialGroups = Effect.gen(function* () {
    const entries = yield* fs.readDirectory(groupsDir).pipe(Effect.orElseSucceed(() => []));
    const loaded = new Map<string, GroupThread>();
    for (const entry of entries) {
      if (!entry.endsWith(".json")) continue;
      const raw = yield* fs
        .readFileString(path.join(groupsDir, entry))
        .pipe(Effect.orElseSucceed(() => ""));
      if (!raw) continue;
      const decoded = yield* decodeGroupThreadJson(raw).pipe(Effect.orElseSucceed(() => undefined));
      if (decoded) {
        loaded.set(decoded.groupId, decoded);
      }
    }
    return loaded;
  });

  const initialMap = yield* loadInitialGroups;
  const groupsRef = yield* Ref.make<ReadonlyMap<string, GroupThread>>(initialMap);

  const initialBindings = new Map<string, ThreadBinding>();
  for (const group of initialMap.values()) {
    for (const participant of group.participants) {
      initialBindings.set(participant.threadId, {
        groupId: group.groupId,
        participantHandle: participant.handle,
        activeHopDepth: 0,
        pendingDispatches: 0,
      });
    }
  }
  const bindingsRef = yield* Ref.make<ReadonlyMap<string, ThreadBinding>>(initialBindings);
  const processedMessageIdsRef = yield* Ref.make<ReadonlySet<string>>(new Set());
  const writeLock = yield* Semaphore.make(1);
  const updatesPubSub = yield* PubSub.unbounded<GroupThreadSubscribeEvent>();

  const persistGroup = Effect.fn("GroupTurnCoordinator.persistGroup")(function* (
    group: GroupThread,
  ) {
    yield* fs
      .makeDirectory(groupsDir, { recursive: true })
      .pipe(
        Effect.mapError(
          (cause) => new GroupThreadError({ detail: "Failed to prepare group dir", cause }),
        ),
      );
    const encoded = yield* encodeGroupThreadJson(group).pipe(
      Effect.mapError(
        (cause) => new GroupThreadError({ detail: "Failed to encode group thread", cause }),
      ),
    );
    yield* writeFileStringAtomically({
      filePath: path.join(groupsDir, `${group.groupId}.json`),
      contents: `${encoded}\n`,
    }).pipe(
      Effect.provideService(FileSystem.FileSystem, fs),
      Effect.provideService(Path.Path, path),
      Effect.mapError(
        (cause) => new GroupThreadError({ detail: "Failed to save group thread", cause }),
      ),
    );
  });

  const dispatchTargets = Effect.fn("GroupTurnCoordinator.dispatchTargets")(function* (
    group: GroupThread,
    incoming: GroupMessage,
    targetHandles: ReadonlyArray<string>,
    nextHopDepth: number,
  ) {
    const dispatched: Array<string> = [];
    for (const handle of targetHandles) {
      const target = group.participants.find((p) => p.handle === handle);
      if (!target) continue;
      yield* Ref.update(bindingsRef, (prev) => {
        const updated = new Map(prev);
        const existing = updated.get(target.threadId);
        updated.set(target.threadId, {
          groupId: group.groupId,
          participantHandle: target.handle,
          activeHopDepth: nextHopDepth,
          pendingDispatches: (existing?.pendingDispatches ?? 0) + 1,
        });
        return updated;
      });
      const cmdUuid = yield* random.uuidV4();
      const msgUuid = yield* random.uuidV4();
      const prompt = formatAgentGroupPrompt(group, target, incoming);
      yield* orchestrator
        .dispatch({
          type: "message.dispatch",
          commandId: CommandId.make(`group:${group.groupId}:dispatch:${cmdUuid}`),
          threadId: target.threadId,
          messageId: MessageId.make(`group-msg:${msgUuid}`),
          text: prompt,
          attachments: [],
          dispatchMode: { type: "start_immediately" },
          createdBy: incoming.senderKind === "agent" ? "agent" : "user",
          creationSource: "server",
        })
        .pipe(
          Effect.onError(() =>
            Ref.update(bindingsRef, (prev) => {
              const current = prev.get(target.threadId);
              if (!current || current.pendingDispatches <= 0) return prev;
              const updated = new Map(prev);
              updated.set(target.threadId, {
                ...current,
                pendingDispatches: current.pendingDispatches - 1,
              });
              return updated;
            }),
          ),
          Effect.mapError(
            (cause) =>
              new GroupThreadError({
                detail: `Failed to dispatch group turn to @${target.handle}.`,
                cause,
              }),
          ),
        );
      dispatched.push(target.handle);
    }
    return dispatched;
  });

  const handleDomainEvent = Effect.fn("GroupTurnCoordinator.handleDomainEvent")(function* (
    event: OrchestrationV2DomainEvent,
  ) {
    if (event.type !== "message.updated") return;
    if (event.payload.role !== "assistant" || event.payload.streaming) return;
    const text = event.payload.text.trim();
    if (text.length === 0) return;

    const initialBinding = (yield* Ref.get(bindingsRef)).get(event.threadId);
    if (!initialBinding || initialBinding.pendingDispatches <= 0) return;

    const alreadyProcessed = yield* Ref.modify(processedMessageIdsRef, (prev) => {
      if (prev.has(event.payload.id)) {
        return [true, prev] as const;
      }
      const next = new Set(prev);
      next.add(event.payload.id);
      if (next.size > MAX_PROCESSED_MESSAGE_IDS) {
        const oldest = next.values().next().value;
        if (oldest !== undefined) next.delete(oldest);
      }
      return [false, next] as const;
    });
    if (alreadyProcessed) return;

    const binding = yield* Ref.modify(bindingsRef, (prev) => {
      const current = prev.get(event.threadId);
      if (!current || current.pendingDispatches <= 0) {
        return [undefined, prev] as const;
      }
      const next = new Map(prev);
      next.set(event.threadId, {
        ...current,
        pendingDispatches: current.pendingDispatches - 1,
      });
      return [current, next] as const;
    });
    if (!binding) return;

    const nowIso = DateTime.formatIso(yield* DateTime.now);
    const msgId = `msg-${yield* random.uuidV4()}`;

    const restoreFailedIngest = Ref.update(processedMessageIdsRef, (prev) => {
      if (!prev.has(event.payload.id)) return prev;
      const next = new Set(prev);
      next.delete(event.payload.id);
      return next;
    }).pipe(
      Effect.andThen(
        Ref.update(bindingsRef, (prev) => {
          const current = prev.get(event.threadId);
          if (!current || current.groupId !== binding.groupId) return prev;
          const next = new Map(prev);
          next.set(event.threadId, {
            ...current,
            pendingDispatches: current.pendingDispatches + 1,
          });
          return next;
        }),
      ),
    );

    const lockedResult = yield* writeLock.withPermits(1)(
      Effect.gen(function* () {
        const group = (yield* Ref.get(groupsRef)).get(binding.groupId);
        if (!group) return null;

        const participant = group.participants.find((p) => p.handle === binding.participantHandle);
        if (!participant) return null;

        const hopDepth = Math.max(1, binding.activeHopDepth);
        const peerTargets = resolveGroupMentionTargets({
          text,
          senderKind: "agent",
          senderHandle: participant.handle,
          hopDepth,
          maxAutoTurns: group.maxAutoTurns,
          allowPeerMentions: group.allowPeerMentions,
          participants: group.participants,
        });

        const replyMessage: GroupMessage = {
          id: msgId,
          senderKind: "agent",
          senderHandle: participant.handle,
          senderLabel: participant.label,
          text,
          mentions: peerTargets,
          hopDepth,
          createdAt: nowIso,
        };
        const updatedGroup: GroupThread = {
          ...group,
          messages: [...group.messages, replyMessage].slice(-MAX_GROUP_MESSAGES),
          updatedAt: nowIso,
        };
        yield* persistGroup(updatedGroup);
        yield* Ref.update(groupsRef, (prev) => {
          const next = new Map(prev);
          next.set(updatedGroup.groupId, updatedGroup);
          return next;
        });
        yield* PubSub.publish(updatesPubSub, {
          type: "messageAdded",
          groupId: updatedGroup.groupId,
          message: replyMessage,
          updatedAt: nowIso,
        }).pipe(Effect.ignore);
        return { updatedGroup, replyMessage, peerTargets, hopDepth };
      }),
    ).pipe(Effect.tapError(() => restoreFailedIngest));

    if (lockedResult && lockedResult.peerTargets.length > 0) {
      yield* dispatchTargets(
        lockedResult.updatedGroup,
        lockedResult.replyMessage,
        lockedResult.peerTargets,
        lockedResult.hopDepth + 1,
      ).pipe(Effect.ignore);
    }
  });

  yield* orchestrator.streamDomainEvents.pipe(
    Stream.mapEffect((event) => handleDomainEvent(event).pipe(Effect.ignore)),
    Stream.runDrain,
    Effect.ignoreCause,
    Effect.forkScoped,
  );

  const list: Effect.Effect<ReadonlyArray<GroupThread>, GroupThreadError> = Ref.get(groupsRef).pipe(
    Effect.map((map) =>
      [...map.values()].toSorted((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt)),
    ),
    Effect.withSpan("GroupTurnCoordinator.list"),
  );

  const get = Effect.fn("GroupTurnCoordinator.get")(function* (input: GroupThreadGetInput) {
    const group = (yield* Ref.get(groupsRef)).get(input.groupId);
    if (!group) {
      return yield* new GroupThreadError({ detail: `Group ${input.groupId} was not found.` });
    }
    return group;
  });

  const create = Effect.fn("GroupTurnCoordinator.create")(function* (
    input: GroupThreadCreateInput,
  ) {
    const handleSet = new Set<string>();
    const existingBindings = yield* Ref.get(bindingsRef);
    const requestedThreadIds = new Set<string>();
    for (const draft of input.participants) {
      const key = draft.handle.toLowerCase();
      if (handleSet.has(key)) {
        return yield* new GroupThreadError({
          detail: `Duplicate participant handle "@${draft.handle}".`,
        });
      }
      handleSet.add(key);
      if (draft.threadId !== undefined) {
        if (existingBindings.has(draft.threadId) || requestedThreadIds.has(draft.threadId)) {
          return yield* new GroupThreadError({
            detail: `Thread "${draft.threadId}" is already bound to a group participant.`,
          });
        }
        requestedThreadIds.add(draft.threadId);
      }
    }

    const groupUuid = yield* random.uuidV4();
    const groupId = GroupId.make(`group-${groupUuid.slice(0, 12)}`);
    const nowIso = DateTime.formatIso(yield* DateTime.now);
    const participants: Array<GroupParticipant> = [];

    for (const draft of input.participants) {
      const threadId = draft.threadId ?? ThreadId.make(`thread:group:${groupId}:${draft.handle}`);
      if (draft.threadId === undefined) {
        const cmdUuid = yield* random.uuidV4();
        yield* orchestrator
          .dispatch({
            type: "thread.create",
            commandId: CommandId.make(`group:create-thread:${cmdUuid}`),
            threadId,
            projectId: input.projectId,
            title: `${input.title} · @${draft.handle}`,
            modelSelection: {
              instanceId: draft.providerInstanceId,
              model: draft.model,
            },
            runtimeMode: "approval-required",
            interactionMode: "default",
            branch: draft.branch ?? null,
            worktreePath: draft.worktreePath ?? null,
            createdBy: "user",
            creationSource: "server",
          })
          .pipe(
            Effect.mapError(
              (cause) =>
                new GroupThreadError({
                  detail: `Failed to initialize thread for @${draft.handle}.`,
                  cause,
                }),
            ),
          );
      }
      participants.push({
        handle: draft.handle,
        label: draft.label,
        driverKind: draft.driverKind,
        providerInstanceId: draft.providerInstanceId,
        model: draft.model,
        rolePrompt: draft.rolePrompt ?? "",
        threadId,
      });
    }

    const group: GroupThread = {
      groupId,
      title: input.title,
      projectId: input.projectId,
      cwd: input.cwd,
      participants,
      maxAutoTurns: input.maxAutoTurns ?? 3,
      allowPeerMentions: input.allowPeerMentions ?? true,
      messages: [],
      createdAt: nowIso,
      updatedAt: nowIso,
    };

    yield* persistGroup(group);
    yield* Ref.update(groupsRef, (prev) => {
      const next = new Map(prev);
      next.set(group.groupId, group);
      return next;
    });
    yield* Ref.update(bindingsRef, (prev) => {
      const next = new Map(prev);
      for (const p of group.participants) {
        next.set(p.threadId, {
          groupId: group.groupId,
          participantHandle: p.handle,
          activeHopDepth: 0,
          pendingDispatches: 0,
        });
      }
      return next;
    });
    yield* PubSub.publish(updatesPubSub, { type: "updated", group }).pipe(Effect.ignore);
    return group;
  });

  const send = Effect.fn("GroupTurnCoordinator.send")(function* (input: GroupThreadSendInput) {
    const nowIso = DateTime.formatIso(yield* DateTime.now);
    const msgId = `msg-${yield* random.uuidV4()}`;

    const { updatedGroup, newMessage, targetHandles, hopDepth } = yield* writeLock.withPermits(1)(
      Effect.gen(function* () {
        const group = (yield* Ref.get(groupsRef)).get(input.groupId);
        if (!group) {
          return yield* new GroupThreadError({ detail: `Group ${input.groupId} was not found.` });
        }
        const senderHandle = input.senderHandle?.trim() || "user";
        const participantSender =
          senderHandle === "user"
            ? undefined
            : group.participants.find((p) => p.handle === senderHandle);
        const senderKind = participantSender ? "agent" : "user";
        const senderLabel = participantSender ? participantSender.label : "You";
        const hopDepth = participantSender ? 1 : 0;

        const targetHandles = resolveGroupMentionTargets({
          text: input.text,
          senderKind,
          senderHandle,
          hopDepth,
          maxAutoTurns: group.maxAutoTurns,
          allowPeerMentions: group.allowPeerMentions,
          participants: group.participants,
        });

        const newMessage: GroupMessage = {
          id: msgId,
          senderKind,
          senderHandle,
          senderLabel,
          text: input.text,
          mentions: targetHandles,
          hopDepth,
          createdAt: nowIso,
        };
        const updatedGroup: GroupThread = {
          ...group,
          messages: [...group.messages, newMessage].slice(-MAX_GROUP_MESSAGES),
          updatedAt: nowIso,
        };

        yield* persistGroup(updatedGroup);
        yield* Ref.update(groupsRef, (prev) => {
          const next = new Map(prev);
          next.set(updatedGroup.groupId, updatedGroup);
          return next;
        });
        yield* PubSub.publish(updatesPubSub, {
          type: "messageAdded",
          groupId: updatedGroup.groupId,
          message: newMessage,
          updatedAt: nowIso,
        }).pipe(Effect.ignore);

        return { updatedGroup, newMessage, targetHandles, hopDepth };
      }),
    );

    const dispatchedHandles = yield* dispatchTargets(
      updatedGroup,
      newMessage,
      targetHandles,
      hopDepth + 1,
    );
    const latestGroup = (yield* Ref.get(groupsRef)).get(updatedGroup.groupId) ?? updatedGroup;
    return {
      group: latestGroup,
      dispatchedHandles,
    };
  });

  const del = Effect.fn("GroupTurnCoordinator.delete")(function* (input: GroupThreadDeleteInput) {
    return yield* writeLock.withPermits(1)(
      Effect.gen(function* () {
        const existing = (yield* Ref.get(groupsRef)).get(input.groupId);
        if (!existing) return false;
        yield* Ref.update(groupsRef, (prev) => {
          const next = new Map(prev);
          next.delete(input.groupId);
          return next;
        });
        yield* Ref.update(bindingsRef, (prev) => {
          const next = new Map(prev);
          for (const p of existing.participants) {
            if (next.get(p.threadId)?.groupId === input.groupId) {
              next.delete(p.threadId);
            }
          }
          return next;
        });
        yield* fs.remove(path.join(groupsDir, `${input.groupId}.json`)).pipe(Effect.ignore);
        yield* PubSub.publish(updatesPubSub, { type: "deleted", groupId: input.groupId }).pipe(
          Effect.ignore,
        );
        return true;
      }),
    );
  });

  const subscribe = Stream.fromPubSub(updatesPubSub);

  return GroupTurnCoordinator.of({
    list,
    get,
    create,
    send,
    delete: del,
    subscribe,
  });
});

export const layer = Layer.effect(GroupTurnCoordinator, make);
