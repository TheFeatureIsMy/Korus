import {
  PrivacyError,
  type PrivacyOpenInput,
  type PrivacyOpenResult,
  type PrivacySealInput,
  type PrivacySealResult,
  type PrivacySetRelayE2eeInput,
  type PrivacyStatus,
} from "@t3tools/contracts";
import {
  deriveEnvelopeKey,
  fingerprintKey,
  openEnvelope,
  sealEnvelope,
} from "@t3tools/shared/privacyEnvelope";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";

export const E2EE_MASTER_KEY_SECRET = "agentos-e2ee-master-key";
export const E2EE_PREVIOUS_KEYS_SECRET = "agentos-e2ee-previous-keys";
export const E2EE_RELAY_ENABLED_SECRET = "agentos-e2ee-relay-enabled";
const MASTER_KEY_BYTES = 32;
const MAX_PREVIOUS_KEYS = 10;

const PreviousKeysSchema = Schema.fromJsonString(Schema.Array(Schema.String));
const decodePreviousKeys = Schema.decodeUnknownOption(PreviousKeysSchema);
const encodePreviousKeys = Schema.encodeSync(PreviousKeysSchema);

function tryOpenWithCandidates(
  candidates: ReadonlyArray<Uint8Array>,
  input: PrivacyOpenInput,
): { readonly ok: true; readonly plaintext: string } | { readonly ok: false; readonly cause: unknown } {
  let lastCause: unknown = undefined;
  for (const candidateMasterKey of candidates) {
    const key = deriveEnvelopeKey(candidateMasterKey, input.contextPath);
    try {
      return { ok: true, plaintext: openEnvelope(key, input.envelope, input.aad) };
    } catch (cause) {
      lastCause = cause;
    }
  }
  return { ok: false, cause: lastCause };
}

export function isRelayE2eeEnabledBytes(bytes: Option.Option<Uint8Array>): boolean {
  if (Option.isNone(bytes)) return false;
  const text = new TextDecoder().decode(bytes.value).trim().toLowerCase();
  return text === "1" || text === "true";
}

export interface PrivacyServiceShape {
  readonly getStatus: Effect.Effect<PrivacyStatus, PrivacyError>;
  readonly setRelayE2ee: (
    input: PrivacySetRelayE2eeInput,
  ) => Effect.Effect<PrivacyStatus, PrivacyError>;
  readonly rotateKey: Effect.Effect<PrivacyStatus, PrivacyError>;
  readonly seal: (input: PrivacySealInput) => Effect.Effect<PrivacySealResult, PrivacyError>;
  readonly open: (input: PrivacyOpenInput) => Effect.Effect<PrivacyOpenResult, PrivacyError>;
}

const unconfiguredPrivacyError = () =>
  new PrivacyError({ detail: "PrivacyService is not configured in this test runtime." });

export class PrivacyService extends Context.Reference<PrivacyServiceShape>(
  "t3/security/PrivacyService",
  {
    defaultValue: () => ({
      getStatus: Effect.fail(unconfiguredPrivacyError()),
      setRelayE2ee: () => Effect.fail(unconfiguredPrivacyError()),
      rotateKey: Effect.fail(unconfiguredPrivacyError()),
      seal: () => Effect.fail(unconfiguredPrivacyError()),
      open: () => Effect.fail(unconfiguredPrivacyError()),
    }),
  },
) {}

