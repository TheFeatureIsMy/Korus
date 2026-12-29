import { useAtomValue } from "@effect/atom-react";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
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
import * as Cause from "effect/Cause";
import * as Schema from "effect/Schema";
import { msg } from "gt-i18n";
import { useEffect, useState } from "react";
import { useNavigation } from "nitro-ui-navigation";
import type { StackNavigationProp } from "nitro-ui-navigation";
import { Platform } from "nitro-ui-core";
import { Text, TextInput, View } from "nitro-ui-renderer";

import { DEFAULT_KORUS_CLOUD_URL } from "../../cloud/config.ts";
import { m as mNow, useMessages } from "../../i18n/messages.ts";
import type { SettingsRoutes } from "../../routes.ts";
import { connectPairingUrl } from "../../state/environments.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import {
  korusCloudAccountAtom,
  korusCloudEnvironmentsAtom,
  loadKorusCloudAccount,
  refreshKorusCloudEnvironments,
  signInKorusCloud,
  signOutKorusCloud,
  withKorusCloudAccess,
} from "../../state/korusCloud.ts";
import { GroupedRow, GroupedSection } from "../../ui/Grouped.tsx";
import { NavigationBar } from "../../ui/NavigationBar.tsx";
import { ScrollPage } from "../../ui/ScrollPage.tsx";
import { useTheme } from "../../ui/theme.ts";
import { dismissKeyboard, promptSecret, promptSecrets } from "../../ui/uikit.ts";

interface PhoneApproval {
  readonly environmentId: string;
  readonly requestId: string;
  readonly verificationCode: string;
  readonly privateJwk: DeviceApprovalPrivateJwk;
  readonly expiresAt: string;
  readonly phase: "waiting" | "denied" | "expired" | "error";
  readonly error: string | null;
}

const isKorusCloudApiError = Schema.is(KorusCloudApiError);

function shouldEditKorusCloudUrl(savedUrl: string, configured: string | null): boolean {
  return configured === null || (savedUrl.length > 0 && savedUrl !== configured);
}

function firstError(cause: Cause.Cause<unknown>): string {
  const error = Cause.squash(cause);
  return error instanceof Error ? error.message : String(error);
}

function phoneLabel(): string {
  if (Platform.OS === "ios") return "iPhone";
  if (Platform.OS === "android") return "Android";
  // oxlint-disable-next-line t3code/no-untranslated-copy -- stable device name shown on the computer, same as iPhone and Android
  return "Phone";
}

