import { useAtomValue } from "@effect/atom-react";
import { StackActions, useNavigation } from "@react-navigation/native";
import {
  createKorusDeviceApproval,
  getKorusDeviceApproval,
  KorusCloudApiError,
  type KorusCloudDiscoveredEnvironment,
} from "@t3tools/shared/korusCloudApi";
import {
  createDeviceApprovalKeyPair,
  formatDeviceApprovalCode,
  generateDeviceApprovalCode,
  openSealedDeviceApproval,
  type DeviceApprovalPrivateJwk,
} from "@t3tools/shared/korusDeviceApproval";
import { httpBaseUrlMatchesKorusCloudMachine } from "@t3tools/shared/remote";
import * as Schema from "effect/Schema";
import { T, useGT } from "gt-react-native";
import { useEffect, useState } from "react";
import { Platform, Pressable, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppText as Text, AppTextInput } from "../../components/ui/AppText";
import { RefreshControl } from "../../components/ui/RefreshControl";
import { ScreenScrollView as ScrollView } from "../../components/ui/ScreenScrollView";
import { appAtomRegistry } from "../../state/atom-registry";
import {
  pairEnvironment,
  useRemoteConnections,
  useSavedRemoteConnections,
} from "../../state/use-remote-environment-registry";
import {
  korusCloudAccountAtom,
  korusCloudEnvironmentsAtom,
  loadKorusCloudAccount,
  refreshKorusCloudEnvironments,
  signInKorusCloud,
  signOutKorusCloud,
  withKorusCloudAccess,
} from "../cloud/korusCloudStore";
import { SettingsRow } from "./components/SettingsRow";
import { SettingsScreen } from "./components/SettingsScreen";
import { SettingsSection } from "./components/SettingsSection";

const isKorusCloudApiError = Schema.is(KorusCloudApiError);

interface PhoneApproval {
  readonly environmentId: string;
  readonly environmentLabel: string;
  readonly requestId: string;
  readonly verificationCode: string;
  readonly privateJwk: DeviceApprovalPrivateJwk;
  readonly expiresAt: string;
  readonly phase: "waiting" | "denied" | "expired" | "error";
  readonly error: string | null;
}

const BUILTIN_KORUS_CLOUD_URL = "https://korus.novspaceai.xyz";

function defaultKorusCloudUrl(): string {
  const value = process.env.EXPO_PUBLIC_KORUS_CLOUD_URL?.trim();
  return value ? value : BUILTIN_KORUS_CLOUD_URL;
}

function shouldEditKorusCloudUrl(savedUrl: string, configured: string | null): boolean {
  return configured === null || (savedUrl.length > 0 && savedUrl !== configured);
}

function phoneLabel(): string {
  if (Platform.OS === "ios") return "iPhone";
  if (Platform.OS === "android") return "Android";
  // oxlint-disable-next-line t3code/no-untranslated-copy -- stable device name shown on the computer, same as iPhone and Android
  return "Phone";
}

