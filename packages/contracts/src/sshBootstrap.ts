import * as Schema from "effect/Schema";
import { TrimmedNonEmptyString } from "./baseSchemas.ts";

export const SshBootstrapTargetInput = Schema.Struct({
  host: TrimmedNonEmptyString,
  username: Schema.optionalKey(TrimmedNonEmptyString),
  port: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 65535 }))),
  remotePort: Schema.optionalKey(
    Schema.Int.check(Schema.isBetween({ minimum: 1024, maximum: 65535 })),
  ),
  installCommand: Schema.optionalKey(Schema.String),
});
export type SshBootstrapTargetInput = typeof SshBootstrapTargetInput.Type;

export const SshBootstrapInspectResult = Schema.Struct({
  target: Schema.String,
  reachable: Schema.Boolean,
  remoteOs: Schema.NullOr(Schema.String),
  nodeVersion: Schema.NullOr(Schema.String),
  serverInstalled: Schema.Boolean,
  serverBinary: Schema.NullOr(Schema.String),
  cloudflaredInstalled: Schema.Boolean,
  tailscaleInstalled: Schema.Boolean,
  oneLinerCommand: Schema.String,
  detail: Schema.NullOr(Schema.String),
});
export type SshBootstrapInspectResult = typeof SshBootstrapInspectResult.Type;

export const SshBootstrapRunResult = Schema.Struct({
  target: Schema.String,
  ok: Schema.Boolean,
  pairingUrl: Schema.NullOr(Schema.String),
  pairingCode: Schema.NullOr(Schema.String),
  serverBinary: Schema.NullOr(Schema.String),
  output: Schema.String,
  oneLinerCommand: Schema.String,
  error: Schema.NullOr(Schema.String),
});
export type SshBootstrapRunResult = typeof SshBootstrapRunResult.Type;

export class SshBootstrapError extends Schema.TaggedError<SshBootstrapError>()(
  "SshBootstrapError",
  {
    operation: Schema.String,
    detail: Schema.String,
    cause: Schema.optionalKey(Schema.Defect()),
  },
) {
  override get message(): string {
    return `SSH bootstrap ${this.operation} failed: ${this.detail}`;
  }
}
