// @effect-diagnostics nodeBuiltinImport:off - COPYFILE_EXCL | COPYFILE_FICLONE requires node:fs constants and lstat
// Adapted from cprecioso/paseo-worktreeinclude (MIT License, Copyright (c) 2026 Carlos Precioso).
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";

import type { GitCommandError } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

const INCLUDE_FILE_CANDIDATES = [".xcodeinclude", ".worktreeinclude"] as const;
const COMMAND_LINE_BATCH_CHARS = 16_000;

export class WorktreeIncludeSyncError extends Schema.TaggedError<WorktreeIncludeSyncError>()(
  "WorktreeIncludeSyncError",
  {
    stage: Schema.Literals(["validate-path", "inspect-destination", "copy-file", "git"]),
    relativePath: Schema.optional(Schema.String),
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    return this.relativePath
      ? `Worktree include sync failed during ${this.stage} for "${this.relativePath}".`
      : `Worktree include sync failed during ${this.stage}.`;
  }
}

export interface WorktreeIncludeGitCommandInput {
  readonly operation: string;
  readonly cwd: string;
  readonly args: ReadonlyArray<string>;
  readonly stdin?: string;
  readonly allowNonZeroExit?: boolean;
}

export interface WorktreeIncludeGitCommandResult {
  readonly exitCode: number;
  readonly stdout: string;
}

export type WorktreeIncludeSyncResult =
  | { readonly kind: "no-include-file" }
  | {
      readonly kind: "synced";
      readonly includeFile: string;
      readonly copied: ReadonlyArray<string>;
      readonly skipped: ReadonlyArray<string>;
    };

const splitNul = (text: string): ReadonlyArray<string> => text.split("\0").filter(Boolean);
const isDirectoryEntry = (entry: string): boolean => entry.endsWith("/");

function parsePatterns(contents: string): ReadonlyArray<string> {
  return contents
    .replace(/^\uFEFF/, "")
    .split(/\r?\n/)
    .map((line) => line.trimEnd())
    .filter((line) => line !== "" && !line.startsWith("#") && !line.startsWith("!"));
}

function commandLineBatches(args: ReadonlyArray<string>): ReadonlyArray<ReadonlyArray<string>> {
  const batches: Array<ReadonlyArray<string>> = [];
  let batch: Array<string> = [];
  let length = 0;
  for (const arg of args) {
    if (batch.length > 0 && length + arg.length + 1 > COMMAND_LINE_BATCH_CHARS) {
      batches.push(batch);
      batch = [];
      length = 0;
    }
    batch.push(arg);
    length += arg.length + 1;
  }
  if (batch.length > 0) batches.push(batch);
  return batches;
}

