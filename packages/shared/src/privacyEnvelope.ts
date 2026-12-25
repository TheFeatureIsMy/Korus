import { xchacha20poly1305 } from "@noble/ciphers/chacha.js";
import { hkdf } from "@noble/hashes/hkdf.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex, utf8ToBytes } from "@noble/hashes/utils.js";
import * as Schema from "effect/Schema";

const ENVELOPE_PREFIX = "e2ee.v1";
const NONCE_BYTES = 24;
const KEY_BYTES = 32;

export class PrivacyEnvelopeError extends Schema.TaggedError<PrivacyEnvelopeError>()(
  "PrivacyEnvelopeError",
  {
    reason: Schema.Literals(["invalid_format", "invalid_key", "decryption_failed"]),
    detail: Schema.String,
  },
) {
  override get message(): string {
    return this.detail;
  }
}

function encodeBase64Url(bytes: Uint8Array): string {
  if (typeof Buffer !== "undefined") {
    return Buffer.from(bytes).toString("base64url");
  }
  let binary = "";
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function decodeBase64Url(input: string): Uint8Array | null {
  if (!/^[A-Za-z0-9_-]*$/.test(input)) return null;
  if (typeof Buffer !== "undefined") {
    try {
      return new Uint8Array(Buffer.from(input, "base64url"));
    } catch {
      return null;
    }
  }
  try {
    const padded = input.replace(/-/g, "+").replace(/_/g, "/");
    const padLength = (4 - (padded.length % 4)) % 4;
    const binary = atob(padded + "=".repeat(padLength));
    const out = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) {
      out[i] = binary.charCodeAt(i);
    }
    return out;
  } catch {
    return null;
  }
}

function randomBytes(length: number): Uint8Array {
  const out = new Uint8Array(length);
  globalThis.crypto.getRandomValues(out);
  return out;
}

/**
 * Derives a domain-separated 256-bit key using HKDF-SHA256 along a hierarchical purpose path
 * (adapted from Happier privacy-kit KeyTree).
 */
export function deriveEnvelopeKey(
  masterSecret: Uint8Array | string,
  contextPath: string,
  salt?: Uint8Array,
): Uint8Array {
  const ikm = typeof masterSecret === "string" ? utf8ToBytes(masterSecret) : masterSecret;
  const info = utf8ToBytes(`agentos.e2ee.v1:${contextPath}`);
  return hkdf(sha256, ikm, salt, info, KEY_BYTES);
}

/** Short non-secret SHA-256 fingerprint for key verification UIs. */
export function fingerprintKey(key: Uint8Array): string {
  return bytesToHex(sha256(key)).slice(0, 16);
}

/** Seals UTF-8 text into `e2ee.v1.<nonce>.<ciphertext>` using XChaCha20-Poly1305. */
export function sealEnvelope(key: Uint8Array, plaintext: string, aad?: string): string {
  if (key.length !== KEY_BYTES) {
    throw new PrivacyEnvelopeError({
      reason: "invalid_key",
      detail: `Expected a ${KEY_BYTES}-byte symmetric key, received ${key.length} bytes.`,
    });
  }
  const nonce = randomBytes(NONCE_BYTES);
  const cipher = xchacha20poly1305(key, nonce, aad !== undefined ? utf8ToBytes(aad) : undefined);
  const sealed = cipher.encrypt(utf8ToBytes(plaintext));
  return `${ENVELOPE_PREFIX}.${encodeBase64Url(nonce)}.${encodeBase64Url(sealed)}`;
}

/** Verifies optional AAD and decrypts a sealed envelope back into UTF-8 text. */
export function openEnvelope(key: Uint8Array, envelope: string, aad?: string): string {
  if (key.length !== KEY_BYTES) {
    throw new PrivacyEnvelopeError({
      reason: "invalid_key",
      detail: `Expected a ${KEY_BYTES}-byte symmetric key, received ${key.length} bytes.`,
    });
  }
  const parts = envelope.split(".");
  if (parts.length !== 4 || `${parts[0]}.${parts[1]}` !== ENVELOPE_PREFIX) {
    throw new PrivacyEnvelopeError({
      reason: "invalid_format",
      detail: "Envelope header is invalid.",
    });
  }
  const nonce = decodeBase64Url(parts[2] ?? "");
  const ciphertext = decodeBase64Url(parts[3] ?? "");
  if (!nonce || nonce.length !== NONCE_BYTES || !ciphertext || ciphertext.length === 0) {
    throw new PrivacyEnvelopeError({
      reason: "invalid_format",
      detail: "Envelope nonce or ciphertext encoding is malformed.",
    });
  }
  try {
    const cipher = xchacha20poly1305(key, nonce, aad !== undefined ? utf8ToBytes(aad) : undefined);
    const decrypted = cipher.decrypt(ciphertext);
    return new TextDecoder().decode(decrypted);
  } catch {
    throw new PrivacyEnvelopeError({
      reason: "decryption_failed",
      detail: "Failed to authenticate or decrypt privacy envelope.",
    });
  }
}

