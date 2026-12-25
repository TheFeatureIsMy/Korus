import {
  RepoTriggerError,
  RepoTriggerEvent,
  type RepoTriggerDispatchInput,
  type RepoTriggerDispatchResult,
  type RepoTriggerListInput,
  type RepoTriggerListResult,
  type RepoTriggerRecord,
  type RepoTriggerRunInput,
  type RepoTriggerRunResult,
  type RepoTriggerScaffoldInput,
} from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import { parse as parseYaml } from "yaml";

const RawYamlTriggerSchema = Schema.Struct({
  id: Schema.optionalKey(Schema.String),
  name: Schema.optionalKey(Schema.String),
  description: Schema.optionalKey(Schema.String),
  enabled: Schema.optionalKey(Schema.Boolean),
  on: Schema.Union([RepoTriggerEvent, Schema.Array(RepoTriggerEvent)]),
  match: Schema.optionalKey(
    Schema.Struct({
      branch: Schema.optionalKey(Schema.String),
      paths: Schema.optionalKey(Schema.Array(Schema.String)),
    }),
  ),
  command: Schema.optionalKey(Schema.String),
  prompt: Schema.optionalKey(Schema.String),
  timeoutSeconds: Schema.optionalKey(Schema.Number),
});

const decodeRawYamlTrigger = Schema.decodeUnknownSync(RawYamlTriggerSchema);

const SAMPLE_TRIGGER_YAML = `id: post-commit-check
name: Post-commit quick lint & diff check
description: Runs lightweight verification after commits on main or feature branches.
enabled: true
on:
  - git.post-commit
  - manual
match:
  branch: "**"
  paths:
    - "src/**"
    - "apps/**"
    - "packages/**"
command: git status --short
timeoutSeconds: 60
`;

export const matchGlobPattern = (pattern: string, value: string): boolean => {
  const normalizedPattern = pattern.trim().replace(/^\/+/, "");
  const normalizedValue = value.trim().replace(/^\/+/, "");
  if (!normalizedPattern || normalizedPattern === "**" || normalizedPattern === "*") {
    return true;
  }

  let regexSource = "^";
  for (let i = 0; i < normalizedPattern.length; ) {
    const ch = normalizedPattern[i]!;
    if (ch === "*") {
      if (normalizedPattern[i + 1] === "*") {
        const hasSlash = normalizedPattern[i + 2] === "/";
        regexSource += hasSlash ? "(?:.*/)?" : ".*";
        i += hasSlash ? 3 : 2;
      } else {
        regexSource += "[^/]*";
        i += 1;
      }
    } else if (ch === "?") {
      regexSource += "[^/]";
      i += 1;
    } else {
      regexSource += ch.replace(/[.+^${}()|[\]\\]/g, "\\$&");
      i += 1;
    }
  }
  regexSource += "$";
  return new RegExp(regexSource).test(normalizedValue);
};

export const parseRepoTriggerYaml = (
  rawYaml: string,
  fallbackId: string,
  filePath: string,
): RepoTriggerRecord => {
  let parsedYaml: unknown;
  try {
    parsedYaml = parseYaml(rawYaml);
  } catch (cause) {
    return {
      id: fallbackId,
      name: fallbackId,
      description: null,
      filePath,
      events: [],
      enabled: false,
      valid: false,
      error: cause instanceof Error ? cause.message : "Invalid YAML syntax.",
      match: null,
      command: null,
      prompt: null,
      timeoutSeconds: 60,
      lastRun: null,
    };
  }

  try {
    const decoded = decodeRawYamlTrigger(parsedYaml);
    const events = Array.isArray(decoded.on) ? decoded.on : [decoded.on];
    const id = decoded.id?.trim() || fallbackId;
    const name = decoded.name?.trim() || id;
    const command = decoded.command?.trim() || null;
    const prompt = decoded.prompt?.trim() || null;

    if (events.length === 0) {
      throw new Error("Trigger must specify at least one event under `on`.");
    }
    if (!command && !prompt) {
      throw new Error("Trigger must define `command` or `prompt`.");
    }

    const rawTimeout = decoded.timeoutSeconds ?? 60;
    const timeoutSeconds = Math.max(1, Math.min(600, Math.round(rawTimeout)));

    const matchBranch = decoded.match?.branch?.trim();
    const matchPaths = decoded.match?.paths?.map((item) => item.trim()).filter((item) => item.length > 0);
    const match =
      matchBranch || (matchPaths && matchPaths.length > 0)
        ? {
            ...(matchBranch ? { branch: matchBranch } : {}),
            ...(matchPaths && matchPaths.length > 0 ? { paths: matchPaths } : {}),
          }
        : null;

    return {
      id,
      name,
      description: decoded.description?.trim() || null,
      filePath,
      events: [...new Set(events)],
      enabled: decoded.enabled ?? true,
      valid: true,
      error: null,
      match,
      command,
      prompt,
      timeoutSeconds,
      lastRun: null,
    };
  } catch (cause) {
    return {
      id: fallbackId,
      name: fallbackId,
      description: null,
      filePath,
      events: [],
      enabled: false,
      valid: false,
      error: cause instanceof Error ? cause.message : "Trigger schema validation failed.",
      match: null,
      command: null,
      prompt: null,
      timeoutSeconds: 60,
      lastRun: null,
    };
  }
};

