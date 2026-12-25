import { AuthSettingsWriteScope, type EnvironmentId } from "@t3tools/contracts";
import { useGT } from "gt-react";

import { useEnvironmentScope } from "../../state/session";
import { GatewaySettingsSection } from "./GatewaySettingsSection";
import { SettingsPageContainer, SettingsSection } from "./settingsLayout";
import { useSettingsScope } from "./SettingsScopeContext";

export function GatewaySettingsPanel() {
  const gt = useGT();
  const { environment, scope } = useSettingsScope();
  if (environment === null) {
    return (
      <SettingsPageContainer>
        <SettingsSection id="gateway-empty" title={gt`Local API Gateway`}>
          <p className="text-sm text-muted-foreground">
            {scope.kind === "environment"
              ? gt`Reconnect ${{ label: scope.label }} to configure its local API gateway.`
              : gt`Connect an environment to configure its local API gateway.`}
          </p>
        </SettingsSection>
      </SettingsPageContainer>
    );
  }
  return (
    <GatewaySections key={environment.environmentId} environmentId={environment.environmentId} />
  );
}

function GatewaySections({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const canWrite = useEnvironmentScope(environmentId, AuthSettingsWriteScope);
  return (
    <SettingsPageContainer>
      <GatewaySettingsSection environmentId={environmentId} readOnly={!canWrite} />
    </SettingsPageContainer>
  );
}
