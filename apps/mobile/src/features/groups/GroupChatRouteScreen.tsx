import { RegistryContext, useAtomValue } from "@effect/atom-react";
import { AsyncResult } from "effect/reactivity";
import {
  AuthOrchestrationOperateScope,
  type GroupId,
  type GroupMessage,
  type GroupParticipantDraft,
  type GroupThread,
  type GroupThreadSubscribeEvent,
  type ProjectId,
  type ProviderDriverKind,
  type ProviderInstanceId,
} from "@t3tools/contracts";
import { msg, T, useGT, useMessages } from "gt-react-native";
import { useContext, useEffect, useMemo, useRef, useState } from "react";
import { Pressable, TextInput, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import * as Dialog from "../../components/ui/Dialog";
import { ListActionRow } from "../../components/ui/ListActionRow";
import { ScreenScrollView } from "../../components/ui/ScreenScrollView";
import { useProjects } from "../../state/entities";
import { environmentPresentations } from "../../state/presentation";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useEnvironmentsWithScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { useSettingsEnvironmentMenu } from "../settings/components/SettingsEnvironmentFilterHeader";
import { SettingsScreen } from "../settings/components/SettingsScreen";
import { SettingsSection } from "../settings/components/SettingsSection";
import {
  useSettingsEnvironmentFilter,
  type SettingsTarget,
} from "../settings/settings-environment-filter";

export function GroupChatRouteScreen() {
  const gt = useGT();
  const environmentMenu = useSettingsEnvironmentMenu();
  const { selectedTargets } = useSettingsEnvironmentFilter();
  const permitted = useEnvironmentsWithScope(selectedTargets, AuthOrchestrationOperateScope);
  const insets = useSafeAreaInsets();

  return (
    <SettingsScreen title={gt`Agent Groups`} menus={[environmentMenu]}>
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
            <EnvironmentGroupSection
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

function retainUnknownMessages(
  appended: ReadonlyMap<GroupId, ReadonlyArray<GroupMessage>>,
  groupId: GroupId,
  knownMessages: ReadonlyArray<GroupMessage>,
): ReadonlyMap<GroupId, ReadonlyArray<GroupMessage>> {
  const extra = appended.get(groupId);
  if (!extra || extra.length === 0) return appended;
  const seen = new Set(knownMessages.map((message) => message.id));
  const kept = extra.filter((message) => !seen.has(message.id));
  if (kept.length === extra.length) return appended;
  const next = new Map(appended);
  if (kept.length === 0) next.delete(groupId);
  else next.set(groupId, kept);
  return next;
}

function EnvironmentGroupSection({
  environment,
  readOnly,
}: {
  readonly environment: SettingsTarget;
  readonly readOnly: boolean;
}) {
  const gt = useGT();
  const m = useMessages();
  const allProjects = useProjects();
  const providersByEnv = useAtomValue(environmentPresentations.providersByEnvironmentAtom);
  const envProjects = allProjects.filter(
    (project) => project.environmentId === environment.environmentId && !project.isScratch,
  );
  const envProviders = (providersByEnv.get(environment.environmentId) ?? []).filter(
    (p) => p.enabled,
  );

  const groupsQuery = useEnvironmentQuery(
    serverEnvironment.groupThreads({ environmentId: environment.environmentId, input: {} }),
  );
  const createGroup = useAtomCommand(serverEnvironment.groupThreadsCreate);
  const sendGroup = useAtomCommand(serverEnvironment.groupThreadsSend);
  const deleteGroup = useAtomCommand(serverEnvironment.groupThreadsDelete);

  const baseGroups = groupsQuery.data?.groups ?? [];
  const [overlayGroups, setOverlayGroups] = useState<ReadonlyMap<GroupId, GroupThread>>(
    () => new Map(),
  );
  const [appendedMessages, setAppendedMessages] = useState<
    ReadonlyMap<GroupId, ReadonlyArray<GroupMessage>>
  >(() => new Map());
  const [deletedGroupIds, setDeletedGroupIds] = useState<ReadonlySet<GroupId>>(() => new Set());
  const [selectedGroupId, setSelectedGroupId] = useState<GroupId | null>(null);
  const [creating, setCreating] = useState(false);
  const [titleDraft, setTitleDraft] = useState("");
  const [messageDraft, setMessageDraft] = useState("");
  const [submitting, setSubmitting] = useState(false);

  const groups = useMemo(() => {
    const byId = new Map<GroupId, GroupThread>();
    for (const group of baseGroups) {
      if (!deletedGroupIds.has(group.groupId)) {
        byId.set(group.groupId, group);
      }
    }
    for (const [groupId, group] of overlayGroups) {
      if (!deletedGroupIds.has(groupId)) {
        byId.set(groupId, group);
      }
    }
    const merged: Array<GroupThread> = [];
    for (const group of byId.values()) {
      const extra = appendedMessages.get(group.groupId);
      if (!extra || extra.length === 0) {
        merged.push(group);
        continue;
      }
      const seenIds = new Set(group.messages.map((item) => item.id));
      const newOnes = extra.filter((item) => !seenIds.has(item.id));
      if (newOnes.length === 0) {
        merged.push(group);
        continue;
      }
      const lastNew = newOnes[newOnes.length - 1]!;
      merged.push({
        ...group,
        messages: [...group.messages, ...newOnes].slice(-200),
        updatedAt:
          Date.parse(lastNew.createdAt) > Date.parse(group.updatedAt)
            ? lastNew.createdAt
            : group.updatedAt,
      });
    }
    return [...merged].sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));
  }, [appendedMessages, baseGroups, deletedGroupIds, overlayGroups]);

  const activeGroup: GroupThread | null =
    groups.length === 0
      ? null
      : selectedGroupId
        ? (groups.find((g) => g.groupId === selectedGroupId) ?? groups[0] ?? null)
        : (groups[0] ?? null);

  const registry = useContext(RegistryContext);
  const refreshGroups = groupsQuery.refresh;
  const knownGroupIdsRef = useRef<ReadonlySet<GroupId>>(new Set());
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- track known group IDs to decide when incremental push requires a full list fetch
  useEffect(() => {
    knownGroupIdsRef.current = new Set(groups.map((g) => g.groupId));
  }, [groups]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribe to WebSocket group push stream and apply incremental deltas
  useEffect(() => {
    const atom = serverEnvironment.groupThreadsSubscribe({
      environmentId: environment.environmentId,
      input: {},
    });
    const applyPush = (result: AsyncResult.AsyncResult<GroupThreadSubscribeEvent, unknown>) => {
      if (!AsyncResult.isSuccess(result)) return;
      const livePush = result.value;
      if (livePush.type === "deleted") {
        const deletedId = livePush.groupId;
        setDeletedGroupIds((prev) => new Set(prev).add(deletedId));
        setOverlayGroups((prev) => {
          if (!prev.has(deletedId)) return prev;
          const next = new Map(prev);
          next.delete(deletedId);
          return next;
        });
        setAppendedMessages((prev) => {
          if (!prev.has(deletedId)) return prev;
          const next = new Map(prev);
          next.delete(deletedId);
          return next;
        });
        return;
      }
      if (livePush.type === "updated") {
        const updated = livePush.group;
        setDeletedGroupIds((prev) => {
          if (!prev.has(updated.groupId)) return prev;
          const next = new Set(prev);
          next.delete(updated.groupId);
          return next;
        });
        setOverlayGroups((prev) => new Map(prev).set(updated.groupId, updated));
        setAppendedMessages((prev) =>
          retainUnknownMessages(prev, updated.groupId, updated.messages),
        );
        return;
      }
      if (livePush.type === "messageAdded") {
        const { groupId, message } = livePush;
        if (!knownGroupIdsRef.current.has(groupId)) {
          refreshGroups();
          return;
        }
        setAppendedMessages((prev) => {
          const existing = prev.get(groupId) ?? [];
          if (existing.some((item) => item.id === message.id)) return prev;
          const next = new Map(prev);
          next.set(groupId, [...existing, message].slice(-200));
          return next;
        });
      }
    };
    return registry.subscribe(atom, applyPush, { immediate: true });
  }, [environment.environmentId, refreshGroups, registry]);

  const handleQuickCreate = async () => {
    const title = titleDraft.trim();
    const project = envProjects[0];
    if (!title || !project) {
      Dialog.alert(gt`Missing info`, gt`Enter a group title and ensure a project exists.`);
      return;
    }
    const p1 = envProviders[0];
    const p2 = envProviders[1] ?? p1;
    const architectLabel = m(msg("Architect"));
    const coderLabel = m(msg("Coder"));
    const architectRole = m(msg("Review design and coordinate next actions."));
    const coderRole = m(msg("Implement focused code changes."));
    const participants: Array<GroupParticipantDraft> = [
      {
        handle: "architect",
        label: p1?.displayName ? `${p1.displayName} ${architectLabel}` : architectLabel,
        driverKind: (p1?.driver ?? "claudeAgent") as ProviderDriverKind,
        providerInstanceId: (p1?.instanceId ?? "claudeAgent") as ProviderInstanceId,
        model: p1?.models[0]?.slug ?? "claude-sonnet-4-6",
        rolePrompt: architectRole,
      },
      {
        handle: "coder",
        label: p2?.displayName ? `${p2.displayName} ${coderLabel}` : coderLabel,
        driverKind: (p2?.driver ?? "codex") as ProviderDriverKind,
        providerInstanceId: (p2?.instanceId ?? "codex") as ProviderInstanceId,
        model: p2?.models[0]?.slug ?? "gpt-5.4",
        rolePrompt: coderRole,
      },
    ];
    setSubmitting(true);
    const res = await createGroup({
      environmentId: environment.environmentId,
      input: {
        title,
        projectId: project.id as ProjectId,
        cwd: project.workspaceRoot,
        participants,
        maxAutoTurns: 3,
        allowPeerMentions: true,
      },
    });
    setSubmitting(false);
    if (res._tag === "Success") {
      setCreating(false);
      setTitleDraft("");
      setSelectedGroupId(res.value.groupId);
      setOverlayGroups((prev) => new Map(prev).set(res.value.groupId, res.value));
    } else {
      Dialog.alert(gt`Failed to create group`, gt`Could not create the multi-agent group.`);
    }
  };

  const handleSend = async () => {
    if (!activeGroup) return;
    const text = messageDraft.trim();
    if (!text || submitting) return;
    setSubmitting(true);
    const res = await sendGroup({
      environmentId: environment.environmentId,
      input: { groupId: activeGroup.groupId, text },
    });
    setSubmitting(false);
    if (res._tag === "Success") {
      setMessageDraft("");
      setOverlayGroups((prev) => new Map(prev).set(res.value.group.groupId, res.value.group));
      setAppendedMessages((prev) =>
        retainUnknownMessages(prev, res.value.group.groupId, res.value.group.messages),
      );
    } else {
      Dialog.alert(gt`Failed to send message`, gt`Could not send message to this group.`);
    }
  };

  return (
    <View className="gap-4">
      <SettingsSection title={environment.label}>
        <View className="gap-2">
          {groups.map((group) => (
            <ListActionRow
              key={group.groupId}
              label={group.title}
              description={group.participants.map((p) => `@${p.handle}`).join(" · ")}
              onPress={() => setSelectedGroupId(group.groupId)}
            />
          ))}
          {!readOnly ? (
            <Button
              label={creating ? gt`Close creator` : gt`New multi-agent group`}
              onPress={() => setCreating((v) => !v)}
            />
          ) : null}
        </View>
      </SettingsSection>

      {creating && !readOnly ? (
        <View className="gap-3 rounded-2xl border border-border bg-card p-3.5">
          <Text className="text-sm font-semibold text-foreground">
            <T>New Group (@architect + @coder)</T>
          </Text>
          <TextInput
            value={titleDraft}
            onChangeText={setTitleDraft}
            placeholder={gt`Group title...`}
            className="rounded-xl border border-input-border bg-input px-3 py-2 text-sm text-foreground"
          />
          <Button
            label={submitting ? gt`Creating...` : gt`Create group`}
            tone="primary"
            disabled={submitting || !titleDraft.trim()}
            onPress={() => void handleQuickCreate()}
          />
        </View>
      ) : null}

      {activeGroup !== null ? (
        <SettingsSection title={activeGroup.title}>
          <View className="gap-3">
            <View className="flex-row flex-wrap gap-1.5">
              {activeGroup.participants.map((p) => (
                <Pressable
                  key={p.handle}
                  onPress={() =>
                    setMessageDraft((prev) => `${prev ? `${prev} ` : ""}@${p.handle} `)
                  }
                  className="rounded-full border border-border bg-card px-2.5 py-1"
                >
                  <Text className="text-xs font-medium text-foreground">@{p.handle}</Text>
                </Pressable>
              ))}
              {!readOnly ? (
                <Pressable
                  onPress={() => {
                    Dialog.confirm({
                      title: gt`Delete group`,
                      message: gt`Delete "${activeGroup.title}" and its message history?`,
                      confirmText: gt`Delete`,
                      destructive: true,
                      onConfirm: () => {
                        void deleteGroup({
                          environmentId: environment.environmentId,
                          input: { groupId: activeGroup.groupId },
                        }).then((res) => {
                          if (res._tag === "Success") {
                            setDeletedGroupIds((prev) => new Set(prev).add(activeGroup.groupId));
                            if (selectedGroupId === activeGroup.groupId) {
                              setSelectedGroupId(null);
                            }
                          } else {
                            Dialog.alert(
                              gt`Failed to delete group`,
                              gt`Could not delete this group.`,
                            );
                          }
                        });
                      },
                    });
                  }}
                  className="ml-auto rounded-full border border-danger/40 px-2.5 py-1"
                >
                  <Text className="text-xs text-danger-foreground">
                    <T>Delete</T>
                  </Text>
                </Pressable>
              ) : null}
            </View>

            <View className="gap-2">
              {activeGroup.messages.length === 0 ? (
                <Text className="text-xs text-foreground-muted">
                  <T>Send a message with @handle to begin.</T>
                </Text>
              ) : (
                activeGroup.messages.map((msg) => (
                  <View
                    key={msg.id}
                    className="gap-1 rounded-2xl border border-border bg-card px-3 py-2.5"
                  >
                    <Text className="text-xs font-semibold text-foreground">
                      {msg.senderLabel} (@{msg.senderHandle})
                    </Text>
                    <Text className="text-sm text-foreground">{msg.text}</Text>
                  </View>
                ))
              )}
            </View>

            {!readOnly ? (
              <View className="gap-2">
                <TextInput
                  multiline
                  value={messageDraft}
                  onChangeText={setMessageDraft}
                  placeholder={gt`Message group (@handle or @all)...`}
                  className="min-h-16 rounded-xl border border-input-border bg-input px-3 py-2 text-sm text-foreground"
                />
                <Button
                  label={submitting ? gt`Sending...` : gt`Send to group`}
                  tone="primary"
                  disabled={submitting || !messageDraft.trim()}
                  onPress={() => void handleSend()}
                />
              </View>
            ) : null}
          </View>
        </SettingsSection>
      ) : null}
    </View>
  );
}
