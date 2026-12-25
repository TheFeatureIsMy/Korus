// @effect-diagnostics nodeBuiltinImport:off - test helper executes real git binary and creates test symlinks
import * as NodeChildProcess from "node:child_process";
import * as NodeFSP from "node:fs/promises";
import { assert, describe, it } from "@effect/vitest";

import { GitCommandError } from "@t3tools/contracts";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import {
  syncWorktreeIncludes,
  type WorktreeIncludeGitCommandInput,
  type WorktreeIncludeGitCommandResult,
} from "./WorktreeIncludeSync.ts";

function runRealGit(
  command: WorktreeIncludeGitCommandInput,
): Effect.Effect<WorktreeIncludeGitCommandResult, GitCommandError> {
  return Effect.tryPromise({
    try: () =>
      new Promise<WorktreeIncludeGitCommandResult>((resolve, reject) => {
        const child = NodeChildProcess.execFile(
          "git",
          ["-c", "core.fsmonitor=false", ...command.args],
          { cwd: command.cwd, maxBuffer: 16 * 1024 * 1024 },
          (error, stdout) => {
            if (error === null) {
              resolve({ exitCode: 0, stdout });
              return;
            }
            const exitCode = typeof error.code === "number" ? error.code : 1;
            if (command.allowNonZeroExit) {
              resolve({ exitCode, stdout });
              return;
            }
            reject(error);
          },
        );
        if (command.stdin !== undefined) {
          child.stdin?.end(command.stdin);
        }
      }),
    catch: (cause) =>
      new GitCommandError({
        operation: command.operation,
        command: `git ${command.args.join(" ")}`,
        cwd: command.cwd,
        detail: "Test git command failed.",
        cause,
      }),
  });
}

