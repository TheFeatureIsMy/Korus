import { assert, describe, it } from "@effect/vitest";
import {
  DEFAULT_SERVER_SETTINGS,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  RunId,
  ThreadId,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2ServerCommand,
  type ServerProvider,
} from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as Scheduler from "../scheduling/Scheduler.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as ThreadManagement from "./ThreadManagementService.ts";
import * as UsageLimitRecoveryWorker from "./UsageLimitRecoveryWorker.ts";
import {
  limitFailoverCommand,
  limitRecoveryCommand,
  MAX_AUTO_FAILOVER_HOPS,
} from "./UsageLimitRecoveryWorker.ts";

it.effect("idle sweeps skip SQL until the next wake time or a relevant event", () =>
  Effect.gen(function* () {
    yield* TestClock.setTime(Date.parse("2026-07-01T09:00:00.000Z"));
    const startMs = Date.parse("2026-07-01T09:00:00.000Z");
    const queries = yield* Queue.unbounded<number>();
    const events = yield* Queue.unbounded<OrchestrationV2DomainEvent>();
    const layer = UsageLimitRecoveryWorker.layer.pipe(
      Layer.provide(
        Layer.mergeAll(
          Scheduler.layer,
          Layer.mock(ProjectionStore.ProjectionStoreV2)({
            getLimitRecoveryCandidates: () =>
              Clock.currentTimeMillis.pipe(
                Effect.flatMap((nowMs) => Queue.offer(queries, nowMs - startMs)),
                Effect.as([]),
              ),
            // One armed thread resets at 60s.
            getLimitRecoveryWakeAt: (now) =>
              Effect.succeed(
                DateTime.toEpochMillis(now) < startMs + 60_000 ? startMs + 60_000 : null,
              ),
          }),
          Layer.mock(ThreadManagement.ThreadManagementService)({}),
          Layer.mock(Orchestrator.OrchestratorV2)({
            streamDomainEvents: Stream.fromQueue(events),
          }),
          Layer.mock(ServerSettings.ServerSettingsService)({
            getSettings: Effect.succeed({
              autoResumeLimitedThreads: true,
              autoFailoverLimitedThreads: false,
              snoozeLimitedThreads: false,
            } as never),
            streamChanges: Stream.never,
          }),
        ),
      ),
    );
    yield* Effect.gen(function* () {
      assert.equal(yield* Queue.take(queries), 0);
      // Eleven idle ticks before the recorded wake time, then the wake tick itself.
      yield* TestClock.adjust("60 seconds");
      assert.equal(yield* Queue.take(queries), 60_000);
      yield* Queue.offer(events, {
        type: "turn-item.updated",
        payload: { type: "assistant_message" },
      } as never);
      yield* TestClock.adjust("30 seconds");
      yield* Queue.offer(events, { type: "run.updated", payload: { status: "failed" } } as never);
      yield* TestClock.adjust("5 seconds");
      // A streaming item at 90s does not wake it; the failed run does on the 95s tick.
      assert.equal(yield* Queue.take(queries), 95_000);
    }).pipe(Effect.provide(layer));
  }),
);

const HOUR_MS = 60 * 60 * 1000;
const nowMs = Date.parse("2026-10-19T12:00:00.000Z");

const codexPrimary = ProviderInstanceId.make("codex");
const codexSecondary = ProviderInstanceId.make("codex-2");
const claudeFallback = ProviderInstanceId.make("claudeAgent");

const makeProvider = (
  instanceId: ProviderInstanceId,
  driver: "codex" | "claudeAgent",
  exhausted = false,
): ServerProvider => ({
  instanceId,
  driver: ProviderDriverKind.make(driver),
  enabled: true,
  installed: true,
  version: null,
  status: "ready",
  auth: { status: "authenticated" },
  checkedAt: "2026-10-19T11:00:00.000Z",
  models: [],
  slashCommands: [],
  skills: [],
  ...(exhausted
    ? {
        usageLimits: {
          checkedAt: "2026-10-19T11:00:00.000Z",
          windows: [
            {
              id: "five_hour",
              kind: "session",
              label: "Session",
              usedPercent: 100,
              windowDurationMins: 300,
              resetsAt: "2026-10-19T16:00:00.000Z",
            },
          ],
        },
      }
    : {}),
});

