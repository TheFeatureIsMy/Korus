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
import { parseGroupInviteUrl } from "../cli/groupAgent.ts";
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

it.effect(
  "supports isolated single-group invites, explicit-mention human chat, reverse agent bridge, and revocation",
  () =>
    Effect.gen(function* () {
      const dispatched: Array<{
        readonly type: string;
        readonly threadId?: string;
        readonly text?: string;
      }> = [];
      const eventQueue = yield* Queue.unbounded<OrchestrationV2DomainEvent>();
      const hostDeployDispatched = yield* Deferred.make<void>();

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
              yield* Deferred.succeed(hostDeployDispatched, undefined).pipe(Effect.ignore);
            }
            const now = yield* DateTime.now;
            return { acceptedAt: now, emittedEvents: [] } as never;
          }),
        streamDomainEvents: Stream.fromQueue(eventQueue),
      });

      const layerTest = GroupTurnCoordinator.layer.pipe(
        Layer.provideMerge(mockOrchestrator),
        Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "t3-group-collab-" })),
        Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
      );

      yield* Effect.gen(function* () {
        const coordinator = yield* GroupTurnCoordinator.GroupTurnCoordinator;
        const group = yield* coordinator.create({
          title: "Launch Squad",
          projectId: ProjectId.make("project:launch"),
          cwd: "/tmp/launch",
          ownerHandle: "host",
          ownerLabel: "Host",
          requireExplicitMention: true,
          participants: [
            {
              handle: "deploy",
              label: "Deploy Bot",
              driverKind: ProviderDriverKind.make("claudeAgent"),
              providerInstanceId: ProviderInstanceId.make("claudeAgent"),
              model: "claude-sonnet-4-6",
              rolePrompt: "Handle releases and deployments.",
              runtimeMode: "approval-required",
            },
          ],
        });

        // Create single-group invite for Alice with bridge enabled.
        const createdInvite = yield* coordinator.createInvite({
          groupId: group.groupId,
          presetHandle: "alice",
          presetLabel: "Alice",
          allowAgentBridge: true,
        });
        const parsedUrl = parseGroupInviteUrl(
          `https://host.example/group-guest?invite=${createdInvite.invite.inviteId}#token=${createdInvite.inviteToken}`,
        );
        assert.isNotNull(parsedUrl);
        assert.strictEqual(parsedUrl?.inviteId, createdInvite.invite.inviteId);
        assert.strictEqual(parsedUrl?.token, createdInvite.inviteToken);

        // Alice redeems invite in browser.
        const redeemed = yield* coordinator.redeemGuestInvite({
          inviteId: createdInvite.invite.inviteId,
          token: createdInvite.inviteToken,
          label: "Alice",
        });
        assert.strictEqual(redeemed.member.handle, "alice");
        assert.strictEqual(redeemed.group.groupId, group.groupId);

        // Plain human chat does NOT trigger @deploy when requireExplicitMention is true.
        const chatRes = yield* coordinator.sendAsGuest(
          createdInvite.invite.inviteId,
          redeemed.sessionToken,
          "Hey @host ready to test staging?",
        );
        assert.deepStrictEqual(chatRes.dispatchedHandles, []);
        assert.strictEqual(chatRes.message.senderHandle, "alice");
        assert.deepStrictEqual(chatRes.message.humanMentions, ["host"]);
        assert.strictEqual(dispatched.filter((d) => d.type === "message.dispatch").length, 0);

        // Alice attaches her local agent over the reverse bridge.
        const registered = yield* coordinator.registerBridge({
          inviteId: createdInvite.invite.inviteId,
          token: createdInvite.inviteToken,
          handle: "alice-local",
          label: "Alice Local Service",
          model: "claude",
          cwd: "/Users/alice/service",
        });
        assert.strictEqual(registered.participant.kind, "remote-bridge");

        const bridgeStream = yield* coordinator.streamBridgeDispatches(registered.bridgeToken);
        const bridgeEvents = yield* Queue.unbounded<unknown>();
        const dispatchReceived = yield* Deferred.make<string>();
        yield* bridgeStream.pipe(
          Stream.runForEach((evt) =>
            Effect.gen(function* () {
              yield* Queue.offer(bridgeEvents, evt);
              if (evt.type === "dispatch") {
                yield* Deferred.succeed(dispatchReceived, evt.dispatchId).pipe(Effect.ignore);
              }
            }),
          ),
          Effect.forkScoped,
        );
        // Wait for ready event so bridge connection is registered online.
        const readyEvt = (yield* Queue.take(bridgeEvents)) as { readonly type: string };
        assert.strictEqual(readyEvt.type, "ready");

        // Host mentions Alice's local agent; it executes locally and replies chaining to @deploy!
        const hostSent = yield* coordinator.send({
          groupId: group.groupId,
          text: "@alice-local restart your local API and check health",
        });
        assert.deepStrictEqual(hostSent.dispatchedHandles, ["alice-local"]);

        const dispatchId = yield* Deferred.await(dispatchReceived);
        yield* coordinator.submitBridgeResult(registered.bridgeToken, {
          dispatchId,
          text: "Local API restarted and green. @deploy please push release v1.2.",
        });

        // Chained mention should have dispatched host's local @deploy agent!
        yield* Deferred.await(hostDeployDispatched);
        const localDispatches = dispatched.filter((d) => d.type === "message.dispatch");
        assert.strictEqual(localDispatches.length, 1);
        assert.include(localDispatches[0]?.text ?? "", "push release v1.2");

        // Revoking Alice's invite immediately rejects guest sends and detaches her remote agent.
        const afterRevoke = yield* coordinator.revokeInvite({
          groupId: group.groupId,
          inviteId: createdInvite.invite.inviteId,
        });
        assert.strictEqual(
          afterRevoke.participants.some((p) => p.handle === "alice-local"),
          false,
        );
        const rejected = yield* coordinator
          .sendAsGuest(createdInvite.invite.inviteId, redeemed.sessionToken, "still here?")
          .pipe(Effect.flip);
        assert.strictEqual(rejected._tag, "GroupAccessError");
        if (rejected._tag === "GroupAccessError") {
          assert.strictEqual(rejected.reason, "revoked");
        }
      }).pipe(Effect.scoped, Effect.provide(layerTest));
    }),
);

