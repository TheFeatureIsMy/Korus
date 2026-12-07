import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { IsoDateTime, NonNegativeInt, TrimmedNonEmptyString } from "./baseSchemas.ts";
import { ProviderDriverKind } from "./providerInstance.ts";

export const ToolSyncTargetId = Schema.Literals([
  "claude",
  "codex",
  "qoder",
  "cursor",
  "kiro",
  "antigravity",
]);
export type ToolSyncTargetId = typeof ToolSyncTargetId.Type;

export const CentralSkillName = TrimmedNonEmptyString.check(
  Schema.isMaxLength(96),
  Schema.isPattern(/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/),
);
export type CentralSkillName = typeof CentralSkillName.Type;

export const CentralSkill = Schema.Struct({
  name: CentralSkillName,
  description: Schema.String,
  content: Schema.String,
  filePath: Schema.String,
  updatedAt: IsoDateTime,
});
export type CentralSkill = typeof CentralSkill.Type;

export const CentralSkillUpsertInput = Schema.Struct({
  name: CentralSkillName,
  content: Schema.String,
});
export type CentralSkillUpsertInput = typeof CentralSkillUpsertInput.Type;

export const CentralSkillDeleteInput = Schema.Struct({
  name: CentralSkillName,
});
export type CentralSkillDeleteInput = typeof CentralSkillDeleteInput.Type;

export const ToolSyncEntryStatus = Schema.Literals([
  "add",
  "update",
  "unchanged",
  "remove",
  "conflict_user_owned",
]);
export type ToolSyncEntryStatus = typeof ToolSyncEntryStatus.Type;

export const ToolSyncMcpDiff = Schema.Struct({
  name: Schema.String,
  status: ToolSyncEntryStatus,
  transportType: Schema.Literals(["stdio", "http"]),
});
export type ToolSyncMcpDiff = typeof ToolSyncMcpDiff.Type;

export const ToolSyncSkillDiff = Schema.Struct({
  name: Schema.String,
  status: ToolSyncEntryStatus,
});
export type ToolSyncSkillDiff = typeof ToolSyncSkillDiff.Type;

export const ToolSyncTargetPreview = Schema.Struct({
  targetId: ToolSyncTargetId,
  agent: Schema.String,
  driver: ProviderDriverKind,
  configPath: Schema.String,
  configExists: Schema.Boolean,
  skillsDir: Schema.String,
  mcpDiffs: Schema.Array(ToolSyncMcpDiff),
  skillDiffs: Schema.Array(ToolSyncSkillDiff),
  userPreservedMcpCount: NonNegativeInt,
  userPreservedSkillCount: NonNegativeInt,
});
export type ToolSyncTargetPreview = typeof ToolSyncTargetPreview.Type;

export const LocalDiscoveredAiToolKind = Schema.Literals([
  "desktop_chat_app",
  "standalone_cli",
  "ide_workspace",
]);
export type LocalDiscoveredAiToolKind = typeof LocalDiscoveredAiToolKind.Type;

export const LocalDiscoveredAiTool = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  kind: LocalDiscoveredAiToolKind,
  path: Schema.String,
  version: Schema.NullOr(Schema.String),
  acpCapable: Schema.Boolean,
  detail: Schema.String,
});
export type LocalDiscoveredAiTool = typeof LocalDiscoveredAiTool.Type;

export const ToolSyncPreviewResult = Schema.Struct({
  centralMcpCount: NonNegativeInt,
  centralSkillCount: NonNegativeInt,
  skillsRootDir: Schema.String,
  targets: Schema.Array(ToolSyncTargetPreview),
  localDiscoveredTools: Schema.optional(Schema.Array(LocalDiscoveredAiTool)),
});
export type ToolSyncPreviewResult = typeof ToolSyncPreviewResult.Type;

export const ToolSyncApplyInput = Schema.Struct({
  targetIds: Schema.optional(Schema.Array(ToolSyncTargetId)),
  syncMcp: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(true))),
  syncSkills: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(true))),
});
export type ToolSyncApplyInput = typeof ToolSyncApplyInput.Type;

export const ToolSyncApplyItemResult = Schema.Struct({
  targetId: ToolSyncTargetId,
  agent: Schema.String,
  configPath: Schema.String,
  backupPath: Schema.NullOr(Schema.String),
  syncedMcpNames: Schema.Array(Schema.String),
  removedMcpNames: Schema.Array(Schema.String),
  skippedConflicts: Schema.Array(Schema.String),
  syncedSkillNames: Schema.Array(Schema.String),
  removedSkillNames: Schema.Array(Schema.String),
  error: Schema.NullOr(Schema.String),
});
export type ToolSyncApplyItemResult = typeof ToolSyncApplyItemResult.Type;

export const ToolSyncApplyResult = Schema.Struct({
  syncedAt: IsoDateTime,
  results: Schema.Array(ToolSyncApplyItemResult),
});
export type ToolSyncApplyResult = typeof ToolSyncApplyResult.Type;

export class ToolSyncError extends Schema.TaggedError<ToolSyncError>()("ToolSyncError", {
  detail: Schema.String,
  cause: Schema.optionalKey(Schema.Defect()),
}) {
  override get message(): string {
    return this.detail;
  }
}
