import { useAtomValue } from "@effect/atom-react";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import { AuthSettingsWriteScope } from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";
import { msg } from "gt-i18n";
import { useState } from "react";

import { useMessages } from "../../i18n/messages.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { serverEnvironment, useEnvironmentScope } from "../../state/server.ts";
import { GroupedRow, GroupedSection } from "../../ui/Grouped.tsx";
import { ActionRow, Note, SettingsPage, ToggleRow } from "./controls.tsx";
import { type SettingsTarget, settingsTargetsAtom } from "./EnvironmentPicker.tsx";

export function GatewayScreen() {
  const m = useMessages();
  const targets = useAtomValue(settingsTargetsAtom);
  return (
    <SettingsPage>
      {targets.length === 0 ? <Note>{m(msg("Select a connected environment."))}</Note> : null}
      {targets.map((target) => (
        <EnvironmentGatewaySection key={target.environmentId} target={target} />
      ))}
    </SettingsPage>
  );
}

function EnvironmentGatewaySection(props: { readonly target: SettingsTarget }) {
  const { target } = props;
  const m = useMessages();
  const canWrite = useEnvironmentScope(target.environmentId, AuthSettingsWriteScope);
  const statusResult = useAtomValue(
    serverEnvironment.gatewayStatus({ environmentId: target.environmentId, input: {} }),
  );
  const status = AsyncResult.getOrElse(statusResult, () => undefined);
  const [busy, setBusy] = useState(false);

  const runAction = async (fn: () => Promise<unknown>) => {
    if (busy) return;
    setBusy(true);
    try {
      await fn();
    } finally {
      setBusy(false);
    }
  };

  const accounts = status?.accounts ?? [];

  return (
    <>
      <GroupedSection
        title={m(msg`Local API Gateway · ${{ label: target.label }}`)}
        footer={status?.baseUrl ?? m(msg("Local OpenAI/Anthropic compatible gateway."))}
      >
        <ToggleRow
          title={m(msg("Enable gateway"))}
          description={status ? `${status.state} · ${status.routingStrategy}` : m(msg("Loading…"))}
          value={status?.enabled === true}
          disabled={!canWrite || status === undefined || busy}
          onChange={(enabled) =>
            void runAction(() =>
              runAtomCommand(appAtomRegistry, serverEnvironment.gatewayUpdateConfig, {
                environmentId: target.environmentId,
                input: { enabled },
              }),
            )
          }
        />
        {canWrite ? (
          <>
            <ActionRow
              icon="arrow.clockwise"
              title={m(msg("Restart gateway"))}
              busy={busy}
              onPress={() =>
                void runAction(() =>
                  runAtomCommand(appAtomRegistry, serverEnvironment.gatewayRestart, {
                    environmentId: target.environmentId,
                    input: {},
                  }),
                )
              }
            />
            <ActionRow
              icon="waveform.path.ecg"
              title={m(msg("Probe account pool"))}
              busy={busy}
              onPress={() =>
                void runAction(() =>
                  runAtomCommand(appAtomRegistry, serverEnvironment.gatewayProbePool, {
                    environmentId: target.environmentId,
                    input: {},
                  }),
                )
              }
            />
          </>
        ) : null}
      </GroupedSection>
      {accounts.length > 0 ? (
        <GroupedSection title={m(msg`Pool accounts · ${{ count: accounts.length }}`)}>
          {accounts.map((account) => (
            <GroupedRow
              key={account.id}
              title={account.label}
              detail={`${account.provider} · ${account.status}`}
            />
          ))}
        </GroupedSection>
      ) : null}
    </>
  );
}