it.effect(
  "enforces single-use invites, bearer member tokens, active guest leave, and adding participants",
  () =>
    Effect.gen(function* () {
      const eventQueue = yield* Queue.unbounded<OrchestrationV2DomainEvent>();
      const mockOrchestrator = Layer.mock(Orchestrator.OrchestratorV2)({
        dispatch: () =>
          Effect.map(DateTime.now, (now) => ({ acceptedAt: now, emittedEvents: [] }) as never),
        streamDomainEvents: Stream.fromQueue(eventQueue),
      });

      const layerTest = GroupTurnCoordinator.layer.pipe(
        Layer.provideMerge(mockOrchestrator),
        Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "t3-group-m0-" })),
        Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
      );

      yield* Effect.gen(function* () {
        const coordinator = yield* GroupTurnCoordinator.GroupTurnCoordinator;
        const group = yield* coordinator.create({
          title: "Single-Use Invite Room",
          projectId: ProjectId.make("project:m0"),
          cwd: "/tmp/m0",
          requireExplicitMention: true,
          participants: [
            {
              handle: "lead",
              label: "Lead Agent",
              driverKind: ProviderDriverKind.make("claudeAgent"),
              providerInstanceId: ProviderInstanceId.make("claudeAgent"),
              model: "claude-sonnet-4-6",
              rolePrompt: "Lead",
            },
          ],
        });
        assert.strictEqual(group.participants[0]?.ownerMemberId, "owner");

        // Host can add another local agent after group creation.
        const withReviewer = yield* coordinator.addParticipant({
          groupId: group.groupId,
          participant: {
            handle: "reviewer",
            label: "Code Reviewer",
            driverKind: ProviderDriverKind.make("codex"),
            providerInstanceId: ProviderInstanceId.make("codex"),
            model: "gpt-5.4",
            rolePrompt: "Review patches",
          },
        });
        assert.strictEqual(withReviewer.participants.length, 2);
        assert.strictEqual(withReviewer.participants[1]?.ownerMemberId, "owner");

        // Default invite is single-use (maxUses === 1).
        const invite = yield* coordinator.createInvite({
          groupId: group.groupId,
          presetLabel: "Alice",
          presetHandle: "alice",
          allowAgentBridge: true,
        });
        assert.strictEqual(invite.invite.maxUses, 1);

        const firstRedeem = yield* coordinator.redeemGuestInvite({
          inviteId: invite.invite.inviteId,
          token: invite.inviteToken,
        });
        assert.isTrue(firstRedeem.memberToken.startsWith("grp1."));
        assert.strictEqual(firstRedeem.member.handle, "alice");

        // A second redemption of the same single-use invite is rejected with conflict.
        const secondRedeemErr = yield* coordinator
          .redeemGuestInvite({
            inviteId: invite.invite.inviteId,
            token: invite.inviteToken,
            label: "Intruder",
          })
          .pipe(Effect.flip);
        assert.strictEqual(secondRedeemErr._tag, "GroupAccessError");
        if (secondRedeemErr._tag === "GroupAccessError") {
          assert.strictEqual(secondRedeemErr.reason, "conflict");
        }

        // Bearer token works without passing inviteId hint.
        const snap = yield* coordinator.getGuestSnapshot("", firstRedeem.memberToken);
        assert.strictEqual(snap.member.memberId, firstRedeem.member.memberId);
        const sent = yield* coordinator.sendAsGuest(
          "",
          firstRedeem.memberToken,
          "Hello via Bearer",
        );
        assert.strictEqual(sent.message.senderHandle, "alice");

        // Attach Alice's local agent — ownerMemberId binds to Alice.
        const bridge = yield* coordinator.registerBridge({
          inviteId: invite.invite.inviteId,
          token: invite.inviteToken,
          handle: "alice-bot",
          label: "Alice Bot",
        });
        assert.strictEqual(bridge.participant.ownerMemberId, firstRedeem.member.memberId);

        // Alice actively leaves via Bearer token: member + agent removed, single-use invite revoked.
        const left = yield* coordinator.leaveAsGuest("", firstRedeem.memberToken);
        assert.isTrue(left.left);
        const afterLeave = yield* coordinator.get({ groupId: group.groupId });
        assert.strictEqual(
          afterLeave.members.some((m) => m.memberId === firstRedeem.member.memberId),
          false,
        );
        assert.strictEqual(
          afterLeave.participants.some((p) => p.handle === "alice-bot"),
          false,
        );
        const postLeaveErr = yield* coordinator
          .sendAsGuest("", firstRedeem.memberToken, "after leave")
          .pipe(Effect.flip);
        assert.strictEqual(postLeaveErr._tag, "GroupAccessError");
      }).pipe(Effect.scoped, Effect.provide(layerTest));
    }),
);