export const RELAY_AWARENESS_CONTEXT = "relay/awareness";

export function isSealedEnvelope(value: unknown): value is string {
  return typeof value === "string" && value.startsWith(`${ENVELOPE_PREFIX}.`);
}

export function encodeMasterKeyBase64Url(key: Uint8Array): string {
  if (key.length !== KEY_BYTES) {
    throw new PrivacyEnvelopeError({
      reason: "invalid_key",
      detail: `Expected a ${KEY_BYTES}-byte symmetric key, received ${key.length} bytes.`,
    });
  }
  return encodeBase64Url(key);
}

export function decodeMasterKeyBase64Url(encoded: string): Uint8Array | null {
  const bytes = decodeBase64Url(encoded.trim());
  if (!bytes || bytes.length !== KEY_BYTES) {
    return null;
  }
  return bytes;
}

/**
 * Attempts to decrypt a sealed relay envelope using candidate master keys (newest first).
 * Plaintext passes through unchanged; undecryptable envelopes return `fallbackLabel`
 * so raw `e2ee.v1.*` ciphertext never leaks into UI surfaces.
 */
export function openRelayEnvelopeOrFallback(
  masterKeys: ReadonlyArray<Uint8Array>,
  value: string,
  environmentId: string,
  fallbackLabel = "Encrypted update",
): string {
  if (!isSealedEnvelope(value)) {
    return value;
  }
  for (const masterKey of masterKeys) {
    if (masterKey.length !== KEY_BYTES) continue;
    try {
      const derivedKey = deriveEnvelopeKey(masterKey, RELAY_AWARENESS_CONTEXT);
      return openEnvelope(derivedKey, value, environmentId);
    } catch {
      continue;
    }
  }
  return fallbackLabel;
}

export function decryptRelayAggregateFields<
  TActivity extends {
    readonly environmentId: string;
    readonly projectTitle: string;
    readonly threadTitle: string;
  },
  TAggregate extends {
    readonly title: string;
    readonly subtitle: string;
    readonly activities: ReadonlyArray<TActivity>;
  },
>(
  aggregate: TAggregate,
  keysByEnvironment?: Readonly<Record<string, ReadonlyArray<Uint8Array>>>,
  fallbackLabel = "Encrypted update",
): TAggregate {
  const activities = aggregate.activities.map((row) => {
    const keys = keysByEnvironment?.[row.environmentId] ?? [];
    const projectTitle = openRelayEnvelopeOrFallback(
      keys,
      row.projectTitle,
      row.environmentId,
      fallbackLabel,
    );
    const threadTitle = openRelayEnvelopeOrFallback(
      keys,
      row.threadTitle,
      row.environmentId,
      fallbackLabel,
    );
    if (projectTitle === row.projectTitle && threadTitle === row.threadTitle) {
      return row;
    }
    return { ...row, projectTitle, threadTitle };
  });
  const allKeys = keysByEnvironment
    ? Object.values(keysByEnvironment).flatMap((entries) => entries)
    : [];
  const firstEnvId = aggregate.activities[0]?.environmentId ?? "";
  const title =
    isSealedEnvelope(aggregate.title) && firstEnvId
      ? openRelayEnvelopeOrFallback(allKeys, aggregate.title, firstEnvId, fallbackLabel)
      : isSealedEnvelope(aggregate.title)
        ? fallbackLabel
        : aggregate.title;
  const subtitle =
    isSealedEnvelope(aggregate.subtitle) && firstEnvId
      ? openRelayEnvelopeOrFallback(allKeys, aggregate.subtitle, firstEnvId, fallbackLabel)
      : isSealedEnvelope(aggregate.subtitle)
        ? fallbackLabel
        : aggregate.subtitle;
  return { ...aggregate, title, subtitle, activities };
}
