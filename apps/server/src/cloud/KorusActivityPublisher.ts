import {
  isListedThreadLineage,
  type OrchestrationV2DomainEvent,
  type ThreadId,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";

import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import { forkParked } from "../serverActivation.ts";
import * as QuickTunnelService from "./QuickTunnelService.ts";

const SEEN_LIMIT = 400;

const RUN_ALERTS: Readonly<Record<string, string>> = {
  completed: "Finished",
  failed: "Failed",
  interrupted: "Stopped",
  waiting: "Waiting for you",
};

export type KorusActivitySignal =
  | {
      readonly type: "run";
      readonly threadId: ThreadId;
      readonly runId: string;
      readonly status: string;
    }
  | {
      readonly type: "request";
      readonly threadId: ThreadId;
      readonly requestId: string;
      readonly kind: string;
      readonly status: string;
    };

export interface KorusActivityAlert {
  readonly threadId: ThreadId;
  readonly dedupeKey: string;
  readonly body: string;
}

export function korusActivitySignal(event: OrchestrationV2DomainEvent): KorusActivitySignal | null {
  if (event.type === "run.created" || event.type === "run.updated") {
    return {
      type: "run",
      threadId: event.threadId,
      runId: event.payload.id,
      status: event.payload.status,
    };
  }
  if (event.type === "runtime-request.updated") {
    return {
      type: "request",
      threadId: event.threadId,
      requestId: event.payload.id,
      kind: event.payload.kind,
      status: event.payload.status,
    };
  }
  return null;
}

/** Terminal runs, waits, and pending requests. Repeated updates of the same state share a key. */
export function korusActivityAlert(signal: KorusActivitySignal): KorusActivityAlert | null {
  if (signal.type === "run") {
    const body = RUN_ALERTS[signal.status];
    if (!body) return null;
    return {
      threadId: signal.threadId,
      dedupeKey: `${signal.threadId}:run:${signal.runId}:${signal.status}`,
      body,
    };
  }
  if (signal.status !== "pending") return null;
  return {
    threadId: signal.threadId,
    dedupeKey: `${signal.threadId}:request:${signal.requestId}`,
    body: signal.kind === "user_input" ? "Needs your answer" : "Needs your approval",
  };
}

function rememberActivity(seen: Set<string>, key: string): boolean {
  if (seen.has(key)) return false;
  seen.add(key);
  if (seen.size > SEEN_LIMIT) {
    const oldest = seen.values().next().value;
    if (oldest !== undefined) seen.delete(oldest);
  }
  return true;
}

const make = Effect.gen(function* () {
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const quickTunnel = yield* QuickTunnelService.QuickTunnelService;
  const serverEnvironment = yield* ServerEnvironment.ServerEnvironment;
  const seen = new Set<string>();

  const onEvent = Effect.fnUntraced(function* (event: OrchestrationV2DomainEvent) {
    const signal = korusActivitySignal(event);
    if (!signal) return;
    const alert = korusActivityAlert(signal);
    if (!alert || !rememberActivity(seen, alert.dedupeKey)) return;

    const shell = yield* orchestrator
      .getThreadShell(alert.threadId)
      .pipe(Effect.orElseSucceed(() => null));
    // Hidden child threads only surface a request the user has to answer, on the root thread.
    const hidden = shell !== null && !isListedThreadLineage(shell.lineage);
    if (hidden && signal.type !== "request") return;
    const threadId = hidden ? shell.lineage.rootThreadId : alert.threadId;
    if (hidden && threadId === alert.threadId) return;

    const titled =
      threadId === alert.threadId
        ? shell
        : yield* orchestrator.getThreadShell(threadId).pipe(Effect.orElseSucceed(() => null));
    const environmentId = yield* serverEnvironment.getEnvironmentId;
    const title = titled?.title.trim().slice(0, 120) || "Korus";
    const deepLink = `/threads/${encodeURIComponent(environmentId)}/${encodeURIComponent(threadId)}`;
    yield* quickTunnel.reportKorusCloudActivity({
      title,
      body: alert.body,
      encryptedPayload: `korus-activity:v1:${environmentId}:${threadId}`,
      localEnvironmentId: environmentId,
      threadId,
      deepLink,
    });
  });

  yield* forkParked(
    Stream.runForEach(orchestrator.streamDomainEvents, (event) =>
      onEvent(event).pipe(
        Effect.catch((error) =>
          Effect.logWarning("korus activity publish failed", { detail: error.detail }),
        ),
      ),
    ),
  );
});

export const layer = Layer.effectDiscard(make);
