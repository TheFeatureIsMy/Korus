import { useAtomValue } from "@effect/atom-react";
import { useNavigation } from "@react-navigation/native";
import type { EnvironmentId } from "@t3tools/contracts";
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
import * as Schema from "effect/Schema";
import { T, useGT } from "gt-react-native";
import { useEffect, useState } from "react";
import { Fragment } from "react";
import { Platform, Pressable, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppText as Text, AppTextInput } from "../../components/ui/AppText";
import { RefreshControl } from "../../components/ui/RefreshControl";
import { ScreenScrollView as ScrollView } from "../../components/ui/ScreenScrollView";
import { appAtomRegistry } from "../../state/atom-registry";
import { pairEnvironment } from "../../state/use-remote-environment-registry";
import {
  korusCloudAccountAtom,
  korusCloudEnvironmentsAtom,
  loadKorusCloudAccount,
  refreshKorusCloudEnvironments,
  signInKorusCloud,
  signOutKorusCloud,
  withKorusCloudAccess,
} from "../cloud/korusCloudStore";
import { linkedEnvironmentPrefillAtom } from "../connection/linkedEnvironmentPrefill";
import { workspaceHasColumns } from "../layout/workspace/workspace-selection-store";
import { SettingsRow } from "./components/SettingsRow";
import { SettingsScreen } from "./components/SettingsScreen";
import { SettingsSection } from "./components/SettingsSection";
import { leaveSettingsPage } from "./settings-navigation";

const isKorusCloudApiError = Schema.is(KorusCloudApiError);