export function KorusCloudScreen() {
  const theme = useTheme();
  const m = useMessages();
  const navigation = useNavigation<StackNavigationProp<SettingsRoutes>>();
  const account = useAtomValue(korusCloudAccountAtom);
  const environments = useAtomValue(korusCloudEnvironmentsAtom);

  const savedCloudUrl = account?.cloudUrl ?? loadKorusCloudAccount()?.cloudUrl ?? "";
  const [cloudUrl, setCloudUrl] = useState(() => savedCloudUrl || DEFAULT_KORUS_CLOUD_URL || "");
  const [customUrl, setCustomUrl] = useState(() =>
    shouldEditKorusCloudUrl(savedCloudUrl, DEFAULT_KORUS_CLOUD_URL),
  );
  const [email, setEmail] = useState(() => account?.email ?? loadKorusCloudAccount()?.email ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [approval, setApproval] = useState<PhoneApproval | null>(null);

  useEffect(() => {
    if (loadKorusCloudAccount()) {
      void refreshKorusCloudEnvironments().catch(() => undefined);
    }
  }, []);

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
          const connected = await runAtomCommand(appAtomRegistry, connectPairingUrl, pairingUrl);
          if (cancelled) return;
          if (connected._tag !== "Success") {
            setApproval((current) =>
              current?.requestId === requestId
                ? { ...current, phase: "error", error: firstError(connected.cause) }
                : current,
            );
            return;
          }
          setApproval(null);
          if (navigation.isFocused()) navigation.goBack();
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

  const handleSignIn = async () => {
    dismissKeyboard();
    if (!cloudUrl.trim() || !email.trim()) {
      setError(mNow(msg("Enter your Korus Cloud URL and email first.")));
      return;
    }
    const password = await promptSecret({
      title: mNow(msg("Sign in to Korus Cloud")),
      message: `${email.trim()} · ${cloudUrl.trim()}`,
      placeholder: mNow(msg("Password")),
      confirmText: mNow(msg("Sign in")),
    });
    if (!password) return;
    setBusy(true);
    setError(null);
    try {
      await signInKorusCloud({
        cloudUrl: cloudUrl.trim(),
        mode: "login",
        email: email.trim(),
        password,
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : mNow(msg("Could not connect to Korus Cloud.")));
    } finally {
      setBusy(false);
    }
  };

  const handleRegister = async () => {
    dismissKeyboard();
    if (!cloudUrl.trim() || !email.trim()) {
      setError(mNow(msg("Enter your Korus Cloud URL and email first.")));
      return;
    }
    const values = await promptSecrets({
      title: mNow(msg("Create Korus Cloud account")),
      message: `${email.trim()} · ${cloudUrl.trim()}`,
      fields: [
        {
          label: mNow(msg("Password")),
          placeholder: mNow(msg("At least 8 characters")),
          secure: true,
        },
        {
          label: mNow(msg("Invite code (optional)")),
          placeholder: mNow(msg("Optional invite code")),
          secure: false,
        },
      ],
      confirmText: mNow(msg("Create account")),
    });
    const password = values?.[0];
    if (!password) return;
    const inviteCode = values?.[1]?.trim() || undefined;
    setBusy(true);
    setError(null);
    try {
      await signInKorusCloud({
        cloudUrl: cloudUrl.trim(),
        mode: "register",
        email: email.trim(),
        password,
        ...(inviteCode ? { inviteCode } : {}),
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : mNow(msg("Could not connect to Korus Cloud.")));
    } finally {
      setBusy(false);
    }
  };

  const handleRefresh = async () => {
    if (!account || busy) return;
    setBusy(true);
    setError(null);
    try {
      await refreshKorusCloudEnvironments();
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : mNow(msg("Could not refresh Korus Cloud environments.")),
      );
    } finally {
      setBusy(false);
    }
  };

  const handleSignOut = async () => {
    setBusy(true);
    setError(null);
    try {
      await signOutKorusCloud();
    } finally {
      setBusy(false);
    }
  };

  const openEnvironment = (env: KorusCloudDiscoveredEnvironment) => {
    navigation.navigate("AddEnvironment", { pairingUrl: env.publicUrl });
  };

  const askApproval = async (env: KorusCloudDiscoveredEnvironment) => {
    const stored = appAtomRegistry.get(korusCloudAccountAtom);
    if (!stored || busy) return;
    if (!env.online) {
      setError(mNow(msg("That machine is offline. Open it and connect Korus Cloud first.")));
      return;
    }
    setBusy(true);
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
          ? mNow(msg("That machine is offline. Open it and connect Korus Cloud first."))
          : approvalError instanceof Error
            ? approvalError.message
            : mNow(msg("Could not ask the computer to approve this phone.")),
      );
    } finally {
      setBusy(false);
    }
  };

  const approvalDetail =
    approval?.phase === "denied"
      ? m(msg("The computer denied this phone."))
      : approval?.phase === "expired"
        ? m(msg("Approval expired. Try again."))
        : approval?.phase === "error"
          ? (approval.error ?? m(msg("Could not connect this phone.")))
          : m(msg("Waiting for approval…"));

  return (
    <View layout={{ flex: 1 }}>
      <NavigationBar
        itemStyle="standard"
        {...(account
          ? {
              actions: {
                items: [
                  {
                    id: "refresh",
                    title: m(msg("Refresh")),
                    systemImage: "arrow.clockwise",
                  },
                ],
                onSelect: () => void handleRefresh(),
              },
            }
          : {})}
      />
      <ScrollPage
        gap={24}
        paddingTop={8}
        paddingBottom={28}
        paddingHorizontal={16}
        background={theme.screen}
      >
        {account ? (
          <>
            <GroupedSection key="account" title={m(msg("Account"))}>
              <GroupedRow title={m(msg("Server"))} subtitle={account.cloudUrl} />
              <GroupedRow title={m(msg("Email"))} subtitle={account.email} />
              <GroupedRow
                title={m(msg("Sign out"))}
                tint={theme.danger}
                {...(busy ? {} : { onPress: () => void handleSignOut() })}
              />
            </GroupedSection>

            {approval ? (
              <GroupedSection key="approval" title={m(msg("Confirm this code on your computer"))}>
                <GroupedRow
                  title={formatDeviceApprovalCode(approval.verificationCode)}
                  subtitle={approvalDetail}
                />
                <GroupedRow title={m(msg("Cancel"))} onPress={() => setApproval(null)} />
              </GroupedSection>
            ) : null}

            <GroupedSection key="machines" title={m(msg("Linked machines"))}>
              {environments.length === 0 ? (
                <GroupedRow
                  title={m(msg("No linked machines yet"))}
                  subtitle={m(
                    msg("Connect a desktop or server to Korus Cloud in Settings → Connections."),
                  )}
                />
              ) : (
                environments.flatMap((env) => [
                  <GroupedRow
                    key={env.environmentId}
                    title={env.label}
                    subtitle={`${env.online ? m(msg("Online")) : m(msg("Offline"))} · ${env.publicUrl}`}
                    chevron
                    onPress={() => openEnvironment(env)}
                  />,
                  ...(env.online
                    ? [
                        <GroupedRow
                          key={`${env.environmentId}-approve`}
                          title={m(msg("Connect this phone"))}
                          subtitle={m(msg("Ask the computer to approve"))}
                          chevron
                          {...(busy || approval?.phase === "waiting"
                            ? {}
                            : { onPress: () => void askApproval(env) })}
                        />,
                      ]
                    : []),
                ])
              )}
            </GroupedSection>
          </>
        ) : (
          <>
            <View key="form" layout={{ gap: 8 }}>
              <Text
                fontSize={14}
                fontWeight="medium"
                color={theme.secondary}
                layout={{ paddingLeft: 16 }}
              >
                {m(msg("Self-hosted Korus Cloud"))}
              </Text>
              <View
                layout={{ overflow: "hidden" }}
                style={{ background: theme.groupedCard, cornerRadius: 20 }}
              >
                {customUrl ? (
                  <InputRow
                    label={m(msg("Server"))}
                    placeholder="https://cloud.example.com"
                    defaultValue={cloudUrl}
                    onChange={(value) => {
                      setCloudUrl(value);
                      setError(null);
                    }}
                  />
                ) : (
                  <View
                    layout={{
                      minHeight: 48,
                      flexDirection: "row",
                      alignItems: "center",
                      gap: 12,
                      paddingLeft: 16,
                      paddingRight: 16,
                    }}
                  >
                    <Text fontSize={16} color={theme.secondary} layout={{ width: 80 }}>
                      {m(msg("Server"))}
                    </Text>
                    <Text fontSize={16} numberOfLines={1} layout={{ flex: 1 }}>
                      {cloudUrl}
                    </Text>
                  </View>
                )}
                <View
                  layout={{ height: 1, marginLeft: 16 }}
                  style={{ background: theme.separator }}
                />
                <InputRow
                  label={m(msg("Email"))}
                  placeholder="you@example.com"
                  defaultValue={email}
                  onChange={(value) => {
                    setEmail(value);
                    setError(null);
                  }}
                />
              </View>
            </View>

            <GroupedSection key="actions">
              {customUrl ? null : (
                <GroupedRow
                  title={m(msg("Use a different server"))}
                  {...(busy ? {} : { onPress: () => setCustomUrl(true) })}
                />
              )}
              <GroupedRow
                title={busy ? m(msg("Connecting…")) : m(msg("Sign in"))}
                chevron
                {...(busy ? {} : { onPress: () => void handleSignIn() })}
              />
              <GroupedRow
                title={m(msg("Create account"))}
                chevron
                {...(busy ? {} : { onPress: () => void handleRegister() })}
              />
            </GroupedSection>
          </>
        )}

        {error ? (
          <Text
            key="error"
            fontSize={14}
            lineHeight={20}
            color={theme.danger}
            numberOfLines={0}
            layout={{ paddingLeft: 16, paddingRight: 16 }}
          >
            {error}
          </Text>
        ) : null}
      </ScrollPage>
    </View>
  );
}

function InputRow(props: {
  readonly label: string;
  readonly placeholder: string;
  readonly defaultValue: string;
  readonly onChange: (value: string) => void;
}) {
  const theme = useTheme();
  return (
    <View
      layout={{
        minHeight: 48,
        flexDirection: "row",
        alignItems: "center",
        gap: 12,
        paddingLeft: 16,
        paddingRight: 16,
      }}
    >
      <Text fontSize={16} color={theme.secondary} layout={{ width: 80 }}>
        {props.label}
      </Text>
      <TextInput
        defaultValue={props.defaultValue}
        placeholder={props.placeholder}
        onTextChanged={(change) => props.onChange(change.text)}
        layout={{ flex: 1, height: 48 }}
      />
    </View>
  );
}
