import {
  authenticateKorusCloudAccount,
  deleteKorusCloudMobileDevice,
  KorusCloudApiError,
  listKorusCloudEnvironments,
  refreshKorusCloudAccount,
  registerKorusCloudMobileDevice,
  type KorusCloudDiscoveredEnvironment,
  type KorusCloudSession,
  type KorusCloudStoredAccount,
} from "@t3tools/shared/korusCloudApi";
import * as Schema from "effect/Schema";
import { Atom } from "effect/reactivity";
import { Platform } from "nitro-ui-core";

import { loadOrCreateDeviceId } from "../connection/backgroundActivity.ts";
import { t3Platform } from "../platform/native.ts";
import { appAtomRegistry } from "./registry.ts";

const KORUS_CLOUD_ACCOUNT_KEY = "korus.cloud.account.v1";

export const korusCloudAccountAtom = Atom.make<KorusCloudStoredAccount | null>(null).pipe(
  Atom.keepAlive,
  Atom.withLabel("nitro:korus-cloud-account"),
);

export const korusCloudEnvironmentsAtom = Atom.make<ReadonlyArray<KorusCloudDiscoveredEnvironment>>(
  [],
).pipe(Atom.keepAlive, Atom.withLabel("nitro:korus-cloud-environments"));

export const korusCloudLoadedAtom = Atom.make(false).pipe(
  Atom.keepAlive,
  Atom.withLabel("nitro:korus-cloud-loaded"),
);

let loaded = false;
let activeAccessToken: { readonly cloudUrl: string; readonly token: string } | null = null;
let accessRefresh: Promise<string> | null = null;

const isKorusCloudApiError = Schema.is(KorusCloudApiError);

function isKorusCloudAuthFailure(error: unknown): boolean {
  return (
    isKorusCloudApiError(error) &&
    (error.status === 401 ||
      error.detail.toLowerCase().includes("expired access token") ||
      error.detail.toLowerCase().includes("missing bearer"))
  );
}

async function refreshStoredAccess(account: KorusCloudStoredAccount): Promise<string> {
  const latest = appAtomRegistry.get(korusCloudAccountAtom) ?? account;
  const session = await refreshKorusCloudAccount({
    cloudUrl: latest.cloudUrl,
    refreshToken: latest.refreshToken,
  });
  activeAccessToken = { cloudUrl: session.cloudUrl, token: session.accessToken };
  persistAccount(toStoredAccount(session));
  return session.accessToken;
}

async function ensureKorusCloudAccess(account: KorusCloudStoredAccount): Promise<string> {
  if (activeAccessToken?.cloudUrl === account.cloudUrl) return activeAccessToken.token;
  accessRefresh ??= refreshStoredAccess(account).finally(() => {
    accessRefresh = null;
  });
  return accessRefresh;
}

/** Reuses the access token and rotates the refresh token only when it is missing or rejected. */
export async function withKorusCloudAccess<T>(
  account: KorusCloudStoredAccount,
  useToken: (accessToken: string) => Promise<T>,
): Promise<T> {
  const token = await ensureKorusCloudAccess(account);
  try {
    return await useToken(token);
  } catch (error) {
    if (!isKorusCloudAuthFailure(error)) throw error;
    if (activeAccessToken?.token === token) activeAccessToken = null;
    const retried = await ensureKorusCloudAccess(account);
    return useToken(retried);
  }
}

function toStoredAccount(session: KorusCloudSession): KorusCloudStoredAccount {
  return {
    cloudUrl: session.cloudUrl,
    userId: session.userId,
    email: session.email,
    displayName: session.displayName,
    refreshToken: session.refreshToken,
  };
}

function persistAccount(account: KorusCloudStoredAccount | null): void {
  appAtomRegistry.set(korusCloudAccountAtom, account);
  try {
    if (account === null) {
      activeAccessToken = null;
      t3Platform().removeSecureItem(KORUS_CLOUD_ACCOUNT_KEY);
      return;
    }
    t3Platform().setSecureItem(KORUS_CLOUD_ACCOUNT_KEY, JSON.stringify(account));
  } catch {
    // Non-fatal in test/stub runtimes without a native keychain.
  }
}

