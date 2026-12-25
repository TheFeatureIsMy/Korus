import * as Schema from "effect/Schema";
import { IsoDateTime, TrimmedNonEmptyString } from "./baseSchemas.ts";
import { RelayClientInstallProgressStageSchema } from "./relayClient.ts";

export const QuickTunnelProvider = Schema.Literals(["cloudflared", "tailscale-funnel"]);
export type QuickTunnelProvider = typeof QuickTunnelProvider.Type;

export const QuickTunnelState = Schema.Literals(["idle", "starting", "running", "error"]);
export type QuickTunnelState = typeof QuickTunnelState.Type;

export const QuickTunnelProviderAvailability = Schema.Struct({
  provider: QuickTunnelProvider,
  installed: Schema.Boolean,
  binaryPath: Schema.NullOr(Schema.String),
  detail: Schema.NullOr(Schema.String),
  autoInstallSupported: Schema.optional(Schema.Boolean),
});
export type QuickTunnelProviderAvailability = typeof QuickTunnelProviderAvailability.Type;

export const QuickTunnelStatus = Schema.Struct({
  state: QuickTunnelState,
  activeProvider: Schema.NullOr(QuickTunnelProvider),
  publicUrl: Schema.NullOr(Schema.String),
  targetUrl: Schema.NullOr(Schema.String),
  startedAt: Schema.NullOr(IsoDateTime),
  lastError: Schema.NullOr(Schema.String),
  installStage: Schema.optional(Schema.NullOr(RelayClientInstallProgressStageSchema)),
  providers: Schema.Array(QuickTunnelProviderAvailability),
});
export type QuickTunnelStatus = typeof QuickTunnelStatus.Type;

export const QuickTunnelStartInput = Schema.Struct({
  provider: QuickTunnelProvider,
  targetUrl: Schema.optional(TrimmedNonEmptyString),
});
export type QuickTunnelStartInput = typeof QuickTunnelStartInput.Type;

export class QuickTunnelError extends Schema.TaggedError<QuickTunnelError>()("QuickTunnelError", {
  operation: Schema.String,
  detail: Schema.String,
  cause: Schema.optionalKey(Schema.Defect()),
}) {
  override get message(): string {
    return `Quick tunnel ${this.operation} failed: ${this.detail}`;
  }
}
