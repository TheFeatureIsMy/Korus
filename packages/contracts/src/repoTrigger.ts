import * as Schema from "effect/Schema";
import { IsoDateTime, TrimmedNonEmptyString } from "./baseSchemas.ts";

export const RepoTriggerEvent = Schema.Literals([
  "manual",
  "git.post-commit",
  "git.pre-push",
  "turn.completed",
  "pr.opened",
  "webhook",
]);
export type RepoTriggerEvent = typeof RepoTriggerEvent.Type;

export const RepoTriggerMatch = Schema.Struct({
  branch: Schema.optionalKey(TrimmedNonEmptyString),
  paths: Schema.optionalKey(Schema.Array(TrimmedNonEmptyString)),
});
export type RepoTriggerMatch = typeof RepoTriggerMatch.Type;

export const RepoTriggerRunStatus = Schema.Literals(["succeeded", "failed", "skipped"]);
export type RepoTriggerRunStatus = typeof RepoTriggerRunStatus.Type;

export const RepoTriggerRunResult = Schema.Struct({
  triggerId: TrimmedNonEmptyString,
  event: RepoTriggerEvent,
  status: RepoTriggerRunStatus,
  startedAt: IsoDateTime,
  finishedAt: IsoDateTime,
  exitCode: Schema.NullOr(Schema.Int),
  output: Schema.String,
  error: Schema.NullOr(Schema.String),
});
export type RepoTriggerRunResult = typeof RepoTriggerRunResult.Type;

export const RepoTriggerRecord = Schema.Struct({
  id: TrimmedNonEmptyString,
  name: TrimmedNonEmptyString,
  description: Schema.NullOr(Schema.String),
  filePath: TrimmedNonEmptyString,
  events: Schema.Array(RepoTriggerEvent),
  enabled: Schema.Boolean,
  valid: Schema.Boolean,
  error: Schema.NullOr(Schema.String),
  match: Schema.NullOr(RepoTriggerMatch),
  command: Schema.NullOr(Schema.String),
  prompt: Schema.NullOr(Schema.String),
  timeoutSeconds: Schema.Int,
  lastRun: Schema.NullOr(RepoTriggerRunResult),
});
export type RepoTriggerRecord = typeof RepoTriggerRecord.Type;

export const RepoTriggerListInput = Schema.Struct({
  workspaceCwd: TrimmedNonEmptyString,
});
export type RepoTriggerListInput = typeof RepoTriggerListInput.Type;

export const RepoTriggerListResult = Schema.Struct({
  triggersDir: Schema.String,
  triggers: Schema.Array(RepoTriggerRecord),
});
export type RepoTriggerListResult = typeof RepoTriggerListResult.Type;

export const RepoTriggerRunInput = Schema.Struct({
  workspaceCwd: TrimmedNonEmptyString,
  triggerId: TrimmedNonEmptyString,
  event: Schema.optionalKey(RepoTriggerEvent),
  branch: Schema.optionalKey(TrimmedNonEmptyString),
  changedPaths: Schema.optionalKey(Schema.Array(TrimmedNonEmptyString)),
});
export type RepoTriggerRunInput = typeof RepoTriggerRunInput.Type;

export const RepoTriggerDispatchInput = Schema.Struct({
  workspaceCwd: TrimmedNonEmptyString,
  event: RepoTriggerEvent,
  branch: Schema.optionalKey(TrimmedNonEmptyString),
  changedPaths: Schema.optionalKey(Schema.Array(TrimmedNonEmptyString)),
});
export type RepoTriggerDispatchInput = typeof RepoTriggerDispatchInput.Type;

export const RepoTriggerDispatchResult = Schema.Struct({
  event: RepoTriggerEvent,
  matchedCount: Schema.Int,
  runs: Schema.Array(RepoTriggerRunResult),
});
export type RepoTriggerDispatchResult = typeof RepoTriggerDispatchResult.Type;

export const RepoTriggerScaffoldInput = Schema.Struct({
  workspaceCwd: TrimmedNonEmptyString,
});
export type RepoTriggerScaffoldInput = typeof RepoTriggerScaffoldInput.Type;

export class RepoTriggerError extends Schema.TaggedError<RepoTriggerError>()("RepoTriggerError", {
  operation: Schema.String,
  detail: Schema.String,
  cause: Schema.optionalKey(Schema.Defect()),
}) {
  override get message(): string {
    return `Repo trigger ${this.operation} failed: ${this.detail}`;
  }
}