const failedThread = (
  failedAgoMs: number,
  resetAgoMs: number,
  overrides: Partial<ProjectionStore.ProjectionLimitRecoveryCandidate> = {},
): ProjectionStore.ProjectionLimitRecoveryCandidate => {
  const failedAt = DateTime.makeUnsafe(nowMs - failedAgoMs);
  return {
    id: ThreadId.make("thread:limited"),
    projectId: ProjectId.make("project:1"),
    status: "failed",
    lastErrorClass: "usage_limit",
    usageLimitResetAt: DateTime.formatIso(DateTime.makeUnsafe(nowMs - resetAgoMs)),
    latestRunId: RunId.make("run:limited"),
    latestRunCompletedAt: failedAt,
    updatedAt: failedAt,
    archivedAt: null,
    settledOverride: null,
    pendingRuntimeRequest: null,
    limitRecovery: null,
    snoozedUntil: null,
    modelSelection: { instanceId: codexPrimary, model: "gpt-6.1-sol" },
    ...overrides,
  };
};

describe("limitRecoveryCommand arming", () => {
  it("does not freshly arm a failure whose reset passed days ago", () => {
    const thread = failedThread(5 * 24 * HOUR_MS, 4 * 24 * HOUR_MS);
    assert.isNull(limitRecoveryCommand(thread, true, nowMs));
    assert.isNull(limitRecoveryCommand(thread, true, nowMs, true));
  });

  it("still arms a failure whose reset only just passed", () => {
    const thread = failedThread(6 * HOUR_MS, HOUR_MS);
    const arm = limitRecoveryCommand(thread, true, nowMs);
    assert.equal(arm?.type, "thread.metadata.update");
  });
});

describe("limitFailoverCommand", () => {
  const providers = [
    makeProvider(codexPrimary, "codex", true),
    makeProvider(codexSecondary, "codex", false),
    makeProvider(claudeFallback, "claudeAgent", false),
  ];

  it("prefers healthy sibling account and dispatches manualContinuationOfRunId in-place", () => {
    const thread = failedThread(5 * 60 * 1000, -HOUR_MS);
    const plan = limitFailoverCommand({
      thread,
      providers,
      fallbackSelection: { instanceId: claudeFallback, model: "claude-fable-5-1" },
      nowMs,
    });

    assert.equal(plan?.target.reason, "sibling-account");
    assert.equal(plan?.command.type, "message.dispatch");
    assert.equal(plan?.command.manualContinuationOfRunId, thread.latestRunId);
    assert.deepEqual(plan?.command.modelSelection, {
      instanceId: codexSecondary,
      model: "gpt-6.1-sol",
    });
  });

  it("falls back to fallbackModelSelection when siblings are exhausted", () => {
    const thread = failedThread(5 * 60 * 1000, -HOUR_MS);
    const plan = limitFailoverCommand({
      thread,
      providers: [
        makeProvider(codexPrimary, "codex", true),
        makeProvider(codexSecondary, "codex", true),
        makeProvider(claudeFallback, "claudeAgent", false),
      ],
      fallbackSelection: { instanceId: claudeFallback, model: "claude-fable-5-1" },
      nowMs,
    });

    assert.equal(plan?.target.reason, "fallback-model");
    assert.deepEqual(plan?.command.modelSelection, {
      instanceId: claudeFallback,
      model: "claude-fable-5-1",
    });
  });

  it("rejects stale failures and threads already armed with limitRecovery for the run", () => {
    assert.isNull(
      limitFailoverCommand({
        thread: failedThread(36 * HOUR_MS, -HOUR_MS),
        providers,
        fallbackSelection: null,
        nowMs,
      }),
    );
    assert.isNull(
      limitFailoverCommand({
        thread: failedThread(5 * 60 * 1000, -HOUR_MS, {
          limitRecovery: {
            runId: RunId.make("run:limited"),
            resetAt: DateTime.formatIso(DateTime.makeUnsafe(nowMs + HOUR_MS)),
            autoResume: false,
            requestId: "req-1" as never,
          },
        }),
        providers,
        fallbackSelection: null,
        nowMs,
      }),
    );
  });
});

