import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { IsoDateTime, NonNegativeInt, ProjectId, TrimmedNonEmptyString } from "./baseSchemas.ts";

export const MemoryScope = Schema.Literals(["global", "project"]);
export type MemoryScope = typeof MemoryScope.Type;

export const MemoryKind = Schema.Literals([
  "preference",
  "knowledge",
  "decision",
  "runbook",
  "snippet",
]);
export type MemoryKind = typeof MemoryKind.Type;

export const MemoryId = TrimmedNonEmptyString.check(
  Schema.isMaxLength(128),
  Schema.isPattern(/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/),
);
export type MemoryId = typeof MemoryId.Type;

export const MemoryEntry = Schema.Struct({
  id: MemoryId,
  title: TrimmedNonEmptyString,
  scope: MemoryScope,
  projectId: Schema.NullOr(ProjectId),
  kind: MemoryKind,
  tags: Schema.Array(TrimmedNonEmptyString),
  content: Schema.String,
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
});
export type MemoryEntry = typeof MemoryEntry.Type;

export const MemorySearchResult = Schema.Struct({
  entry: MemoryEntry,
  score: Schema.Number,
  snippet: Schema.String,
});
export type MemorySearchResult = typeof MemorySearchResult.Type;

export const MAX_MEMORY_CONTENT_LENGTH = 65_536;

export const MemoryListInput = Schema.Struct({
  scope: Schema.optional(MemoryScope),
  projectId: Schema.optional(Schema.NullOr(ProjectId)),
  kind: Schema.optional(MemoryKind),
  limit: Schema.optional(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 500 }))),
});
export type MemoryListInput = typeof MemoryListInput.Type;

export const MemorySearchInput = Schema.Struct({
  query: Schema.String.check(Schema.isMaxLength(512)),
  scope: Schema.optional(MemoryScope),
  projectId: Schema.optional(Schema.NullOr(ProjectId)),
  kind: Schema.optional(MemoryKind),
  limit: Schema.optional(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 50 }))),
});
export type MemorySearchInput = typeof MemorySearchInput.Type;

export const MemoryUpsertInput = Schema.Struct({
  id: Schema.optional(MemoryId),
  title: TrimmedNonEmptyString.check(Schema.isMaxLength(200)),
  scope: MemoryScope.pipe(Schema.withDecodingDefault(Effect.succeed("global" as const))),
  projectId: Schema.optional(Schema.NullOr(ProjectId)),
  kind: MemoryKind.pipe(Schema.withDecodingDefault(Effect.succeed("knowledge" as const))),
  tags: Schema.optional(Schema.Array(TrimmedNonEmptyString)),
  content: Schema.String.check(Schema.isMaxLength(MAX_MEMORY_CONTENT_LENGTH)),
});
export type MemoryUpsertInput = typeof MemoryUpsertInput.Type;

export const MemoryDeleteInput = Schema.Struct({
  id: MemoryId,
});
export type MemoryDeleteInput = typeof MemoryDeleteInput.Type;

export const MemoryStatus = Schema.Struct({
  memoryDir: Schema.String,
  totalEntries: NonNegativeInt,
  codebaseMemoryAvailable: Schema.Boolean,
  codebaseMemoryBinaryPath: Schema.NullOr(Schema.String),
  codebaseMemoryRegistered: Schema.Boolean,
});
export type MemoryStatus = typeof MemoryStatus.Type;

export class MemoryError extends Schema.TaggedError<MemoryError>()("MemoryError", {
  detail: Schema.String,
  cause: Schema.optionalKey(Schema.Defect()),
}) {
  override get message(): string {
    return this.detail;
  }
}