export const matchesRepoTrigger = (
  trigger: RepoTriggerRecord,
  event: RepoTriggerEvent,
  context?: {
    readonly branch?: string | undefined;
    readonly changedPaths?: ReadonlyArray<string> | undefined;
  },
): boolean => {
  if (!trigger.valid || !trigger.enabled) return false;
  if (!trigger.events.includes(event)) return false;

  if (trigger.match?.branch && context?.branch) {
    if (!matchGlobPattern(trigger.match.branch, context.branch)) {
      return false;
    }
  }

  if (trigger.match?.paths && trigger.match.paths.length > 0 && context?.changedPaths) {
    const anyPathMatched = context.changedPaths.some((changedPath) =>
      trigger.match!.paths!.some((glob) => matchGlobPattern(glob, changedPath)),
    );
    if (!anyPathMatched) return false;
  }

  return true;
};

export interface RepoTriggerServiceShape {
  readonly list: (input: RepoTriggerListInput) => Effect.Effect<RepoTriggerListResult, RepoTriggerError>;
  readonly run: (input: RepoTriggerRunInput) => Effect.Effect<RepoTriggerRunResult, RepoTriggerError>;
  readonly dispatch: (
    input: RepoTriggerDispatchInput,
  ) => Effect.Effect<RepoTriggerDispatchResult, RepoTriggerError>;
  readonly scaffoldSample: (
    input: RepoTriggerScaffoldInput,
  ) => Effect.Effect<RepoTriggerListResult, RepoTriggerError>;
}

const unconfiguredTriggerError = () =>
  new RepoTriggerError({
    operation: "list",
    detail: "RepoTriggerService is not configured in this runtime.",
  });

export class RepoTriggerService extends Context.Reference<RepoTriggerServiceShape>(
  "t3/triggers/RepoTriggerService",
  {
    defaultValue: () => ({
      list: () => Effect.fail(unconfiguredTriggerError()),
      run: () => Effect.fail(unconfiguredTriggerError()),
      dispatch: () => Effect.fail(unconfiguredTriggerError()),
      scaffoldSample: () => Effect.fail(unconfiguredTriggerError()),
    }),
  },
) {}

