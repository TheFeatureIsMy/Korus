// @effect-diagnostics globalCrypto:off -- Hermes has no SubtleCrypto; @noble runs everywhere with injected native randomness.

import { gcm } from "@noble/ciphers/aes.js";
import { p256 } from "@noble/curves/nist";
import { hkdf } from "@noble/hashes/hkdf.js";
import { sha256 } from "@noble/hashes/sha2.js";

const APPROVAL_INFO = new TextEncoder().encode("korus-device-approval-v1");
const PUBLIC_KEY_BYTES = 65;
const IV_BYTES = 12;
const GCM_TAG_BYTES = 16;
const BASE64_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

let randomSource: ((length: number) => Uint8Array) | null = null;

export function setDeviceApprovalRandomSource(
  source: ((length: number) => Uint8Array) | null,
): void {
  randomSource = source;
}

function randomBytes(length: number): Uint8Array {
  if (randomSource) return randomSource(length);
  if (globalThis.crypto?.getRandomValues) {
    const bytes = new Uint8Array(length);
    globalThis.crypto.getRandomValues(bytes);
    return bytes;
  }
  throw new Error("Secure random source is not available for device approval.");
}

export interface DeviceApprovalPublicJwk {
  readonly kty: "EC";
  readonly crv: "P-256";
  readonly x: string;
  readonly y: string;
}

export interface DeviceApprovalPrivateJwk extends DeviceApprovalPublicJwk {
  readonly d: string;
}

export interface DeviceApprovalKeyPair {
  readonly publicJwk: DeviceApprovalPublicJwk;
  readonly privateJwk: DeviceApprovalPrivateJwk;
}

function isDeviceApprovalPrivateJwk(value: unknown): value is DeviceApprovalPrivateJwk {
  if (typeof value !== "object" || value === null) return false;
  const jwk = value as DeviceApprovalPrivateJwk;
  return (
    jwk.kty === "EC" &&
    jwk.crv === "P-256" &&
    typeof jwk.x === "string" &&
    jwk.x.length > 0 &&
    typeof jwk.y === "string" &&
    jwk.y.length > 0 &&
    typeof jwk.d === "string" &&
    jwk.d.length > 0
  );
}

export function isDeviceApprovalPublicJwk(value: unknown): value is DeviceApprovalPublicJwk {
  if (typeof value !== "object" || value === null) return false;
  const jwk = value as DeviceApprovalPublicJwk & { readonly d?: unknown };
  return (
    jwk.kty === "EC" &&
    jwk.crv === "P-256" &&
    typeof jwk.x === "string" &&
    jwk.x.length > 0 &&
    typeof jwk.y === "string" &&
    jwk.y.length > 0 &&
    jwk.d === undefined
  );
}

/** Six digits the phone and the computer both show. The code grants nothing by itself. */
export function generateDeviceApprovalCode(): string {
  const bytes = randomBytes(6);
  let code = "";
  for (const byte of bytes) {
    code += String(byte % 10);
  }
  return code;
}

export function formatDeviceApprovalCode(code: string): string {
  const digits = code.replace(/\D/g, "");
  if (digits.length !== 6) return code;
  return `${digits.slice(0, 3)}-${digits.slice(3)}`;
}

function generateSecretKey(): Uint8Array {
  for (let attempt = 0; attempt < 128; attempt += 1) {
    const candidate = randomBytes(32);
    if (p256.utils.isValidPrivateKey(candidate)) return candidate;
  }
  throw new Error("Could not create a device approval key.");
}

function publicJwkFromRaw(raw: Uint8Array): DeviceApprovalPublicJwk {
  return {
    kty: "EC",
    crv: "P-256",
    x: bytesToBase64Url(raw.subarray(1, 33)),
    y: bytesToBase64Url(raw.subarray(33, 65)),
  };
}

function publicRawFromJwk(jwk: DeviceApprovalPublicJwk): Uint8Array {
  const x = base64UrlToBytes(jwk.x);
  const y = base64UrlToBytes(jwk.y);
  if (x.length !== 32 || y.length !== 32) {
    throw new Error("Invalid device approval public key.");
  }
  const raw = new Uint8Array(PUBLIC_KEY_BYTES);
  raw[0] = 0x04;
  raw.set(x, 1);
  raw.set(y, 33);
  return raw;
}

export async function createDeviceApprovalKeyPair(): Promise<DeviceApprovalKeyPair> {
  const secretKey = generateSecretKey();
  const publicRaw = p256.getPublicKey(secretKey, false);
  const publicJwk = publicJwkFromRaw(publicRaw);
  return { publicJwk, privateJwk: { ...publicJwk, d: bytesToBase64Url(secretKey) } };
}