export function SettingsKorusCloudRouteScreen() {
  const gt = useGT();
  const navigation = useNavigation();
  const insets = useSafeAreaInsets();
  const account = useAtomValue(korusCloudAccountAtom);
  const environments = useAtomValue(korusCloudEnvironmentsAtom);
  const { connectedEnvironments, onReconnectEnvironment } = useRemoteConnections();
  const { savedConnectionsById } = useSavedRemoteConnections();

  const configuredCloudUrl = defaultKorusCloudUrl();
  const [mode, setMode] = useState<"login" | "register">("login");
  const [cloudUrl, setCloudUrl] = useState(() => account?.cloudUrl || configuredCloudUrl || "");
  const [customUrl, setCustomUrl] = useState(() =>
    shouldEditKorusCloudUrl(account?.cloudUrl ?? "", configuredCloudUrl),
  );
  const [email, setEmail] = useState(account?.email ?? "");
  const [password, setPassword] = useState("");
  const [inviteCode, setInviteCode] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [approval, setApproval] = useState<PhoneApproval | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads persisted Korus Cloud session from SecureStore on screen mount
  useEffect(() => {
    void loadKorusCloudAccount().then((loaded) => {
      if (loaded) {
        setCloudUrl(loaded.cloudUrl);
        setEmail(loaded.email);
        void refreshKorusCloudEnvironments().catch(() => undefined);
      }
    });
  }, []);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- polls Korus Cloud until the computer approves or the request expires
  useEffect(() => {
    if (!approval || approval.phase !== "waiting") return;
    let cancelled = false;
    let approvalHandled = false;
    const requestId = approval.requestId;
    const tick = async () => {
      if (cancelled || approvalHandled) return;
      if (Date.parse(approval.expiresAt) <= Date.now()) {
        if (!cancelled) {
          setApproval((current) =>
            current?.requestId === requestId ? { ...current, phase: "expired" } : current,
          );
        }
        return;
      }
      const stored = appAtomRegistry.get(korusCloudAccountAtom);
      if (!stored) return;
      const record = await withKorusCloudAccess(stored, (accessToken) =>
        getKorusDeviceApproval({
          cloudUrl: stored.cloudUrl,
          accessToken,
          environmentId: approval.environmentId,
          requestId,
        }),
      ).catch(() => null);
      if (cancelled || !record) return;
      if (record.status === "approved" && record.sealedCredential) {
        approvalHandled = true;
        const pairingUrl = await openSealedDeviceApproval({
          privateJwk: approval.privateJwk,
          sealed: record.sealedCredential,
        }).catch(() => null);
        if (cancelled) return;
        if (!pairingUrl) {
          approvalHandled = false;
          return;
        }
        // The sealed URL's descriptor carries the server's UUID EnvironmentId, not Korus Cloud's env_ registry id.
        const outcome = await pairEnvironment(pairingUrl);
        if (cancelled) return;
        if (!outcome.ok) {
          setApproval((current) =>
            current?.requestId === requestId
              ? { ...current, phase: "error", error: outcome.error }
              : current,
          );
          return;
        }
        setApproval(null);
        navigation.dispatch(StackActions.popToTop());
        return;
      }
      if (record.status === "denied" || record.status === "expired") {
        const phase = record.status;
        setApproval((current) =>
          current?.requestId === requestId ? { ...current, phase } : current,
        );
      }
    };
    void tick();
    const timer = setInterval(() => void tick(), 2_000);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [approval, navigation]);

  const handleAuthenticate = async () => {
    const effectiveCloudUrl = cloudUrl.trim() || configuredCloudUrl;
    if (!email.trim() || !password) {
      setError(gt`Enter your email and password.`);
      return;
    }
    setSubmitting(true);
    setError(null);
    await signInKorusCloud({
      cloudUrl: effectiveCloudUrl,
      mode,
      email: email.trim(),
      password,
      ...(mode === "register" && inviteCode.trim() ? { inviteCode: inviteCode.trim() } : {}),
    }).then(
      () => setPassword(""),
      (authError: unknown) =>
        setError(
          authError instanceof Error ? authError.message : gt`Could not connect to Korus Cloud.`,
        ),
    );
    setSubmitting(false);
  };

  const handleRefresh = async () => {
    if (!account || refreshing) return;
    setRefreshing(true);
    setError(null);
    await refreshKorusCloudEnvironments().then(
      () => undefined,
      (refreshError: unknown) =>
        setError(
          refreshError instanceof Error
            ? refreshError.message
            : gt`Could not refresh Korus Cloud environments.`,
        ),
    );
    setRefreshing(false);
  };

  const handleSignOut = async () => {
    setSubmitting(true);
    setError(null);
    setApproval(null);
    await signOutKorusCloud().catch(() => undefined);
    setSubmitting(false);
  };

  const findSavedConnectionForMachine = (machine: KorusCloudDiscoveredEnvironment) =>
    Object.values(savedConnectionsById).find((saved) =>
      httpBaseUrlMatchesKorusCloudMachine(saved.httpBaseUrl, machine),
    );

  const handleTapMachine = (env: KorusCloudDiscoveredEnvironment) => {
    const saved = findSavedConnectionForMachine(env);
    if (saved) {
      setError(null);
      void onReconnectEnvironment(saved.environmentId);
      navigation.dispatch(StackActions.popToTop());
      return;
    }
    void handleAskApproval(env);
  };

  const handleAskApproval = async (env: KorusCloudDiscoveredEnvironment) => {
    const stored = appAtomRegistry.get(korusCloudAccountAtom);
    if (!stored || submitting || approval?.phase === "waiting") return;
    if (!env.online) {
      setError(gt`That machine is offline. Open it and connect Korus Cloud first.`);
      return;
    }
    setSubmitting(true);
    setError(null);
    setApproval(null);
    const verificationCode = generateDeviceApprovalCode();
    await createDeviceApprovalKeyPair()
      .then((keys) =>
        withKorusCloudAccess(stored, (accessToken) =>
          createKorusDeviceApproval({
            cloudUrl: stored.cloudUrl,
            accessToken,
            environmentId: env.environmentId,
            deviceLabel: phoneLabel(),
            verificationCode,
            publicJwk: keys.publicJwk,
          }),
        ).then((created) => ({ created, privateJwk: keys.privateJwk })),
      )
      .then(
        ({ created, privateJwk }) => {
          setApproval({
            environmentId: env.environmentId,
            environmentLabel: env.label,
            requestId: created.requestId,
            verificationCode,
            privateJwk,
            expiresAt: created.expiresAt,
            phase: "waiting",
            error: null,
          });
        },
        (approvalError: unknown) => {
          const offline =
            isKorusCloudApiError(approvalError) &&
            (approvalError.status === 409 ||
              approvalError.detail.toLowerCase().includes("offline"));
          setError(
            offline
              ? gt`That machine is offline. Open it and connect Korus Cloud first.`
              : approvalError instanceof Error
                ? approvalError.message
                : gt`Could not ask the computer to approve this phone.`,
          );
        },
      );
    setSubmitting(false);
  };

  const handleRetryApproval = (target: PhoneApproval) => {
    const env = environments.find((item) => item.environmentId === target.environmentId);
    if (env) {
      void handleAskApproval(env);
    } else {
      setApproval(null);
    }
  };

  const connectedEnvironmentIds = new Set(
    connectedEnvironments
      .filter((item) => item.isEnabled && item.connectionState === "connected")
      .map((item) => item.environmentId),
  );

  return (
    <SettingsScreen
      title={gt`Korus Cloud`}
      refresh={
        account
          ? {
              accessibilityLabel: gt`Refresh Korus Cloud environments`,
              disabled: refreshing,
              onPress: () => void handleRefresh(),
            }
          : undefined
      }
    >
      <ScrollView
        alwaysBounceVertical
        contentInsetAdjustmentBehavior="automatic"
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
        className="flex-1 bg-screen"
        contentContainerClassName="gap-4 px-5 pt-4"
        contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 18) + 24 }}
        refreshControl={
          account ? (
            <RefreshControl refreshing={refreshing} onRefresh={() => void handleRefresh()} />
          ) : undefined
        }
      >
        {account ? (
          <>
            {error ? (
              <View className="rounded-xl bg-destructive/10 px-4 py-3">
                <Text className="text-xs text-destructive">{error}</Text>
              </View>
            ) : null}

            {approval ? (
              <SettingsSection
                title={
                  approval.phase === "waiting"
                    ? gt`Confirm on ${{ computer: approval.environmentLabel }}`
                    : gt`Connection request`
                }
              >
                <View className="gap-3 px-4 py-3.5">
                  <Text className="text-center font-t3-medium text-3xl tracking-widest text-foreground">
                    {formatDeviceApprovalCode(approval.verificationCode)}
                  </Text>
                  <Text className="text-center text-sm leading-5 text-foreground-muted">
                    {approval.phase === "denied" ? (
                      <T>The computer declined this request. You can ask again.</T>
                    ) : approval.phase === "expired" ? (
                      <T>This request expired. Ask for a new code to try again.</T>
                    ) : approval.phase === "error" ? (
                      (approval.error ?? gt`Could not connect this phone.`)
                    ) : (
                      <T>
                        Make sure this code matches the one on your computer, then tap Approve on
                        your computer.
                      </T>
                    )}
                  </Text>
                  <View className="flex-row gap-2">
                    {approval.phase !== "waiting" ? (
                      <Pressable
                        disabled={submitting}
                        onPress={() => handleRetryApproval(approval)}
                        className="flex-1 items-center rounded-xl bg-primary py-2.5"
                      >
                        <Text className="text-sm font-t3-medium text-primary-foreground">
                          <T>Try again</T>
                        </Text>
                      </Pressable>
                    ) : null}
                    <Pressable
                      onPress={() => setApproval(null)}
                      className="flex-1 items-center rounded-xl border border-border-subtle py-2.5"
                    >
                      <Text className="text-sm font-t3-medium text-foreground">
                        <T>Cancel</T>
                      </Text>
                    </Pressable>
                  </View>
                </View>
              </SettingsSection>
            ) : null}

            <SettingsSection
              title={gt`Your computers`}
              footer={gt`Tap a computer to connect. The first time, confirm the code on that computer.`}
            >
              {environments.length === 0 ? (
                <View className="px-4 py-3.5">
                  <Text className="text-sm leading-5 text-foreground-muted">
                    <T>
                      No computers are linked to this account yet. On your computer, open Settings →
                      Access and sign in to Korus Cloud.
                    </T>
                  </Text>
                </View>
              ) : (
                environments.map((env) => {
                  const saved = findSavedConnectionForMachine(env);
                  const isPaired = saved !== undefined;
                  const isConnected =
                    saved !== undefined && connectedEnvironmentIds.has(saved.environmentId);
                  return (
                    <SettingsRow
                      key={env.environmentId}
                      icon="desktopcomputer"
                      label={env.label}
                      value={
                        isConnected
                          ? gt`Connected`
                          : isPaired
                            ? gt`Paired`
                            : env.online
                              ? gt`Online`
                              : gt`Offline`
                      }
                      valuePosition="trailing"
                      disabled={
                        submitting || approval?.phase === "waiting" || (!env.online && !isPaired)
                      }
                      onPress={() => handleTapMachine(env)}
                    />
                  );
                })
              )}
            </SettingsSection>

            <SettingsSection title={gt`Account`}>
              <SettingsRow
                icon="person.crop.circle"
                label={gt`Email`}
                value={account.email}
                valuePosition="trailing"
              />
              <SettingsRow
                icon="person.fill.xmark"
                label={gt`Sign out`}
                disabled={submitting}
                onPress={() => void handleSignOut()}
              />
            </SettingsSection>
          </>
        ) : (
          <>
            <Text className="px-1 text-sm leading-5 text-foreground-muted">
              <T>Sign in to find your computers and connect with one tap.</T>
            </Text>

            <View className="flex-row gap-2">
              <Pressable
                onPress={() => {
                  setMode("login");
                  setError(null);
                }}
                className={`flex-1 items-center rounded-xl py-2.5 ${
                  mode === "login" ? "bg-primary" : "bg-grouped-card"
                }`}
              >
                <Text
                  className={`text-sm font-t3-medium ${
                    mode === "login" ? "text-primary-foreground" : "text-foreground"
                  }`}
                >
                  <T>Sign in</T>
                </Text>
              </Pressable>
              <Pressable
                onPress={() => {
                  setMode("register");
                  setError(null);
                }}
                className={`flex-1 items-center rounded-xl py-2.5 ${
                  mode === "register" ? "bg-primary" : "bg-grouped-card"
                }`}
              >
                <Text
                  className={`text-sm font-t3-medium ${
                    mode === "register" ? "text-primary-foreground" : "text-foreground"
                  }`}
                >
                  <T>Create account</T>
                </Text>
              </Pressable>
            </View>

            <SettingsSection title={gt`Korus Cloud`}>
              <View className="gap-3 px-4 py-3.5">
                <View className="gap-1">
                  <Text className="text-xs font-t3-medium text-foreground-muted">
                    <T>Email</T>
                  </Text>
                  <AppTextInput
                    autoCapitalize="none"
                    autoCorrect={false}
                    keyboardType="email-address"
                    placeholder="you@example.com"
                    value={email}
                    onChangeText={setEmail}
                  />
                </View>

                <View className="gap-1">
                  <Text className="text-xs font-t3-medium text-foreground-muted">
                    <T>Password</T>
                  </Text>
                  <AppTextInput
                    autoCapitalize="none"
                    autoCorrect={false}
                    secureTextEntry
                    placeholder={gt`At least 8 characters`}
                    value={password}
                    onChangeText={setPassword}
                  />
                </View>

                {mode === "register" ? (
                  <View className="gap-1">
                    <Text className="text-xs font-t3-medium text-foreground-muted">
                      <T>Invite code (optional)</T>
                    </Text>
                    <AppTextInput
                      autoCapitalize="none"
                      autoCorrect={false}
                      placeholder={gt`Required only if your server enables invite codes`}
                      value={inviteCode}
                      onChangeText={setInviteCode}
                    />
                  </View>
                ) : null}

                {customUrl ? (
                  <View className="gap-1">
                    <Text className="text-xs font-t3-medium text-foreground-muted">
                      <T>Korus Cloud server URL</T>
                    </Text>
                    <AppTextInput
                      autoCapitalize="none"
                      autoCorrect={false}
                      keyboardType="url"
                      placeholder="https://cloud.example.com"
                      value={cloudUrl}
                      onChangeText={setCloudUrl}
                    />
                    <Pressable
                      onPress={() => {
                        setCustomUrl(false);
                        setCloudUrl(configuredCloudUrl);
                      }}
                      className="self-start py-1"
                    >
                      <Text className="text-xs font-t3-medium text-primary">
                        <T>Use default server</T>
                      </Text>
                    </Pressable>
                  </View>
                ) : null}

                <Pressable
                  disabled={submitting}
                  onPress={() => void handleAuthenticate()}
                  className="mt-1 items-center rounded-xl bg-primary py-2.5"
                >
                  <Text className="text-sm font-t3-medium text-primary-foreground">
                    {submitting
                      ? gt`Connecting…`
                      : mode === "register"
                        ? gt`Create account`
                        : gt`Sign in`}
                  </Text>
                </Pressable>

                {!customUrl ? (
                  <Pressable onPress={() => setCustomUrl(true)} className="items-center py-1">
                    <Text className="text-xs text-foreground-muted">
                      <T>Use a different server</T>
                    </Text>
                  </Pressable>
                ) : null}
              </View>
            </SettingsSection>

            {error ? (
              <View className="rounded-xl bg-destructive/10 px-4 py-3">
                <Text className="text-xs text-destructive">{error}</Text>
              </View>
            ) : null}
          </>
        )}
      </ScrollView>
    </SettingsScreen>
  );
}
