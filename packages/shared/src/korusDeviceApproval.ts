// @effect-diagnostics globalCrypto:off -- WebCrypto is the one ECDH implementation shared by Node, web, and React Native.

const APPROVAL_INFO = new TextEncoder().encode("korus-device-approval-v1");
const PUBLIC_KEY_BYTES = 65;
const IV_BYTES = 12;
const GCM_TAG_BYTES = 16;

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
  const bytes = crypto.getRandomValues(new Uint8Array(6));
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

export async function createDeviceApprovalKeyPair(): Promise<DeviceApprovalKeyPair> {
  const pair = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, [
    "deriveBits",
  ]);
  const publicJwk = await crypto.subtle.exportKey("jwk", pair.publicKey);
  const privateJwk = await crypto.subtle.exportKey("jwk", pair.privateKey);
  if (!isDeviceApprovalPublicJwk(publicJwk) || !isDeviceApprovalPrivateJwk(privateJwk)) {
    throw new Error("Could not create a device approval key.");
  }
  return { publicJwk, privateJwk };
}

/**
 * Seals a one-time pairing URL to the phone's P-256 key. Korus Cloud stores only this
 * ciphertext, so it cannot redeem the credential.
 */
export async function sealDeviceApproval(input: {
  readonly recipientPublicJwk: DeviceApprovalPublicJwk;
  readonly pairingUrl: string;
}): Promise<string> {
  const recipient = await crypto.subtle.importKey(
    "jwk",
    { ...input.recipientPublicJwk },
    { name: "ECDH", namedCurve: "P-256" },
    false,
    [],
  );
  const ephemeral = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, [
    "deriveBits",
  ]);
  const aesKey = await deriveApprovalKey(ephemeral.privateKey, recipient);
  const iv = crypto.getRandomValues(new Uint8Array(IV_BYTES));
  const ciphertext = new Uint8Array(
    await crypto.subtle.encrypt(
      { name: "AES-GCM", iv },
      aesKey,
      new TextEncoder().encode(input.pairingUrl),
    ),
  );
  const publicRaw = new Uint8Array(await crypto.subtle.exportKey("raw", ephemeral.publicKey));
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
  const packed = base64UrlToBytes(input.sealed);
  if (packed.length < PUBLIC_KEY_BYTES + IV_BYTES + GCM_TAG_BYTES) {
    throw new Error("Sealed device approval is incomplete.");
  }
  const publicRaw = copyBytes(packed.subarray(0, PUBLIC_KEY_BYTES));
  const iv = copyBytes(packed.subarray(PUBLIC_KEY_BYTES, PUBLIC_KEY_BYTES + IV_BYTES));
  const ciphertext = copyBytes(packed.subarray(PUBLIC_KEY_BYTES + IV_BYTES));
  const ephemeralPublic = await crypto.subtle.importKey(
    "raw",
    publicRaw,
    { name: "ECDH", namedCurve: "P-256" },
    false,
    [],
  );
  const privateKey = await crypto.subtle.importKey(
    "jwk",
    { ...input.privateJwk },
    { name: "ECDH", namedCurve: "P-256" },
    false,
    ["deriveBits"],
  );
  const aesKey = await deriveApprovalKey(privateKey, ephemeralPublic);
  const opened = await crypto.subtle.decrypt({ name: "AES-GCM", iv }, aesKey, ciphertext);
  return new TextDecoder().decode(opened);
}

type ApprovalCryptoKey = Awaited<ReturnType<typeof crypto.subtle.importKey>>;

async function deriveApprovalKey(
  privateKey: ApprovalCryptoKey,
  publicKey: ApprovalCryptoKey,
): Promise<ApprovalCryptoKey> {
  const shared = await crypto.subtle.deriveBits(
    { name: "ECDH", public: publicKey },
    privateKey,
    256,
  );
  const hkdfKey = await crypto.subtle.importKey("raw", shared, "HKDF", false, ["deriveBits"]);
  const aesRaw = await crypto.subtle.deriveBits(
    { name: "HKDF", hash: "SHA-256", salt: new Uint8Array(), info: APPROVAL_INFO },
    hkdfKey,
    256,
  );
  return crypto.subtle.importKey("raw", aesRaw, "AES-GCM", false, ["encrypt", "decrypt"]);
}

function copyBytes(bytes: Uint8Array): Uint8Array<ArrayBuffer> {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy;
}

function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
}

function base64UrlToBytes(value: string): Uint8Array {
  const padded =
    value.replaceAll("-", "+").replaceAll("_", "/") + "===".slice((value.length + 3) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  return bytes;
}