describe("WorktreeIncludeSync", () => {
  it.effect(
    "copies matching gitignored files, respects ! negations and nested folders, and skips tracked files",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const root = yield* fs.makeTempDirectoryScoped({ prefix: "xcode-wt-inc-test-" });
        const sourceDir = path.join(root, "source");
        const worktreeDir = path.join(root, "wt");

        yield* fs.makeDirectory(sourceDir, { recursive: true });
        yield* runRealGit({ operation: "init", cwd: sourceDir, args: ["init", "-q"] });
        yield* runRealGit({
          operation: "cfg-email",
          cwd: sourceDir,
          args: ["config", "user.email", "test@xcode.local"],
        });
        yield* runRealGit({
          operation: "cfg-name",
          cwd: sourceDir,
          args: ["config", "user.name", "Korus Test"],
        });

        yield* fs.writeFileString(
          path.join(sourceDir, ".gitignore"),
          [".env", ".env.*", "config/*.local.json", "secrets/"].join("\n") + "\n",
        );
        yield* fs.writeFileString(
          path.join(sourceDir, ".worktreeinclude"),
          [
            "# Copy local env & configs, but never production",
            ".env",
            "config/*.local.json",
            "!config/production.local.json",
            "secrets/dev.key",
            "tracked.txt",
          ].join("\n") + "\n",
        );
        yield* fs.writeFileString(path.join(sourceDir, "tracked.txt"), "committed-v1\n");

        yield* runRealGit({ operation: "add", cwd: sourceDir, args: ["add", "."] });
        yield* runRealGit({
          operation: "commit",
          cwd: sourceDir,
          args: ["commit", "-qm", "initial"],
        });
        yield* runRealGit({
          operation: "worktree",
          cwd: sourceDir,
          args: ["worktree", "add", "-q", "-b", "feat/wt", worktreeDir],
        });

        // Write gitignored local files in source checkout after worktree creation
        yield* fs.writeFileString(path.join(sourceDir, ".env"), "API_TOKEN=local-dev\n");
        yield* fs.writeFileString(path.join(sourceDir, ".env.unmatched"), "SHOULD_NOT_COPY=1\n");
        yield* fs.makeDirectory(path.join(sourceDir, "config"), { recursive: true });
        yield* fs.writeFileString(
          path.join(sourceDir, "config/dev.local.json"),
          '{"env":"dev"}\n',
        );
        yield* fs.writeFileString(
          path.join(sourceDir, "config/production.local.json"),
          '{"env":"prod"}\n',
        );
        yield* fs.makeDirectory(path.join(sourceDir, "secrets"), { recursive: true });
        yield* fs.writeFileString(path.join(sourceDir, "secrets/dev.key"), "dev-secret\n");
        yield* fs.writeFileString(path.join(sourceDir, "tracked.txt"), "dirty-uncommitted\n");

        const result = yield* syncWorktreeIncludes({
          sourceCwd: sourceDir,
          worktreePath: worktreeDir,
          executeGit: runRealGit,
        });

        assert.strictEqual(result.kind, "synced");
        if (result.kind === "synced") {
          assert.strictEqual(result.includeFile, ".worktreeinclude");
          assert.deepStrictEqual(
            [...result.copied].sort(),
            [".env", "config/dev.local.json", "secrets/dev.key"],
          );
        }

        assert.strictEqual(
          yield* fs.readFileString(path.join(worktreeDir, ".env")),
          "API_TOKEN=local-dev\n",
        );
        assert.strictEqual(
          yield* fs.readFileString(path.join(worktreeDir, "config/dev.local.json")),
          '{"env":"dev"}\n',
        );
        assert.strictEqual(
          yield* fs.readFileString(path.join(worktreeDir, "secrets/dev.key")),
          "dev-secret\n",
        );
        assert.strictEqual(
          yield* fs.exists(path.join(worktreeDir, "config/production.local.json")),
          false,
        );
        assert.strictEqual(yield* fs.exists(path.join(worktreeDir, ".env.unmatched")), false);
        assert.strictEqual(
          yield* fs.readFileString(path.join(worktreeDir, "tracked.txt")),
          "committed-v1\n",
        );
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("rejects symlink destination escapes", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* fs.makeTempDirectoryScoped({ prefix: "xcode-wt-symlink-" });
      const sourceDir = path.join(root, "source");
      const worktreeDir = path.join(root, "wt");
      const outsideFile = path.join(root, "outside.txt");

      yield* fs.makeDirectory(sourceDir, { recursive: true });
      yield* runRealGit({ operation: "init", cwd: sourceDir, args: ["init", "-q"] });
      yield* runRealGit({
        operation: "cfg-email",
        cwd: sourceDir,
        args: ["config", "user.email", "test@xcode.local"],
      });
      yield* runRealGit({
        operation: "cfg-name",
        cwd: sourceDir,
        args: ["config", "user.name", "Korus Test"],
      });

      yield* fs.writeFileString(path.join(sourceDir, ".gitignore"), ".env\n");
      yield* fs.writeFileString(path.join(sourceDir, ".xcodeinclude"), ".env\n");
      yield* runRealGit({ operation: "add", cwd: sourceDir, args: ["add", "."] });
      yield* runRealGit({
        operation: "commit",
        cwd: sourceDir,
        args: ["commit", "-qm", "initial"],
      });
      yield* runRealGit({
        operation: "worktree",
        cwd: sourceDir,
        args: ["worktree", "add", "-q", "-b", "feat/symlink", worktreeDir],
      });

      yield* fs.writeFileString(path.join(sourceDir, ".env"), "SECRET=1\n");
      yield* fs.writeFileString(outsideFile, "untouched\n");
      yield* Effect.promise(() => NodeFSP.symlink(outsideFile, path.join(worktreeDir, ".env")));

      const exit = yield* Effect.exit(
        syncWorktreeIncludes({
          sourceCwd: sourceDir,
          worktreePath: worktreeDir,
          executeGit: runRealGit,
        }),
      );
      assert.isTrue(Exit.isFailure(exit));
      assert.strictEqual(yield* fs.readFileString(outsideFile), "untouched\n");
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );
});
