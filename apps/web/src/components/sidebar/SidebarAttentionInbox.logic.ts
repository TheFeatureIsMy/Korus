import { scopeThreadRef, scopedThreadKey } from "@t3tools/client-runtime/environment";
import { isShownUnderParent } from "@t3tools/client-runtime/state/threads";
import {
  effectiveSnoozed,
  hasUnseenRunFailure,
  type ThreadSnoozeShell,
} from "@t3tools/client-runtime/state/thread-settled";
import { toSortableTimestamp } from "@t3tools/client-runtime/state/thread-sort";
import { hasUnseenCompletion } from "@t3tools/client-runtime/state/thread-status";
import { backgroundWorkHoldsCompletion } from "@t3tools/shared/orchestrationV2PendingBackgroundWork";
import type { EnvironmentId, ProjectId, ScopedThreadRef, ThreadId } from "@t3tools/contracts";

import { isLatestRunSettled } from "../../session-logic";
import type { SidebarThreadSummary } from "../../types";
import { resolveThreadLastVisitedAt } from "../Sidebar.logic";

export type AttentionBucket = "needs-input" | "errors" | "unread" | "running";

export type AttentionReason =
  | "approval"
  | "input"
  | "guest"
  | "plan"
  | "failed"
  | "completed"
  | "running";

export type AttentionThreadInput = Pick<
  SidebarThreadSummary,
  | "id"
  | "environmentId"
  | "projectId"
  | "title"
  | "createdAt"
  | "updatedAt"
  | "archivedAt"
  | "deletedAt"
  | "settledOverride"
  | "lineage"
  | "hasActionableProposedPlan"
  | "hasPendingApprovals"
  | "hasPendingUserInput"
  | "pendingSubagentRequest"
  | "pendingGuestMessageCount"
  | "interactionMode"
  | "latestRun"
  | "runtime"
  | "remoteWorking"
  | "lastVisitedAt"
> &
  ThreadSnoozeShell & {
    readonly pendingBackgroundTasks?: SidebarThreadSummary["pendingBackgroundTasks"] | undefined;
    readonly blockedOnThreadWait?: boolean | undefined;
  };

export interface AttentionInboxItem {
  readonly threadKey: string;
  readonly threadRef: ScopedThreadRef;
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly title: string;
  readonly projectTitle: string | null;
  readonly bucket: AttentionBucket;
  readonly reason: AttentionReason;
  readonly activityAt: string;
  readonly sortTimestamp: number;
}

export interface AttentionInboxSummary {
  readonly needsInput: readonly AttentionInboxItem[];
  readonly errors: readonly AttentionInboxItem[];
  readonly unread: readonly AttentionInboxItem[];
  readonly running: readonly AttentionInboxItem[];
  readonly allItems: readonly AttentionInboxItem[];
  readonly totalCount: number;
  readonly urgentCount: number;
}

function isActivelyWorkingThread(thread: AttentionThreadInput): boolean {
  return (
    thread.remoteWorking ||
    (thread.runtime?.status === "running" && thread.blockedOnThreadWait !== true) ||
    thread.runtime?.status === "waiting" ||
    thread.runtime?.status === "preparing" ||
    thread.runtime?.status === "starting" ||
    thread.runtime?.status === "queued"
  );
}

function classifyThreadAttention(
  thread: AttentionThreadInput,
  resolvedLastVisitedAt: string | undefined,
): { readonly bucket: AttentionBucket; readonly reason: AttentionReason } | null {
  if (thread.hasPendingApprovals || thread.pendingSubagentRequest === "approval") {
    return { bucket: "needs-input", reason: "approval" };
  }
  if (thread.hasPendingUserInput || thread.pendingSubagentRequest === "user_input") {
    return { bucket: "needs-input", reason: "input" };
  }
  if ((thread.pendingGuestMessageCount ?? 0) > 0) {
    return { bucket: "needs-input", reason: "guest" };
  }

  if (isActivelyWorkingThread(thread)) {
    return { bucket: "running", reason: "running" };
  }

  if (thread.runtime?.status === "running" && thread.blockedOnThreadWait === true) {
    return null;
  }

  const threadWithVisit = {
    latestRun: thread.latestRun,
    lastVisitedAt: resolvedLastVisitedAt,
  };

  if (
    hasUnseenRunFailure(threadWithVisit) ||
    (thread.runtime?.status === "failed" && thread.latestRun?.status !== "failed")
  ) {
    return { bucket: "errors", reason: "failed" };
  }

  if (backgroundWorkHoldsCompletion(thread.pendingBackgroundTasks ?? [])) {
    return null;
  }

  const hasPlanReady =
    !thread.hasPendingUserInput &&
    thread.interactionMode === "plan" &&
    isLatestRunSettled(thread.latestRun, thread.runtime) &&
    thread.hasActionableProposedPlan;
  if (hasPlanReady) {
    return { bucket: "needs-input", reason: "plan" };
  }

  if (hasUnseenCompletion(threadWithVisit)) {
    return { bucket: "unread", reason: "completed" };
  }

  return null;
}

