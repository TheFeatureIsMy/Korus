import {
  CommandId,
  MessageId,
  NodeId,
  ProjectId,
  ProviderInstanceId,
  RunAttemptId,
  RunId,
  ThreadId,
} from "@t3tools/contracts";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import { describe, expect, it } from "vite-plus/test";

import { applyBuiltInCollaborationSkillToTurn } from "./builtInCollaborationSkillTurn.ts";

function makeTurnInput(
  text: string,
  options?: { readonly createdBy?: "user" | "assistant" | "system"; readonly inlineContextLength?: number },
): ProviderAdapter.ProviderAdapterV2TurnInput {
  const threadId = ThreadId.make("thread-1");
  return {
    appThread: {
      id: threadId,
      projectId: ProjectId.make("project-1"),
      title: "Test",
      archivedAt: null,
      settledAt: null,
      createdAt: "2027-01-01T00:00:00.000Z",
      updatedAt: "2027-01-01T00:00:00.000Z",
      latestRunId: null,
    } as unknown as ProviderAdapter.ProviderAdapterV2TurnInput["appThread"],
    threadId,
    runId: RunId.make("run-1"),
    runOrdinal: 1,
    providerTurnOrdinal: 1,
    attemptId: RunAttemptId.make("attempt-1"),
    rootNodeId: NodeId.make("node-1"),
    providerThread: {
      id: "pt-1",
      driver: "claudeAgent",
      nativeThreadRef: null,
    } as unknown as ProviderAdapter.ProviderAdapterV2TurnInput["providerThread"],
    message: {
      messageId: MessageId.make("msg-1"),
      text,
      attachments: [],
      createdBy: options?.createdBy ?? "user",
      creationSource: "client",
      commandId: CommandId.make("cmd-1"),
    } as unknown as ProviderAdapter.ProviderAdapterV2TurnInput["message"],
    ...(options?.inlineContextLength !== undefined
      ? { inlineContextLength: options.inlineContextLength }
      : {}),
    modelSelection: {
      instanceId: ProviderInstanceId.make("claude"),
      model: "claude-sonnet-4-6",
    },
    runtimePolicy: {
      cwd: "/tmp/repo",
      interactionMode: "default",
      runtimeMode: "full-access",
    },
  };
}

describe("applyBuiltInCollaborationSkillToTurn", () => {
  it("leaves normal user messages and non-user messages unchanged", () => {
    const normal = makeTurnInput("Explain how ToolConfigSyncService works.");
    expect(
      applyBuiltInCollaborationSkillToTurn(normal, {
        providerAlreadyHasSkill: () => false,
      }),
    ).toBe(normal);

    const nonUser = makeTurnInput("/committee debug loop", { createdBy: "system" });
    expect(
      applyBuiltInCollaborationSkillToTurn(nonUser, {
        providerAlreadyHasSkill: () => false,
      }),
    ).toBe(nonUser);
  });

  it("expands /committee with official instructions and preserves inlineContextLength", () => {
    const handoffHeader = "[Previous context summary]\n";
    const userCommand = "/committee investigate reconnect loop";
    const input = makeTurnInput(`${handoffHeader}${userCommand}`, {
      inlineContextLength: handoffHeader.length,
    });

    const result = applyBuiltInCollaborationSkillToTurn(input, {
      providerAlreadyHasSkill: () => false,
    });

    expect(result.inlineContextLength).toBeTypeOf("number");
    expect(result.message.text.slice(result.inlineContextLength)).toBe(userCommand);
    expect(result.message.text.slice(0, handoffHeader.length)).toBe(handoffHeader);
    expect(result.message.text).toContain("[Korus Collaboration Skill: /committee]");
    expect(result.message.text).toContain("t3_agent_profiles_list");
    expect(result.message.text).toContain("delegate_task");
  });

  it("skips expansion when the provider already loaded the skill natively", () => {
    const input = makeTurnInput("/handoff move to a worktree");
    const result = applyBuiltInCollaborationSkillToTurn(input, {
      providerAlreadyHasSkill: (name) => name === "handoff",
    });
    expect(result).toBe(input);
  });

  it("prefers customized Central Skills Hub instructions when provided", () => {
    const input = makeTurnInput("/advisor review the migration SQL");
    const result = applyBuiltInCollaborationSkillToTurn(input, {
      providerAlreadyHasSkill: () => false,
      centralSkillContent: "---\ndescription: Custom advisor\n---\nAlways check SQL locks first.",
    });

    expect(result.message.text).toContain("Always check SQL locks first.");
    expect(result.message.text).not.toContain("name: advisor");
    expect(result.message.text.slice(result.inlineContextLength)).toBe(
      "/advisor review the migration SQL",
    );
  });
});