export const make = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const platform = yield* HostProcess.Platform;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const lastRunsRef = yield* Ref.make(new Map<string, RepoTriggerRunResult>());
  const lock = yield* Semaphore.make(1);

  const listTriggers = Effect.fn("RepoTriggerService.list")(function* (input: RepoTriggerListInput) {
    const triggersDir = path.join(input.workspaceCwd, ".xcode", "triggers");
    const entries = yield* fs
      .readDirectory(triggersDir)
      .pipe(Effect.orElseSucceed(() => [] as Array<string>));
    const lastRuns = yield* Ref.get(lastRunsRef);
    const triggers: Array<RepoTriggerRecord> = [];

    for (const entryName of entries.toSorted()) {
      if (!entryName.endsWith(".yml") && !entryName.endsWith(".yaml")) continue;
      const filePath = path.join(triggersDir, entryName);
      const stat = yield* fs.stat(filePath).pipe(Effect.orElseSucceed(() => null));
      if (!stat || stat.type !== "File") continue;

      const fallbackId = entryName.replace(/\.ya?ml$/i, "") || "trigger";
      const content = yield* fs.readFileString(filePath).pipe(Effect.orElseSucceed(() => null));
      if (content === null) {
        triggers.push({
          id: fallbackId,
          name: fallbackId,
          description: null,
          filePath,
          events: [],
          enabled: false,
          valid: false,
          error: "Could not read trigger YAML file.",
          match: null,
          command: null,
          prompt: null,
          timeoutSeconds: 60,
          lastRun: null,
        });
        continue;
      }

      const parsed = parseRepoTriggerYaml(content, fallbackId, filePath);
      const savedRun = lastRuns.get(`${input.workspaceCwd}::${parsed.id}`) ?? null;
      triggers.push({
        ...parsed,
        lastRun: savedRun,
      });
    }

    return {
      triggersDir,
      triggers,
    } satisfies RepoTriggerListResult;
  });

  const executeTrigger = Effect.fn("RepoTriggerService.executeTrigger")(function* (input: {
    readonly workspaceCwd: string;
    readonly trigger: RepoTriggerRecord;
    readonly event: RepoTriggerEvent;
    readonly branch?: string | undefined;
    readonly changedPaths?: ReadonlyArray<string> | undefined;
  }) {
    const startedAt = DateTime.formatIso(yield* DateTime.now);
    const triggerKey = `${input.workspaceCwd}::${input.trigger.id}`;

    if (!input.trigger.valid) {
      return yield* new RepoTriggerError({
        operation: "run",
        detail: `Trigger \`${input.trigger.id}\` has an invalid manifest.`,
      });
    }

    let result: RepoTriggerRunResult;
    if (!input.trigger.command) {
      const finishedAt = DateTime.formatIso(yield* DateTime.now);
      result = {
        triggerId: input.trigger.id,
        event: input.event,
        status: "succeeded",
        startedAt,
        finishedAt,
        exitCode: 0,
        output: input.trigger.prompt
          ? `Prepared prompt payload:\n${input.trigger.prompt}`
          : "Trigger executed.",
        error: null,
      };
    } else {
      const shellCmd = platform === "win32" ? "cmd" : "sh";
      const shellArgs =
        platform === "win32" ? ["/c", input.trigger.command] : ["-lc", input.trigger.command];

      const execEffect = Effect.scoped(
        Effect.gen(function* () {
          const child = yield* spawner.spawn(
            ChildProcess.make(shellCmd, shellArgs, {
              cwd: input.workspaceCwd,
              stdin: "ignore",
              env: {
                XCODE_TRIGGER_ID: input.trigger.id,
                XCODE_TRIGGER_EVENT: input.event,
                ...(input.branch ? { XCODE_TRIGGER_BRANCH: input.branch } : {}),
                ...(input.changedPaths
                  ? { XCODE_TRIGGER_PATHS: input.changedPaths.join(",") }
                  : {}),
              },
              extendEnv: true,
            }),
          );
          let stdout = "";
          let stderr = "";
          yield* child.stdout.pipe(
            Stream.decodeText(),
            Stream.runForEach((chunk) =>
              Effect.sync(() => {
                stdout += chunk;
              }),
            ),
          );
          yield* child.stderr.pipe(
            Stream.decodeText(),
            Stream.runForEach((chunk) =>
              Effect.sync(() => {
                stderr += chunk;
              }),
            ),
          );
          const code = yield* child.exitCode;
          return { code, stdout, stderr };
        }),
      ).pipe(
        Effect.timeoutOption(`${input.trigger.timeoutSeconds} seconds`),
        Effect.mapError(
          (cause) =>
            new RepoTriggerError({
              operation: "run",
              detail: `Failed to spawn trigger command for \`${input.trigger.id}\`.`,
              cause,
            }),
        ),
      );

      const maybeOutcome = yield* execEffect;
      const finishedAt = DateTime.formatIso(yield* DateTime.now);
      if (Option.isNone(maybeOutcome)) {
        result = {
          triggerId: input.trigger.id,
          event: input.event,
          status: "failed",
          startedAt,
          finishedAt,
          exitCode: null,
          output: "",
          error: `Trigger timed out after ${input.trigger.timeoutSeconds}s.`,
        };
      } else {
        const outcome = maybeOutcome.value;
        const output = [outcome.stdout.trim(), outcome.stderr.trim()]
          .filter((part) => part.length > 0)
          .join("\n");
        result = {
          triggerId: input.trigger.id,
          event: input.event,
          status: outcome.code === 0 ? "succeeded" : "failed",
          startedAt,
          finishedAt,
          exitCode: outcome.code,
          output,
          error:
            outcome.code === 0
              ? null
              : outcome.stderr.trim() || `Command exited with code ${outcome.code}.`,
        };
      }
    }

    yield* Ref.update(lastRunsRef, (prev) => {
      const next = new Map(prev);
      next.set(triggerKey, result);
      return next;
    });
    return result;
  });

  return {
    list: listTriggers,
    run: Effect.fn("RepoTriggerService.run")(function* (input: RepoTriggerRunInput) {
      return yield* lock.withPermit(
        Effect.gen(function* () {
          const listResult = yield* listTriggers({ workspaceCwd: input.workspaceCwd });
          const target = listResult.triggers.find((item) => item.id === input.triggerId);
          if (!target) {
            return yield* new RepoTriggerError({
              operation: "run",
              detail: `Trigger \`${input.triggerId}\` was not found in ${listResult.triggersDir}.`,
            });
          }
          return yield* executeTrigger({
            workspaceCwd: input.workspaceCwd,
            trigger: target,
            event: input.event ?? "manual",
            branch: input.branch,
            changedPaths: input.changedPaths,
          });
        }),
      );
    }),
    dispatch: Effect.fn("RepoTriggerService.dispatch")(function* (input: RepoTriggerDispatchInput) {
      return yield* lock.withPermit(
        Effect.gen(function* () {
          const listResult = yield* listTriggers({ workspaceCwd: input.workspaceCwd });
          const matched = listResult.triggers.filter((trigger) =>
            matchesRepoTrigger(trigger, input.event, {
              branch: input.branch,
              changedPaths: input.changedPaths,
            }),
          );
          const runs: Array<RepoTriggerRunResult> = [];
          for (const trigger of matched) {
            const runResult = yield* executeTrigger({
              workspaceCwd: input.workspaceCwd,
              trigger,
              event: input.event,
              branch: input.branch,
              changedPaths: input.changedPaths,
            });
            runs.push(runResult);
          }
          return {
            event: input.event,
            matchedCount: matched.length,
            runs,
          } satisfies RepoTriggerDispatchResult;
        }),
      );
    }),
    scaffoldSample: Effect.fn("RepoTriggerService.scaffoldSample")(function* (
      input: RepoTriggerScaffoldInput,
    ) {
      const triggersDir = path.join(input.workspaceCwd, ".xcode", "triggers");
      const samplePath = path.join(triggersDir, "post-commit-check.yml");
      yield* fs.makeDirectory(triggersDir, { recursive: true }).pipe(
        Effect.mapError(
          (cause) =>
            new RepoTriggerError({
              operation: "scaffold",
              detail: "Could not create `.xcode/triggers` directory.",
              cause,
            }),
        ),
      );
      const exists = yield* fs.stat(samplePath).pipe(Effect.orElseSucceed(() => null));
      if (!exists) {
        yield* fs.writeFileString(samplePath, SAMPLE_TRIGGER_YAML).pipe(
          Effect.mapError(
            (cause) =>
              new RepoTriggerError({
                operation: "scaffold",
                detail: "Could not write sample trigger YAML file.",
                cause,
              }),
          ),
        );
      }
      return yield* listTriggers({ workspaceCwd: input.workspaceCwd });
    }),
  } satisfies RepoTriggerServiceShape;
});

export const layer = Layer.effect(RepoTriggerService, make);
