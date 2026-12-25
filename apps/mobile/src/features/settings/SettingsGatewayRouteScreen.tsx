import {
  AuthSettingsWriteScope,
  type GatewayOAuthProvider,
  type GatewayStartOAuthResult,
} from "@t3tools/contracts";
import * as Clipboard from "expo-clipboard";
import { msg, T, useGT, useMessages, type Msg, Var } from "gt-react-native";
import { useState } from "react";
import { View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { ListActionRow } from "../../components/ui/ListActionRow";
import { ScreenScrollView } from "../../components/ui/ScreenScrollView";
import { tryOpenExternalUrl } from "../../lib/openExternalUrl";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useEnvironmentsWithScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { useSettingsEnvironmentMenu } from "./components/SettingsEnvironmentFilterHeader";
import { SettingsScreen } from "./components/SettingsScreen";
import { SettingsSection } from "./components/SettingsSection";
import { SettingsSwitchRow } from "./components/SettingsSwitchRow";
import { useSettingsEnvironmentFilter, type SettingsTarget } from "./settings-environment-filter";

const MOBILE_OAUTH_PROVIDERS: ReadonlyArray<{
  readonly id: GatewayOAuthProvider;
  readonly label: string | Msg;
}> = [
  { id: "xai", label: msg("Grok (xAI)") },
  { id: "claude", label: "Claude" },
  { id: "codex", label: "Codex" },
  { id: "antigravity", label: "Antigravity" },
  { id: "kimi", label: msg("Kimi") },
];

export function SettingsGatewayRouteScreen() {
  const gt = useGT();
  const environmentMenu = useSettingsEnvironmentMenu();
  const { selectedTargets } = useSettingsEnvironmentFilter();
  const permitted = useEnvironmentsWithScope(selectedTargets, AuthSettingsWriteScope);
  const insets = useSafeAreaInsets();

  return (
    <SettingsScreen title={gt`Gateway`} menus={[environmentMenu]}>
      <ScreenScrollView
        className="flex-1"
        contentInsetAdjustmentBehavior="automatic"
        contentContainerClassName="gap-6 px-5 pt-4"
        contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 18) + 18 }}
      >
        {selectedTargets.length === 0 ? (
          <Text className="text-foreground-muted">
            <T>Select a connected environment.</T>
          </Text>
        ) : (
          selectedTargets.map((environment) => (
            <EnvironmentGatewaySection
              key={environment.environmentId}
              environment={environment}
              readOnly={!permitted.has(environment.environmentId)}
            />
          ))
        )}
      </ScreenScrollView>
    </SettingsScreen>
  );
}

