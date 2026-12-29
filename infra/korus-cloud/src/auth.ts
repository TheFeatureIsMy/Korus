// @effect-diagnostics nodeBuiltinImport:off globalDate:off -- Standalone zero-dependency Node 24 service.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

export interface KorusJwtPayload {
  readonly iss: string;
  readonly sub: string;
  readonly aud: string;
  readonly iat: number;
  readonly exp: number;
  readonly email?: string;
  readonly envId?: string;
  readonly slug?: string;
  readonly scope?: string;
}

export interface KorusAuthKeys {
  readonly kid: string;
  readonly issuer: string;
  readonly privateKey: NodeCrypto.KeyObject;
  readonly publicKey: NodeCrypto.KeyObject;
  readonly jwks: {
    readonly keys: ReadonlyArray<Record<string, unknown>>;
  };
}

interface PersistedKeyFile {
  readonly kid: string;
  readonly privateKeyPem: string;
  readonly publicKeyPem: string;
}

function base64UrlEncode(input: Buffer | string): string {
  return Buffer.from(input).toString("base64url");
}

function base64UrlDecode(input: string): Buffer {
  return Buffer.from(input, "base64url");
}

export function loadOrCreateAuthKeys(dataDir: string, issuer: string): KorusAuthKeys {
  NodeFS.mkdirSync(dataDir, { recursive: true });
  const keyFile = NodePath.join(dataDir, "signing-key.json");
  let persisted: PersistedKeyFile;
  if (NodeFS.existsSync(keyFile)) {
    persisted = JSON.parse(NodeFS.readFileSync(keyFile, "utf8")) as PersistedKeyFile;
  } else {
    const { privateKey, publicKey } = NodeCrypto.generateKeyPairSync("ed25519");
    persisted = {
      kid: `korus-${NodeCrypto.randomBytes(6).toString("hex")}`,
      privateKeyPem: privateKey.export({ format: "pem", type: "pkcs8" }).toString(),
      publicKeyPem: publicKey.export({ format: "pem", type: "spki" }).toString(),
    };
    NodeFS.writeFileSync(keyFile, JSON.stringify(persisted, null, 2), { mode: 0o600 });
  }

  const privateKey = NodeCrypto.createPrivateKey(persisted.privateKeyPem);
  const publicKey = NodeCrypto.createPublicKey(persisted.publicKeyPem);
  const publicJwk = publicKey.export({ format: "jwk" }) as Record<string, unknown>;

  return {
    kid: persisted.kid,
    issuer,
    privateKey,
    publicKey,
    jwks: {
      keys: [
        {
          ...publicJwk,
          kid: persisted.kid,
          use: "sig",
          alg: "EdDSA",
        },
      ],
    },
  };
}

export function signKorusJwt(
  keys: KorusAuthKeys,
  claims: Omit<KorusJwtPayload, "iss" | "iat" | "exp">,
  ttlSeconds: number,
): string {
  const now = Math.floor(Date.now() / 1000);
  const header = base64UrlEncode(JSON.stringify({ alg: "EdDSA", typ: "JWT", kid: keys.kid }));
  const payload = base64UrlEncode(
    JSON.stringify({
      ...claims,
      iss: keys.issuer,
      iat: now,
      exp: now + ttlSeconds,
    } satisfies KorusJwtPayload),
  );
  const signingInput = `${header}.${payload}`;
  const signature = NodeCrypto.sign(null, Buffer.from(signingInput, "utf8"), keys.privateKey);
  return `${signingInput}.${signature.toString("base64url")}`;
}

export function verifyKorusJwt(
  keys: KorusAuthKeys,
  token: string,
  expectedAudience?: string,
): KorusJwtPayload | null {
  const parts = token.split(".");
  if (parts.length !== 3) return null;
  const [headerB64, payloadB64, sigB64] = parts as [string, string, string];
  try {
    const header = JSON.parse(base64UrlDecode(headerB64).toString("utf8")) as {
      readonly alg?: unknown;
      readonly kid?: unknown;
    };
    if (header.alg !== "EdDSA" || header.kid !== keys.kid) return null;
    const verified = NodeCrypto.verify(
      null,
      Buffer.from(`${headerB64}.${payloadB64}`, "utf8"),
      keys.publicKey,
      base64UrlDecode(sigB64),
    );
    if (!verified) return null;
    const payload = JSON.parse(base64UrlDecode(payloadB64).toString("utf8")) as KorusJwtPayload;
    const now = Math.floor(Date.now() / 1000);
    if (payload.iss !== keys.issuer) return null;
    if (typeof payload.exp !== "number" || payload.exp <= now) return null;
    if (expectedAudience && payload.aud !== expectedAudience) return null;
    return payload;
  } catch {
    return null;
  }
}

export function hashPassword(password: string): string {
  const salt = NodeCrypto.randomBytes(16).toString("hex");
  const derived = NodeCrypto.scryptSync(password, salt, 64).toString("hex");
  return `scrypt$${salt}$${derived}`;
}

export function verifyPassword(password: string, stored: string): boolean {
  const parts = stored.split("$");
  if (parts.length !== 3 || parts[0] !== "scrypt") return false;
  const [, salt, expectedHex] = parts as [string, string, string];
  const derived = NodeCrypto.scryptSync(password, salt, 64);
  const expected = Buffer.from(expectedHex, "hex");
  if (derived.length !== expected.length) return false;
  return NodeCrypto.timingSafeEqual(derived, expected);
}

export function hashOpaqueToken(token: string): string {
  return NodeCrypto.createHash("sha256").update(token, "utf8").digest("hex");
}

export function randomOpaqueToken(bytes = 32): string {
  return NodeCrypto.randomBytes(bytes).toString("base64url");
}
