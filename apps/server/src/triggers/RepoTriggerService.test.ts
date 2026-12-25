import * as NodeServices from "@effect/platform-node/NodeServices";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";

import * as RepoTriggerService from "./RepoTriggerService.ts";

describe("RepoTriggerService", () => {
  it("parses valid YAML triggers, isolates invalid YAML, and evaluates glob filters", () => {
    const valid = RepoTriggerService.parseRepoTriggerYaml(
      `
id: lint-on-commit
name: Lint on Commit
on: git.post-commit
match:
  branch: "feat/*"
  paths:
    - "apps/**"
command: echo ok
timeoutSeconds: 30
`,
      "fallback",
      "/repo/.xcode/triggers/lint.yml",
    );
    assert.equal(valid.valid, true);
    assert.equal(valid.enabled, true);
    assert.deepEqual(valid.events, ["git.post-commit"]);
    assert.equal(RepoTriggerService.matchGlobPattern("feat/*", "feat/p2"), true);
    assert.equal(RepoTriggerService.matchGlobPattern("apps/**", "apps/web/src/App.tsx"), true);
    assert.equal(
      RepoTriggerService.matchesRepoTrigger(valid, "git.post-commit", {
        branch: "feat/p2",
        changedPaths: ["apps/web/src/App.tsx"],
      }),
      true,
    );
    assert.equal(
      RepoTriggerService.matchesRepoTrigger(valid, "git.post-commit", {
        branch: "main",
        changedPaths: ["apps/web/src/App.tsx"],
      }),
      false,
    );

    const invalid = RepoTriggerService.parseRepoTriggerYaml(
      "on: [invalid: :",
      "broken",
      "/repo/.xcode/triggers/broken.yml",
    );
    assert.equal(invalid.valid, false);
    assert.equal(invalid.enabled, false);
    assert.isNotNull(invalid.error);
  });

  it.layer(NodeServices.layer)("scaffolding, listing, running, and dispatching triggers", (it) => {
    it.effect("scaffolds a sample trigger, executes it, and dispatches matching events", () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const workspace = yield* fs.makeTempDirectoryScoped({ prefix: "xcode-triggers-test-" });
        const serviceLayer = RepoTriggerService.layer.pipe(
          Layer.provide(Layer.succeed(HostProcess.Platform, "darwin")),
        );

        const outcome = yield* Effect.gen(function* () {
          const triggers = yield* RepoTriggerService.RepoTriggerService;
          const scaffolded = yield* triggers.scaffoldSample({ workspaceCwd: workspace });
          const customPath = path.join(workspace, ".xcode", "triggers", "prompt-only.yml");
          yield* fs.writeFileString(
            customPath,
            `id: review-prompt\nname: Review Prompt\non: turn.completed\nprompt: Check modified files cleanly.\n`,
          );
          const listed = yield* triggers.list({ workspaceCwd: workspace });
          const dispatched = yield* triggers.dispatch({
            workspaceCwd: workspace,
            event: "turn.completed",
          });
          const afterRun = yield* triggers.list({ workspaceCwd: workspace });
          return { scaffolded, listed, dispatched, afterRun };
        }).pipe(Effect.provide(serviceLayer));

        assert.equal(outcome.scaffolded.triggers.length, 1);
        assert.equal(outcome.listed.triggers.length, 2);
        assert.equal(outcome.dispatched.matchedCount, 1);
        assert.equal(outcome.dispatched.runs[0]?.status, "succeeded");
        assert.include(outcome.dispatched.runs[0]?.output ?? "", "Check modified files cleanly.");
        const updatedPromptTrigger = outcome.afterRun.triggers.find(
          (item) => item.id === "review-prompt",
        );
        assert.equal(updatedPromptTrigger?.lastRun?.status, "succeeded");
      }),
    );
  });
});
