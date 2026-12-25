import { assert, describe, it } from "vite-plus/test";
import {
  classifyCockpitTaskKind,
  deriveCockpitSteps,
  deriveShortStepLabel,
  extractLatestThoughtLine,
  inferCockpitStepVerb,
  resolveDistinctPeekText,
  splitToolLabelPath,
  type CockpitEntryLike,
} from "./thoughtCockpit.logic";

interface TestCockpitEntry extends CockpitEntryLike {
  readonly label: string;
}

function makeEntry(
  id: string,
  label: string,
  extra?: Partial<Omit<TestCockpitEntry, "id" | "label">>,
): TestCockpitEntry {
  return { id, label, ...extra };
}

describe("deriveCockpitSteps", () => {
  it("marks earlier entries done and the trailing entry active while live", () => {
    const entries = [
      makeEntry("e1", "Inspect files", { toolSurface: "read" }),
      makeEntry("e2", "Run tests", { itemType: "command_execution", command: "vp test" }),
    ];
    const result = deriveCockpitSteps({
      entries,
      isLive: true,
      resolveLabel: (entry) => entry.label,
    });

    assert.deepStrictEqual(result.steps, [
      { id: "e1", label: "Inspect files", shortLabel: "Inspect files", verb: "read", status: "done" },
      {
        id: "e2",
        label: "Run tests",
        shortLabel: "Run tests",
        verb: "run",
        status: "active",
        command: "vp test",
      },
    ]);
    assert.strictEqual(result.completedCount, 1);
    assert.strictEqual(result.totalCount, 2);
    assert.strictEqual(result.failedCount, 0);
    assert.strictEqual(result.taskKind, "command");
  });

  it("keeps a sliding window of the latest maxVisible steps", () => {
    const entries = [
      makeEntry("e1", "Step 1", { toolSurface: "read" }),
      makeEntry("e2", "Step 2", { toolSurface: "search" }),
      makeEntry("e3", "Step 3", { toolSurface: "read" }),
      makeEntry("e4", "Step 4", { toolSurface: "read" }),
      makeEntry("e5", "Step 5", { toolSurface: "read" }),
    ];
    const result = deriveCockpitSteps({
      entries,
      isLive: true,
      resolveLabel: (entry) => entry.label,
      maxVisible: 4,
    });

    assert.strictEqual(result.totalCount, 5);
    assert.strictEqual(result.hiddenEarlierCount, 1);
    assert.deepStrictEqual(
      result.visibleSteps.map((step) => step.id),
      ["e2", "e3", "e4", "e5"],
    );
  });
});

