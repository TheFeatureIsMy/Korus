import { useAtomValue } from "@effect/atom-react";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import { AuthSettingsWriteScope, type GroupId } from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";
import { msg } from "gt-i18n";
import { useState } from "react";

import { useMessages } from "../../i18n/messages.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { serverEnvironment, useEnvironmentScope } from "../../state/server.ts";
import { GroupedRow, GroupedSection } from "../../ui/Grouped.tsx";
import { ActionRow, FieldRow, Note, SettingsPage, TextBlock } from "./controls.tsx";
import { type SettingsTarget, settingsTargetsAtom } from "./EnvironmentPicker.tsx";

export function GroupChatScreen() {
  const m = useMessages();
  const targets = useAtomValue(settingsTargetsAtom);
  return (
    <SettingsPage>
      {targets.length === 0 ? <Note>{m(msg("Select a connected environment."))}</Note> : null}
      {targets.map((target) => (
        <EnvironmentGroupsSection key={target.environmentId} target={target} />
      ))}
    </SettingsPage>
  );
}

function EnvironmentGroupsSection(props: { readonly target: SettingsTarget }) {
  const { target } = props;
  const m = useMessages();
  const canWrite = useEnvironmentScope(target.environmentId, AuthSettingsWriteScope);
  const groupsResult = useAtomValue(
    serverEnvironment.groupThreads({ environmentId: target.environmentId, input: {} }),
  );
  const groups = AsyncResult.getOrElse(groupsResult, () => undefined)?.groups ?? [];
  const [selectedGroupId, setSelectedGroupId] = useState<GroupId | null>(null);
  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);

  const selected = groups.find((group) => group.groupId === selectedGroupId) ?? groups[0] ?? null;

  const sendMessage = async () => {
    const text = draft.trim();
    if (!selected || !text || sending) return;
    setSending(true);
    try {
      await runAtomCommand(appAtomRegistry, serverEnvironment.groupThreadsSend, {
        environmentId: target.environmentId,
        input: { groupId: selected.groupId, text },
      });
      setDraft("");
    } finally {
      setSending(false);
    }
  };

  return (
    <>
      <GroupedSection
        title={m(msg`Agent groups · ${{ label: target.label }}`)}
        footer={m(msg("Multi-agent group conversations synced with your environment."))}
      >
        {groups.length === 0 ? (
          <GroupedRow title={m(msg("No groups yet"))} />
        ) : (
          groups.map((group) => (
            <GroupedRow
              key={group.groupId}
              title={group.title}
              detail={`${group.participants.length} · ${group.messages.length}`}
              onPress={() => setSelectedGroupId(group.groupId)}
            />
          ))
        )}
      </GroupedSection>
      {selected ? (
        <GroupedSection title={selected.title}>
          {selected.messages.slice(-8).map((message) => (
            <TextBlock key={message.id} title={message.senderLabel} lines={[message.text]} />
          ))}
          {canWrite ? (
            <>
              <FieldRow
                placeholder={m(msg("Message group (use @handle)…"))}
                defaultValue={draft}
                onChange={setDraft}
              />
              <ActionRow
                icon="paperplane"
                title={m(msg("Send message"))}
                busy={sending}
                disabled={draft.trim().length === 0}
                onPress={() => void sendMessage()}
              />
            </>
          ) : null}
        </GroupedSection>
      ) : null}
    </>
  );
}