// Anchored patterns can match inside an ignored directory when their literal prefix overlaps it.
function searchedPathInside(
  pattern: string,
  rawDirectory: string,
  ignoreCase: boolean,
): string | null {
  const fold = (text: string) =>
    ignoreCase ? text.replace(/[A-Z]+/g, (letters) => letters.toLowerCase()) : text;
  const normalizedPattern = fold(pattern.replace(/^\//, ""));
  const directory = fold(rawDirectory);
  const depth = (text: string) => text.replace(/\/$/, "").split("/").length;
  if (depth(normalizedPattern) < 2) return null;
  if (!normalizedPattern.includes("**") && depth(directory) >= depth(normalizedPattern)) {
    return null;
  }
  const globAt = normalizedPattern.search(/[*?[\\]/);
  const literal = globAt === -1 ? normalizedPattern : normalizedPattern.slice(0, globAt);
  if (!literal.startsWith(directory) && !directory.startsWith(literal)) return null;
  const searched = globAt === -1 ? literal : literal.slice(0, literal.lastIndexOf("/") + 1);
  return searched.length > directory.length ? searched : directory;
}

async function lstatOrNull(target: string): Promise<NodeFS.Stats | null> {
  try {
    return await NodeFSP.lstat(target);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

export const syncWorktreeIncludes = Effect.fn("WorktreeIncludeSync.sync")(function* (input: {
  readonly sourceCwd: string;
  readonly worktreePath: string;
  readonly executeGit: (
    command: WorktreeIncludeGitCommandInput,
  ) => Effect.Effect<WorktreeIncludeGitCommandResult, GitCommandError>;
}): Effect.fn.Return<
  WorktreeIncludeSyncResult,
  WorktreeIncludeSyncError,
  FileSystem.FileSystem | Path.Path
> {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;

  const topLevel = yield* input
    .executeGit({
      operation: "WorktreeIncludeSync.topLevel",
      cwd: input.sourceCwd,
      args: ["rev-parse", "--show-toplevel"],
      allowNonZeroExit: true,
    })
    .pipe(
      Effect.mapError((cause) => new WorktreeIncludeSyncError({ stage: "git", cause })),
      Effect.map((res) => (res.exitCode === 0 ? res.stdout.replace(/\r?\n$/, "") : "")),
    );
  const sourceRoot = topLevel.length > 0 ? topLevel : input.sourceCwd;

  let includeFile: string | null = null;
  for (const candidate of INCLUDE_FILE_CANDIDATES) {
    const exists = yield* fs
      .exists(path.join(sourceRoot, candidate))
      .pipe(Effect.orElseSucceed(() => false));
    if (exists) {
      includeFile = candidate;
      break;
    }
  }
  if (includeFile === null) {
    return { kind: "no-include-file" };
  }

  const includeFilePath = path.join(sourceRoot, includeFile);

  const runGitChecked = (
    operation: string,
    cwd: string,
    args: ReadonlyArray<string>,
    stdin?: string,
  ) =>
    input
      .executeGit({
        operation,
        cwd,
        args,
        ...(stdin !== undefined ? { stdin } : {}),
        allowNonZeroExit: false,
      })
      .pipe(
        Effect.map((result) => result.stdout),
        Effect.mapError((cause) => new WorktreeIncludeSyncError({ stage: "git", cause })),
      );

  const checkIgnore = (
    cwd: string,
    extraArgs: ReadonlyArray<string>,
    paths: ReadonlyArray<string>,
  ) =>
    paths.length === 0
      ? Effect.succeed<ReadonlyArray<string>>([])
      : input
          .executeGit({
            operation: "WorktreeIncludeSync.checkIgnore",
            cwd,
            // Prefix `./` so filenames like `:(foo` are never parsed as git pathspec magic.
            args: [...extraArgs, "check-ignore", "--stdin", "-z"],
            stdin: paths.map((entry) => `./${entry}\0`).join(""),
            allowNonZeroExit: true,
          })
          .pipe(
            Effect.mapError((cause) => new WorktreeIncludeSyncError({ stage: "git", cause })),
            Effect.flatMap((res) =>
              res.exitCode === 0
                ? Effect.succeed(splitNul(res.stdout).map((entry) => entry.replace(/^\.\//, "")))
                : res.exitCode === 1
                  ? Effect.succeed<ReadonlyArray<string>>([])
                  : Effect.fail(new WorktreeIncludeSyncError({ stage: "git" })),
            ),
          );

  const ignoredRaw = yield* runGitChecked("WorktreeIncludeSync.listIgnored", sourceRoot, [
    "ls-files",
    "--others",
    "--ignored",
    "--exclude-standard",
    "--directory",
    "-z",
  ]);
  const ignored = splitNul(ignoredRaw);
  if (ignored.length === 0) {
    return { kind: "synced", includeFile, copied: [], skipped: [] };
  }

  const ignoreCase = yield* input
    .executeGit({
      operation: "WorktreeIncludeSync.ignoreCase",
      cwd: sourceRoot,
      args: ["config", "--type=bool", "core.ignoreCase"],
      allowNonZeroExit: true,
    })
    .pipe(
      Effect.map((res) => res.exitCode === 0 && res.stdout.trim() === "true"),
      Effect.orElseSucceed(() => false),
    );

  const rawIncludeContents = yield* fs
    .readFileString(includeFilePath)
    .pipe(Effect.mapError((cause) => new WorktreeIncludeSyncError({ stage: "copy-file", cause })));
  const patterns = parsePatterns(rawIncludeContents);

  // Evaluate patterns in an isolated empty repo so only the include file's rules apply.
  const matched = yield* Effect.scoped(
    fs
      .makeTempDirectoryScoped({ prefix: "xcode-worktree-include-" })
      .pipe(
        Effect.mapError((cause) => new WorktreeIncludeSyncError({ stage: "git", cause })),
        Effect.flatMap((scratchDir) =>
          runGitChecked("WorktreeIncludeSync.initScratch", scratchDir, [
            "init",
            "-q",
            "--template=",
          ]).pipe(
            Effect.andThen(
              checkIgnore(
                scratchDir,
                [
                  "-c",
                  `core.excludesFile=${includeFilePath}`,
                  "-c",
                  `core.ignoreCase=${String(ignoreCase)}`,
                ],
                ignored,
              ),
            ),
          ),
        ),
      ),
  );
  const matchedSet = new Set(matched);
  const directFiles = ignored.filter((entry) => !isDirectoryEntry(entry) && matchedSet.has(entry));

  const searched = new Set<string>();
  const wholeIgnoredDirs = yield* checkIgnore(
    sourceRoot,
    [],
    ignored.filter(isDirectoryEntry),
  );
  for (const directory of wholeIgnoredDirs) {
    if (matchedSet.has(directory)) {
      searched.add(directory);
      continue;
    }
    for (const pattern of patterns) {
      const inside = searchedPathInside(pattern, directory, ignoreCase);
      if (inside !== null) searched.add(inside);
    }
  }

  const nestedFiles: Array<string> = [];
  if (searched.size > 0) {
    const pathspecs = [...searched].map(
      (entry) => `:(${ignoreCase ? "literal,icase" : "literal"})${entry}`,
    );
    for (const batch of commandLineBatches(pathspecs)) {
      const listed = yield* runGitChecked("WorktreeIncludeSync.listInsideIgnored", sourceRoot, [
        "ls-files",
        "--others",
        "--ignored",
        `--exclude-from=${includeFilePath}`,
        "-z",
        "--",
        ...batch,
      ]);
      nestedFiles.push(...splitNul(listed));
    }
  }

  const allMatches = [...new Set([...directFiles, ...nestedFiles])];
  if (allMatches.length === 0) {
    return { kind: "synced", includeFile, copied: [], skipped: [] };
  }

  const sourceIgnored = yield* checkIgnore(sourceRoot, [], allMatches);
  if (sourceIgnored.length === 0) {
    return { kind: "synced", includeFile, copied: [], skipped: [] };
  }

  const validateSegments = (file: string):Effect.Effect<ReadonlyArray<string>, WorktreeIncludeSyncError> => {
    if (!file || path.isAbsolute(file) || file.includes("\\")) {
      return Effect.fail(
        new WorktreeIncludeSyncError({ stage: "validate-path", relativePath: file }),
      );
    }
    const segments = file.split("/");
    if (segments.some((segment) => segment === "" || segment === "." || segment === "..")) {
      return Effect.fail(
        new WorktreeIncludeSyncError({ stage: "validate-path", relativePath: file }),
      );
    }
    const dest = path.join(input.worktreePath, ...segments);
    const rel = path.relative(input.worktreePath, dest);
    if (!rel || rel === ".." || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) {
      return Effect.fail(
        new WorktreeIncludeSyncError({ stage: "validate-path", relativePath: file }),
      );
    }
    return Effect.succeed(segments);
  };

  const candidates: Array<{ readonly file: string; readonly segments: ReadonlyArray<string> }> = [];
  for (const file of sourceIgnored) {
    const segments = yield* validateSegments(file);
    candidates.push({ file, segments });
  }

  const checkParentSymlinks = (file: string, parentSegments: ReadonlyArray<string>) =>
    Effect.tryPromise({
      try: async () => {
        let current = input.worktreePath;
        for (const segment of parentSegments) {
          current = path.join(current, segment);
          const stats = await lstatOrNull(current);
          if (stats === null) return;
          if (stats.isSymbolicLink()) {
            throw new Error("Destination parent is a symbolic link.");
          }
          if (!stats.isDirectory()) return;
        }
      },
      catch: (cause) =>
        new WorktreeIncludeSyncError({
          stage: "inspect-destination",
          relativePath: file,
          cause,
        }),
    });

  for (const { file, segments } of candidates) {
    yield* checkParentSymlinks(file, segments.slice(0, -1));
  }

  const destinationIgnored = new Set(yield* checkIgnore(input.worktreePath, [], sourceIgnored));
  const copied: Array<string> = [];
  const skipped: Array<string> = [];

  for (const { file, segments } of candidates) {
    if (!destinationIgnored.has(file)) {
      skipped.push(file);
      continue;
    }
    const sourceFile = path.join(sourceRoot, ...segments);
    const destFile = path.join(input.worktreePath, ...segments);
    const didCopy = yield* Effect.tryPromise({
      try: async () => {
        const sourceStats = await lstatOrNull(sourceFile);
        if (sourceStats === null || sourceStats.isSymbolicLink() || !sourceStats.isFile()) {
          return false;
        }
        let current = input.worktreePath;
        for (const segment of segments.slice(0, -1)) {
          current = path.join(current, segment);
          let stats = await lstatOrNull(current);
          if (stats === null) {
            try {
              await NodeFSP.mkdir(current);
              continue;
            } catch (error) {
              if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
              stats = await NodeFSP.lstat(current);
            }
          }
          if (stats.isSymbolicLink() || !stats.isDirectory()) {
            throw new Error("Invalid destination parent directory.");
          }
        }
        const destStats = await lstatOrNull(destFile);
        if (destStats !== null) {
          if (destStats.isSymbolicLink()) {
            throw new Error("Destination path is a symbolic link.");
          }
          return false;
        }
        // COPYFILE_EXCL refuses pre-existing files/symlinks; COPYFILE_FICLONE uses CoW on APFS/btrfs.
        await NodeFSP.copyFile(
          sourceFile,
          destFile,
          NodeFS.constants.COPYFILE_EXCL | NodeFS.constants.COPYFILE_FICLONE,
        );
        return true;
      },
      catch: (cause) =>
        new WorktreeIncludeSyncError({
          stage: "copy-file",
          relativePath: file,
          cause,
        }),
    });
    if (didCopy) {
      copied.push(file);
    } else {
      skipped.push(file);
    }
  }

  return { kind: "synced", includeFile, copied, skipped };
});
