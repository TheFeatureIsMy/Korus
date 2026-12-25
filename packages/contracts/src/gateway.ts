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

export const GatewayAccountStatus = Schema.Literals([
  "healthy",
  "cooling",
  "disabled",
  "unknown",
]);
export type GatewayAccountStatus = typeof GatewayAccountStatus.Type;

export const GatewayAccountSeat = Schema.Struct({
  id: TrimmedNonEmptyString,
  label: Schema.String,
  provider: Schema.String,
  email: Schema.NullOr(Schema.String),
  status: GatewayAccountStatus,
  detail: Schema.NullOr(Schema.String),
  /** Unset means the seat is shared. Native Korus seats can opt out. */
  shared: Schema.optionalKey(Schema.Boolean),
  /**
   * Whether the local proxy can forward with this seat right now.
   * Native seats are ready when their existing CLI sign-in is on disk and sharing is on.
   */
  proxyReady: Schema.optionalKey(Schema.Boolean),
  latencyMs: Schema.optionalKey(Schema.NullOr(Schema.Number)),
});
export type GatewayAccountSeat = typeof GatewayAccountSeat.Type;

export const GatewayStats = Schema.Struct({
  totalRequests: Schema.Int,
  failovers: Schema.Int,
  avgLatencyMs: Schema.NullOr(Schema.Number),
});
export type GatewayStats = typeof GatewayStats.Type;

export const GatewayToggleSeatInput = Schema.Struct({
  seatId: TrimmedNonEmptyString,
  disabled: Schema.Boolean,
});
export type GatewayToggleSeatInput = typeof GatewayToggleSeatInput.Type;

export const GatewayRemoveSeatInput = Schema.Struct({
  seatId: TrimmedNonEmptyString,
});
export type GatewayRemoveSeatInput = typeof GatewayRemoveSeatInput.Type;

export const GatewayClientPreset = Schema.Struct({
  id: TrimmedNonEmptyString,
  name: TrimmedNonEmptyString,
  description: Schema.String,
  baseUrl: TrimmedNonEmptyString,
  envVars: Schema.Record(Schema.String, Schema.String),
  autoBindSupported: Schema.optionalKey(Schema.Boolean),
  bound: Schema.optionalKey(Schema.Boolean),
  configPath: Schema.optionalKey(Schema.NullOr(Schema.String)),
});
export type GatewayClientPreset = typeof GatewayClientPreset.Type;

export const GatewaySetClientBindingInput = Schema.Struct({
  presetId: TrimmedNonEmptyString,
  enabled: Schema.Boolean,
});
export type GatewaySetClientBindingInput = typeof GatewaySetClientBindingInput.Type;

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
  accounts: Schema.optionalKey(Schema.Array(GatewayAccountSeat)),
  stats: Schema.optionalKey(GatewayStats),
  presets: Schema.Array(GatewayClientPreset),
  lastError: Schema.NullOr(Schema.String),
});
export type GatewayStatus = typeof GatewayStatus.Type;

export const GatewayStartOAuthInput = Schema.Struct({
  provider: GatewayOAuthProvider,
  noBrowser: Schema.optional(Schema.Boolean),
});
export type GatewayStartOAuthInput = typeof GatewayStartOAuthInput.Type;

export const GatewayStartOAuthOutcome = Schema.Literals([
  "imported",
  "needs_local_login",
  "oauth_started",
]);
export type GatewayStartOAuthOutcome = typeof GatewayStartOAuthOutcome.Type;

export const GatewayStartOAuthResult = Schema.Struct({
  provider: GatewayOAuthProvider,
  authUrl: Schema.NullOr(Schema.String),
  deviceCode: Schema.NullOr(Schema.String),
  message: Schema.String,
  outcome: Schema.optionalKey(GatewayStartOAuthOutcome),
  checkedPaths: Schema.optionalKey(Schema.Array(Schema.String)),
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