async function syncMobileDevice(session: {
  readonly cloudUrl: string;
  readonly accessToken: string;
}): Promise<void> {
  if (Platform.OS !== "ios" && Platform.OS !== "android") return;
  try {
    const deviceId = loadOrCreateDeviceId();
    await registerKorusCloudMobileDevice({
      cloudUrl: session.cloudUrl,
      accessToken: session.accessToken,
      deviceId,
      platform: Platform.OS,
      bundleId: null,
      pushToken: null,
      preferences: { notificationsEnabled: true },
    });
  } catch {
    // Best-effort device sync.
  }
}

export function loadKorusCloudAccount(): KorusCloudStoredAccount | null {
  if (loaded) return appAtomRegistry.get(korusCloudAccountAtom);
  loaded = true;
  try {
    const raw = t3Platform().getSecureItem(KORUS_CLOUD_ACCOUNT_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<KorusCloudStoredAccount>;
      if (
        typeof parsed.cloudUrl === "string" &&
        typeof parsed.userId === "string" &&
        typeof parsed.email === "string" &&
        typeof parsed.refreshToken === "string"
      ) {
        const account: KorusCloudStoredAccount = {
          cloudUrl: parsed.cloudUrl,
          userId: parsed.userId,
          email: parsed.email,
          displayName: typeof parsed.displayName === "string" ? parsed.displayName : parsed.email,
          refreshToken: parsed.refreshToken,
        };
        appAtomRegistry.set(korusCloudAccountAtom, account);
        appAtomRegistry.set(korusCloudLoadedAtom, true);
        return account;
      }
    }
  } catch {
    // Ignore unreadable keychain payloads.
  }
  appAtomRegistry.set(korusCloudLoadedAtom, true);
  return null;
}

export async function signInKorusCloud(input: {
  readonly cloudUrl: string;
  readonly mode: "login" | "register";
  readonly email: string;
  readonly password: string;
  readonly displayName?: string;
  readonly inviteCode?: string;
}): Promise<ReadonlyArray<KorusCloudDiscoveredEnvironment>> {
  const session = await authenticateKorusCloudAccount(input);
  activeAccessToken = { cloudUrl: session.cloudUrl, token: session.accessToken };
  persistAccount(toStoredAccount(session));
  const environments = await listKorusCloudEnvironments({
    cloudUrl: session.cloudUrl,
    accessToken: session.accessToken,
  });
  appAtomRegistry.set(korusCloudEnvironmentsAtom, environments);
  void syncMobileDevice({ cloudUrl: session.cloudUrl, accessToken: session.accessToken });
  return environments;
}

export async function refreshKorusCloudEnvironments(): Promise<
  ReadonlyArray<KorusCloudDiscoveredEnvironment>
> {
  const stored = appAtomRegistry.get(korusCloudAccountAtom) ?? loadKorusCloudAccount();
  if (!stored) {
    appAtomRegistry.set(korusCloudEnvironmentsAtom, []);
    return [];
  }
  const environments = await withKorusCloudAccess(stored, (accessToken) =>
    listKorusCloudEnvironments({
      cloudUrl: stored.cloudUrl,
      accessToken,
    }),
  );
  appAtomRegistry.set(korusCloudEnvironmentsAtom, environments);
  const token = activeAccessToken?.cloudUrl === stored.cloudUrl ? activeAccessToken.token : null;
  if (token) {
    void syncMobileDevice({ cloudUrl: stored.cloudUrl, accessToken: token });
  }
  return environments;
}

export async function signOutKorusCloud(): Promise<void> {
  const stored = appAtomRegistry.get(korusCloudAccountAtom);
  if (stored) {
    try {
      const deviceId = loadOrCreateDeviceId();
      await withKorusCloudAccess(stored, (accessToken) =>
        deleteKorusCloudMobileDevice({
          cloudUrl: stored.cloudUrl,
          accessToken,
          deviceId,
        }),
      );
    } catch {
      // Best-effort cleanup; always sign out locally.
    }
  }
  appAtomRegistry.set(korusCloudEnvironmentsAtom, []);
  persistAccount(null);
}
