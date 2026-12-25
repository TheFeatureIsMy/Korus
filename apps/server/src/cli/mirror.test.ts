import { describe, expect, it } from "vite-plus/test";
import {
  IsoDateTime,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  TrimmedNonEmptyString,
  type Project,
} from "@t3tools/contracts";

import {
  buildMirrorLaunchSpec,
  buildMirrorWsUrl,
  partitionMirrorArgv,
  selectMirrorModelSelection,
  selectProjectForCwd,
} from "./mirror.ts";

function makeProject(overrides: Partial<Project> & { readonly workspaceRoot: string }): Project {
  const now = IsoDateTime.make("2026-01-01T00:00:00.000Z");
  return {
    id: ProjectId.make("proj-1"),
    title: TrimmedNonEmptyString.make("App"),
    defaultModelSelection: null,
    scripts: [],
    createdAt: now,
    updatedAt: now,
    deletedAt: null,
    ...overrides,
    workspaceRoot: TrimmedNonEmptyString.make(overrides.workspaceRoot),
  };
}

describe("mirror CLI helpers", () => {
  it("partitions Korus flags cleanly from agent passthrough flags", () => {
    expect(partitionMirrorArgv(["claude", "--project", "proj-1", "--resume", "abc"])).toEqual([
      "claude",
      "--project",
      "proj-1",
      "--",
      "--resume",
      "abc",
    ]);

    expect(partitionMirrorArgv(["codex", "--home-dir=/tmp/t3", "-m", "o3"])).toEqual([
      "codex",
      "--base-dir=/tmp/t3",
      "--",
      "-m",
      "o3",
    ]);

    expect(partitionMirrorArgv(["mirror", "--title", "My Run", "kimi", "--agent"])).toEqual([
      "mirror",
      "--title",
      "My Run",
      "kimi",
      "--",
      "--agent",
    ]);

    expect(partitionMirrorArgv(["claude", "--help"])).toEqual(["claude", "--help"]);
    expect(partitionMirrorArgv(["thread", "list"])).toEqual(["thread", "list"]);
  });

  it("builds launch specs for claude, codex, and custom executables", () => {
    expect(
      buildMirrorLaunchSpec({
        agent: "claude",
        passthroughArgs: ["--resume"],
        cwd: "/Users/dev/xcode",
      }),
    ).toEqual({
      command: "claude",
      args: ["--resume"],
      providerHint: "claudeAgent",
      defaultTitle: "CLI · Claude Code (xcode)",
    });

    expect(
      buildMirrorLaunchSpec({
        agent: "codex",
        passthroughArgs: [],
        cwd: "/Users/dev/xcode/",
      }),
    ).toEqual({
      command: "codex",
      args: [],
      providerHint: "codex",
      defaultTitle: "CLI · Codex (xcode)",
    });

    expect(
      buildMirrorLaunchSpec({
        agent: "custom",
        command: "/usr/local/bin/kimi",
        passthroughArgs: ["--verbose"],
        cwd: "/Users/dev/xcode",
      }),
    ).toEqual({
      command: "/usr/local/bin/kimi",
      args: ["--verbose"],
      providerHint: null,
      defaultTitle: "CLI · kimi (xcode)",
    });
  });

  it("builds authenticated WebSocket URLs with orchestration protocol v2", () => {
    expect(
      buildMirrorWsUrl({
        origin: "https://127.0.0.1:3773/base",
        wsTicket: "ticket-123",
      }),
    ).toBe("wss://127.0.0.1:3773/ws?wsTicket=ticket-123&orchestrationProtocol=2");
  });

  it("selects the deepest matching active project for cwd or explicit project target", () => {
    const rootProject = makeProject({
      id: ProjectId.make("proj-root"),
      title: TrimmedNonEmptyString.make("Workspace"),
      workspaceRoot: "/Users/dev",
    });
    const nestedProject = makeProject({
      id: ProjectId.make("proj-nested"),
      title: TrimmedNonEmptyString.make("Korus"),
      workspaceRoot: "/Users/dev/xcode",
    });
    const deletedProject = makeProject({
      id: ProjectId.make("proj-deleted"),
      title: TrimmedNonEmptyString.make("Deleted"),
      workspaceRoot: "/Users/dev/xcode/apps",
      deletedAt: IsoDateTime.make("2026-01-02T00:00:00.000Z"),
    });

    expect(
      selectProjectForCwd([rootProject, nestedProject, deletedProject], "/Users/dev/xcode/apps/web")
        ?.id,
    ).toBe("proj-nested");

    expect(
      selectProjectForCwd([rootProject, nestedProject], "/anywhere", "proj-root")?.id,
    ).toBe("proj-root");
  });

  it("picks matching enabled provider and default model for mirrored threads", () => {
    const selected = selectMirrorModelSelection(
      {
        providers: [
          {
            instanceId: ProviderInstanceId.make("codex"),
            driver: ProviderDriverKind.make("codex"),
            enabled: true,
            installed: true,
            version: null,
            status: "ready",
            auth: { status: "authenticated" },
            checkedAt: IsoDateTime.make("2026-01-01T00:00:00.000Z"),
            models: [
              {
                slug: TrimmedNonEmptyString.make("gpt-5.4"),
                name: TrimmedNonEmptyString.make("GPT-5.4"),
                isCustom: false,
                isDefault: true,
                capabilities: null,
              },
            ],
            slashCommands: [],
            skills: [],
          },
          {
            instanceId: ProviderInstanceId.make("claudeAgent"),
            driver: ProviderDriverKind.make("claudeAgent"),
            enabled: true,
            installed: true,
            version: null,
            status: "ready",
            auth: { status: "authenticated" },
            checkedAt: IsoDateTime.make("2026-01-01T00:00:00.000Z"),
            models: [
              {
                slug: TrimmedNonEmptyString.make("claude-sonnet-4-6"),
                name: TrimmedNonEmptyString.make("Claude Sonnet 4.6"),
                isCustom: false,
                isDefault: true,
                capabilities: null,
              },
            ],
            slashCommands: [],
            skills: [],
          },
        ],
      },
      ProviderDriverKind.make("claudeAgent"),
    );

    expect(selected).toEqual({
      instanceId: ProviderInstanceId.make("claudeAgent"),
      model: TrimmedNonEmptyString.make("claude-sonnet-4-6"),
    });
  });
});
