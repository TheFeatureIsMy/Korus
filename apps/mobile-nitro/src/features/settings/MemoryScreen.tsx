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
import { ActionRow, FieldRow, Note, SettingsPage } from "./controls.tsx";
import { type SettingsTarget, settingsTargetsAtom } from "./EnvironmentPicker.tsx";

export function MemoryScreen() {
  const m = useMessages();
  const targets = useAtomValue(settingsTargetsAtom);
  return (
    <SettingsPage>
      {targets.length === 0 ? <Note>{m(msg("Select a connected environment."))}</Note> : null}
      {targets.map((target) => (
        <EnvironmentMemorySection key={target.environmentId} target={target} />
      ))}
    </SettingsPage>
  );
}

function EnvironmentMemorySection(props: { readonly target: SettingsTarget }) {
  const { target } = props;
  const m = useMessages();
  const canWrite = useEnvironmentScope(target.environmentId, AuthSettingsWriteScope);
  const statusResult = useAtomValue(
    serverEnvironment.memoryStatus({ environmentId: target.environmentId, input: {} }),
  );
  const entriesResult = useAtomValue(
    serverEnvironment.memoryEntries({
      environmentId: target.environmentId,
      input: { limit: 30 },
    }),
  );
  const status = AsyncResult.getOrElse(statusResult, () => undefined);
  const entries = AsyncResult.getOrElse(entriesResult, () => undefined)?.entries ?? [];
  const [draft, setDraft] = useState("");
  const [saving, setSaving] = useState(false);

  const saveDraft = async () => {
    const content = draft.trim();
    if (!content || saving) return;
    setSaving(true);
    try {
      await runAtomCommand(appAtomRegistry, serverEnvironment.memoryUpsert, {
        environmentId: target.environmentId,
        input: {
          title: content.slice(0, 60),
          content,
          scope: "global",
          kind: "knowledge",
          tags: [],
        },
      });
      setDraft("");
    } finally {
      setSaving(false);
    }
  };

  return (
    <GroupedSection
      title={m(msg`Memory · ${{ label: target.label }}`)}
      footer={
        status
          ? m(msg`${{ count: status.totalEntries }} entries stored on this environment.`)
          : m(msg("Shared context & notes across agents."))
      }
    >
      {canWrite ? (
        <>
          <FieldRow
            placeholder={m(msg("Add a memory note…"))}
            defaultValue={draft}
            onChange={setDraft}
          />
          <ActionRow
            icon="plus.circle"
            title={m(msg("Save memory note"))}
            busy={saving}
            disabled={draft.trim().length === 0}
            onPress={() => void saveDraft()}
          />
        </>
      ) : null}
      {entries.length === 0 ? (
        <GroupedRow title={m(msg("No memory entries yet"))} />
      ) : (
        entries.map((entry) => (
          <GroupedRow key={entry.id} title={entry.title} detail={entry.kind} />
        ))
      )}
    </GroupedSection>
  );
}