it.effect("sweep enforces MAX_AUTO_FAILOVER_HOPS and falls back to limitRecoveryCommand when exhausted", () =>
  Effect.gen(function* () {
    yield* TestClock.setTime(nowMs);
    const dispatches = yield* Queue.unbounded<OrchestrationV2ServerCommand>();
    const armed = yield* Queue.unbounded<RunId>();
    const events = yield* Queue.unbounded<OrchestrationV2DomainEvent>();
    let currentCandidate: ProjectionStore.ProjectionLimitRecoveryCandidate | null = null;

    const codex3 = ProviderInstanceId.make("codex-3");
    const codex4 = ProviderInstanceId.make("codex-4");
    const codex5 = ProviderInstanceId.make("codex-5");

    const layer = UsageLimitRecoveryWorker.layer.pipe(
      Layer.provide(
        Layer.mergeAll(
          Scheduler.layer,
          Layer.mock(ProjectionStore.ProjectionStoreV2)({
            getLimitRecoveryCandidates: () =>
              Effect.succeed(currentCandidate ? [currentCandidate] : []),
            getLimitRecoveryWakeAt: () => Effect.succeed(null),
          }),
          Layer.mock(ThreadManagement.ThreadManagementService)({
            dispatch: (command) => {
              currentCandidate = null;
              return Queue.offer(dispatches, command).pipe(
                Effect.as({ sequence: 1, storedEvents: [] }),
              );
            },
          }),
          Layer.mock(Orchestrator.OrchestratorV2)({
            streamDomainEvents: Stream.fromQueue(events),
            autoArmLimitRecovery: (input) => Queue.offer(armed, input.limitRecovery.runId),
          }),
          Layer.mock(ProviderRegistry.ProviderRegistry)({
            getProviders: Effect.succeed([
              makeProvider(codexPrimary, "codex", false),
              makeProvider(codexSecondary, "codex", false),
              makeProvider(codex3, "codex", false),
              makeProvider(codex4, "codex", false),
              makeProvider(codex5, "codex", false),
            ]),
          }),
          Layer.mock(ServerSettings.ServerSettingsService)({
            getSettings: Effect.succeed({
              ...DEFAULT_SERVER_SETTINGS,
              providerInstances: {
                [codexPrimary]: { driver: ProviderDriverKind.make("codex"), enabled: true, config: {} },
                [codexSecondary]: { driver: ProviderDriverKind.make("codex"), enabled: true, config: {} },
                [codex3]: { driver: ProviderDriverKind.make("codex"), enabled: true, config: {} },
                [codex4]: { driver: ProviderDriverKind.make("codex"), enabled: true, config: {} },
                [codex5]: { driver: ProviderDriverKind.make("codex"), enabled: true, config: {} },
              },
              autoResumeLimitedThreads: true,
              autoFailoverLimitedThreads: true,
              snoozeLimitedThreads: false,
            }),
            streamChanges: Stream.never,
          }),
        ),
      ),
    );

    yield* Effect.gen(function* () {
      let currentInstance = codexPrimary;
      for (let hop = 0; hop < MAX_AUTO_FAILOVER_HOPS; hop += 1) {
        const runId = RunId.make(`run:hop:${hop}`);
        currentCandidate = failedThread(1000, -HOUR_MS, {
          latestRunId: runId,
          modelSelection: { instanceId: currentInstance, model: "gpt-6.1-sol" },
        });
        yield* Queue.offer(events, { type: "run.updated", payload: { status: "failed" } } as never);
        yield* Effect.yieldNow;
        yield* TestClock.adjust("5 seconds");
        const dispatched = yield* Queue.take(dispatches);
        assert.equal(dispatched.type, "message.dispatch");
        if (dispatched.type === "message.dispatch" && dispatched.modelSelection) {
          currentInstance = dispatched.modelSelection.instanceId;
        }
      }

      // The next failure hits MAX_AUTO_FAILOVER_HOPS and falls back to wait-for-reset arming.
      const overflowRunId = RunId.make("run:hop:overflow");
      currentCandidate = failedThread(1000, -HOUR_MS, {
        latestRunId: overflowRunId,
        modelSelection: { instanceId: currentInstance, model: "gpt-6.1-sol" },
      });
      yield* Queue.offer(events, { type: "run.updated", payload: { status: "failed" } } as never);
      yield* Effect.yieldNow;
      yield* TestClock.adjust("5 seconds");
      assert.equal(yield* Queue.take(armed), overflowRunId);
    }).pipe(Effect.provide(layer));
  }),
);
