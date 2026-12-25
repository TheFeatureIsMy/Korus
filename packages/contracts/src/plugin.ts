import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { TrimmedNonEmptyString } from "./baseSchemas.ts";

export const PluginSourceScope = Schema.Literals(["global", "workspace"]);
export type PluginSourceScope = typeof PluginSourceScope.Type;

export const PluginComposerAction = Schema.Struct({
  id: TrimmedNonEmptyString,
  label: TrimmedNonEmptyString,
  description: Schema.optionalKey(Schema.String),
  promptTemplate: Schema.optionalKey(Schema.String),
  command: Schema.optionalKey(Schema.String),
});
export type PluginComposerAction = typeof PluginComposerAction.Type;

export const PluginSidebarEntry = Schema.Struct({
  id: TrimmedNonEmptyString,
  label: TrimmedNonEmptyString,
  description: Schema.optionalKey(Schema.String),
  url: Schema.optionalKey(Schema.String),
  route: Schema.optionalKey(Schema.String),
});
export type PluginSidebarEntry = typeof PluginSidebarEntry.Type;

export const PluginCommandContribution = Schema.Struct({
  id: TrimmedNonEmptyString,
  title: TrimmedNonEmptyString,
  command: TrimmedNonEmptyString,
  args: Schema.optionalKey(Schema.Array(Schema.String)),
});
export type PluginCommandContribution = typeof PluginCommandContribution.Type;

export const PluginContributes = Schema.Struct({
  composerActions: Schema.optionalKey(Schema.Array(PluginComposerAction)),
  sidebarEntries: Schema.optionalKey(Schema.Array(PluginSidebarEntry)),
  commands: Schema.optionalKey(Schema.Array(PluginCommandContribution)),
});
export type PluginContributes = typeof PluginContributes.Type;

export const PluginManifest = Schema.Struct({
  id: TrimmedNonEmptyString,
  name: TrimmedNonEmptyString,
  version: Schema.String.pipe(Schema.withDecodingDefault(Effect.succeed("0.1.0"))),
  description: Schema.optionalKey(Schema.String),
  author: Schema.optionalKey(Schema.String),
  contributes: Schema.optionalKey(PluginContributes),
});
export type PluginManifest = typeof PluginManifest.Type;

export const PluginRecord = Schema.Struct({
  id: TrimmedNonEmptyString,
  name: TrimmedNonEmptyString,
  version: Schema.String,
  description: Schema.NullOr(Schema.String),
  author: Schema.NullOr(Schema.String),
  source: PluginSourceScope,
  manifestPath: TrimmedNonEmptyString,
  enabled: Schema.Boolean,
  valid: Schema.Boolean,
  error: Schema.NullOr(Schema.String),
  composerActions: Schema.Array(PluginComposerAction),
  sidebarEntries: Schema.Array(PluginSidebarEntry),
  commands: Schema.Array(PluginCommandContribution),
});
export type PluginRecord = typeof PluginRecord.Type;

export const PluginListInput = Schema.Struct({
  workspaceCwd: Schema.optionalKey(TrimmedNonEmptyString),
});
export type PluginListInput = typeof PluginListInput.Type;

export const PluginListResult = Schema.Struct({
  globalPluginsDir: Schema.String,
  workspacePluginsDir: Schema.NullOr(Schema.String),
  plugins: Schema.Array(PluginRecord),
});
export type PluginListResult = typeof PluginListResult.Type;

export const PluginSetEnabledInput = Schema.Struct({
  id: TrimmedNonEmptyString,
  enabled: Schema.Boolean,
  workspaceCwd: Schema.optionalKey(TrimmedNonEmptyString),
});
export type PluginSetEnabledInput = typeof PluginSetEnabledInput.Type;

export class PluginError extends Schema.TaggedError<PluginError>()("PluginError", {
  operation: Schema.String,
  detail: Schema.String,
  cause: Schema.optionalKey(Schema.Defect()),
}) {
  override get message(): string {
    return `Plugin ${this.operation} failed: ${this.detail}`;
  }
}