function resolveActivityAt(thread: AttentionThreadInput): string {
  if (isActivelyWorkingThread(thread)) {
    return (
      thread.runtime?.activityStartedAt ??
      thread.latestRun?.startedAt ??
      thread.updatedAt ??
      thread.createdAt
    );
  }
  return (
    thread.latestRun?.completedAt ??
    thread.latestRun?.startedAt ??
    thread.latestRun?.requestedAt ??
    thread.updatedAt ??
    thread.createdAt
  );
}

const REASON_PRIORITY: Record<AttentionReason, number> = {
  approval: 0,
  input: 1,
  guest: 2,
  plan: 3,
  failed: 4,
  completed: 5,
  running: 6,
};

function compareAttentionItems(left: AttentionInboxItem, right: AttentionInboxItem): number {
  const priorityDiff = REASON_PRIORITY[left.reason] - REASON_PRIORITY[right.reason];
  if (priorityDiff !== 0) return priorityDiff;
  const timeDiff = right.sortTimestamp - left.sortTimestamp;
  if (timeDiff !== 0) return timeDiff;
  return left.threadKey.localeCompare(right.threadKey);
}

export function deriveAttentionInbox(input: {
  readonly threads: readonly AttentionThreadInput[];
  readonly localLastVisitedAtByThreadKey?: Readonly<Record<string, string | undefined>>;
  readonly projectTitleByKey?: ReadonlyMap<string, string>;
  readonly delegatedUnderParent?: ReadonlySet<string>;
  readonly now: string;
}): AttentionInboxSummary {
  const needsInput: AttentionInboxItem[] = [];
  const errors: AttentionInboxItem[] = [];
  const unread: AttentionInboxItem[] = [];
  const running: AttentionInboxItem[] = [];
  const delegatedUnderParent = input.delegatedUnderParent ?? new Set<string>();

  for (const thread of input.threads) {
    if (thread.archivedAt !== null || thread.deletedAt !== null) continue;
    if (thread.settledOverride === "settled") continue;
    const threadRef = scopeThreadRef(thread.environmentId, thread.id);
    if (
      thread.lineage != null &&
      isShownUnderParent(threadRef, thread.lineage, delegatedUnderParent)
    ) {
      continue;
    }
    if (effectiveSnoozed(thread, { now: input.now })) continue;

    const key = scopedThreadKey(threadRef);
    const resolvedLastVisitedAt = resolveThreadLastVisitedAt(
      thread.lastVisitedAt,
      input.localLastVisitedAtByThreadKey?.[key],
    );
    const classification = classifyThreadAttention(thread, resolvedLastVisitedAt);
    if (classification === null) continue;

    const activityAt = resolveActivityAt(thread);
    const sortTimestamp =
      toSortableTimestamp(activityAt) ?? toSortableTimestamp(thread.createdAt) ?? 0;
    const projectTitle =
      input.projectTitleByKey?.get(`${thread.environmentId}:${thread.projectId}`) ?? null;

    const item: AttentionInboxItem = {
      threadKey: key,
      threadRef,
      environmentId: thread.environmentId,
      projectId: thread.projectId,
      title: thread.title,
      projectTitle,
      bucket: classification.bucket,
      reason: classification.reason,
      activityAt,
      sortTimestamp,
    };

    if (classification.bucket === "needs-input") {
      needsInput.push(item);
    } else if (classification.bucket === "errors") {
      errors.push(item);
    } else if (classification.bucket === "running") {
      running.push(item);
    } else {
      unread.push(item);
    }
  }

  needsInput.sort(compareAttentionItems);
  errors.sort(compareAttentionItems);
  unread.sort(compareAttentionItems);
  running.sort(compareAttentionItems);

  const allItems = [...needsInput, ...errors, ...unread];
  return {
    needsInput,
    errors,
    unread,
    running,
    allItems,
    totalCount: allItems.length,
    urgentCount: needsInput.length + errors.length,
  };
}

export function pickNextAttentionThread(
  summary: AttentionInboxSummary,
  activeThread: { readonly environmentId: EnvironmentId; readonly id: ThreadId } | null,
): AttentionInboxItem | null {
  if (summary.allItems.length === 0) return null;
  if (activeThread === null) return summary.allItems[0] ?? null;
  const activeIndex = summary.allItems.findIndex(
    (item) =>
      item.environmentId === activeThread.environmentId &&
      item.threadRef.threadId === activeThread.id,
  );
  if (activeIndex === -1) return summary.allItems[0] ?? null;
  if (summary.allItems.length === 1) return summary.allItems[0] ?? null;
  return summary.allItems[(activeIndex + 1) % summary.allItems.length] ?? null;
}
