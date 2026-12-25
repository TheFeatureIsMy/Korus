import { decodeMasterKeyBase64Url, fingerprintKey } from "@t3tools/shared/privacyEnvelope";

import { t3Platform } from "../platform/native.ts";

const KEYRING_STORAGE_KEY = "korus.relay-e2ee-keys.v1";
const MAX_KEYS_PER_ENVIRONMENT = 10;

type KeyringDocument = Record<string, string[]>;

function readKeyring(): KeyringDocument {
  try {
    const raw = t3Platform().getSecureItem(KEYRING_STORAGE_KEY);
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return {};
    return parsed as KeyringDocument;
  } catch {
    return {};
  }
}

function writeKeyring(doc: KeyringDocument): void {
  t3Platform().setSecureItem(KEYRING_STORAGE_KEY, JSON.stringify(doc));
}

export function loadRelayE2eeKeysByEnvironment(): Record<string, ReadonlyArray<Uint8Array>> {
  const doc = readKeyring();
  const out: Record<string, ReadonlyArray<Uint8Array>> = {};
  for (const [environmentId, encodedKeys] of Object.entries(doc)) {
    if (!Array.isArray(encodedKeys)) continue;
    const decoded: Uint8Array[] = [];
    for (const encoded of encodedKeys) {
      if (typeof encoded !== "string") continue;
      const bytes = decodeMasterKeyBase64Url(encoded);
      if (bytes) decoded.push(bytes);
    }
    if (decoded.length > 0) {
      out[environmentId] = decoded;
    }
  }
  return out;
}

export function getRelayE2eeKeyCount(environmentId: string): number {
  return loadRelayE2eeKeysByEnvironment()[environmentId]?.length ?? 0;
}

export function importRelayE2eeKey(
  environmentId: string,
  encodedKey: string,
): { readonly fingerprint: string; readonly keyCount: number } | null {
  const normalized = encodedKey.trim();
  const bytes = decodeMasterKeyBase64Url(normalized);
  if (!bytes) return null;
  const fingerprint = fingerprintKey(bytes);
  const doc = readKeyring();
  const existing = Array.isArray(doc[environmentId]) ? doc[environmentId] : [];
  const next = [
    normalized,
    ...existing.filter((item) => {
      const candidate = decodeMasterKeyBase64Url(item);
      return candidate !== null && fingerprintKey(candidate) !== fingerprint;
    }),
  ].slice(0, MAX_KEYS_PER_ENVIRONMENT);
  writeKeyring({ ...doc, [environmentId]: next });
  return { fingerprint, keyCount: next.length };
}

export function clearRelayE2eeKeys(environmentId: string): void {
  const doc = readKeyring();
  if (!(environmentId in doc)) return;
  const next = { ...doc };
  delete next[environmentId];
  writeKeyring(next);
}
