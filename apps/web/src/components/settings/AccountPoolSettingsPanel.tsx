import { AuthSettingsWriteScope, type EnvironmentId } from "@t3tools/contracts";
import { useGT } from "gt-react";

import { useEnvironmentScope } from "../../state/session";
import { NativeAccountPoolSection } from "./NativeAccountPoolSection";
import { ScopedSwitch } from "./ScopedSwitch";
import { SettingsPageContainer, SettingsRow, SettingsSection } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";
import { useSettingsScope } from "./SettingsScopeContext";
import { useScopedSettings, useUpdateScopedSettings } from "./useScopedSettings";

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
  const gt = useGT();
  const setting = useSearchableSetting();
  const canWrite = useEnvironmentScope(environmentId, AuthSettingsWriteScope);
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();

  return (
    <SettingsPageContainer>
      <NativeAccountPoolSection environmentId={environmentId} readOnly={!canWrite} />
      <SettingsSection id="usage-limits" title={gt`Usage limits & failover`}>
        <SettingsRow
          serverScoped
          {...setting("auto-failover-limited-threads")}
          description={gt`Automatically move usage-limited threads to another healthy account or fallback model.`}
          settingKeys={["autoFailoverLimitedThreads"]}
          control={
            <ScopedSwitch
              settingKeys={["autoFailoverLimitedThreads"]}
              checked={settings.autoFailoverLimitedThreads}
              onCheckedChange={(checked) =>
                updateSettings({ autoFailoverLimitedThreads: Boolean(checked) })
              }
              aria-label={gt`Failover to another account on usage limits`}
            />
          }
        />
        <SettingsRow
          serverScoped
          {...setting("auto-resume-limited-threads")}
          description={gt`Automatically resume threads when their usage limits reset. You can cancel auto-resume in each thread.`}
          settingKeys={["autoResumeLimitedThreads"]}
          control={
            <ScopedSwitch
              settingKeys={["autoResumeLimitedThreads"]}
              checked={settings.autoResumeLimitedThreads}
              onCheckedChange={(checked) =>
                updateSettings({ autoResumeLimitedThreads: Boolean(checked) })
              }
              aria-label={gt`Resume after usage limits`}
            />
          }
        />
        <SettingsRow
          serverScoped
          {...setting("snooze-limited-threads")}
          description={gt`Snooze threads until their usage limits reset. Enable auto-resume to continue the agent after the reset.`}
          settingKeys={["snoozeLimitedThreads"]}
          control={
            <ScopedSwitch
              settingKeys={["snoozeLimitedThreads"]}
              checked={settings.snoozeLimitedThreads}
              onCheckedChange={(checked) =>
                updateSettings({ snoozeLimitedThreads: Boolean(checked) })
              }
              aria-label={gt`Snooze until limits reset`}
            />
          }
        />
      </SettingsSection>
    </SettingsPageContainer>
  );
}
