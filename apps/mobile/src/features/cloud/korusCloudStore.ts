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
import { setDeviceApprovalRandomSource } from "@t3tools/shared/korusDeviceApproval";
import * as Application from "expo-application";
import Constants from "expo-constants";
import * as Crypto from "expo-crypto";
import * as Notifications from "expo-notifications";
import * as SecureStore from "expo-secure-store";
import * as Schema from "effect/Schema";
import { Atom } from "effect/reactivity";
import { Platform } from "react-native";

import { appAtomRegistry } from "../../state/atom-registry";

const KORUS_CLOUD_ACCOUNT_KEY = "korus.cloud.account.v1";
const KORUS_CLOUD_DEVICE_ID_KEY = "korus.cloud.device-id.v1";

setDeviceApprovalRandomSource((length) => Crypto.getRandomBytes(length));

export const korusCloudAccountAtom = Atom.make<KorusCloudStoredAccount | null>(null).pipe(
  Atom.keepAlive,
  Atom.withLabel("mobile:korus-cloud-account"),
);

export const korusCloudEnvironmentsAtom = Atom.make<ReadonlyArray<KorusCloudDiscoveredEnvironment>>(
  [],
).pipe(Atom.keepAlive, Atom.withLabel("mobile:korus-cloud-environments"));

export const korusCloudLoadedAtom = Atom.make(false).pipe(
  Atom.keepAlive,
  Atom.withLabel("mobile:korus-cloud-loaded"),
);

let loadPromise: Promise<KorusCloudStoredAccount | null> | null = null;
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
  await persistAccount(toStoredAccount(session));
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

async function getOrCreateKorusDeviceId(): Promise<string> {
  const existing = await SecureStore.getItemAsync(KORUS_CLOUD_DEVICE_ID_KEY).catch(() => null);
  if (existing?.trim()) return existing.trim();
  const created = Crypto.randomUUID();
  await SecureStore.setItemAsync(KORUS_CLOUD_DEVICE_ID_KEY, created).catch(() => undefined);
  return created;
}

async function persistAccount(account: KorusCloudStoredAccount | null): Promise<void> {
  appAtomRegistry.set(korusCloudAccountAtom, account);
  if (account === null) {
    activeAccessToken = null;
    await SecureStore.deleteItemAsync(KORUS_CLOUD_ACCOUNT_KEY).catch(() => undefined);
    return;
  }
  await SecureStore.setItemAsync(KORUS_CLOUD_ACCOUNT_KEY, JSON.stringify(account));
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

async function syncMobilePushToken(session: {
  readonly cloudUrl: string;
  readonly accessToken: string;
}): Promise<void> {
  if (Platform.OS !== "ios" && Platform.OS !== "android") return;
  try {
    let permissions = await Notifications.getPermissionsAsync();
    if (!permissions.granted && permissions.canAskAgain) {
      permissions = await Notifications.requestPermissionsAsync({
        ios: { allowAlert: true, allowBadge: true, allowSound: true },
      });
    }
    const tokenResult =
      permissions.granted || Platform.OS === "android"
        ? await Notifications.getDevicePushTokenAsync().catch(() => null)
        : null;
    const pushToken =
      tokenResult?.type === Platform.OS &&
      typeof tokenResult.data === "string" &&
      tokenResult.data.trim().length > 0
        ? tokenResult.data.trim()
        : null;
    const deviceId = await getOrCreateKorusDeviceId();
    // Native bundle id matches the APNs topic (apns-topic); expoConfig can be stale in JS-repacked IPAs.
    const nativeBundleId = Application.applicationId?.trim() || null;
    const bundleId =
      Platform.OS === "ios"
        ? (nativeBundleId ?? Constants.expoConfig?.ios?.bundleIdentifier ?? null)
        : (nativeBundleId ?? Constants.expoConfig?.android?.package ?? null);
    await registerKorusCloudMobileDevice({
      cloudUrl: session.cloudUrl,
      accessToken: session.accessToken,
      deviceId,
      platform: Platform.OS,
      bundleId,
      pushToken,
      preferences: { notificationsEnabled: permissions.granted },
    });
  } catch {
    // Push registration is best-effort; never block cloud login or environment discovery.
  }
}

export function loadKorusCloudAccount(): Promise<KorusCloudStoredAccount | null> {
  loadPromise ??= SecureStore.getItemAsync(KORUS_CLOUD_ACCOUNT_KEY)
    .then((raw) => {
      if (!raw) return null;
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
        return account;
      }
      return null;
    })
    .catch(() => null)
    .finally(() => {
      appAtomRegistry.set(korusCloudLoadedAtom, true);
    });
  return loadPromise;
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
  await persistAccount(toStoredAccount(session));
  const environments = await listKorusCloudEnvironments({
    cloudUrl: session.cloudUrl,
    accessToken: session.accessToken,
  });
  appAtomRegistry.set(korusCloudEnvironmentsAtom, environments);
  void syncMobilePushToken({ cloudUrl: session.cloudUrl, accessToken: session.accessToken });
  return environments;
}

export async function refreshKorusCloudEnvironments(): Promise<
  ReadonlyArray<KorusCloudDiscoveredEnvironment>
> {
  const stored = appAtomRegistry.get(korusCloudAccountAtom) ?? (await loadKorusCloudAccount());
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
    void syncMobilePushToken({ cloudUrl: stored.cloudUrl, accessToken: token });
  }
  return environments;
}

export async function signOutKorusCloud(): Promise<void> {
  const stored = appAtomRegistry.get(korusCloudAccountAtom);
  if (stored) {
    try {
      const deviceId = await getOrCreateKorusDeviceId();
      await withKorusCloudAccess(stored, (accessToken) =>
        deleteKorusCloudMobileDevice({
          cloudUrl: stored.cloudUrl,
          accessToken,
          deviceId,
        }),
      );
    } catch {
      // Best-effort server cleanup; always sign out locally.
    }
  }
  appAtomRegistry.set(korusCloudEnvironmentsAtom, []);
  await persistAccount(null);
}
