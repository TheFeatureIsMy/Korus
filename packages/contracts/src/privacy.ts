import * as Schema from "effect/Schema";
import { TrimmedNonEmptyString } from "./baseSchemas.ts";

export const PrivacyStatus = Schema.Struct({
  relayE2eeEnabled: Schema.Boolean,
  keyPresent: Schema.Boolean,
  keyFingerprint: Schema.NullOr(TrimmedNonEmptyString),
  algorithm: Schema.Literal("xchacha20-poly1305"),
  kdf: Schema.Literal("hkdf-sha256"),
});
export type PrivacyStatus = typeof PrivacyStatus.Type;

export const PrivacySetRelayE2eeInput = Schema.Struct({
  enabled: Schema.Boolean,
});
export type PrivacySetRelayE2eeInput = typeof PrivacySetRelayE2eeInput.Type;

export const PrivacyContextPath = TrimmedNonEmptyString.check(
  Schema.isMaxLength(128),
  Schema.isPattern(/^(?!.*\.\.)[a-zA-Z0-9][a-zA-Z0-9/_-]*$/),
);
export type PrivacyContextPath = typeof PrivacyContextPath.Type;

export const PrivacySealInput = Schema.Struct({
  contextPath: PrivacyContextPath,
  plaintext: Schema.String.check(Schema.isMaxLength(256_000)),
  aad: Schema.optional(Schema.String.check(Schema.isMaxLength(256))),
});
export type PrivacySealInput = typeof PrivacySealInput.Type;

export const PrivacySealResult = Schema.Struct({
  envelope: TrimmedNonEmptyString,
  keyFingerprint: TrimmedNonEmptyString,
});
export type PrivacySealResult = typeof PrivacySealResult.Type;

export const PrivacyOpenInput = Schema.Struct({
  contextPath: PrivacyContextPath,
  envelope: TrimmedNonEmptyString.check(Schema.isMaxLength(512_000)),
  aad: Schema.optional(Schema.String.check(Schema.isMaxLength(256))),
});
export type PrivacyOpenInput = typeof PrivacyOpenInput.Type;

export const PrivacyOpenResult = Schema.Struct({
  plaintext: Schema.String,
});
export type PrivacyOpenResult = typeof PrivacyOpenResult.Type;

export class PrivacyError extends Schema.TaggedError<PrivacyError>()("PrivacyError", {
  detail: Schema.String,
  cause: Schema.optionalKey(Schema.Defect()),
}) {
  override get message(): string {
    return this.detail;
  }
}
