import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import {
  EventId,
  MessageId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  type OrchestrationV2DomainEvent,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";

import * as ServerConfig from "../config.ts";
import * as GroupTurnCoordinator from "./GroupTurnCoordinator.ts";
import * as Orchestrator from "./Orchestrator.ts";

it.effect("creates a group, routes @mentions, and chains peer replies within maxAutoTurns", () =>
  Effect.gen(function* () {
    const dispatched: Array<{
      readonly type: string;
      readonly threadId?: string;
      readonly text?: string;
    }> = [];
    const eventQueue = yield* Queue.unbounded<OrchestrationV2DomainEvent>();
    const peerDispatched = yield* Deferred.make<void>();
    const dispatchRef = yield* Ref.make(0);

    const mockOrchestrator = Layer.mock(Orchestrator.OrchestratorV2)({
      dispatch: (command) =>
        Effect.gen(function* () {
          dispatched.push({
            type: command.type,
            ...(command.type === "thread.create" || command.type === "message.dispatch"
              ? { threadId: command.threadId }
              : {}),
            ...(command.type === "message.dispatch" ? { text: command.text } : {}),
          });
          if (command.type === "message.dispatch") {
            const count = yield* Ref.updateAndGet(dispatchRef, (n) => n + 1);
            if (count === 2) {
              yield* Deferred.succeed(peerDispatched, undefined).pipe(Effect.ignore);
            }
          }
          const now = yield* DateTime.now;
          return {
            acceptedAt: now,
            emittedEvents: [],
          } as never;
        }),
      streamDomainEvents: Stream.fromQueue(eventQueue),
    });

    const layerTest = GroupTurnCoordinator.layer.pipe(
      Layer.provideMerge(mockOrchestrator),
      Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "t3-group-" })),
      Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
    );

    yield* Effect.gen(function* () {
      const coordinator = yield* GroupTurnCoordinator.GroupTurnCoordinator;
      const group = yield* coordinator.create({
        title: "Design + Code Review",
        projectId: ProjectId.make("project:demo"),
        cwd: "/tmp/demo",
        participants: [
          {
            handle: "architect",
            label: "Claude Architect",
            driverKind: ProviderDriverKind.make("claudeAgent"),
            providerInstanceId: ProviderInstanceId.make("claudeAgent"),
            model: "claude-sonnet-4-6",
            rolePrompt: "Review system architecture cleanly.",
          },
          {
            handle: "coder",
            label: "Codex Builder",
            driverKind: ProviderDriverKind.make("codex"),
            providerInstanceId: ProviderInstanceId.make("codex"),
            model: "gpt-5.4",
            rolePrompt: "Implement focused code patches.",
          },
        ],
        maxAutoTurns: 2,
        allowPeerMentions: true,
      });

      assert.strictEqual(group.participants.length, 2);
      assert.strictEqual(dispatched.filter((d) => d.type === "thread.create").length, 2);

      const sent = yield* coordinator.send({
        groupId: group.groupId,
        text: "Please check @architect the new gateway flow.",
      });
      assert.deepStrictEqual(sent.dispatchedHandles, ["architect"]);

      const archThread = group.participants[0]!.threadId;
      const now = yield* DateTime.now;
      yield* Queue.offer(eventQueue, {
        id: EventId.make("evt-arch-reply"),
        type: "message.updated",
        threadId: archThread,
        providerInstanceId: ProviderInstanceId.make("claudeAgent"),
        occurredAt: now,
        payload: {
          id: MessageId.make("msg-arch-1"),
          threadId: archThread,
          runId: null,
          nodeId: null,
          role: "assistant",
          text: "Architecture looks clean. @coder please wire the RPC handler.",
          attachments: [],
          streaming: false,
          createdAt: now,
          updatedAt: now,
          createdBy: "agent",
          creationSource: "provider",
        },
      } as OrchestrationV2DomainEvent);

      yield* Deferred.await(peerDispatched);
      const latest = yield* coordinator.get({ groupId: group.groupId });
      assert.strictEqual(latest.messages.length, 2);
      assert.strictEqual(latest.messages[1]?.senderHandle, "architect");
      assert.deepStrictEqual(latest.messages[1]?.mentions, ["coder"]);

      const dispatches = dispatched.filter((d) => d.type === "message.dispatch");
      assert.strictEqual(dispatches.length, 2);
      assert.strictEqual(dispatches[1]?.threadId, group.participants[1]!.threadId);
      assert.include(dispatches[1]?.text ?? "", "Implement focused code patches.");

      // Unsolicited assistant reply on a participant thread when no group turn is pending is ignored.
      yield* Queue.offer(eventQueue, {
        id: EventId.make("evt-unsolicited"),
        type: "message.updated",
        threadId: archThread,
        providerInstanceId: ProviderInstanceId.make("claudeAgent"),
        occurredAt: now,
        payload: {
          id: MessageId.make("msg-unsolicited-1"),
          threadId: archThread,
          runId: null,
          nodeId: null,
          role: "assistant",
          text: "@coder this came from a standalone thread chat and must stay isolated.",
          attachments: [],
          streaming: false,
          createdAt: now,
          updatedAt: now,
          createdBy: "agent",
          creationSource: "provider",
        },
      } as OrchestrationV2DomainEvent);
      yield* Effect.yieldNow;
      assert.strictEqual((yield* coordinator.get({ groupId: group.groupId })).messages.length, 2);

      // Concurrent sends do not overwrite each other.
      yield* Effect.all(
        [
          coordinator.send({ groupId: group.groupId, text: "@architect first concurrent" }),
          coordinator.send({ groupId: group.groupId, text: "@coder second concurrent" }),
        ],
        { concurrency: "unbounded" },
      );
      assert.strictEqual((yield* coordinator.get({ groupId: group.groupId })).messages.length, 4);

      const deleted = yield* coordinator.delete({ groupId: group.groupId });
      assert.isTrue(deleted);
      assert.strictEqual((yield* coordinator.list).length, 0);
    }).pipe(Effect.scoped, Effect.provide(layerTest));
  }),
);
