import {
  CommandId,
  MessageId,
  type ModelSelection,
  type OrchestrationV2Command,
  type OrchestrationV2DomainEvent,
  type ProviderInstanceId,
  type RunId,
  type ServerProvider,
  type ServerSettings as ServerSettingsContract,
  type ThreadId,
} from "@t3tools/contracts";
import { routineSpan } from "@t3tools/shared/observability";
import {
  providerAccountKey,
  resolveUsageLimitFailoverSelection,
  type UsageLimitFailoverTarget,
} from "@t3tools/shared/usageLimits";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";

import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as DueHint from "../scheduling/DueHint.ts";
import * as Scheduler from "../scheduling/Scheduler.ts";
import { forkParked } from "../serverActivation.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as ThreadManagement from "./ThreadManagementService.ts";

export const MAX_OVERDUE_ARM_MS = 24 * 60 * 60 * 1000;
export const MAX_AUTO_FAILOVER_HOPS = 3;
const FAILOVER_CHAIN_TTL_MS = 30 * 60 * 1000;
const DEFAULT_ACCOUNT_COOLDOWN_MS = 3 * 60 * 1000;
const MAX_ACCOUNT_COOLDOWN_MS = 15 * 60 * 1000;

export interface LimitFailoverPlan {
  readonly command: Extract<OrchestrationV2Command, { readonly type: "message.dispatch" }>;
  readonly target: UsageLimitFailoverTarget;
}

export function limitFailoverCommand(input: {
  readonly thread: ProjectionStore.ProjectionLimitRecoveryCandidate;
  readonly providers: readonly ServerProvider[];
  readonly fallbackSelection: ModelSelection | null;
  readonly settings?:
    | Pick<ServerSettingsContract, "providerInstances" | "projectSettingsOverrides">
    | undefined;
  readonly excludeInstanceIds?: ReadonlySet<ProviderInstanceId>;
  readonly excludeAccountKeys?: ReadonlySet<string>;
  readonly nowMs: number;
}): LimitFailoverPlan | null {
  const { thread, nowMs } = input;
  if (
    thread.status !== "failed" ||
    thread.lastErrorClass !== "usage_limit" ||
    !thread.latestRunId ||
    thread.archivedAt !== null ||
    thread.settledOverride === "settled" ||
    thread.pendingRuntimeRequest !== null ||
    thread.modelSelection === undefined
  ) {
    return null;
  }
  if (thread.limitRecovery?.runId === thread.latestRunId) {
    return null;
  }
  const failedAtMs = DateTime.toEpochMillis(thread.latestRunCompletedAt ?? thread.updatedAt);
  if (nowMs - failedAtMs > MAX_OVERDUE_ARM_MS) {
    return null;
  }

  const target = resolveUsageLimitFailoverSelection({
    currentSelection: thread.modelSelection,
    fallbackSelection: input.fallbackSelection,
    providers: input.providers,
    now: nowMs,
    ...(input.settings ? { settings: input.settings } : {}),
    ...(thread.projectId !== undefined ? { projectId: thread.projectId } : {}),
    ...(input.excludeInstanceIds ? { excludeInstanceIds: input.excludeInstanceIds } : {}),
    ...(input.excludeAccountKeys ? { excludeAccountKeys: input.excludeAccountKeys } : {}),
  });
  if (target === null) {
    return null;
  }

  const identity = `${thread.id}:${thread.latestRunId}:${target.selection.instanceId}`;
  return {
    target,
    command: {
      type: "message.dispatch",
      commandId: CommandId.make(`limit-failover:${identity}`),
      messageId: MessageId.make(`limit-failover:${identity}`),
      threadId: thread.id,
      manualContinuationOfRunId: thread.latestRunId,
      modelSelection: target.selection,
      text: "Continue where you left off.",
      attachments: [],
      dispatchMode: { type: "start_immediately" },
      createdBy: "agent",
      creationSource: "server",
    },
  };
}