export const make = Effect.gen(function* () {
  const secrets = yield* ServerSecretStore.ServerSecretStore;
  const random = yield* SecureRandom.SecureRandom;

  const ensureMasterKey = Effect.fn("PrivacyService.ensureMasterKey")(function* () {
    const existing = yield* secrets
      .get(E2EE_MASTER_KEY_SECRET)
      .pipe(
        Effect.mapError(
          (cause) => new PrivacyError({ detail: "Failed to read E2EE master key.", cause }),
        ),
      );
    if (Option.isSome(existing) && existing.value.length === MASTER_KEY_BYTES) {
      return existing.value;
    }
    return yield* secrets
      .getOrCreateRandom(E2EE_MASTER_KEY_SECRET, MASTER_KEY_BYTES)
      .pipe(
        Effect.mapError(
          (cause) => new PrivacyError({ detail: "Failed to initialize E2EE master key.", cause }),
        ),
      );
  });

  const readStatus = Effect.gen(function* () {
    const [enabledOpt, keyOpt] = yield* Effect.all([
      secrets.get(E2EE_RELAY_ENABLED_SECRET),
      secrets.get(E2EE_MASTER_KEY_SECRET),
    ]).pipe(
      Effect.mapError(
        (cause) => new PrivacyError({ detail: "Failed to read privacy settings.", cause }),
      ),
    );
    const validKey =
      Option.isSome(keyOpt) && keyOpt.value.length === MASTER_KEY_BYTES ? keyOpt.value : null;
    return {
      relayE2eeEnabled: isRelayE2eeEnabledBytes(enabledOpt),
      keyPresent: validKey !== null,
      keyFingerprint: validKey !== null ? fingerprintKey(validKey) : null,
      algorithm: "xchacha20-poly1305" as const,
      kdf: "hkdf-sha256" as const,
    } satisfies PrivacyStatus;
  });

  const getStatus: Effect.Effect<PrivacyStatus, PrivacyError> = readStatus.pipe(
    Effect.withSpan("PrivacyService.getStatus"),
  );

  const setRelayE2ee = Effect.fn("PrivacyService.setRelayE2ee")(function* (
    input: PrivacySetRelayE2eeInput,
  ) {
    if (input.enabled) {
      yield* ensureMasterKey();
    }
    yield* secrets
      .set(E2EE_RELAY_ENABLED_SECRET, new TextEncoder().encode(input.enabled ? "1" : "0"))
      .pipe(
        Effect.mapError(
          (cause) => new PrivacyError({ detail: "Failed to update relay E2EE flag.", cause }),
        ),
      );
    return yield* readStatus;
  });

  const readPreviousKeys = Effect.gen(function* () {
    const prevOpt = yield* secrets
      .get(E2EE_PREVIOUS_KEYS_SECRET)
      .pipe(
        Effect.mapError(
          (cause) => new PrivacyError({ detail: "Failed to read previous E2EE keys.", cause }),
        ),
      );
    if (Option.isNone(prevOpt)) return [] as Array<Uint8Array>;
    const decoded = decodePreviousKeys(new TextDecoder().decode(prevOpt.value));
    if (Option.isNone(decoded)) return [] as Array<Uint8Array>;
    const keys: Array<Uint8Array> = [];
    for (const encoded of decoded.value) {
      const bytes = new Uint8Array(Buffer.from(encoded, "base64url"));
      if (bytes.length === MASTER_KEY_BYTES) {
        keys.push(bytes);
      }
    }
    return keys;
  });

  const rotateKey: Effect.Effect<PrivacyStatus, PrivacyError> = Effect.gen(function* () {
    const currentOpt = yield* secrets
      .get(E2EE_MASTER_KEY_SECRET)
      .pipe(
        Effect.mapError(
          (cause) => new PrivacyError({ detail: "Failed to read current E2EE master key.", cause }),
        ),
      );
    const nextKey = yield* random.randomBytes(MASTER_KEY_BYTES);
    if (Option.isSome(currentOpt) && currentOpt.value.length === MASTER_KEY_BYTES) {
      const previousKeys = yield* readPreviousKeys;
      const currentFp = fingerprintKey(currentOpt.value);
      const nextHistory = [
        currentOpt.value,
        ...previousKeys.filter((k) => fingerprintKey(k) !== currentFp),
      ].slice(0, MAX_PREVIOUS_KEYS);
      const encoded = encodePreviousKeys(
        nextHistory.map((k) => Buffer.from(k).toString("base64url")),
      );
      yield* secrets
        .set(E2EE_PREVIOUS_KEYS_SECRET, new TextEncoder().encode(encoded))
        .pipe(
          Effect.mapError(
            (cause) =>
              new PrivacyError({ detail: "Failed to archive previous E2EE master key.", cause }),
          ),
        );
    }
    yield* secrets
      .set(E2EE_MASTER_KEY_SECRET, nextKey)
      .pipe(
        Effect.mapError(
          (cause) => new PrivacyError({ detail: "Failed to rotate E2EE master key.", cause }),
        ),
      );
    return yield* readStatus;
  }).pipe(Effect.withSpan("PrivacyService.rotateKey"));

  const seal = Effect.fn("PrivacyService.seal")(function* (input: PrivacySealInput) {
    const masterKey = yield* ensureMasterKey();
    const key = deriveEnvelopeKey(masterKey, input.contextPath);
    const envelope = yield* Effect.try({
      try: () => sealEnvelope(key, input.plaintext, input.aad),
      catch: (cause) =>
        new PrivacyError({ detail: "Failed to encrypt privacy envelope payload.", cause }),
    });
    return {
      envelope,
      keyFingerprint: fingerprintKey(masterKey),
    };
  });

  const open = Effect.fn("PrivacyService.open")(function* (input: PrivacyOpenInput) {
    const keyOpt = yield* secrets
      .get(E2EE_MASTER_KEY_SECRET)
      .pipe(
        Effect.mapError(
          (cause) => new PrivacyError({ detail: "Failed to read E2EE master key.", cause }),
        ),
      );
    if (Option.isNone(keyOpt) || keyOpt.value.length !== MASTER_KEY_BYTES) {
      return yield* new PrivacyError({ detail: "E2EE master key has not been initialized." });
    }
    const previousKeys = yield* readPreviousKeys;
    const candidates = [keyOpt.value, ...previousKeys];
    const opened = tryOpenWithCandidates(candidates, input);
    if (opened.ok) {
      return { plaintext: opened.plaintext };
    }
    return yield* new PrivacyError({
      detail: "Failed to decrypt privacy envelope payload.",
      cause: opened.cause,
    });
  });

  return PrivacyService.of({
    getStatus,
    setRelayE2ee,
    rotateKey,
    seal,
    open,
  });
});

export const layer = Layer.effect(PrivacyService, make);