describe("classifyCockpitTaskKind, path shortening, and deduplication", () => {
  it("classifies empty or reasoning-only entries as thinking", () => {
    assert.strictEqual(classifyCockpitTaskKind([]), "thinking");
    const reasoning = deriveCockpitSteps({
      entries: [makeEntry("r1", "Analyzing code", { itemType: "reasoning" })],
      isLive: true,
      resolveLabel: (entry) => entry.label,
    });
    assert.strictEqual(reasoning.taskKind, "thinking");
  });

  it("classifies read/search/web/mcp tools as explore", () => {
    const explore = deriveCockpitSteps({
      entries: [
        makeEntry("e1", "Read LiveThoughtCockpit.tsx", { toolSurface: "read" }),
        makeEntry("e2", "Search pattern", { toolSurface: "search" }),
      ],
      isLive: true,
      resolveLabel: (entry) => entry.label,
    });
    assert.strictEqual(explore.taskKind, "explore");
  });

  it("classifies edits, commands, and subagents cleanly", () => {
    const edit = deriveCockpitSteps({
      entries: [
        makeEntry("e1", "Read file", { toolSurface: "read" }),
        makeEntry("e2", "Edit file", { itemType: "file_change" }),
      ],
      isLive: true,
      resolveLabel: (entry) => entry.label,
    });
    assert.strictEqual(edit.taskKind, "edit");

    const subagent = deriveCockpitSteps({
      entries: [makeEntry("s1", "Delegate search", { itemType: "subagent" })],
      isLive: true,
      resolveLabel: (entry) => entry.label,
    });
    assert.strictEqual(subagent.taskKind, "subagent");
  });

  it("shortens deep paths into basename plus trailing directory context", () => {
    assert.deepStrictEqual(
      splitToolLabelPath("已读取 ourApp/xcode/apps/web/src/components/chat/LiveThoughtCockpit.tsx"),
      {
        primary: "已读取 LiveThoughtCockpit.tsx",
        secondaryPath: "components/chat",
      },
    );
    assert.deepStrictEqual(
      splitToolLabelPath("Read /Users/dev/project/src/utils/path.ts:42"),
      {
        primary: "Read path.ts:42",
        secondaryPath: "src/utils",
      },
    );
    assert.deepStrictEqual(splitToolLabelPath("src/index.ts"), { primary: "src/index.ts" });
    assert.deepStrictEqual(splitToolLabelPath("Run unit tests"), { primary: "Run unit tests" });
  });

  it("suppresses duplicated peek lines including truncated pill summaries", () => {
    assert.strictEqual(
      resolveDistinctPeekText("Read thoughtCockpit.logic.ts", "Read thoughtCockpit.logic.ts"),
      "",
    );
    assert.strictEqual(
      resolveDistinctPeekText(
        "已读取 ourApp/xcode/apps/web/src/components/chat/LiveThoughtCockpit.tsx",
        "代码查阅 · 已读取 LiveThoughtC…",
      ),
      "",
    );
    assert.strictEqual(
      resolveDistinctPeekText("Checking edge cases in reveal loop", "Code exploration · thoughtCockpit.logic.ts"),
      "Checking edge cases in reveal loop",
    );
  });

  it("infers verbs and shortens long file paths cleanly", () => {
    assert.strictEqual(inferCockpitStepVerb({ id: "1", changedFiles: ["a.ts"] }), "edit");
    assert.strictEqual(inferCockpitStepVerb({ id: "2", command: "vp lint" }), "run");
    assert.strictEqual(inferCockpitStepVerb({ id: "3", itemType: "mcp_tool_call" }), "mcp");
    assert.strictEqual(
      deriveShortStepLabel("Read apps/web/src/components/chat/LiveThoughtCockpit.tsx"),
      "Read LiveThoughtC…",
    );
  });

  it("keeps parallel in-progress steps active and tracks active task kind without history lock-in", () => {
    const parallel = deriveCockpitSteps({
      entries: [
        makeEntry("e1", "Edit schema.ts", {
          itemType: "file_change",
          toolLifecycleStatus: "completed",
        }),
        makeEntry("e2", "Read runtime.ts", {
          toolSurface: "read",
          toolLifecycleStatus: "inProgress",
        }),
        makeEntry("e3", "Search handlers", {
          toolSurface: "search",
          toolLifecycleStatus: "inProgress",
        }),
      ],
      isLive: true,
      resolveLabel: (entry) => entry.label,
    });

    assert.deepStrictEqual(
      parallel.steps.map((step) => step.status),
      ["done", "active", "active"],
    );
    assert.strictEqual(parallel.taskKind, "explore");

    const backToThinking = deriveCockpitSteps({
      entries: [
        makeEntry("c1", "Run check", {
          itemType: "command_execution",
          command: "vp lint",
          toolLifecycleStatus: "completed",
        }),
        makeEntry("r1", "Synthesize findings", {
          itemType: "reasoning",
          toolLifecycleStatus: "inProgress",
        }),
      ],
      isLive: true,
      resolveLabel: (entry) => entry.label,
    });
    assert.strictEqual(backToThinking.taskKind, "thinking");
  });

  it("extracts the latest thought heading or trailing sentence as reasoning advances", () => {
    assert.strictEqual(
      extractLatestThoughtLine(
        "**Scanning workspace**\n\nLooked at files.\n\n**Comparing state diffs**\n\nInspecting delta.",
      ),
      "Comparing state diffs",
    );
    assert.strictEqual(
      extractLatestThoughtLine("## First pass\nReading modules\n\n### Verifying output\nDone"),
      "Verifying output",
    );
    assert.strictEqual(
      extractLatestThoughtLine("先读取配置文件。再检查断线重连逻辑。"),
      "再检查断线重连逻辑。",
    );
    assert.strictEqual(
      extractLatestThoughtLine("Inspecting config. Tracing reconnect race condition."),
      "Tracing reconnect race condition.",
    );
  });

  it("keeps the trailing step active during live transitional frames with no explicit inProgress item", () => {
    const transitional = deriveCockpitSteps({
      entries: [
        makeEntry("e1", "Run check", {
          itemType: "command_execution",
          command: "pnpm lint",
          toolLifecycleStatus: "completed",
        }),
        makeEntry("e2", "Run test", {
          itemType: "command_execution",
          command: "pnpm test",
          toolLifecycleStatus: "completed",
        }),
      ],
      isLive: true,
      resolveLabel: (entry) => entry.label,
    });
    assert.deepStrictEqual(
      transitional.steps.map((step) => step.status),
      ["done", "active"],
    );
    assert.strictEqual(transitional.completedCount, 1);
  });
});