export function limitRecoveryCommand(
  thread: ProjectionStore.ProjectionLimitRecoveryCandidate,
  autoResume: boolean,
  nowMs: number,
  snooze = false,
): OrchestrationV2Command | null {
  if (
    thread.status !== "failed" ||
    thread.lastErrorClass !== "usage_limit" ||
    !thread.latestRunId ||
    !thread.usageLimitResetAt ||
    thread.archivedAt !== null ||
    thread.settledOverride === "settled" ||
    thread.pendingRuntimeRequest !== null
  )
    return null;
  const resetMs = Date.parse(thread.usageLimitResetAt);
  // An already-expired window reported with a fresh failure cannot start a retry loop.
  if (
    !Number.isFinite(resetMs) ||
    resetMs <= DateTime.toEpochMillis(thread.latestRunCompletedAt ?? thread.updatedAt)
  )
    return null;
  const identity = `${thread.id}:${thread.latestRunId}:${resetMs}`;
  const recovery = thread.limitRecovery;
  if (recovery?.runId !== thread.latestRunId || recovery.resetAt !== thread.usageLimitResetAt) {
    if (nowMs - resetMs > MAX_OVERDUE_ARM_MS) return null;
    if (!autoResume && (!snooze || resetMs <= nowMs)) return null;
    return {
      type: "thread.metadata.update",
      commandId: CommandId.make(`limit-arm:${identity}`),
      threadId: thread.id,
      limitRecovery: {
        runId: thread.latestRunId,
        resetAt: thread.usageLimitResetAt,
        autoResume,
        snooze: snooze && resetMs > nowMs,
      },
    };
  }
  if (
    !recovery.autoResume ||
    resetMs > nowMs ||
    (thread.snoozedUntil != null && DateTime.toEpochMillis(thread.snoozedUntil) > nowMs)
  )
    return null;
  const deliveryIdentity = `${identity}:${recovery.requestId ?? "legacy"}`;
  return {
    type: "message.dispatch",
    commandId: CommandId.make(`limit-resume:${deliveryIdentity}`),
    messageId: MessageId.make(`limit-resume:${deliveryIdentity}`),
    threadId: thread.id,
    usageLimitContinuationOfRunId: thread.latestRunId,
    ...(recovery.requestId === undefined
      ? {}
      : { usageLimitRecoveryRequestId: recovery.requestId }),
    text: "Continue where you left off.",
    attachments: [],
    dispatchMode: { type: "start_immediately" },
    createdBy: "agent",
    creationSource: "server",
  };
}

// Events that can make a thread a candidate or change its command; streaming items cannot.
const affectsLimitRecovery = (event: OrchestrationV2DomainEvent) =>
  event.type.startsWith("thread.") ||
  event.type === "run.created" ||
  event.type === "run.updated" ||
  event.type === "runtime-request.updated" ||
  event.type.startsWith("provider-session.") ||
  (event.type === "turn-item.updated" && event.payload.type === "error");

interface FailoverChainEntry {
  readonly attemptedRunIds: Set<RunId>;
  readonly excludedInstanceIds: Set<ProviderInstanceId>;
  readonly excludedAccountKeys: Set<string>;
  hops: number;
  updatedAtMs: number;
}