it.effect(
  "supports bearer-registered bridges, streaming progress, owner-only approval isolation, diff summaries, and push tokens",
  () =>
    Effect.gen(function* () {
      const eventQueue = yield* Queue.unbounded<OrchestrationV2DomainEvent>();
      const mockOrchestrator = Layer.mock(Orchestrator.OrchestratorV2)({
        dispatch: () =>
          Effect.map(DateTime.now, (now) => ({ acceptedAt: now, emittedEvents: [] }) as never),
        streamDomainEvents: Stream.fromQueue(eventQueue),
      });

      const layerTest = GroupTurnCoordinator.layer.pipe(
        Layer.provideMerge(mockOrchestrator),
        Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "t3-group-m2-" })),
        Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
      );

      yield* Effect.gen(function* () {
        const coordinator = yield* GroupTurnCoordinator.GroupTurnCoordinator;
        const group = yield* coordinator.create({
          title: "Bridge Approval Room",
          projectId: ProjectId.make("project:m2"),
          cwd: "/tmp/m2",
          requireExplicitMention: true,
          participants: [
            {
              handle: "host-bot",
              label: "Host Bot",
              driverKind: ProviderDriverKind.make("claudeAgent"),
              providerInstanceId: ProviderInstanceId.make("claudeAgent"),
              model: "claude-sonnet-4-6",
              rolePrompt: "Host helper",
            },
          ],
        });

        const aliceInvite = yield* coordinator.createInvite({
          groupId: group.groupId,
          presetLabel: "Alice",
          presetHandle: "alice",
          allowAgentBridge: true,
        });
        const bobInvite = yield* coordinator.createInvite({
          groupId: group.groupId,
          presetLabel: "Bob",
          presetHandle: "bob",
          allowAgentBridge: false,
        });

        const alice = yield* coordinator.redeemGuestInvite({
          inviteId: aliceInvite.invite.inviteId,
          token: aliceInvite.inviteToken,
        });
        const bob = yield* coordinator.redeemGuestInvite({
          inviteId: bobInvite.invite.inviteId,
          token: bobInvite.inviteToken,
        });

        // Alice registers her local agent using ONLY her Bearer memberToken.
        const registered = yield* coordinator.registerBridge(
          {
            handle: "alice-dev",
            label: "Alice Dev",
            model: "claude-sonnet-4-6",
            cwd: "/Users/alice/repo",
          },
          alice.memberToken,
        );
        assert.strictEqual(registered.participant.ownerMemberId, alice.member.memberId);

        const bridgeStream = yield* coordinator.streamBridgeDispatches(registered.bridgeToken);
        const bridgeEvents = yield* Queue.unbounded<unknown>();
        const dispatchDeferred = yield* Deferred.make<string>();
        const approvalDecisionDeferred = yield* Deferred.make<string>();

        yield* bridgeStream.pipe(
          Stream.runForEach((evt) =>
            Effect.gen(function* () {
              yield* Queue.offer(bridgeEvents, evt);
              if (evt.type === "dispatch") {
                yield* Deferred.succeed(dispatchDeferred, evt.dispatchId).pipe(Effect.ignore);
              }
              if (evt.type === "approval_decision") {
                yield* Deferred.succeed(approvalDecisionDeferred, evt.decision).pipe(Effect.ignore);
              }
            }),
          ),
          Effect.forkScoped,
        );
        yield* Queue.take(bridgeEvents); // ready

        // Register Expo push token for Alice.
        const pushReg = yield* coordinator.registerGuestPushToken(
          "",
          alice.memberToken,
          "ExponentPushToken[alice-test-token]",
        );
        assert.isTrue(pushReg.registered);

        // Bob triggers Alice's local agent.
        yield* coordinator.sendAsGuest("", bob.memberToken, "@alice-dev run unit tests");
        const dispatchId = yield* Deferred.await(dispatchDeferred);

        // Alice's bridge streams progress & requests approval.
        yield* coordinator.submitBridgeProgress(registered.bridgeToken, {
          dispatchId,
          activity: "Running tests",
          text: "Inspecting test suite...",
        });
        const pendingApproval = yield* coordinator.requestBridgeApproval(registered.bridgeToken, {
          dispatchId,
          approvalId: "req-shell-1",
          title: "Run pnpm test",
          detail: "Command: pnpm test",
          requestKind: "command",
        });
        assert.strictEqual(pendingApproval.ownerMemberId, alice.member.memberId);

        // Bob CANNOT approve Alice's local agent (must fail with forbidden).
        const bobAttempt = yield* coordinator
          .decideGroupApproval("", bob.memberToken, "req-shell-1", { decision: "accept" })
          .pipe(Effect.flip);
        assert.strictEqual(bobAttempt._tag, "GroupAccessError");
        if (bobAttempt._tag === "GroupAccessError") {
          assert.strictEqual(bobAttempt.reason, "forbidden");
        }

        // Host ALSO cannot approve Alice's local agent (owner isolation holds against host too).
        const hostAttemptOnAlice = yield* coordinator
          .decideGroupApprovalAsHost({
            groupId: group.groupId,
            approvalId: "req-shell-1",
            decision: "accept",
          })
          .pipe(Effect.flip);
        assert.strictEqual(hostAttemptOnAlice._tag, "GroupThreadError");

        // Alice (the owner) approves -> bridge receives approval_decision over SSE.
        const aliceDecide = yield* coordinator.decideGroupApproval(
          "",
          alice.memberToken,
          "req-shell-1",
          { decision: "accept" },
        );
        assert.isTrue(aliceDecide.decided);
        const receivedDecision = yield* Deferred.await(approvalDecisionDeferred);
        assert.strictEqual(receivedDecision, "accept");

        // Bridge submits final reply with diffSummary.
        yield* coordinator.submitBridgeResult(registered.bridgeToken, {
          dispatchId,
          text: "All tests pass after fixing edge case.",
          diffSummary: {
            filesChanged: 2,
            insertions: 18,
            deletions: 4,
            files: ["src/auth.ts", "src/auth.test.ts"],
          },
        });
        const latest = yield* coordinator.get({ groupId: group.groupId });
        const lastMsg = latest.messages[latest.messages.length - 1];
        assert.strictEqual(lastMsg?.senderHandle, "alice-dev");
        assert.strictEqual(lastMsg?.diffSummary?.filesChanged, 2);
        assert.strictEqual(lastMsg?.diffSummary?.insertions, 18);
        assert.strictEqual(latest.pendingApprovals.length, 0);

        // Host pulls an agent from another of its own machines via unredeemed invite -> ownerMemberId === "owner".
        const vpsInvite = yield* coordinator.createInvite({
          groupId: group.groupId,
          presetLabel: "VPS",
          allowAgentBridge: true,
        });
        const vpsBridge = yield* coordinator.registerBridge({
          inviteId: vpsInvite.invite.inviteId,
          token: vpsInvite.inviteToken,
          handle: "vps-coder",
          label: "VPS Coder",
        });
        assert.strictEqual(vpsBridge.participant.ownerMemberId, "owner");

        const vpsStream = yield* coordinator.streamBridgeDispatches(vpsBridge.bridgeToken);
        const vpsReady = yield* Deferred.make<void>();
        const vpsDispatchId = yield* Deferred.make<string>();
        const vpsDecision = yield* Deferred.make<string>();
        yield* vpsStream.pipe(
          Stream.runForEach((evt) =>
            Effect.gen(function* () {
              if (evt.type === "ready") {
                yield* Deferred.succeed(vpsReady, undefined).pipe(Effect.ignore);
              } else if (evt.type === "dispatch") {
                yield* Deferred.succeed(vpsDispatchId, evt.dispatchId).pipe(Effect.ignore);
              } else if (evt.type === "approval_decision") {
                yield* Deferred.succeed(vpsDecision, evt.decision).pipe(Effect.ignore);
              }
            }),
          ),
          Effect.forkScoped,
        );
        yield* Deferred.await(vpsReady);

        yield* coordinator.send({ groupId: group.groupId, text: "@vps-coder deploy preview" });
        const vpsDId = yield* Deferred.await(vpsDispatchId);
        const vpsApproval = yield* coordinator.requestBridgeApproval(vpsBridge.bridgeToken, {
          dispatchId: vpsDId,
          approvalId: "req-vps-1",
          title: "Run deploy script",
        });
        assert.strictEqual(vpsApproval.ownerMemberId, "owner");

        const hostDecisionRes = yield* coordinator.decideGroupApprovalAsHost({
          groupId: group.groupId,
          approvalId: "req-vps-1",
          decision: "accept",
        });
        assert.isTrue(hostDecisionRes.decided);
        assert.strictEqual(yield* Deferred.await(vpsDecision), "accept");
      }).pipe(Effect.scoped, Effect.provide(layerTest));
    }),
);
