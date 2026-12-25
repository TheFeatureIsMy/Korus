import { AuthSettingsWriteScope, type EnvironmentId } from "@t3tools/contracts";
import { useGT } from "gt-react";

import { useEnvironmentScope } from "../../state/session";
import { NativeAccountPoolSection } from "./NativeAccountPoolSection";
import { SettingsPageContainer, SettingsSection } from "./settingsLayout";
import { useSettingsScope } from "./SettingsScopeContext";

export function AccountPoolSettingsPanel() {
  const gt = useGT();
  const { environment, scope } = useSettingsScope();
  if (environment === null) {
    return (
      <SettingsPageContainer>
        <SettingsSection id="account-pool-empty" title={gt`Account Pool`}>
          <p className="text-sm text-muted-foreground">
            {scope.kind === "environment"
              ? gt`Reconnect ${{ label: scope.label }} to manage its account pool.`
              : gt`Connect an environment to manage its account pool.`}
          </p>
        </SettingsSection>
      </SettingsPageContainer>
    );
  }
  return (
    <AccountPoolSections
      key={environment.environmentId}
      environmentId={environment.environmentId}
    />
  );
}

function AccountPoolSections({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const canWrite = useEnvironmentScope(environmentId, AuthSettingsWriteScope);
  return (
    <SettingsPageContainer>
      <NativeAccountPoolSection environmentId={environmentId} readOnly={!canWrite} />
    </SettingsPageContainer>
  );
}