function EnvironmentGatewaySection({
  environment,
  readOnly,
}: {
  readonly environment: SettingsTarget;
  readonly readOnly: boolean;
}) {
  const gt = useGT();
  const m = useMessages();
  const statusQuery = useEnvironmentQuery(
    serverEnvironment.gatewayStatus({ environmentId: environment.environmentId, input: {} }),
  );
  const updateConfig = useAtomCommand(serverEnvironment.gatewayUpdateConfig);
  const restartGateway = useAtomCommand(serverEnvironment.gatewayRestart);
  const stopGateway = useAtomCommand(serverEnvironment.gatewayStop);
  const startOAuth = useAtomCommand(serverEnvironment.gatewayStartOAuth);

  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [oauthResult, setOAuthResult] = useState<GatewayStartOAuthResult | null>(null);

  const status = statusQuery.data;

  const stateSummary =
    status?.state === "running"
      ? `${gt`Running`} · ${status.baseUrl}`
      : status?.lastError
        ? status.lastError
        : status?.state === "missing_binary"
          ? gt`Binary missing`
          : gt`Stopped`;

  return (
    <View className="gap-4">
      <SettingsSection title={environment.label} footer={stateSummary}>
        <SettingsSwitchRow
          label={gt`Enable local gateway`}
          subtitle={gt`Expose pooled CLI OAuth accounts as OpenAI & Anthropic API endpoints`}
          value={status?.enabled ?? false}
          disabled={readOnly || !status || busyKey !== null}
          onValueChange={(enabled) => {
            setBusyKey("enabled");
            void updateConfig({
              environmentId: environment.environmentId,
              input: { enabled },
            }).then(() => {
              setBusyKey(null);
              statusQuery.refresh();
            });
          }}
        />
        <SettingsSwitchRow
          label={gt`Auto-register quota hub`}
          subtitle={gt`Show pooled limits in Usage`}
          value={status?.autoRegisterUsageSource ?? true}
          disabled={readOnly || !status || busyKey !== null}
          onValueChange={(autoRegisterUsageSource) => {
            setBusyKey("usage");
            void updateConfig({
              environmentId: environment.environmentId,
              input: { autoRegisterUsageSource },
            }).then(() => {
              setBusyKey(null);
              statusQuery.refresh();
            });
          }}
        />
        {status && !readOnly ? (
          <>
            <ListActionRow
              label={status.state === "running" ? gt`Restart gateway` : gt`Start gateway`}
              disabled={!status.enabled || busyKey !== null}
              loading={busyKey === "restart"}
              onPress={() => {
                setBusyKey("restart");
                void restartGateway({
                  environmentId: environment.environmentId,
                  input: {},
                }).then(() => {
                  setBusyKey(null);
                  statusQuery.refresh();
                });
              }}
            />
            {status.state === "running" ? (
              <ListActionRow
                label={gt`Stop gateway`}
                tone="danger"
                disabled={busyKey !== null}
                loading={busyKey === "stop"}
                onPress={() => {
                  setBusyKey("stop");
                  void stopGateway({
                    environmentId: environment.environmentId,
                    input: {},
                  }).then(() => {
                    setBusyKey(null);
                    statusQuery.refresh();
                  });
                }}
              />
            ) : null}
          </>
        ) : null}
      </SettingsSection>

      {status && !readOnly ? (
        <SettingsSection title={gt`OAuth Account Pool`}>
          {MOBILE_OAUTH_PROVIDERS.map((provider) => (
            <ListActionRow
              key={provider.id}
              label={gt`Sign in ${{ provider: m(provider.label) }}`}
              loading={busyKey === `oauth:${provider.id}`}
              disabled={busyKey !== null}
              onPress={() => {
                setBusyKey(`oauth:${provider.id}`);
                void startOAuth({
                  environmentId: environment.environmentId,
                  input: { provider: provider.id, noBrowser: true },
                }).then((res) => {
                  setBusyKey(null);
                  if (res._tag === "Success") {
                    setOAuthResult(res.value);
                  }
                });
              }}
            />
          ))}
        </SettingsSection>
      ) : null}

      {oauthResult ? (
        <SettingsSection title={gt`OAuth Login`}>
          <View className="gap-2 bg-grouped-card p-4">
            {(() => {
              const providerEntry = MOBILE_OAUTH_PROVIDERS.find(
                (entry) => entry.id === oauthResult.provider,
              );
              const providerLabel = providerEntry
                ? typeof providerEntry.label === "string"
                  ? providerEntry.label
                  : m(providerEntry.label)
                : oauthResult.provider;
              const checkedPathsText =
                oauthResult.checkedPaths && oauthResult.checkedPaths.length > 0
                  ? oauthResult.checkedPaths.join(", ")
                  : null;
              if (oauthResult.outcome === "needs_local_login") {
                return (
                  <View className="gap-1.5">
                    <Text className="text-sm font-medium text-foreground">
                      <T>
                        Built-in gateway is active and could not find local CLI credentials for{" "}
                        <Var>{providerLabel}</Var>.
                      </T>
                    </Text>
                    <Text className="text-xs text-muted">
                      {checkedPathsText ? (
                        <T>
                          Sign in with the CLI first (checked <Var>{checkedPathsText}</Var>), or
                          install cli-proxy-api in ~/.t3/sidecars/ for browser OAuth login.
                        </T>
                      ) : (
                        <T>
                          Browser OAuth login for this provider requires cli-proxy-api in
                          ~/.t3/sidecars/.
                        </T>
                      )}
                    </Text>
                  </View>
                );
              }
              if (oauthResult.outcome === "imported") {
                return (
                  <Text className="text-sm text-foreground">
                    <T>
                      Imported local <Var>{providerLabel}</Var> credentials into your account pool.
                    </T>
                  </Text>
                );
              }
              return <Text className="text-sm text-foreground">{oauthResult.message}</Text>;
            })()}
            {oauthResult.deviceCode ? (
              <Button
                size="compact"
                label={`${gt`Copy code`}: ${oauthResult.deviceCode}`}
                onPress={() => void Clipboard.setStringAsync(oauthResult.deviceCode ?? "")}
              />
            ) : null}
            {oauthResult.authUrl ? (
              <Button
                size="compact"
                tone="primary"
                label={gt`Open sign-in link`}
                onPress={() => void tryOpenExternalUrl(oauthResult.authUrl!)}
              />
            ) : null}
          </View>
        </SettingsSection>
      ) : null}

      {status && status.presets.length > 0 ? (
        <SettingsSection title={gt`Client Presets`}>
          {status.presets.map((preset) => {
            const snippet = Object.entries(preset.envVars)
              .map(([k, v]) => `export ${k}="${v}"`)
              .join("\n");
            return (
              <ListActionRow
                key={preset.id}
                label={preset.name}
                description={preset.baseUrl}
                onPress={() => void Clipboard.setStringAsync(snippet)}
              />
            );
          })}
        </SettingsSection>
      ) : null}
    </View>
  );
}
