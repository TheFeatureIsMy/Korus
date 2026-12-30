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
import { httpBaseUrlMatchesKorusCloudMachine } from "@t3tools/shared/remote";
import * as Cause from "effect/Cause";
import * as Option from "effect/Option";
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
import { environmentCatalog } from "../../state/environmentCatalog.ts";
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
import { reconnectEnvironment } from "./EnvironmentRows.tsx";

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
  const catalog = useAtomValue(environmentCatalog.catalogValueAtom);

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
          approvalHandled = true;
          const pairingUrl = await openSealedDeviceApproval({
            privateJwk: approval.privateJwk,
            sealed: record.sealedCredential,
          });
          if (cancelled) return;
          // Match against the server UUID from the descriptor, not Korus Cloud's env_ registry id.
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
    const effectiveCloudUrl = cloudUrl.trim() || DEFAULT_KORUS_CLOUD_URL;
    if (!email.trim()) {
      setError(mNow(msg("Enter your email first.")));
      return;
    }
    const password = await promptSecret({
      title: mNow(msg("Sign in to Korus Cloud")),
      message: email.trim(),
      placeholder: mNow(msg("Password")),
      confirmText: mNow(msg("Sign in")),
    });
    if (!password) return;
    setBusy(true);
    setError(null);
    try {
      await signInKorusCloud({
        cloudUrl: effectiveCloudUrl,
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
    const effectiveCloudUrl = cloudUrl.trim() || DEFAULT_KORUS_CLOUD_URL;
    if (!email.trim()) {
      setError(mNow(msg("Enter your email first.")));
      return;
    }
    const values = await promptSecrets({
      title: mNow(msg("Create Korus Cloud account")),
      message: email.trim(),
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
        cloudUrl: effectiveCloudUrl,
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
    setApproval(null);
    try {
      await signOutKorusCloud();
    } finally {
      setBusy(false);
    }
  };

  const findEntryForMachine = (machine: KorusCloudDiscoveredEnvironment) => {
    for (const entry of catalog.entries.values()) {
      const profiles = [
        Option.getOrNull(entry.profile),
        ...(entry.alternateRoutes ?? []).map((route) => Option.getOrNull(route.profile)),
      ];
      const matched = profiles.some(
        (profile) =>
          profile !== null &&
          profile._tag === "BearerConnectionProfile" &&
          httpBaseUrlMatchesKorusCloudMachine(profile.httpBaseUrl, machine),
      );
      if (matched) return entry;
    }
    return undefined;
  };

  const handleTapMachine = (env: KorusCloudDiscoveredEnvironment) => {
    const entry = findEntryForMachine(env);
    if (entry) {
      setError(null);
      setApproval(null);
      reconnectEnvironment(entry.target.environmentId);
      if (navigation.isFocused()) navigation.goBack();
      return;
    }
    void askApproval(env);
  };

  const handleRetryApproval = (target: PhoneApproval) => {
    const env = environments.find((item) => item.environmentId === target.environmentId);
    if (env) {
      void askApproval(env);
    } else {
      setApproval(null);
    }
  };

  const askApproval = async (env: KorusCloudDiscoveredEnvironment) => {
    const stored = appAtomRegistry.get(korusCloudAccountAtom);
    if (!stored || busy || approval?.phase === "waiting") return;
    if (!env.online) {
      setError(mNow(msg("That machine is offline. Open it and connect Korus Cloud first.")));
      return;
    }
    setBusy(true);
    setError(null);
    setApproval(null);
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
        environmentLabel: env.label,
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
      ? m(msg("The computer declined this request. You can ask again."))
      : approval?.phase === "expired"
        ? m(msg("This request expired. Ask for a new code to try again."))
        : approval?.phase === "error"
          ? (approval.error ?? m(msg("Could not connect this phone.")))
          : m(
              msg(
                "Make sure this code matches the one on your computer, then tap Approve on your computer.",
              ),
            );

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

        {account ? (
          <>
            {approval ? (
              <GroupedSection
                key="approval"
                title={
                  approval.phase === "waiting"
                    ? m(msg`Confirm on ${{ computer: approval.environmentLabel }}`)
                    : m(msg("Connection request"))
                }
              >
                <View key="code" layout={{ gap: 10, paddingHorizontal: 18, paddingVertical: 16 }}>
                  <Text
                    fontSize={30}
                    fontWeight="semibold"
                    color={theme.foreground}
                    textAlign="center"
                  >
                    {formatDeviceApprovalCode(approval.verificationCode)}
                  </Text>
                  <Text
                    fontSize={14}
                    lineHeight={20}
                    color={theme.secondary}
                    textAlign="center"
                    numberOfLines={0}
                  >
                    {approvalDetail}
                  </Text>
                </View>
                {approval.phase !== "waiting" ? (
                  <GroupedRow
                    key="retry"
                    title={m(msg("Try again"))}
                    {...(busy ? {} : { onPress: () => handleRetryApproval(approval) })}
                  />
                ) : null}
                <GroupedRow
                  key="cancel"
                  title={m(msg("Cancel"))}
                  onPress={() => setApproval(null)}
                />
              </GroupedSection>
            ) : null}

            <GroupedSection
              key="machines"
              title={m(msg("Your computers"))}
              footer={m(
                msg(
                  "Tap a computer to connect. The first time, confirm the code on that computer.",
                ),
              )}
            >
              {environments.length === 0 ? (
                <GroupedRow
                  title={m(msg("No computers yet"))}
                  subtitle={m(
                    msg("On your computer, open Settings → Access and sign in to Korus Cloud."),
                  )}
                />
              ) : (
                environments.map((env) => {
                  const isPaired = findEntryForMachine(env) !== undefined;
                  return (
                    <GroupedRow
                      key={env.environmentId}
                      icon="desktopcomputer"
                      title={env.label}
                      detail={
                        isPaired
                          ? m(msg("Paired"))
                          : env.online
                            ? m(msg("Online"))
                            : m(msg("Offline"))
                      }
                      chevron
                      {...(busy || approval?.phase === "waiting" || (!env.online && !isPaired)
                        ? { disabled: true }
                        : { onPress: () => handleTapMachine(env) })}
                    />
                  );
                })
              )}
            </GroupedSection>

            <GroupedSection key="account" title={m(msg("Account"))}>
              <GroupedRow title={m(msg("Email"))} detail={account.email} />
              <GroupedRow
                title={m(msg("Sign out"))}
                tint={theme.danger}
                {...(busy ? {} : { onPress: () => void handleSignOut() })}
              />
            </GroupedSection>
          </>
        ) : (
          <>
            <GroupedSection
              key="form"
              title={m(msg("Korus Cloud"))}
              footer={m(msg("Sign in to find your computers and connect with one tap."))}
            >
              {customUrl ? (
                <InputRow
                  key="url"
                  label={m(msg("Server"))}
                  placeholder="https://cloud.example.com"
                  defaultValue={cloudUrl}
                  onChange={(value) => {
                    setCloudUrl(value);
                    setError(null);
                  }}
                />
              ) : null}
              <InputRow
                key="email"
                label={m(msg("Email"))}
                placeholder="you@example.com"
                defaultValue={email}
                onChange={(value) => {
                  setEmail(value);
                  setError(null);
                }}
              />
            </GroupedSection>

            <GroupedSection key="actions">
              {customUrl ? (
                <GroupedRow
                  title={m(msg("Use default server"))}
                  {...(busy
                    ? {}
                    : {
                        onPress: () => {
                          setCustomUrl(false);
                          setCloudUrl(DEFAULT_KORUS_CLOUD_URL);
                        },
                      })}
                />
              ) : (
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
