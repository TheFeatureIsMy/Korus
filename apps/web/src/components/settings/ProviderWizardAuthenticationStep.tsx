import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId, ProviderInstanceId } from "@t3tools/contracts";
import { resolveProviderInstanceDisplayName } from "@t3tools/client-runtime/state/provider-instance-display";
import { T, useGT, useMessages, Var } from "gt-react";
import { AlertTriangleIcon } from "lucide-react";

import { useEnvironmentQuery } from "../../state/query";
import { EMPTY_SERVER_PROVIDERS, serverEnvironment } from "../../state/server";
import { Alert, AlertDescription } from "../ui/alert";
import { Button } from "../ui/button";
import { WizardFooter, WizardPanel } from "../ui/wizard";
import { ProviderAuthenticationSection } from "./ProviderAuthenticationSection";
import { ProviderSetupSection } from "./ProviderSetupSection";
import { SettingsGroup } from "./SettingsGroup";
import { SettingsRow } from "./settingsLayout";

export function ProviderWizardAuthenticationStep({
  environmentId,
  environmentLabel,
  instanceId,
  onFinish,
}: {
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string;
  readonly instanceId: ProviderInstanceId;
  readonly onFinish: () => void;
}) {
  const gt = useGT();
  const providers =
    useAtomValue(serverEnvironment.providersValueAtom(environmentId)) ?? EMPTY_SERVER_PROVIDERS;
  const provider = providers.find((candidate) => candidate.instanceId === instanceId);
  const query = useEnvironmentQuery(
    serverEnvironment.providerAuthState({ environmentId, input: { instanceId } }),
    useMessages(),
  );
  const auth = query.data;
  const active =
    auth?.phase === "starting" || auth?.phase === "waiting" || auth?.phase === "verifying";
  const signedIn =
    provider?.auth.status === "authenticated" ||
    (provider?.auth.status === "unknown" && auth?.phase === "succeeded");
  // Antigravity advertises sign-in through `setup.canAuthenticate` without publishing
  // `methods`; only the ACP registry relies on method discovery.
  const isDiscovering =
    !signedIn && !query.error && auth?.methods === undefined && !provider?.setup?.canAuthenticate;
  const canAuthenticate =
    (auth?.methods?.length ?? 0) > 0 || provider?.setup?.canAuthenticate === true;
  const accountEmail = provider?.auth.email?.trim().toLowerCase();
  const duplicateAccount = accountEmail
    ? providers.find(
        (candidate) =>
          candidate.instanceId !== instanceId &&
          candidate.driver === provider?.driver &&
          candidate.auth.email?.trim().toLowerCase() === accountEmail,
      )
    : undefined;

  return (
    <>
      <WizardPanel className="min-h-72">
        {duplicateAccount ? (
          <Alert variant="warning" role="alert">
            <AlertTriangleIcon aria-hidden />
            <AlertDescription>
              <T>
                This account is already connected as{" "}
                <Var>{resolveProviderInstanceDisplayName(duplicateAccount)}</Var>. Sign in with a
                different account, or remove the duplicate from the account pool.
              </T>
            </AlertDescription>
          </Alert>
        ) : null}
        <SettingsGroup variant="plain">
          {provider?.setup?.canInstall && !provider.installed ? (
            // Installs the provider's CLI first when it is missing, then signs in.
            // Once it is installed, sign-in is the only action this dialog needs.
            <ProviderSetupSection
              environmentId={environmentId}
              environmentLabel={environmentLabel}
              instanceId={instanceId}
              provider={provider}
              enabled={provider.enabled}
              readOnly={false}
              onEnable={() => undefined}
              displayName={provider.displayName ?? provider.driver}
            />
          ) : provider && (canAuthenticate || signedIn) ? (
            <ProviderAuthenticationSection
              environmentId={environmentId}
              environmentLabel={environmentLabel}
              instanceId={instanceId}
              provider={{
                ...provider,
                setup: {
                  ...provider.setup,
                  canInstall: provider.setup?.canInstall ?? false,
                  canAuthenticate,
                },
              }}
              readOnly={false}
            />
          ) : (
            <SettingsRow
              title={gt`Account`}
              description={
                isDiscovering
                  ? gt`Discovering sign-in methods…`
                  : (query.error ??
                    auth?.message ??
                    gt`No in-app sign-in advertised. Follow the provider's docs to finish setup.`)
              }
              control={
                isDiscovering ? (
                  <Button disabled size="sm" variant="outline">
                    <T>Sign in</T>
                  </Button>
                ) : provider?.setup?.documentationUrl ? (
                  <Button
                    size="sm"
                    variant="outline"
                    render={
                      <a href={provider.setup.documentationUrl} target="_blank" rel="noreferrer" />
                    }
                  >
                    <T>Open docs</T>
                  </Button>
                ) : undefined
              }
            />
          )}
        </SettingsGroup>
      </WizardPanel>
      <WizardFooter>
        <Button
          size="sm"
          variant={signedIn ? "default" : "outline"}
          disabled={active}
          onClick={onFinish}
        >
          {signedIn ? gt`Done` : gt`Skip for now`}
        </Button>
      </WizardFooter>
    </>
  );
}
