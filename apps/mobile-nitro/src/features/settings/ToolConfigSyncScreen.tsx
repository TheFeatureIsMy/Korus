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
import { ActionRow, Note, SettingsPage } from "./controls.tsx";
import { type SettingsTarget, settingsTargetsAtom } from "./EnvironmentPicker.tsx";

export function ToolConfigSyncScreen() {
  const m = useMessages();
  const targets = useAtomValue(settingsTargetsAtom);
  return (
    <SettingsPage>
      {targets.length === 0 ? <Note>{m(msg("Select a connected environment."))}</Note> : null}
      {targets.map((target) => (
        <EnvironmentToolSyncSection key={target.environmentId} target={target} />
      ))}
    </SettingsPage>
  );
}

function EnvironmentToolSyncSection(props: { readonly target: SettingsTarget }) {
  const { target } = props;
  const m = useMessages();
  const canWrite = useEnvironmentScope(target.environmentId, AuthSettingsWriteScope);
  const previewResult = useAtomValue(
    serverEnvironment.toolsSyncPreview({ environmentId: target.environmentId, input: {} }),
  );
  const preview = AsyncResult.getOrElse(previewResult, () => undefined);
  const [busy, setBusy] = useState(false);

  const discovered = preview?.localDiscoveredTools ?? [];
  const targets = preview?.targets ?? [];

  const applySync = async () => {
    if (busy) return;
    setBusy(true);
    try {
      await runAtomCommand(appAtomRegistry, serverEnvironment.toolsSyncApply, {
        environmentId: target.environmentId,
        input: { syncMcp: true, syncSkills: true },
      });
    } finally {
      setBusy(false);
    }
  };

  return (
    <GroupedSection
      title={m(msg`Tool & MCP sync · ${{ label: target.label }}`)}
      footer={m(msg("Sync shared MCP & skill configurations across detected local tools."))}
    >
      {targets.length === 0 && discovered.length === 0 ? (
        <GroupedRow title={m(msg("No local tools detected"))} />
      ) : null}
      {targets.map((item) => (
        <GroupedRow
          key={item.targetId}
          title={item.agent}
          detail={item.configExists ? m(msg("Detected")) : m(msg("Not found"))}
        />
      ))}
      {discovered.map((tool) => (
        <GroupedRow
          key={tool.id}
          title={tool.name}
          detail={tool.version ? `v${tool.version}` : tool.kind}
        />
      ))}
      {canWrite ? (
        <ActionRow
          icon="arrow.triangle.2.circlepath"
          title={m(msg("Apply tool config sync"))}
          busy={busy}
          onPress={() => void applySync()}
        />
      ) : null}
    </GroupedSection>
  );
}
