import { toServerClock } from "@t3tools/client-runtime/clock";
import type { EnvironmentId } from "@t3tools/contracts";
import { formatDuration } from "@t3tools/shared/orchestrationTimingCopy";
import { msg } from "gt-react";
import { m } from "~/i18n/messages";

export function formatWorkingTimerNow(startIso: string, environmentId: EnvironmentId): string {
  const startedAtMs = Date.parse(startIso);
  if (!Number.isFinite(startedAtMs)) {
    return m(msg`${{ seconds: 0 }}s`);
  }

  const elapsedSeconds = Math.max(
    0,
    Math.floor((toServerClock(environmentId, Date.now()) - startedAtMs) / 1000),
  );
  if (elapsedSeconds < 60) {
    return m(msg`${{ seconds: elapsedSeconds }}s`);
  }

  return formatDuration(elapsedSeconds * 1_000, m);
}

export function formatCompletedTimer(
  startIso: string | null | undefined,
  endMs: number | undefined,
): string | null {
  if (!startIso || endMs === undefined) return null;
  const startedAtMs = Date.parse(startIso);
  if (!Number.isFinite(startedAtMs)) return null;
  return formatDuration(Math.max(0, endMs - startedAtMs), m);
}