/**
 * Seals a one-time pairing URL to the phone's P-256 key. Korus Cloud stores only this
 * ciphertext, so it cannot redeem the credential.
 */
export async function sealDeviceApproval(input: {
  readonly recipientPublicJwk: DeviceApprovalPublicJwk;
  readonly pairingUrl: string;
}): Promise<string> {
  const recipientRaw = publicRawFromJwk(input.recipientPublicJwk);
  const ephemeralSecret = generateSecretKey();
  const aesKey = deriveApprovalKey(ephemeralSecret, recipientRaw);
  const iv = randomBytes(IV_BYTES);
  const ciphertext = gcm(aesKey, iv).encrypt(new TextEncoder().encode(input.pairingUrl));
  const publicRaw = p256.getPublicKey(ephemeralSecret, false);
  const packed = new Uint8Array(publicRaw.length + iv.length + ciphertext.length);
  packed.set(publicRaw, 0);
  packed.set(iv, publicRaw.length);
  packed.set(ciphertext, publicRaw.length + iv.length);
  return bytesToBase64Url(packed);
}

export async function openSealedDeviceApproval(input: {
  readonly privateJwk: DeviceApprovalPrivateJwk;
  readonly sealed: string;
}): Promise<string> {
  if (!isDeviceApprovalPrivateJwk(input.privateJwk)) {
    throw new Error("Invalid device approval private key.");
  }
  const packed = base64UrlToBytes(input.sealed);
  if (packed.length < PUBLIC_KEY_BYTES + IV_BYTES + GCM_TAG_BYTES) {
    throw new Error("Sealed device approval is incomplete.");
  }
  const publicRaw = packed.slice(0, PUBLIC_KEY_BYTES);
  const iv = packed.slice(PUBLIC_KEY_BYTES, PUBLIC_KEY_BYTES + IV_BYTES);
  const ciphertext = packed.slice(PUBLIC_KEY_BYTES + IV_BYTES);
  const secretKey = base64UrlToBytes(input.privateJwk.d);
  if (secretKey.length !== 32 || !p256.utils.isValidPrivateKey(secretKey)) {
    throw new Error("Invalid device approval private key.");
  }
  const aesKey = deriveApprovalKey(secretKey, publicRaw);
  const opened = gcm(aesKey, iv).decrypt(ciphertext);
  return new TextDecoder().decode(opened);
}

function deriveApprovalKey(privateKey: Uint8Array, publicKey: Uint8Array): Uint8Array {
  const sharedPoint = p256.getSharedSecret(privateKey, publicKey, false);
  const sharedX = sharedPoint.subarray(1, 33);
  return hkdf(sha256, sharedX, undefined, APPROVAL_INFO, 32);
}

function bytesToBase64Url(bytes: Uint8Array): string {
  let out = "";
  for (let index = 0; index < bytes.length; index += 3) {
    const b0 = bytes[index]!;
    const b1 = index + 1 < bytes.length ? bytes[index + 1]! : 0;
    const b2 = index + 2 < bytes.length ? bytes[index + 2]! : 0;
    out += BASE64_ALPHABET[b0 >> 2];
    out += BASE64_ALPHABET[((b0 & 0x03) << 4) | (b1 >> 4)];
    if (index + 1 < bytes.length) out += BASE64_ALPHABET[((b1 & 0x0f) << 2) | (b2 >> 6)];
    if (index + 2 < bytes.length) out += BASE64_ALPHABET[b2 & 0x3f];
  }
  return out.replaceAll("+", "-").replaceAll("/", "_");
}

function base64UrlToBytes(value: string): Uint8Array {
  const base64 = value.replaceAll("-", "+").replaceAll("_", "/").replace(/=+$/, "");
  if (!/^[A-Za-z0-9+/]*$/.test(base64) || base64.length % 4 === 1) {
    throw new Error("Invalid base64url value.");
  }
  const out: number[] = [];
  for (let index = 0; index < base64.length; index += 4) {
    const c0 = BASE64_ALPHABET.indexOf(base64[index]!);
    const c1 = BASE64_ALPHABET.indexOf(base64[index + 1]!);
    const c2 = index + 2 < base64.length ? BASE64_ALPHABET.indexOf(base64[index + 2]!) : -1;
    const c3 = index + 3 < base64.length ? BASE64_ALPHABET.indexOf(base64[index + 3]!) : -1;
    out.push(((c0 << 2) | (c1 >> 4)) & 0xff);
    if (c2 >= 0) out.push((((c1 & 0x0f) << 4) | (c2 >> 2)) & 0xff);
    if (c3 >= 0) out.push((((c2 & 0x03) << 6) | c3) & 0xff);
  }
  return new Uint8Array(out);
}