interface PhoneApproval {
  readonly environmentId: string;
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
    const requestId = approval.requestId;
    const tick = async () => {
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
      try {
        const record = await withKorusCloudAccess(stored, (accessToken) =>
          getKorusDeviceApproval({
            cloudUrl: stored.cloudUrl,
            accessToken,
            environmentId: approval.environmentId,
            requestId,
          }),
        );
        if (cancelled) return;
        if (record.status === "approved" && record.sealedCredential) {
          const pairingUrl = await openSealedDeviceApproval({
            privateJwk: approval.privateJwk,
            sealed: record.sealedCredential,
          });
          if (cancelled) return;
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
          leaveSettingsPage(navigation, workspaceHasColumns(), "SettingsEnvironments");
          return;
        }
        if (record.status === "denied" || record.status === "expired") {
          const phase = record.status;
          setApproval((current) =>
            current?.requestId === requestId ? { ...current, phase } : current,
          );
        }
      } catch {
        // Keep the code on screen. The next tick retries.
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
    if (!cloudUrl.trim() || !email.trim() || !password) {
      setError(gt`Enter your Korus Cloud URL, email, and password.`);
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      await signInKorusCloud({
        cloudUrl: cloudUrl.trim(),
        mode,
        email: email.trim(),
        password,
        ...(mode === "register" && inviteCode.trim() ? { inviteCode: inviteCode.trim() } : {}),
      });
      setPassword("");
    } catch (authError) {
      setError(
        authError instanceof Error ? authError.message : gt`Could not connect to Korus Cloud.`,
      );
    } finally {
      setSubmitting(false);
    }
  };

  const handleRefresh = async () => {
    if (!account || refreshing) return;
    setRefreshing(true);
    setError(null);
    try {
      await refreshKorusCloudEnvironments();
    } catch (refreshError) {
      setError(
        refreshError instanceof Error
          ? refreshError.message
          : gt`Could not refresh Korus Cloud environments.`,
      );
    } finally {
      setRefreshing(false);
    }
  };

  const handleSignOut = async () => {
    setSubmitting(true);
    setError(null);
    try {
      await signOutKorusCloud();
    } finally {
      setSubmitting(false);
    }
  };

  const handleOpenEnvironment = (env: KorusCloudDiscoveredEnvironment) => {
    appAtomRegistry.set(linkedEnvironmentPrefillAtom, {
      environmentId: env.environmentId as EnvironmentId,
      label: env.label,
      host: env.publicUrl,
    });
    navigation.navigate("SettingsEnvironmentNew", { linked: env.environmentId });
  };

  const handleAskApproval = async (env: KorusCloudDiscoveredEnvironment) => {
    const stored = appAtomRegistry.get(korusCloudAccountAtom);
    if (!stored || submitting) return;
    if (!env.online) {
      setError(gt`That machine is offline. Open it and connect Korus Cloud first.`);
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      const keys = await createDeviceApprovalKeyPair();
      const verificationCode = generateDeviceApprovalCode();
      const created = await withKorusCloudAccess(stored, (accessToken) =>
        createKorusDeviceApproval({
          cloudUrl: stored.cloudUrl,
          accessToken,
          environmentId: env.environmentId,
          deviceLabel: phoneLabel(),
          verificationCode,
          publicJwk: keys.publicJwk,
        }),
      );
      setApproval({
        environmentId: env.environmentId,
        requestId: created.requestId,
        verificationCode,
        privateJwk: keys.privateJwk,
        expiresAt: created.expiresAt,
        phase: "waiting",
        error: null,
      });
    } catch (approvalError) {
      const offline =
        isKorusCloudApiError(approvalError) &&
        (approvalError.status === 409 || approvalError.detail.toLowerCase().includes("offline"));
      setError(
        offline
          ? gt`That machine is offline. Open it and connect Korus Cloud first.`
          : approvalError instanceof Error
            ? approvalError.message
            : gt`Could not ask the computer to approve this phone.`,
      );
    } finally {
      setSubmitting(false);
    }
  };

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
            <SettingsSection title={gt`Account`}>
              <SettingsRow
                icon="cloud"
                label={gt`Server`}
                value={account.cloudUrl}
                valuePosition="below"
              />
              <SettingsRow
                icon="person.crop.circle"
                label={gt`Email`}
                value={account.email}
                valuePosition="below"
              />
              <SettingsRow
                icon="person.fill.xmark"
                label={gt`Sign out`}
                disabled={submitting}
                onPress={() => void handleSignOut()}
              />
            </SettingsSection>

            {approval ? (
              <SettingsSection title={gt`Confirm this code on your computer`}>
                <View className="gap-3 px-4 py-3.5">
                  <Text className="text-center font-t3-medium text-3xl tracking-widest text-foreground">
                    {formatDeviceApprovalCode(approval.verificationCode)}
                  </Text>
                  <Text className="text-sm text-foreground-muted">
                    {approval.phase === "denied" ? (
                      <T>The computer denied this phone.</T>
                    ) : approval.phase === "expired" ? (
                      <T>Approval expired. Try again.</T>
                    ) : approval.phase === "error" ? (
                      (approval.error ?? gt`Could not connect this phone.`)
                    ) : (
                      <T>Waiting for approval…</T>
                    )}
                  </Text>
                  <Pressable
                    onPress={() => setApproval(null)}
                    className="items-center rounded-xl bg-card py-2.5"
                  >
                    <Text className="text-sm font-t3-medium text-foreground">
                      <T>Cancel</T>
                    </Text>
                  </Pressable>
                </View>
              </SettingsSection>
            ) : null}

            <SettingsSection title={gt`Linked machines`}>
              {environments.length === 0 ? (
                <View className="px-4 py-3.5">
                  <Text className="text-sm text-foreground-muted">
                    <T>
                      No machines are linked to this Korus Cloud account yet. Connect a desktop or
                      server in Settings → Connections.
                    </T>
                  </Text>
                </View>
              ) : (
                environments.map((env) => (
                  <Fragment key={env.environmentId}>
                    <SettingsRow
                      icon="desktopcomputer"
                      label={env.label}
                      value={`${env.online ? gt`Online` : gt`Offline`} · ${env.publicUrl}`}
                      valuePosition="below"
                      onPress={() => handleOpenEnvironment(env)}
                    />
                    {env.online ? (
                      <SettingsRow
                        icon="iphone"
                        label={gt`Connect this phone`}
                        value={gt`Ask the computer to approve`}
                        disabled={submitting || approval?.phase === "waiting"}
                        onPress={() => void handleAskApproval(env)}
                      />
                    ) : null}
                  </Fragment>
                ))
              )}
            </SettingsSection>
          </>
        ) : (
          <View className="gap-3">
            <View className="flex-row gap-2">
              <Pressable
                onPress={() => {
                  setMode("login");
                  setError(null);
                }}
                className={`flex-1 items-center rounded-xl py-2.5 ${
                  mode === "login" ? "bg-primary" : "bg-card"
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
                  mode === "register" ? "bg-primary" : "bg-card"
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

            <SettingsSection title={gt`Self-hosted Korus Cloud`}>
              <View className="gap-3 px-4 py-3.5">
                <View className="gap-1">
                  <Text className="text-xs font-t3-medium text-foreground-muted">
                    <T>Korus Cloud URL</T>
                  </Text>
                  {customUrl ? (
                    <AppTextInput
                      autoCapitalize="none"
                      autoCorrect={false}
                      keyboardType="url"
                      placeholder="https://cloud.example.com"
                      value={cloudUrl}
                      onChangeText={setCloudUrl}
                    />
                  ) : (
                    <View className="gap-2">
                      <Text className="text-sm text-foreground">{cloudUrl}</Text>
                      <Pressable onPress={() => setCustomUrl(true)}>
                        <Text className="text-sm font-t3-medium text-primary">
                          <T>Use a different server</T>
                        </Text>
                      </Pressable>
                    </View>
                  )}
                </View>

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
              </View>
            </SettingsSection>
          </View>
        )}

        {error ? (
          <View className="rounded-xl bg-destructive/10 px-4 py-3">
            <Text className="text-xs text-destructive">{error}</Text>
          </View>
        ) : null}
      </ScrollView>
    </SettingsScreen>
  );
}
