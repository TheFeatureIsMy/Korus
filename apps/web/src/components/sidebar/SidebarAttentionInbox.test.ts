import { EnvironmentId, ProjectId, RunId, ThreadId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  deriveAttentionInbox,
  pickNextAttentionThread,
  type AttentionThreadInput,
} from "./SidebarAttentionInbox.logic";

const ENV_LOCAL = EnvironmentId.make("env-local");
const PROJECT_A = ProjectId.make("proj-a");

function makeThread(
  id: string,
  overrides: Partial<AttentionThreadInput> = {},
): AttentionThreadInput {
  const threadId = ThreadId.make(id);
  return {
    id: threadId,
    environmentId: ENV_LOCAL,
    projectId: PROJECT_A,
    title: `Thread ${id}`,
    createdAt: "2026-12-12T10:00:00.000Z",
    updatedAt: "2026-12-12T10:05:00.000Z",
    archivedAt: null,
    deletedAt: null,
    settledOverride: null,
    lineage: {
      parentThreadId: null,
      relationshipToParent: null,
      rootThreadId: threadId,
    },
    hasActionableProposedPlan: false,
    hasPendingApprovals: false,
    hasPendingUserInput: false,
    pendingSubagentRequest: null,
    pendingGuestMessageCount: 0,
    interactionMode: "default",
    latestRun: null,
    runtime: null,
    remoteWorking: false,
    lastVisitedAt: "2026-12-12T10:01:00.000Z",
    snoozedAt: null,
    snoozedUntil: null,
    ...overrides,
  };
}

describe("SidebarAttentionInbox.logic", () => {
  it("groups threads into needs-input, errors, and unread while filtering archived/settled/working", () => {
    const threads: AttentionThreadInput[] = [
      makeThread("approval-1", {
        hasPendingApprovals: true,
        updatedAt: "2026-12-12T10:10:00.000Z",
      }),
      makeThread("question-1", {
        hasPendingUserInput: true,
        updatedAt: "2026-12-12T10:12:00.000Z",
      }),
      makeThread("plan-1", {
        interactionMode: "plan",
        hasActionableProposedPlan: true,
        latestRun: {
          runId: RunId.make("run-plan"),
          status: "completed",
          requestedAt: "2026-12-12T10:08:00.000Z",
          startedAt: "2026-12-12T10:08:01.000Z",
          completedAt: "2026-12-12T10:09:00.000Z",
          assistantMessageId: null,
        },
      }),
      makeThread("failed-1", {
        latestRun: {
          runId: RunId.make("run-fail"),
          status: "failed",
          requestedAt: "2026-12-12T10:06:00.000Z",
          startedAt: "2026-12-12T10:06:01.000Z",
          completedAt: "2026-12-12T10:07:00.000Z",
          assistantMessageId: null,
        },
      }),
      makeThread("done-unread", {
        latestRun: {
          runId: RunId.make("run-done"),
          status: "completed",
          requestedAt: "2026-12-12T10:04:00.000Z",
          startedAt: "2026-12-12T10:04:01.000Z",
          completedAt: "2026-12-12T10:05:00.000Z",
          assistantMessageId: null,
        },
        lastVisitedAt: "2026-12-12T10:01:00.000Z",
      }),
      makeThread("done-seen", {
        latestRun: {
          runId: RunId.make("run-seen"),
          status: "completed",
          requestedAt: "2026-12-12T10:02:00.000Z",
          startedAt: "2026-12-12T10:02:01.000Z",
          completedAt: "2026-12-12T10:03:00.000Z",
          assistantMessageId: null,
        },
        lastVisitedAt: "2026-12-12T10:04:00.000Z",
      }),
      makeThread("working-now", {
        remoteWorking: true,
      }),
      makeThread("archived-approval", {
        hasPendingApprovals: true,
        archivedAt: "2026-12-12T10:15:00.000Z",
      }),
      makeThread("settled-unread", {
        settledOverride: "settled",
        latestRun: {
          runId: RunId.make("run-settled"),
          status: "completed",
          requestedAt: "2026-12-12T10:04:00.000Z",
          startedAt: "2026-12-12T10:04:01.000Z",
          completedAt: "2026-12-12T10:05:00.000Z",
          assistantMessageId: null,
        },
      }),
    ];

    const summary = deriveAttentionInbox({
      threads,
      projectTitleByKey: new Map([[`${ENV_LOCAL}:${PROJECT_A}`, "Korus"]]),
      now: "2026-12-12T10:20:00.000Z",
    });

    expect(summary.needsInput.map((item) => item.threadRef.threadId)).toEqual([
      "approval-1",
      "question-1",
      "plan-1",
    ]);
    expect(summary.errors.map((item) => item.threadRef.threadId)).toEqual(["failed-1"]);
    expect(summary.unread.map((item) => item.threadRef.threadId)).toEqual(["done-unread"]);
    expect(summary.running.map((item) => item.threadRef.threadId)).toEqual(["working-now"]);
    expect(summary.totalCount).toBe(5);
    expect(summary.urgentCount).toBe(4);
    expect(summary.needsInput[0]?.projectTitle).toBe("Korus");
  });

  it("cycles through attention items relative to the active thread", () => {
    const summary = deriveAttentionInbox({
      threads: [
        makeThread("t-1", { hasPendingApprovals: true }),
        makeThread("t-2", { hasPendingUserInput: true }),
      ],
      now: "2026-12-12T10:20:00.000Z",
    });

    expect(pickNextAttentionThread(summary, null)?.threadRef.threadId).toBe("t-1");
    expect(
      pickNextAttentionThread(summary, {
        environmentId: ENV_LOCAL,
        id: ThreadId.make("t-1"),
      })?.threadRef.threadId,
    ).toBe("t-2");
    expect(
      pickNextAttentionThread(summary, {
        environmentId: ENV_LOCAL,
        id: ThreadId.make("t-2"),
      })?.threadRef.threadId,
    ).toBe("t-1");
  });
});