const makeSweep = Effect.gen(function* () {
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const threads = yield* ThreadManagement.ThreadManagementService;
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const settings = yield* ServerSettings.ServerSettingsService;
  const providerRegistry = yield* Effect.serviceOption(ProviderRegistry.ProviderRegistry);
  const due = DueHint.make();
  const failoverChains = new Map<ThreadId, FailoverChainEntry>();
  // Process-wide short cooldowns prevent concurrent threads from routing back into a freshly
  // limited account before provider usageLimits caches refresh.
  const instanceCooldownUntil = new Map<ProviderInstanceId, number>();
  const accountCooldownUntil = new Map<string, number>();
  yield* forkParked(
    Stream.runForEach(orchestrator.streamDomainEvents, (event) =>
      affectsLimitRecovery(event) ? due.invalidate : Effect.void,
    ),
  );
  yield* forkParked(Stream.runForEach(settings.streamChanges, () => due.invalidate));
  return Effect.fn("UsageLimitRecoveryWorker.sweep", { attributes: routineSpan })(function* () {
    const now = yield* DateTime.now;
    const nowMs = DateTime.toEpochMillis(now);
    if (yield* due.isIdle(nowMs)) return;
    for (const [threadId, entry] of failoverChains) {
      if (nowMs - entry.updatedAtMs > FAILOVER_CHAIN_TTL_MS) {
        failoverChains.delete(threadId);
      }
    }
    for (const [instanceId, untilMs] of instanceCooldownUntil) {
      if (untilMs <= nowMs) instanceCooldownUntil.delete(instanceId);
    }
    for (const [accountKey, untilMs] of accountCooldownUntil) {
      if (untilMs <= nowMs) accountCooldownUntil.delete(accountKey);
    }
    const readVersion = yield* due.version;
    const preferences = yield* settings.getSettings;
    const autoFailover = preferences.autoFailoverLimitedThreads === true;
    const candidates = yield* projections.getLimitRecoveryCandidates({
      now,
      autoResume: preferences.autoResumeLimitedThreads,
      snooze: preferences.snoozeLimitedThreads,
      ...(autoFailover ? { autoFailover: true } : {}),
    });
    const providers =
      autoFailover && candidates.length > 0 && Option.isSome(providerRegistry)
        ? yield* providerRegistry.value.getProviders
        : [];
    const providerById = new Map(providers.map((provider) => [provider.instanceId, provider]));
    let acted = false;
    for (const thread of candidates) {
      if (autoFailover && thread.latestRunId !== null && thread.modelSelection !== undefined) {
        const failedInstanceId = thread.modelSelection.instanceId;
        const failedProvider = providerById.get(failedInstanceId);
        const failedAccountKey = providerAccountKey(failedProvider);
        const parsedResetMs = thread.usageLimitResetAt ? Date.parse(thread.usageLimitResetAt) : NaN;
        const cooldownDurationMs =
          Number.isFinite(parsedResetMs) && parsedResetMs > nowMs
            ? Math.min(parsedResetMs - nowMs, MAX_ACCOUNT_COOLDOWN_MS)
            : DEFAULT_ACCOUNT_COOLDOWN_MS;
        const cooldownUntil = nowMs + cooldownDurationMs;
        instanceCooldownUntil.set(
          failedInstanceId,
          Math.max(instanceCooldownUntil.get(failedInstanceId) ?? 0, cooldownUntil),
        );
        if (failedAccountKey) {
          accountCooldownUntil.set(
            failedAccountKey,
            Math.max(accountCooldownUntil.get(failedAccountKey) ?? 0, cooldownUntil),
          );
        }

        const existingChain = failoverChains.get(thread.id);
        const chain =
          existingChain && nowMs - existingChain.updatedAtMs <= FAILOVER_CHAIN_TTL_MS
            ? existingChain
            : undefined;
        if (chain?.attemptedRunIds.has(thread.latestRunId)) {
          continue;
        }
        if ((chain?.hops ?? 0) < MAX_AUTO_FAILOVER_HOPS) {
          const excludeInstanceIds = new Set<ProviderInstanceId>(chain?.excludedInstanceIds);
          for (const instanceId of instanceCooldownUntil.keys()) {
            excludeInstanceIds.add(instanceId);
          }
          const excludeAccountKeys = new Set<string>(chain?.excludedAccountKeys);
          for (const accountKey of accountCooldownUntil.keys()) {
            excludeAccountKeys.add(accountKey);
          }
          const failoverPlan = limitFailoverCommand({
            thread,
            providers,
            fallbackSelection: preferences.fallbackModelSelection ?? null,
            settings: preferences,
            excludeInstanceIds,
            excludeAccountKeys,
            nowMs,
          });
          if (failoverPlan !== null) {
            acted = true;
            const dispatchSucceeded = yield* threads.dispatch(failoverPlan.command).pipe(
              Effect.as(true),
              Effect.catchCause((cause) =>
                Effect.logWarning("orchestration-v2.limit-failover.dispatch-failed", {
                  threadId: thread.id,
                  cause,
                }).pipe(Effect.as(false)),
              ),
            );
            if (dispatchSucceeded) {
              const nextChain: FailoverChainEntry = chain ?? {
                attemptedRunIds: new Set<RunId>(),
                excludedInstanceIds: new Set<ProviderInstanceId>(),
                excludedAccountKeys: new Set<string>(),
                hops: 0,
                updatedAtMs: nowMs,
              };
              nextChain.attemptedRunIds.add(thread.latestRunId);
              nextChain.excludedInstanceIds.add(failedInstanceId);
              nextChain.excludedInstanceIds.add(failoverPlan.target.selection.instanceId);
              if (failedAccountKey) nextChain.excludedAccountKeys.add(failedAccountKey);
              const targetAccountKey = providerAccountKey(failoverPlan.target.provider);
              if (targetAccountKey) nextChain.excludedAccountKeys.add(targetAccountKey);
              nextChain.hops += 1;
              nextChain.updatedAtMs = nowMs;
              failoverChains.set(thread.id, nextChain);
              continue;
            }
          }
        }
      }

      const command = limitRecoveryCommand(
        thread,
        preferences.autoResumeLimitedThreads,
        nowMs,
        preferences.snoozeLimitedThreads,
      );
      if (command === null) continue;
      acted = true;
      yield* Effect.gen(function* () {
        if (command.type === "thread.metadata.update" && command.limitRecovery != null) {
          yield* orchestrator.autoArmLimitRecovery({
            commandId: command.commandId,
            threadId: command.threadId,
            limitRecovery: command.limitRecovery,
          });
        } else {
          yield* threads.dispatch(command);
        }
      }).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("orchestration-v2.limit-recovery.dispatch-failed", {
            threadId: thread.id,
            cause,
          }),
        ),
      );
    }
    // A sweep that acted, or failed to, re-checks on the next tick.
    if (acted) return;
    const wakeAt = yield* projections.getLimitRecoveryWakeAt(now);
    yield* due.record(readVersion, wakeAt ?? Infinity, nowMs);
  });
});

export const layer = Layer.effectDiscard(
  Effect.gen(function* () {
    const sweep = yield* makeSweep;
    const scheduler = yield* Scheduler.Scheduler;
    yield* scheduler.register("usage-limit-recovery", sweep());
  }),
);
