import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { TrimmedNonEmptyString } from "./baseSchemas.ts";

export const GatewayRoutingStrategy = Schema.Literals([
  "round-robin",
  "weighted-round-robin",
  "fill-first",
]);
export type GatewayRoutingStrategy = typeof GatewayRoutingStrategy.Type;

export const GatewayOAuthProvider = Schema.Literals([
  "claude",
  "codex",
  "codex-device",
  "xai",
  "antigravity",
  "copilot",
  "kimi",
  "kimi-ai",
  "devin",
  "meta",
]);
export type GatewayOAuthProvider = typeof GatewayOAuthProvider.Type;

export const GatewayState = Schema.Literals([
  "stopped",
  "starting",
  "running",
  "error",
  "missing_binary",
]);
export type GatewayState = typeof GatewayState.Type;

export const GatewayConfig = Schema.Struct({
  enabled: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(true))),
  port: Schema.Int.check(Schema.isBetween({ minimum: 1024, maximum: 65535 })).pipe(
    Schema.withDecodingDefault(Effect.succeed(8317)),
  ),
  allowRemote: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(false))),
  routingStrategy: GatewayRoutingStrategy.pipe(
    Schema.withDecodingDefault(Effect.succeed("round-robin" as const)),
  ),
  binaryPath: Schema.String.pipe(Schema.withDecodingDefault(Effect.succeed(""))),
  autoRegisterUsageSource: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(true))),
});
export type GatewayConfig = typeof GatewayConfig.Type;

export const GatewayConfigPatch = Schema.Struct({
  enabled: Schema.optionalKey(Schema.Boolean),
  port: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1024, maximum: 65535 }))),
  allowRemote: Schema.optionalKey(Schema.Boolean),
  routingStrategy: Schema.optionalKey(GatewayRoutingStrategy),
  binaryPath: Schema.optionalKey(Schema.String),
  autoRegisterUsageSource: Schema.optionalKey(Schema.Boolean),
});
export type GatewayConfigPatch = typeof GatewayConfigPatch.Type;

export const GatewayClientPreset = Schema.Struct({
  id: TrimmedNonEmptyString,
  name: TrimmedNonEmptyString,
  description: Schema.String,
  baseUrl: TrimmedNonEmptyString,
  envVars: Schema.Record(Schema.String, Schema.String),
});
export type GatewayClientPreset = typeof GatewayClientPreset.Type;

export const GatewayStatus = Schema.Struct({
  enabled: Schema.Boolean,
  state: GatewayState,
  binaryPath: Schema.NullOr(Schema.String),
  configPath: Schema.String,
  authDir: Schema.String,
  host: Schema.String,
  port: Schema.Int,
  baseUrl: Schema.String,
  openaiBaseUrl: Schema.String,
  anthropicBaseUrl: Schema.String,
  apiKey: Schema.String,
  managementKey: Schema.String,
  routingStrategy: GatewayRoutingStrategy,
  autoRegisterUsageSource: Schema.Boolean,
  presets: Schema.Array(GatewayClientPreset),
  lastError: Schema.NullOr(Schema.String),
});
export type GatewayStatus = typeof GatewayStatus.Type;

export const GatewayStartOAuthInput = Schema.Struct({
  provider: GatewayOAuthProvider,
  noBrowser: Schema.optional(Schema.Boolean),
});
export type GatewayStartOAuthInput = typeof GatewayStartOAuthInput.Type;

export const GatewayStartOAuthResult = Schema.Struct({
  provider: GatewayOAuthProvider,
  authUrl: Schema.NullOr(Schema.String),
  deviceCode: Schema.NullOr(Schema.String),
  message: Schema.String,
});
export type GatewayStartOAuthResult = typeof GatewayStartOAuthResult.Type;

export class GatewayError extends Schema.TaggedError<GatewayError>()("GatewayError", {
  detail: Schema.String,
  cause: Schema.optionalKey(Schema.Defect()),
}) {
  override get message(): string {
    return this.detail;
  }
}
